const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const { getDb } = require('../db');
const { v4: uuid } = require('uuid');
const dayjs = require('dayjs');
const { getSettings, generateBookingNumber, getPrice, getWetUpcharge, getBookedEquipmentIds, getDeliveryFee, getDistanceFee, resolveDeliveryFee, resolveTaxCity, calcPricing, availabilityWindow, overnightExtraHoldDate, getSaturdayOvernightSpillover, priceForBooking, addonPricedIds, addonRate, weekdaySpecialApplies, isFullDayOnlyDate, maxExtraDaysAvailable, freeExtraDayDiscount, surfaceSurcharge, isoOffset, isBlockedByWetDryRule, formatRentalPeriod, fmtTime12, rentalDays, lookupDiscount, isCompCode, discountAmountFor, redeemDiscount, isSundayRental, isUnsecuredVenue, SUNDAY_PARK_MESSAGE, formatPhoneUS, validateBookingDate } = require('../lib/helpers');
const { taxDecision } = require('../lib/tax-decision');
const { readAttribution, attribValues } = require('../middleware/attribution');
const emailService = require('../services/email');
const stripeService = require('../services/stripe');
const { isValidEmail } = require('../lib/validation');
const { recordStripeSessionMarker, normalizeCustomerName, stripeSessionIdFor } = require('../lib/helpers');
const { notifyNewBooking } = require('../services/notifications');
const facebookAds = require('../services/facebook-ads');
const { signBookingToken, verifyBookingToken, bookingLinkPath } = require('../lib/booking-links');

// HIGH-6: Rate limiter for booking endpoints
const bookingLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // 10 booking attempts per hour per IP
  message: 'Too many booking attempts. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  validate: false
});

// Step 1 — pick date & duration first
router.get('/', (req, res) => {
  const settings = getSettings();
  // /booking?preselect=<id> is how a unit page hands its unit to the funnel, but step 1 never
  // said which unit was being carried: the customer saw the generic "Book Your Bounce House
  // Rental" and could not tell if the big button had kept their pick (the sticky Book Now bar
  // hardcodes /booking and drops it silently). Resolve it so step 1 can show a "Booking: X" chip.
  // preselect is user input: equipment ids are UUIDs, so anything else (arrays from ?preselect=a&
  // preselect=b, SQL/HTML fragments, 10 KB strings) is ignored before it touches the DB, the
  // lookup is parameterised, and an unknown / unavailable / add-on id degrades silently to no chip.
  let preselectItem = null;
  const preId = req.query.preselect;
  if (typeof preId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(preId)) {
    try {
      const row = getDb().prepare(
        "SELECT name, price_daily FROM equipment WHERE id = ? AND status = 'available' AND category NOT IN ('add_ons','add-ons')"
      ).get(preId);
      if (row && row.name) preselectItem = { name: row.name, price: Number(row.price_daily) > 0 ? Number(row.price_daily) : null };
    } catch (e) { /* chip is cosmetic: never fail step 1 over it */ }
  }
  // R95: the rows the price-band answer is computed from. Category, not price, decides what
  // counts as the fleet -- the add_ons speaker at $75 a day would otherwise set a floor no
  // inflatable charges.
  // getDb(), not a module-level `db` -- this file has none, and the first version of this
  // query threw a ReferenceError inside the handler, which Express turned into the branded
  // 404 page. The gate caught it: the probe reported the Q&A section missing and the heading
  // outline skipping, because it was auditing /booking's 404 page. Wrapped like the chip
  // above it, so step 1 never fails over a price band.
  let fleetRows = [];
  try {
    fleetRows = getDb().prepare(
      "SELECT category, price_4hr, price_daily FROM equipment WHERE status = 'available'"
    ).all();
  } catch (e) { /* the answers degrade to no price band rather than breaking the funnel */ }

  res.render('public/booking/step1-date', { fleetRows,
    preselectItem,
    title: 'Book Your Rental Online | Bounce Man | Tonkawa OK',
    metaDescription: 'Book your bounce house or water slide rental online with Bounce Man. Easy 4-step process, instant confirmation, and free delivery to Tonkawa, Ponca City & Blackwell OK.',
    canonicalPath: '/booking',
    settings,
    page: 'booking'
  });
});

// Step 2 — select equipment (filtered by date availability)
router.get('/select', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  // Every one of these comes straight off the query string and is echoed into the page --
  // rental_duration into an INLINE <script> (`var rentalDurationParam = '...'`), ready_by
  // split and printed raw into the summary bar. An unvalidated value there is reflected XSS
  // on a page we text to customers. Validate by shape and fall back to the old defaults on
  // anything else, so a bad value degrades to the default search instead of an error page.
  const qDate = (v, dflt) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) ? v : dflt;
  const qTime = (v, dflt) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)) ? v : dflt;
  const eventDate = qDate(req.query.event_date, '');
  // Allowlist = the durations lib/helpers.js priceForBooking/availabilityWindow understand.
  const rentalDuration = ['4hr', 'daily', 'overnight'].includes(req.query.rental_duration) ? req.query.rental_duration : 'daily';
  const eventStartTime = qTime(req.query.event_start_time, '11:00');
  const eventEndTime = qTime(req.query.event_end_time, '19:00');
  // Same 1..30 bound /booking/review applies; an unbounded value drove a per-day loop below.
  const rentalDays = Math.min(30, Math.max(1, parseInt(req.query.rental_days, 10) || 1));
  const eventEndDate = qDate(req.query.event_end_date, isoOffset(eventDate, rentalDays - 1));
  const readyBy = qTime(req.query.ready_by, eventStartTime);

  const equipment = db.prepare(`
    SELECT e.*,
      (SELECT image_path FROM equipment_images WHERE equipment_id = e.id AND is_primary = 1 LIMIT 1) as image
    FROM equipment e WHERE e.status = 'available' AND e.category NOT IN ('add_ons','add-ons')
      -- Full-day-only units simply are not on the menu for a half-day search.
      AND (e.full_day_only IS NULL OR e.full_day_only = 0 OR ? != '4hr')
    ORDER BY e.sort_order
  `).all(rentalDuration);
  const categories = db.prepare("SELECT * FROM categories WHERE active = 1 AND slug != 'add-ons' ORDER BY sort_order").all();

  const addons = db.prepare(`
    SELECT e.*,
      (SELECT image_path FROM equipment_images WHERE equipment_id = e.id AND is_primary = 1 LIMIT 1) as image
    FROM equipment e WHERE e.status = 'available' AND e.category IN ('add_ons','add-ons') ORDER BY e.sort_order
  `).all();

  const bookedCounts = getBookedEquipmentIds(db, eventDate, eventStartTime, eventEndTime, rentalDuration);

  // For multiday: also check each additional day
  const allDayBookedMaps = [bookedCounts];
  if (rentalDays > 1 && eventDate) {
    for (let d = 1; d < rentalDays; d++) {
      const checkDate = isoOffset(eventDate, d);
      const dayMap = getBookedEquipmentIds(db, checkDate, '00:00', '23:59:59', 'daily');
      allDayBookedMaps.push(dayMap);
    }
  }

  equipment.forEach(item => {
    let maxBooked = 0;
    for (const dayMap of allDayBookedMaps) {
      maxBooked = Math.max(maxBooked, dayMap.get(item.id) || 0);
    }
    const qty = item.quantity || 1;
    item.booked = maxBooked >= qty;
    item.availableQty = qty - (bookedCounts.get(item.id) || 0);

    try {
      item.computedPrice = priceForBooking(db, item, { duration: rentalDuration, days: rentalDays, wet: false, date: eventDate });
    } catch(e) {
      item.computedPrice = item.price_daily || 0;
    }
    try {
      item.computedWetPrice = priceForBooking(db, item, { duration: rentalDuration, days: rentalDays, wet: true, date: eventDate });
    } catch(e) {
      item.computedWetPrice = null;
    }

    // Weekday special: single full-day booking on a qualifying weekday is priced at the
    // half-day rate. Expose the original (struck-through) full-day price for the badge.
    item.addonPrice = addonRate(item);

    item.specialApplies = (rentalDuration === 'daily' && rentalDays <= 1 && eventDate)
      ? weekdaySpecialApplies(db, eventDate) : false;
    if (item.specialApplies) {
      try { item.regularPrice = priceForBooking(db, item, { duration: rentalDuration, days: rentalDays, wet: false, date: eventDate, ignoreSpecial: true }); } catch(e) { item.regularPrice = null; }
      try { item.regularWetPrice = priceForBooking(db, item, { duration: rentalDuration, days: rentalDays, wet: true, date: eventDate, ignoreSpecial: true }); } catch(e) { item.regularWetPrice = null; }
    }

    let extraAvail = 0;
    if (!item.booked && eventDate) {
      extraAvail = maxExtraDaysAvailable(db, item.id, eventDate, 1);
    }
    if (rentalDays > 1 && !item.booked && eventDate) {
      item.multidayUnavailable = extraAvail < (rentalDays - 1);
    } else {
      item.multidayUnavailable = false;
    }
    // Expose extra-day pricing + availability for step 2 upsell
    if (!item.booked && eventDate) {
      item.maxExtraDays = extraAvail;
      try {
        const price2 = priceForBooking(db, item, { duration: 'daily', days: 2, wet: false, date: eventDate });
        const price1 = priceForBooking(db, item, { duration: 'daily', days: 1, wet: false, date: eventDate });
        item.extraDayPrice = Math.round((price2 - price1) * 100) / 100;
      } catch(e) {
        item.extraDayPrice = null;
        item.maxExtraDays = 0;
      }
    } else {
      item.extraDayPrice = null;
      item.maxExtraDays = 0;
    }
  });

  addons.forEach(item => {
    const booked = bookedCounts.get(item.id) || 0;
    item.booked = booked >= (item.quantity || 1);
    try {
      item.computedPrice = priceForBooking(db, item, { duration: rentalDuration, days: rentalDays, wet: false, date: eventDate });
    } catch(e) {
      item.computedPrice = item.price_daily || 0;
    }
    // Nothing is selected yet on this page, so the anchor is unknowable. Show the ride-along
    // rate when there is one -- it is what the customer pays in the normal case of adding it
    // to a unit -- and let the standalone price stand as the fallback.
    item.addonPrice = addonRate(item);
    // Remember the standalone price BEFORE it is overwritten with the ride-along rate: the page
    // needs both to mirror addonPricedIds (an add-on alone, or the priciest item in the cart,
    // is the anchor and pays full price, so cornhole is $75 alone and $20 next to a slide).
    item.standalonePrice = item.computedPrice;
    if (item.addonPrice !== null) item.computedPrice = item.addonPrice;
  });

  const TIME_WINDOWS = [
    { label: 'Morning', start: '08:00', end: '12:00' },
    { label: 'Afternoon', start: '12:00', end: '17:00' },
    { label: 'Evening', start: '17:00', end: '21:00' },
  ];
  for (const item of equipment) {
    if (!item.booked || !eventDate) { item.availableSlots = []; continue; }
    item.availableSlots = [];
    for (const w of TIME_WINDOWS) {
      if (eventStartTime >= w.start && eventStartTime < w.end) continue;
      const wCounts = getBookedEquipmentIds(db, eventDate, w.start, w.end);
      const wBooked = wCounts.get(item.id) || 0;
      if (wBooked < (item.quantity || 1)) item.availableSlots.push(w.label);
    }
  }

  const currentTimeLabel = TIME_WINDOWS.find(function(w){ return eventStartTime >= w.start && eventStartTime < w.end; });
  const currentTimeLabelStr = currentTimeLabel ? currentTimeLabel.label : 'This time';

  res.render('public/booking/step2-select', {
    title: 'Choose Your Rentals - Bounce Man',
    settings, equipment, categories, addons,
    eventDate, rentalDuration, eventStartTime, eventEndTime,
    rentalDays, eventEndDate, readyBy,
    currentTimeLabel: currentTimeLabelStr,
    page: 'booking'
  });
});
// Check availability for multiple items on a date
router.post('/check-date', (req, res) => {
  const db = getDb();
  const { date, equipment_ids, start_time, end_time, duration, days, day_only } = req.body;

  // S3 fix: the homepage date check has no unit to ask about -- its question is "is that
  // day open at all", not "is this item free". It sends day_only, which skips the
  // per-item loop below and still answers on blocked dates and the policy rules.
  // ADDITIVE: an empty equipment_ids WITHOUT day_only still errors exactly as before, so
  // step 1's existing script is untouched.
  if (!date || (!day_only && !equipment_ids?.length)) {
    return res.json({ available: false, message: 'Date and equipment required' });
  }

  const blocked = db.prepare('SELECT * FROM blocked_dates WHERE date = ? AND equipment_id IS NULL').get(date);
  if (blocked) return res.json({ available: false, message: blocked.reason || 'Date unavailable' });

  const rentalDays = parseInt(days) || 1;
  const win = availabilityWindow(date, duration, start_time, end_time);
  const extraHoldDate = overnightExtraHoldDate(date, duration);
  const spilloverIds = getSaturdayOvernightSpillover(db, date);

  const datesToCheck = [{ date, win }];
  if (rentalDays > 1) {
    for (let d = 1; d < rentalDays; d++) {
      const checkDate = isoOffset(date, d);
      datesToCheck.push({ date: checkDate, win: { start: '00:00', end: '23:59:59' } });
    }
  }

  const unavailable = [];
  for (const eqId of (day_only ? [] : equipment_ids)) {
    const eqInfo = db.prepare('SELECT name, quantity FROM equipment WHERE id = ?').get(eqId);
    let isUnavailable = false;

    for (const { date: checkDate, win: checkWin } of datesToCheck) {
      const bookedCounts = getBookedEquipmentIds(db, checkDate, checkWin.start, checkWin.end, duration);
      const bookedQty = bookedCounts.get(eqId) || 0;
      if (bookedQty >= (eqInfo?.quantity || 1)) { isUnavailable = true; break; }
      const blockedItem = db.prepare('SELECT * FROM blocked_dates WHERE date = ? AND equipment_id = ?').get(checkDate, eqId);
      if (blockedItem) { isUnavailable = true; break; }
    }

    if (!isUnavailable && extraHoldDate) {
      const sunConflict = db.prepare(`
        SELECT COUNT(*) as cnt FROM bookings b
        JOIN booking_items bi ON bi.booking_id = b.id
        WHERE b.event_date = ? AND bi.equipment_id = ? AND b.status NOT IN ('cancelled', 'declined')
      `).get(extraHoldDate, eqId);
      const sunBlocked = db.prepare("SELECT id FROM blocked_dates WHERE date = ? AND (equipment_id = ? OR equipment_id IS NULL) LIMIT 1").get(extraHoldDate, eqId);
      if ((sunConflict && sunConflict.cnt >= (eqInfo?.quantity || 1)) || sunBlocked) isUnavailable = true;
    }
    if (!isUnavailable && spilloverIds.has(eqId)) isUnavailable = true;

    if (isUnavailable) unavailable.push(eqInfo?.name || 'Item');
  }

  if (unavailable.length > 0) {
    return res.json({ available: false, message: `Unavailable: ${unavailable.join(', ')}` });
  }

  // S3: the SAME rule set /review and /submit enforce (lib/helpers.validateBookingDate),
  // surfaced here as well. It used to appear three steps later, so a renter could choose a
  // Sunday, pick equipment and fill in their details before being told Sunday rentals are
  // full-day or overnight only. The rubric this item serves asks whether a renter can
  // "check a date without friction", and finding out on step 4 is the friction.
  //
  // ADDITIVE: `available` and `message` keep their existing meaning so step 1's script is
  // unaffected. validateBookingDate returns null when allowed, otherwise
  // { error, requires_approval? } -- requires_approval means allowed BUT flagged, so it is
  // reported as a note and never as a refusal.
  let policy = null;
  try {
    const guard = validateBookingDate(db, date, { duration: duration || 'daily', startTime: start_time || '09:00' });
    if (guard && guard.error) {
      policy = { ok: !!guard.requires_approval, note: guard.error, requires_approval: !!guard.requires_approval };
    }
  } catch (e) {
    policy = null; // never let a policy lookup break an availability answer
  }

  res.json({ available: true, message: 'All items available!', policy });
});
// Check ZIP code against delivery zones
router.get('/check-zip', async (req, res) => {
  const db = getDb();
  const zip = req.query.zip;
  if (!zip) return res.json({ valid: false, message: 'ZIP code required' });
  const r = await resolveDeliveryFee(db, zip);
  if (r.fee === 0) return res.json({ valid: true, fee: 0, zone: r.zone, message: 'Free delivery!' });
  if (r.miles) return res.json({ valid: true, fee: r.fee, zone: r.zone, message: `${r.city}, ${r.state} is ${r.miles} miles away. Delivery fee: $${r.fee}.` });
  return res.json({ valid: true, fee: r.fee, zone: r.zone, message: 'Delivery fee: $' + r.fee.toFixed(0) });
});

// Step 3 — customer details & delivery
router.get('/details', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const zones = db.prepare('SELECT * FROM delivery_zones WHERE active = 1 ORDER BY delivery_fee').all();

  // Link preview. Sarah texts THIS url to close a booking, so the picture and title
  // that unfurl in the customer's messages app are the last thing they see before
  // deciding. The layout fell back to a hard-coded Buccaneer Bay photo and the title
  // "Your Details", so every unit's link previewed as Buccaneer Bay — a customer who
  // picked the Blue Crush got a text showing a different slide.
  let ogImage, previewTitle, previewDesc;
  try {
    const ids = String(req.query.items || '').split(',').map(s => s.trim()).filter(Boolean);
    if (ids.length) {
      // Prefer a jpg/png over a webp for the preview — several SMS clients still fail
      // to unfurl webp and show a blank card instead of the unit. Exclude the
      // "before we set up" rules card first: it is a PNG on units whose photos are all
      // webp, so a naive non-webp preference picks the rules graphic and Sarah's
      // checkout link previews as a list of rules instead of the slide.
      const rows = db.prepare(`
        SELECT e.id, e.name, e.short_description,
          COALESCE(
            (SELECT image_path FROM equipment_images
              WHERE equipment_id = e.id
                AND image_path NOT LIKE '%rules-card%'
                AND lower(image_path) NOT LIKE '%.webp'
              ORDER BY is_primary DESC, sort_order LIMIT 1),
            (SELECT image_path FROM equipment_images
              WHERE equipment_id = e.id AND image_path NOT LIKE '%rules-card%'
              ORDER BY is_primary DESC, sort_order LIMIT 1),
            (SELECT image_path FROM equipment_images
              WHERE equipment_id = e.id AND is_primary = 1 LIMIT 1)
          ) AS image
        FROM equipment e WHERE e.id IN (${ids.map(() => '?').join(',')})
      `).all(...ids);
      // Preserve the order the customer picked them in, so the first unit they chose
      // is the one that shows.
      const ordered = ids.map(id => rows.find(r => r.id === id)).filter(Boolean);
      const first = ordered[0];
      if (first) {
        ogImage = first.image || undefined;
        // "Book the The Gauntlet" — several unit names already start with "The".
        const article = /^the\s/i.test(first.name) ? '' : 'the ';
        previewTitle = ordered.length > 1
          ? `Book ${first.name} + ${ordered.length - 1} more — Bounce Man`
          : `Book ${article}${first.name} — Bounce Man`;
        previewDesc = first.short_description ||
          `Reserve the ${first.name} with Bounce Man — delivery, setup and pickup included across Kay County.`;
      }
    }
  } catch (e) {
    // A broken preview must never stop someone reaching the checkout form.
    console.error('[BOOKING] details preview lookup failed:', e.message);
  }

  // Wet/dry is normally chosen on step 2, but Sarah texts customers straight to this
  // page — skipping that step entirely. Before this, wet_items was a hidden field fed
  // only by the URL, so whatever Sarah guessed was locked in and the customer had no
  // way to change it. A wrong guess dead-ended at a 409 on submit whose only button
  // was "Go Home". Hand the view enough to ask the question here instead.
  let cartUnits = [];
  let cartSubtotal = 0;
  try {
    const ids = String(req.query.items || '').split(',').map(s => s.trim()).filter(Boolean);
    if (ids.length) {
      const rows = db.prepare(
        `SELECT id, name, category, price_wet, power_required FROM equipment WHERE id IN (${ids.map(() => '?').join(',')})`
      ).all(...ids);
      // Same wet-capability test step 2 uses, so both steps agree on which units ask.
      const WET_CATS = ['water_slides', 'water-slides', 'combo_units', 'combo-units'];
      const checkDate = req.query.event_date || '';
      const checkStart = req.query.event_start_time || '11:00';
      // Prices for the step-3 order summary. Computed with the SAME calls /review makes
      // (priceForBooking + addonPricedIds ride-along rates, same duration/days clamp) so the
      // figure shown here can never disagree with what the server later charges; the browser
      // must not re-derive pricing. Wet is passed through for parity though wet == dry today.
      const cartDuration = req.query.rental_duration || 'daily';
      const cartDays = cartDuration === '4hr' ? 1 : Math.min(30, Math.max(1, parseInt(req.query.rental_days) || 1));
      const cartWet = new Set(String(req.query.wet_items || '').split(',').filter(Boolean));
      const cartEqs = ids.map(id => db.prepare('SELECT * FROM equipment WHERE id = ?').get(id)).filter(Boolean);
      let cartAddonIds = new Set();
      try { cartAddonIds = addonPricedIds(db, cartEqs, { duration: cartDuration, days: cartDays, date: checkDate }); }
      catch (e) { console.error('[BOOKING] details addon pricing failed:', e.message); }
      const cartPrice = (id) => {
        const eq = cartEqs.find(q => q.id === id);
        if (!eq) return null;
        const isWet = cartWet.has(id);
        try {
          return priceForBooking(db, eq, { duration: cartDuration, days: cartDays, wet: isWet, date: checkDate, asAddon: cartAddonIds.has(id) });
        } catch (e) {
          // Identical fallback to /review.
          const base = getPrice(eq, cartDuration);
          return isWet ? base + getWetUpcharge(eq) : base;
        }
      };
      cartUnits = ids
        .map(id => rows.find(r => r.id === id))
        .filter(Boolean)
        .map(u => {
          const wetCapable = WET_CATS.includes(u.category) ||
            (u.price_wet !== null && u.price_wet !== undefined && u.price_wet !== '');
          // Surface the wet->dry dry-out rule as a disabled option with a reason,
          // rather than letting them pick dry and hit a wall at submit.
          let dryBlocked = false;
          if (wetCapable && checkDate) {
            try {
              dryBlocked = isBlockedByWetDryRule(db, u.id, checkDate, checkStart, false);
            } catch (e) {
              dryBlocked = false;
            }
          }
          // Real power data replaces the old hardcoded generator-id test (that id matched no row, so
          // every cart, even Toddler Soft Play, was asked about power). "None..."/"Battery..." need no
          // outlet; NULL/blank is treated as needing power (fail toward asking, never toward silently skipping).
          const needsPower = !/^\s*(none|battery)/i.test(u.power_required || '');
          return { id: u.id, name: u.name, wetCapable, dryBlocked, needsPower, price: cartPrice(u.id) };
        });
      cartSubtotal = cartUnits.reduce((sum, u) => sum + (Number(u.price) || 0), 0);
    }
  } catch (e) {
    // Never block checkout over this — fall back to the old hidden-field behaviour.
    console.error('[BOOKING] details cart lookup failed:', e.message);
  }

  // The generator offered when a cart needs power and the customer has no outlet.  Looked up by its
  // real id (verified against the live table); null (page degrades gracefully) if it is missing or
  // not currently available, and a lookup failure must never break the page.
  let powerAddon = null;
  try {
    powerAddon = db.prepare("SELECT id, name, price_daily AS price FROM equipment WHERE id = ? AND status = 'available'").get('E68C23DC-BD86-4E73-9563-9CA803574FCF') || null;
  } catch (e) { console.error('[BOOKING] details power addon lookup failed:', e.message); }

  res.render('public/booking/step3-details', {
    title: previewTitle || 'Your Details - Bounce Man',
    metaDescription: previewDesc,
    ogImage,
    settings, zones, cartUnits, cartSubtotal, powerAddon,
    page: 'booking'
  });
});

// Step 4 — review & pay
router.post('/review', bookingLimiter, async (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const {
    equipment_ids, event_date, event_start_time, event_end_time,
    first_name, last_name, email, phone,
    delivery_address, delivery_city, delivery_zip,
    event_type, venue_type, surface_type, power_available,
    delivery_notes, discount_code, rental_duration, wet_items,
    tax_exempt_claimed, tax_exempt_cert, rental_days, event_end_date, ready_by
  } = req.body;

  // Reject a past event date — client-side flatpickr minDate is bypassable via direct POST.
  const todayCT = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  if (!event_date || event_date < todayCT) {
    return res.status(400).render('error', { title: 'Invalid Event Date', message: 'Please choose an event date of today or later.', status: 400 });
  }

  const items = Array.isArray(equipment_ids) ? equipment_ids : (equipment_ids || '').split(',').filter(Boolean);
  const wetItemIds = new Set((wet_items || '').split(',').filter(Boolean));
  const duration = rental_duration || 'daily';
  const days = duration === '4hr' ? 1 : Math.min(30, Math.max(1, parseInt(rental_days) || 1));

  // Labor Day / Memorial Day are full-day single-day rentals only (no half-day, multi-day, or overnight).
  if (isFullDayOnlyDate(event_date) && (duration !== 'daily' || days > 1)) {
    return res.status(400).render('error', { title: 'Full-Day Rental Only', message: 'Labor Day and Memorial Day are full-day rentals only — please choose the Full Day option for that date.', status: 400 });
  }

  // Sunday rentals are collected Monday morning, so the unit is unattended overnight —
  // never in a park. The step-3 form blocks this, but a direct POST bypasses that.
  if (isSundayRental(event_date) && isUnsecuredVenue(venue_type)) {
    return res.status(400).render('error', { title: 'Sunday Park Setups Not Available', message: SUNDAY_PARK_MESSAGE, status: 400 });
  }

    // Same rule set Sarah enforces (lib/helpers.validateBookingDate) — chiefly: no
    // Sunday half days, and globally blocked dates. The web flow never called this, so
    // the website and Sarah disagreed; a Sunday half-day the website accepted is
    // already on the books (BM-MPSXAFQC-2HZ, 2026-05-31 09:00-13:00).
    //
    // requires_approval (a rush booking under 24h) is deliberately NOT blocked here.
    // That flag is Sarah's take-their-info-and-call-back workflow. The website already
    // accepts same-day bookings with a card in hand, and refusing them would remove
    // revenue that works today.
    const dateGuard = validateBookingDate(db, event_date, { duration: duration, startTime: event_start_time || '09:00' });
    if (dateGuard && dateGuard.error && !dateGuard.requires_approval) {
      return res.status(400).render('error', { title: 'Check That Date', message: dateGuard.error, status: 400 });
    }

  let subtotal = 0;
  const lineItems = [];
  // Ride-along pricing. Everything except the priciest unit in the cart is charged its
  // add-on rate when it has one, so cornhole is $20 next to a water slide and $75 on its
  // own. Resolved once per cart so the anchor cannot shift between line items.
  const reviewAddonIds = addonPricedIds(
    db,
    items.map((id) => db.prepare('SELECT * FROM equipment WHERE id = ?').get(id)).filter(Boolean),
    { duration, days, date: event_date }
  );
  for (const eqId of items) {
    const eq = db.prepare('SELECT * FROM equipment WHERE id = ?').get(eqId);
    if (!eq) continue;
    const isWet = wetItemIds.has(eqId);
    let unitPrice;
    try {
      unitPrice = priceForBooking(db, eq, { duration, days, wet: isWet, date: event_date, asAddon: reviewAddonIds.has(eqId) });
    } catch(e) {
      const basePrice = getPrice(eq, duration);
      unitPrice = isWet ? basePrice + getWetUpcharge(eq) : basePrice;
    }
    lineItems.push({
      equipment_id: eqId,
      item_name: isWet ? eq.name + ' (Wet)' : eq.name,
      unit_price: unitPrice,
      total_price: unitPrice,
      duration_type: duration,
      wet_option: isWet ? 1 : 0,
      image: db.prepare('SELECT image_path FROM equipment_images WHERE equipment_id = ? AND is_primary = 1 LIMIT 1').get(eqId)?.image_path
    });
    subtotal += unitPrice;
  }

  const { fee: delivery_fee } = await resolveDeliveryFee(db, delivery_zip);

  const discountRow = lookupDiscount(db, discount_code);
  const isComp = isCompCode(discountRow);
  let discount_amount = discountAmountFor(discountRow, subtotal);
  // A comp owes no sales tax — zero the taxable base before calcPricing runs.
  if (isComp) discount_amount = subtotal;

  // Accept-then-verify: honor the exemption immediately when the customer provides a
  // permit #, so the displayed total and the actual charge match (no more "$0.00 shown
  // but tax still charged"). The claim + permit # are recorded below and surfaced on the
  // new-booking Slack card so an admin can verify the permit before delivery.
  const taxExemptClaimed = tax_exempt_claimed === '1';
  const taxExemptHonored = taxExemptClaimed && !!(tax_exempt_cert && String(tax_exempt_cert).trim());
  // Promo: 3+ items → one extra day free.
  const free_extra_day = freeExtraDayDiscount(db, items, { days, wetSet: wetItemIds, date: event_date });
  // Hard-surface (concrete/asphalt) or indoor setups need sandbags → 10% surcharge.
  const surface_fee = surfaceSurcharge(subtotal, surface_type, venue_type);
  // Tax jurisdiction from the ZIP (not the free-typed city); discount reduces the taxable base.
  // 3rd arg = delivery point: lets resolveTaxCity test the real city/county boundary and return a
  // verified jurisdiction OBJECT (calcPricing accepts it in place of a city string).  It has a 4 s
  // deadline and on ANY failure (no key, timeout, imprecise geocode) returns null, which calcPricing
  // prices at the state+county floor -- never the typed city's rate.  A quote is never slowed past
  // 4 s or broken.  State is fixed to OK: the form has no state field, the service area is OK only.
  const tax_city = await resolveTaxCity(delivery_zip, delivery_city, { address: delivery_address, state: 'OK' });
  const pricing = calcPricing(settings, subtotal, delivery_fee, tax_city, taxExemptHonored, surface_fee, discount_amount + free_extra_day);
  const { taxRate: tax_rate, taxAmount: tax_amount, damageWaiverFee: damage_waiver_fee, total: rawTotal } = pricing;
  let total = Math.max(0, rawTotal - discount_amount - free_extra_day);
  // Comp: delivery and the surface surcharge survive a subtotal discount, so zero the
  // whole thing and record the full comped value as the discount for the books.
  if (isComp) { discount_amount = rawTotal; total = 0; }
  const deposit_amount = Math.min(parseFloat(settings.deposit_flat || '50'), total);  // flat $50 deposit

  // Keep what they typed, whether or not they go through with it. This is the last point
  // in the flow where we know the customer AND the price they are about to see, and it is
  // the moment people are most likely to walk. Best-effort only: a failure here must never
  // stop someone booking, so everything is inside a try/catch that swallows.
  try {
    const leadId = require('crypto').randomUUID();
    const itemNames = items.map((id) => {
      const e = db.prepare('SELECT name FROM equipment WHERE id = ?').get(id);
      return e ? e.name : id;
    }).join(', ');
    db.prepare(`INSERT INTO booking_leads
      (id, first_name, last_name, email, phone, delivery_address, delivery_city, delivery_zip,
       event_date, rental_duration, event_start_time, event_end_time, venue_type, surface_type,
       item_names, equipment_ids, subtotal, delivery_fee, tax_amount, total, deposit_amount,
       discount_code, user_agent)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(email, event_date) DO UPDATE SET
        first_name=excluded.first_name, last_name=excluded.last_name, phone=excluded.phone,
        delivery_address=excluded.delivery_address, delivery_city=excluded.delivery_city,
        delivery_zip=excluded.delivery_zip, rental_duration=excluded.rental_duration,
        event_start_time=excluded.event_start_time, event_end_time=excluded.event_end_time,
        venue_type=excluded.venue_type, surface_type=excluded.surface_type,
        item_names=excluded.item_names, equipment_ids=excluded.equipment_ids,
        subtotal=excluded.subtotal, delivery_fee=excluded.delivery_fee,
        tax_amount=excluded.tax_amount, total=excluded.total,
        deposit_amount=excluded.deposit_amount, discount_code=excluded.discount_code,
        last_seen_at=datetime('now')`)
      .run(leadId, first_name || null, last_name || null, (email || '').trim().toLowerCase() || null,
        phone || null, delivery_address || null, delivery_city || null, delivery_zip || null,
        event_date, duration, event_start_time || null, event_end_time || null,
        venue_type || null, surface_type || null, itemNames, items.join(','),
        subtotal, delivery_fee, tax_amount, total, deposit_amount,
        discount_code || null, String(req.get('user-agent') || '').slice(0, 200));
    console.log('[LEAD] review reached — ' + (first_name || '?') + ' ' + (last_name || '') +
      ' <' + (email || 'no email') + '> ' + event_date + ' ' + itemNames + ' $' + total.toFixed(2));
  } catch (e) { console.error('[LEAD] capture failed (booking unaffected):', e.message); }

  res.render('public/booking/step4-review', {
    title: 'Review Your Booking - Bounce Man',
    settings,
    lineItems,
    customer: { first_name, last_name, email, phone },
    delivery: { delivery_address, delivery_city, delivery_zip, delivery_notes, venue_type, surface_type, power_available },
    event: { event_date, event_start_time, event_end_time, event_type },
    pricing: { subtotal, delivery_fee, tax_rate, tax_amount, discount_amount, discount_code, free_extra_day, surface_fee, damage_waiver_fee, total, deposit_amount },
    wet_items: wet_items || '',
    rental_duration: duration,
    rental_days: days,
    event_end_date: isoOffset(event_date, days - 1),
    ready_by: ready_by || event_start_time,
    tax_exempt_claimed: taxExemptClaimed,
    tax_exempt_cert: tax_exempt_cert || '',
    page: 'booking'
  });
});

// Submit booking
router.post('/submit', bookingLimiter, async (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const data = req.body;

  // MED-5: Sanitize and validate customer fields
  const sanitize = (s, maxLen = 200) => (s || '').toString().trim().substring(0, maxLen);
  data.first_name = sanitize(data.first_name, 100);
  data.last_name = sanitize(data.last_name, 100);
  data.email = sanitize(data.email, 254);
  // Normalize before storing — the client formatter is one POST away from being
  // bypassed, and a mangled number is invisible until a delivery text bounces.
  data.phone = formatPhoneUS(sanitize(data.phone, 20));
  data.delivery_address = sanitize(data.delivery_address, 300);
  data.delivery_city = sanitize(data.delivery_city, 100);
  data.delivery_zip = sanitize(data.delivery_zip, 10);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    return res.status(400).send('Invalid email address');
  }
  // Reject a past event date on direct POST (mirrors the /review guard).
  const submitTodayCT = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  if (!data.event_date || data.event_date < submitTodayCT) {
    return res.status(400).render('error', { title: 'Invalid Event Date', message: 'Please choose an event date of today or later.', status: 400 });
  }
  // Require the core customer/delivery fields server-side (client `required` is bypassable).
  for (const [field, label] of [['first_name','first name'],['last_name','last name'],['phone','phone'],['delivery_address','delivery address'],['delivery_city','delivery city'],['delivery_zip','delivery ZIP']]) {
    if (!data[field] || !String(data[field]).trim()) {
      return res.status(400).render('error', { title: 'Missing Information', message: `Please provide your ${label} to complete the booking.`, status: 400 });
    }
  }
  if (!(Array.isArray(data.equipment_ids) ? data.equipment_ids.length : (data.equipment_ids || '').split(',').filter(Boolean).length)) {
    return res.status(400).render('error', { title: 'No Equipment Selected', message: 'Please select at least one item to rent.', status: 400 });
  }

  try {
    // CRIT-1: Recalculate all pricing server-side
    const submitItems = Array.isArray(data.equipment_ids) ? data.equipment_ids : (data.equipment_ids || '').split(',').filter(Boolean);
    const submitWetIdsSet = new Set((data.wet_items || '').split(',').filter(Boolean));
    const submitDuration = data.rental_duration || 'daily';
    const submitDays = submitDuration === '4hr' ? 1 : Math.min(30, Math.max(1, parseInt(data.rental_days) || 1));
    const submitEndDate = isoOffset(data.event_date, submitDays - 1);

    // Labor Day / Memorial Day are full-day single-day rentals only (mirrors the /review guard).
    if (isFullDayOnlyDate(data.event_date) && (submitDuration !== 'daily' || submitDays > 1)) {
      return res.status(400).render('error', { title: 'Full-Day Rental Only', message: 'Labor Day and Memorial Day are full-day rentals only — please choose the Full Day option for that date.', status: 400 });
    }

    // No park setups on Sundays — the unit stays out overnight for Monday pickup
    // (mirrors the /review guard; this is the last stop before money changes hands).
    if (isSundayRental(data.event_date) && isUnsecuredVenue(data.venue_type)) {
      return res.status(400).render('error', { title: 'Sunday Park Setups Not Available', message: SUNDAY_PARK_MESSAGE, status: 400 });
    }

    // Same rule set Sarah enforces (lib/helpers.validateBookingDate) — chiefly: no
    // Sunday half days, and globally blocked dates. The web flow never called this, so
    // the website and Sarah disagreed; a Sunday half-day the website accepted is
    // already on the books (BM-MPSXAFQC-2HZ, 2026-05-31 09:00-13:00).
    //
    // requires_approval (a rush booking under 24h) is deliberately NOT blocked here.
    // That flag is Sarah's take-their-info-and-call-back workflow. The website already
    // accepts same-day bookings with a card in hand, and refusing them would remove
    // revenue that works today.
    const dateGuard = validateBookingDate(db, data.event_date, { duration: submitDuration, startTime: data.event_start_time || '09:00' });
    if (dateGuard && dateGuard.error && !dateGuard.requires_approval) {
      return res.status(400).render('error', { title: 'Check That Date', message: dateGuard.error, status: 400 });
    }

    let recalcSubtotal = 0;
  // Ride-along pricing. Everything except the priciest unit in the cart is charged its
  // add-on rate when it has one, so cornhole is $20 next to a water slide and $75 on its
  // own. Resolved once per cart so the anchor cannot shift between line items.
    const submitAddonIds = addonPricedIds(
      db,
      submitItems.map((id) => db.prepare('SELECT * FROM equipment WHERE id = ?').get(id)).filter(Boolean),
      { duration: submitDuration, days: submitDays, date: data.event_date }
    );
    for (const eqId of submitItems) {
      const eq = db.prepare('SELECT * FROM equipment WHERE id = ?').get(eqId);
      if (!eq) continue;
      const isWet = submitWetIdsSet.has(eqId);
      let unitPrice;
      try {
        unitPrice = priceForBooking(db, eq, { duration: submitDuration, days: submitDays, wet: isWet, date: data.event_date, asAddon: submitAddonIds.has(eqId) });
      } catch(e) {
        const basePrice = submitAddonIds.has(eqId) ? addonRate(eq) : getPrice(eq, submitDuration);
        unitPrice = isWet ? basePrice + getWetUpcharge(eq) : basePrice;
      }
      recalcSubtotal += unitPrice;
    }
    const { fee: recalcDeliveryFee } = await resolveDeliveryFee(db, data.delivery_zip);
    const submitDiscountRow = lookupDiscount(db, data.discount_code);
    const submitIsComp = isCompCode(submitDiscountRow);
    let recalcDiscountAmount = discountAmountFor(submitDiscountRow, recalcSubtotal);
    // A comp owes no sales tax — zero the taxable base before calcPricing runs.
    if (submitIsComp) recalcDiscountAmount = recalcSubtotal;
    // Accept-then-verify: honor the exemption on entry when a permit # was provided, so
    // the charged total matches the review page. Recorded on the booking + customer below;
    // the permit # is surfaced on the Slack card for an admin to verify before delivery.
    const taxExempt = data.tax_exempt_claimed === '1' && !!(data.tax_exempt_cert && String(data.tax_exempt_cert).trim());
    // Promo: 3+ items → one extra day free (same helper the review preview uses).
    const recalcFreeExtraDay = freeExtraDayDiscount(db, submitItems, { days: submitDays, wetSet: submitWetIdsSet, date: data.event_date });
    // Hard-surface/indoor 10% surcharge (same helper the review preview uses).
    const recalcSurfaceFee = surfaceSurcharge(recalcSubtotal, data.surface_type, data.venue_type);
    // Tax jurisdiction from the ZIP (not the free-typed city); discount reduces the taxable base.
    // Same boundary-verified lookup as /review so the charged tax matches the quote (cached after review).
    const recalcTaxCity = await resolveTaxCity(data.delivery_zip, data.delivery_city, { address: data.delivery_address, state: 'OK' });
    const recalcPricing = calcPricing(settings, recalcSubtotal, recalcDeliveryFee, recalcTaxCity, taxExempt, recalcSurfaceFee, recalcDiscountAmount + recalcFreeExtraDay);
    // R44: PERSIST THE JURISDICTION, not just the two numbers it produced.
    // /review and this handler both resolve the real municipal boundary, but until now the
    // answer was used to price the booking and then thrown away -- only tax_rate and
    // tax_amount were stored. So every OkTAP return had to RE-DERIVE the city/county split
    // from the free-typed delivery_city, which is the "legacy guess" that produced five
    // amended returns and $276.43 of reclaimed overpayment in December 2026.
    //
    // Measured 2026-12-15: tax_basis had been written exactly ONCE across 80 bookings,
    // because routes/admin.js is the only one of the four INSERT paths that ever called
    // taxDecision(). This is the customer path -- it is where the rows come from.
    //
    // taxDecision() compares the resolved split against the rate ACTUALLY CHARGED and
    // returns all-null (with a warning) if they disagree, so this can never record a
    // jurisdiction that contradicts the money. It changes no price: recalcPricing above is
    // untouched and still decides what the customer pays.
    //
    // Computed HERE, outside the write transaction below, for the same reason submitAttrib
    // is: db.transaction() is synchronous and nothing inside it may await.
    const submitTaxDec = taxDecision(recalcTaxCity, recalcPricing, taxExempt);
    if (!submitTaxDec.tax_basis) {
      console.warn('[TAX] No jurisdiction stored for "' + (data.delivery_city || '(none)') +
        '" zip=' + (data.delivery_zip || '-') + ' - the OkTAP report will fall back to the typed city for this booking.');
    } else if (submitTaxDec.tax_basis !== 'boundary') {
      console.warn('[TAX] Jurisdiction for "' + (data.delivery_city || '(none)') + '" recorded as ' +
        submitTaxDec.tax_basis + ', not boundary-verified. Review this booking.');
    }
    let recalcTotal = Math.max(0, recalcPricing.total - recalcDiscountAmount - recalcFreeExtraDay);
    // Comp: delivery and the surface surcharge survive a subtotal discount, so zero the
    // whole thing and record the full comped value as the discount for the books.
    if (submitIsComp) { recalcDiscountAmount = recalcPricing.total; recalcTotal = 0; }
    data.subtotal = recalcSubtotal;
    data.delivery_fee = recalcDeliveryFee;
    data.surface_fee = recalcSurfaceFee;
    data.tax_rate = recalcPricing.taxRate;
    data.tax_amount = recalcPricing.taxAmount;
    data.damage_waiver_fee = recalcPricing.damageWaiverFee;
    data.total = recalcTotal;
    data.deposit_amount = Math.min(parseFloat(settings.deposit_flat || '50'), recalcTotal);  // flat $50 deposit
    // Store code discount + promo combined so downstream totals reconcile.
    data.discount_amount = recalcDiscountAmount + recalcFreeExtraDay;

    // H-3: Overnight time-normalization (defensive against crafted POSTs)
    if (data.rental_duration === 'overnight') {
      data.event_start_time = '09:00';
      data.event_end_time = '23:59';
    }

    // Availability guard: prevent double-booking
    const submitDate = data.event_date;
    const checkWin = availabilityWindow(submitDate, submitDuration, data.event_start_time, data.event_end_time);
    const extraHoldDate = overnightExtraHoldDate(submitDate, submitDuration);
    const spilloverIds = getSaturdayOvernightSpillover(db, submitDate);

    const allCheckDates = [{ date: submitDate, win: checkWin }];
    if (submitDays > 1) {
      for (let d = 1; d < submitDays; d++) {
        const cd = isoOffset(submitDate, d);
        allCheckDates.push({ date: cd, win: { start: '00:00', end: '23:59:59' } });
      }
    }

    for (const eqId of submitItems) {
      for (const { date: checkDate, win: cWin } of allCheckDates) {
        const bookedCounts = getBookedEquipmentIds(db, checkDate, cWin.start, cWin.end, submitDuration);
        const bookedQty = bookedCounts.get(eqId) || 0;
        const eqInfo = db.prepare('SELECT name, quantity FROM equipment WHERE id = ?').get(eqId);
        if (bookedQty >= (eqInfo?.quantity || 1)) {
          return res.status(409).render('error', {
            title: 'Equipment No Longer Available',
            message: `Sorry, ${eqInfo?.name || 'the selected equipment'} is not available for one or more days in your rental. Please go back and try different dates.`,
            status: 409
          });
        }
      }

      // H-1: Wet->dry rule check (mirrors sarah.js ~line 404)
      const submitWetThisItem = submitWetIdsSet.has(eqId);
      if (!submitWetThisItem && isBlockedByWetDryRule(db, eqId, submitDate, checkWin.start, false)) {
        const eqWdInfo = db.prepare('SELECT name FROM equipment WHERE id = ?').get(eqId);
        return res.status(409).render('error', {
          title: 'Equipment Unavailable',
          message: `Sorry, ${eqWdInfo?.name || 'the selected equipment'} can't be booked dry within 48 hours of a wet rental. Please choose a different date.`,
          status: 409
        });
      }

      // Overnight/Sunday spillover check on day 1
      let conflict = null;
      if (extraHoldDate) {
        conflict = db.prepare(`
          SELECT b.booking_number FROM bookings b
          JOIN booking_items bi ON bi.booking_id = b.id
          WHERE b.event_date = ? AND bi.equipment_id = ? AND b.status NOT IN ('cancelled', 'declined')
          LIMIT 1
        `).get(extraHoldDate, eqId)
          || db.prepare("SELECT id FROM blocked_dates WHERE date = ? AND (equipment_id = ? OR equipment_id IS NULL) LIMIT 1").get(extraHoldDate, eqId);
      }
      if (!conflict && spilloverIds.has(eqId)) conflict = { booking_number: 'overnight-hold' };
      if (conflict) {
        const eq = db.prepare('SELECT name FROM equipment WHERE id = ?').get(eqId);
        return res.status(409).render('error', {
          title: 'Equipment No Longer Available',
          message: `Sorry, ${eq?.name || 'the selected equipment'} was just booked for that time slot. Please go back and choose a different time.`,
          status: 409
        });
      }
    }

    // Wrap all inserts in a transaction
    let bookingId, bookingNumber, customerId, contractId = null;

    // Read the attribution cookie once, outside the write transaction.
    const submitAttrib = readAttribution(req);

    const insertTxn = db.transaction(() => {
      let customer = db.prepare('SELECT * FROM customers WHERE email = ?').get(data.email);
      customerId = customer?.id || uuid();

      if (!customer) {
        // This is the form that produced "Larry hutson Larry hutson".
        const nm = normalizeCustomerName(data.first_name, data.last_name);
        db.prepare(`INSERT INTO customers (id, first_name, last_name, email, phone, address, city, state, zip, source)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'OK', ?, 'website')`).run(
          customerId, nm.first_name, nm.last_name, data.email, data.phone,
          data.delivery_address, data.delivery_city, data.delivery_zip
        );
      }

      bookingId = uuid();
      bookingNumber = generateBookingNumber();

      db.prepare(`INSERT INTO bookings (
        id, booking_number, customer_id, status, event_date, event_end_date, event_start_time, event_end_time,
        event_type, venue_type, delivery_address, delivery_city, delivery_state, delivery_zip,
        delivery_notes, surface_type, power_available, sms_consent,
        subtotal, delivery_fee, surface_fee, tax_amount, tax_rate, discount_amount, discount_code,
        damage_waiver_fee, total, deposit_amount, balance_due, payment_status, tax_exempt_claimed,
        source, attrib_gclid, attrib_fbclid, attrib_utm_source, attrib_utm_medium,
        attrib_utm_campaign, attrib_utm_term, attrib_utm_content,
        attrib_landing_page, attrib_referrer, attrib_first_seen_at,
        tax_basis, tax_county, tax_place, tax_state_rate, tax_county_rate, tax_city_rate, tax_resolved_at
      ) VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, 'OK', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?)`).run(
        bookingId, bookingNumber, customerId,
        data.event_date, submitEndDate, data.event_start_time, data.event_end_time,
        data.event_type, data.venue_type,
        data.delivery_address, data.delivery_city, data.delivery_zip,
        data.delivery_notes, data.surface_type, data.power_available ? 1 : 0,
        data.sms_consent ? 1 : 0,
        parseFloat(data.subtotal), parseFloat(data.delivery_fee), parseFloat(data.surface_fee || 0),
        parseFloat(data.tax_amount), parseFloat(data.tax_rate),
        parseFloat(data.discount_amount || 0), data.discount_code || null,
        parseFloat(data.damage_waiver_fee || 0),
        parseFloat(data.total), parseFloat(data.deposit_amount),
        Math.round((parseFloat(data.total) - parseFloat(data.deposit_amount)) * 100) / 100, 'unpaid',
        (data.tax_exempt_claimed === '1') ? 1 : 0, // record the exemption REQUEST (honored only if cert-backed above)
        // Ad attribution, banked on the visitor's first touch. This is THE customer
        // path — if only one booking route ever records where a booking came from,
        // it has to be this one.
        ...attribValues(submitAttrib),
        submitTaxDec.tax_basis, submitTaxDec.tax_county, submitTaxDec.tax_place,
        submitTaxDec.tax_state_rate, submitTaxDec.tax_county_rate, submitTaxDec.tax_city_rate,
        submitTaxDec.tax_resolved_at
      );

      // Burn the code's use now that a booking exists. Atomic, so two simultaneous
      // submissions can't both redeem a single-use code. Nothing outside Sarah's path
      // ever incremented this before, which is why max_uses did nothing on the website.
      if (submitDiscountRow) {
        const got = redeemDiscount(db, submitDiscountRow.id);
        console.log('[DISCOUNT] ' + submitDiscountRow.code + ' redeemed on ' + bookingNumber +
          (got ? '' : ' — WARNING: limit was already reached, booking kept'));
      }

      // Record the claimed exemption permit # for admin to verify. Deliberately does
      // NOT set customers.tax_exempt = 1 — that flag means "an admin has seen the
      // certificate", and a self-typed number is not that.
      // Stored on the BOOKING as well as the customer: the exemption is a property of
      // this sale, and the customer's next booking may well be taxable.
      if (data.tax_exempt_claimed === '1' && data.tax_exempt_cert) {
        const cert = String(data.tax_exempt_cert).trim().slice(0, 100);
        try {
          db.prepare('UPDATE customers SET tax_exempt_cert = ? WHERE id = ?').run(cert, customerId);
        } catch (e) { console.error('[BOOKING] store tax_exempt_cert failed:', e.message); }
        try {
          db.prepare('UPDATE bookings SET tax_exempt_cert = ? WHERE id = ?').run(cert, bookingId);
        } catch (e) { console.error('[BOOKING] store booking tax_exempt_cert failed:', e.message); }
      }

      // Add line items using priceForBooking. Recomputed rather than carried over from the
      // recalc loop above, but from identical inputs, so the stored lines always sum to the
      // subtotal the customer was charged.
  // Ride-along pricing. Everything except the priciest unit in the cart is charged its
  // add-on rate when it has one, so cornhole is $20 next to a water slide and $75 on its
  // own. Resolved once per cart so the anchor cannot shift between line items.
      const lineAddonIds = addonPricedIds(
        db,
        submitItems.map((id) => db.prepare('SELECT * FROM equipment WHERE id = ?').get(id)).filter(Boolean),
        { duration: submitDuration, days: submitDays, date: data.event_date }
      );
      for (const eqId of submitItems) {
        const eq = db.prepare('SELECT * FROM equipment WHERE id = ?').get(eqId);
        if (!eq) continue;
        const isWet = submitWetIdsSet.has(eqId);
        let unitPrice;
        try {
          unitPrice = priceForBooking(db, eq, { duration: submitDuration, days: submitDays, wet: isWet, date: data.event_date, asAddon: lineAddonIds.has(eqId) });
        } catch(e) {
          const basePrice = lineAddonIds.has(eqId) ? addonRate(eq) : getPrice(eq, submitDuration);
          unitPrice = isWet ? basePrice + getWetUpcharge(eq) : basePrice;
        }
        const itemName = isWet ? eq.name + ' (Wet)' : eq.name;
        db.prepare(`INSERT INTO booking_items (id, booking_id, equipment_id, item_name, unit_price, total_price, duration_type, wet_option, rental_days)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(uuid(), bookingId, eqId, itemName, unitPrice, unitPrice, submitDuration, isWet ? 1 : 0, submitDays);
      }

      // Update customer stats
      db.prepare('UPDATE customers SET total_bookings = total_bookings + 1 WHERE id = ?').run(customerId);

      // Create contract
      const template = db.prepare('SELECT * FROM contract_templates WHERE is_default = 1 AND active = 1').get();
      if (template) {
        contractId = uuid();
        let content2 = template.content
          .replace(/\{\{booking_number\}\}/g, bookingNumber)
          .replace(/\{\{event_date\}\}/g, data.event_date)
          .replace(/\{\{event_start_time\}\}/g, data.event_start_time)
          .replace(/\{\{event_end_time\}\}/g, data.event_end_time)
          .replace(/\{\{delivery_address\}\}/g, `${data.delivery_address}, ${data.delivery_city}, OK ${data.delivery_zip}`)
          .replace(/\{\{items_list\}\}/g, submitItems.map(id => db.prepare('SELECT name FROM equipment WHERE id = ?').get(id)?.name).filter(Boolean).join(', '))
          .replace(/\{\{total\}\}/g, parseFloat(data.total).toFixed(2))
          .replace(/\{\{deposit_amount\}\}/g, parseFloat(data.deposit_amount).toFixed(2))
          .replace(/\{\{customer_name\}\}/g, `${data.first_name} ${data.last_name}`)
          .replace(/\{\{cancellation_hours\}\}/g, settings.cancellation_hours || '48');

        db.prepare(`INSERT INTO contracts (id, booking_id, customer_id, template_id, content)
          VALUES (?, ?, ?, ?, ?)`).run(contractId, bookingId, customerId, template.id, content2);
      }

      // Log activity
      db.prepare(`INSERT INTO activity_log (id, action, entity_type, entity_id, details, ip_address)
        VALUES (?, 'booking_created', 'booking', ?, ?, ?)`).run(
        uuid(), bookingId, JSON.stringify({ booking_number: bookingNumber, customer: `${data.first_name} ${data.last_name}` }), req.ip
      );
    });

    insertTxn();

    // They finished — take them off the abandoned list. Best-effort; the booking is
    // already committed and must not be affected by a bookkeeping update.
    try {
      const leadEmail = (data.email || '').trim().toLowerCase();
      if (leadEmail) {
        db.prepare("UPDATE booking_leads SET converted = 1, booking_number = ?, last_seen_at = datetime('now') WHERE email = ? AND event_date = ?")
          .run(bookingNumber, leadEmail, data.event_date);
      }
    } catch (e) { console.error('[LEAD] convert flag failed (booking unaffected):', e.message); }

    // Underground-hazard safety text. Fire-and-forget right now so a short-notice
    // booking gets it immediately instead of waiting for the hourly sweep; the job
    // is idempotent (hazard_check_sent) and self-gates to daytime Central, so this
    // is a no-op for long-lead bookings and for anyone booking overnight.
    try {
      require('../services/notifications').sendHazardChecks()
        .catch((e) => console.error('[HAZARD] on-booking run failed:', e.message));
    } catch (e) { console.error('[HAZARD] on-booking trigger failed:', e.message); }

    // Sign-before-pay
    if (contractId) {
      console.log('[BOOKING] Created', bookingNumber, '-> sign agreement', contractId);
      return res.redirect(303, `/contract/${contractId}`);
    }

    // Stripe checkout
    const depositAmount = parseFloat(data.deposit_amount);
    const itemNames = submitItems.map(id => db.prepare('SELECT name FROM equipment WHERE id = ?').get(id)?.name).filter(Boolean).join(', ');
    const baseUrl = process.env.BASE_URL || 'https://bouncemanrentals.com';

    // No deposit due (comped / fully-discounted booking) — Stripe rejects sub-$0.50 charges,
    // which would otherwise strand the booking as "confirmed" but unpaid. Mark it settled
    // (balance collected on delivery), send the confirmation, and skip Stripe entirely.
    if (!(depositAmount >= 0.5)) {
      // Promote it the same way the Stripe webhook does for a paying booking. Setting
      // deposit_paid alone left comped bookings stranded as pending/unpaid forever —
      // nothing else ever moves them, because no payment event will arrive.
      db.prepare(`UPDATE bookings SET deposit_paid = 1, payment_method = 'none',
        status = 'confirmed', payment_status = 'paid', balance_due = 0,
        updated_at = datetime('now') WHERE id = ?`).run(bookingId);
      if (data.email) {
        const bookingForEmail = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
        const itemsForEmail = db.prepare('SELECT * FROM booking_items WHERE booking_id = ?').all(bookingId);
        emailService.sendBookingConfirmation(bookingForEmail, { first_name: data.first_name, last_name: data.last_name, email: data.email }, itemsForEmail, contractId)
          .then(() => db.prepare('UPDATE bookings SET confirmation_email_sent = 1 WHERE id = ?').run(bookingId))
          .catch(err => console.error('[EMAIL ERROR]', err.message));
      }
      console.log('[BOOKING] Created', bookingNumber, '-> $0 deposit, marked settled (no Stripe)');
      return res.render('public/booking/confirmation', { title: 'Booking Confirmed! - Bounce Man', settings, bookingNumber, bookingId, payDepositPath: bookingLinkPath('pay-deposit', bookingNumber), page: 'booking' });
    }

    try {
      const session = await stripeService.createCheckoutSession({
        bookingId,
        bookingNumber,
        depositAmount,
        customerEmail: data.email,
        description: `${itemNames} — Deposit for ${bookingNumber}`,
        successUrl: `${baseUrl}/booking/confirmation?booking_number=${bookingNumber}`,
        cancelUrl: `${baseUrl}/booking/lookup?booking_number=${bookingNumber}`
      });

      // Was `SET internal_notes = ?` -- a destructive overwrite. Nothing should be in
      // the field this early, but "should be" is not a guarantee and the same statement
      // on the Sarah path was demonstrably eating notes.
      db.prepare("UPDATE bookings SET payment_method = 'stripe' WHERE id = ?").run(bookingId);
      recordStripeSessionMarker(db, bookingId, session.id, 'booking-create');

      console.log('[BOOKING] Created', bookingNumber, '-> Stripe session', session.id);
      return res.redirect(303, session.url);
    } catch (stripeErr) {
      console.error('[STRIPE ERROR]', stripeErr.message);
      if (data.email) {
        const bookingForEmail = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
        const itemsForEmail = db.prepare('SELECT * FROM booking_items WHERE booking_id = ?').all(bookingId);
        emailService.sendBookingConfirmation(bookingForEmail, { first_name: data.first_name, last_name: data.last_name, email: data.email }, itemsForEmail, contractId)
          .then(() => db.prepare('UPDATE bookings SET confirmation_email_sent = 1 WHERE id = ?').run(bookingId))
          .catch(err => console.error('[EMAIL ERROR]', err.message));
      }
      res.render('public/booking/confirmation', {
        title: 'Booking Confirmed! - Bounce Man',
        settings, bookingNumber, bookingId,
        payDepositPath: bookingLinkPath('pay-deposit', bookingNumber),
        page: 'booking'
      });
    }
  } catch (err) {
    console.error('[BOOKING ERROR]', err);
    res.status(500).render('error', { title: 'Booking Error', message: 'Something went wrong. Please try again or call us.', status: 500 });
  }
});


// Confirmation page (after Stripe success redirect)
router.get('/confirmation', async (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const bookingNumber = req.query.booking_number;

  if (!bookingNumber) {
    return res.redirect('/');
  }

  const booking = db.prepare('SELECT * FROM bookings WHERE booking_number = ?').get(bookingNumber);
  if (!booking) {
    return res.redirect('/');
  }

  // Log who opened the confirmation page (real client IP via Cloudflare + user agent) so an
  // unexpected alert can be traced to a bot/crawler vs a real visitor. Not personally identifying.
  const visitorIp = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.ip;
  console.log('[CONFIRMATION VIEW]', bookingNumber, '| ip:', visitorIp, '| ua:', req.headers['user-agent'] || 'unknown');

  // Google Ads conversion should only fire for a genuinely paid deposit (set true below on payment).
  let depositPaid = booking.deposit_paid === 1 || booking.payment_status === 'deposit_paid';

  // Mark deposit as paid if Stripe session completed
  const sessionId = stripeSessionIdFor(booking);
  if (sessionId && !booking.confirmation_email_sent) {
    try {
      const session = await stripeService.retrieveSession(sessionId);
      // `promoted` gates everything below that announces a NEW paid booking (email, Slack card,
      // Meta/Google conversions). It is true only when THIS request moved the row to confirmed.
      let promoted = false;
      if (session.payment_status === 'paid') {
        // Re-read the row: retrieveSession() above is a network round trip, and the hold sweep
        // or the Stripe webhook may have changed the status while we waited.
        const live = db.prepare('SELECT status, deposit_paid FROM bookings WHERE id = ?').get(booking.id) || booking;
        if (live.status === 'pending' || live.status === 'confirmed') {
          // Set confirmation_email_sent=1 HERE (not only in the email callback below) so this
          // block runs exactly ONCE per booking. Bug fix: bookings made WITHOUT an email never
          // got this flag set, so re-opening their confirmation link re-fired the "New Booking"
          // Slack alert (and conversion events) on every visit. This is the process-once guard.
          //
          // Status guard mirrors routes/webhooks.js (M3): only a `pending` booking is PROMOTED.
          // This UPDATE used to be unconditional, so a booking the hold sweep had auto-cancelled
          // was silently resurrected, with no availability re-check, the moment its customer paid
          // through the still-live Stripe link and landed here (same failure as Dale Evans,
          // BM-MW7DKI7K-17N, which the webhook now alerts on). `confirmed` is allowed through
          // only because the webhook may have confirmed it first and this page still owes the
          // customer their email/Slack card (for it the status write is a no-op).
          // The WHERE re-checks status atomically, so losing a race to the sweep matches 0 rows.
          const upd = db.prepare("UPDATE bookings SET status = 'confirmed', payment_status = 'deposit_paid', deposit_paid = 1, confirmation_email_sent = 1, balance_due = total - ?, updated_at = datetime('now') WHERE id = ? AND status IN ('pending', 'confirmed')")
            .run(booking.deposit_amount, booking.id);
          promoted = upd.changes === 1;
        }
        if (!promoted) {
          // Paid session on a cancelled/declined/completed booking (or we lost the race above).
          // Do NOT touch status -- tell a human, once. Process-once cannot use
          // confirmation_email_sent (it would be a lie on a booking that never got an email, and
          // the webhook/email paths read it), so claim a marker in internal_notes with an atomic
          // conditional UPDATE: only the request that actually appends it (changes === 1) alerts,
          // so two tabs or a refresh cannot double-post. instr() not LIKE: session ids contain '_'.
          const marker = 'late_payment_alerted:' + sessionId;
          const claim = db.prepare("UPDATE bookings SET internal_notes = COALESCE(internal_notes, '') || ? WHERE id = ? AND instr(COALESCE(internal_notes, ''), ?) = 0")
            .run('\n[' + new Date().toISOString() + '] ' + marker, booking.id, marker);
          // deposit_paid already 1 means the webhook recorded this payment first, and it posts
          // its own alert for a non-active booking -- claiming the marker is enough, stay quiet.
          if (claim.changes === 1 && live.deposit_paid !== 1) {
            console.warn('[STRIPE] Paid session on', live.status, 'booking', bookingNumber, '- status left unchanged, alerting staff');
            // Fire-and-forget, same pattern as routes/webhooks.js: Slack trouble must never
            // throw into the customer's confirmation page.
            try {
              const cust = db.prepare('SELECT first_name, last_name FROM customers WHERE id = ?').get(booking.customer_id);
              const who = cust ? (cust.first_name + ' ' + (cust.last_name || '')).trim() : 'unknown customer';
              const paid = ((session.amount_total || 0) / 100) || Number(booking.deposit_amount) || 0;
              const alertText = ':rotating_light::rotating_light: *PAYMENT RECEIVED ON A NON-ACTIVE BOOKING — ACT NOW*\n' +
                '*Booking:* `' + booking.booking_number + '`\n' +
                '*Customer:* ' + who + '\n' +
                '*Amount paid:* $' + paid.toFixed(2) + '\n' +
                '*Event date:* ' + (booking.event_date || 'TBD') + '\n' +
                '*Booking status:* *' + String(live.status).toUpperCase() + '* (left unchanged)\n' +
                'Stripe money was ACCEPTED against a booking that is NOT active (seen on the customer\'s confirmation page). The equipment may have been released to someone else. ' +
                'Check availability, then either reinstate the booking or refund the customer and tell them — they believe they are booked.';
              require('../services/notifications').sendAlert({
                text: ':rotating_light: Payment on ' + String(live.status) + ' booking ' + booking.booking_number + ' — $' + paid.toFixed(2),
                blocks: [{ type: 'section', text: { type: 'mrkdwn', text: alertText } }]
              }).catch(e2 => console.error('[CONFIRMATION] Non-active booking alert failed:', e2.message));
            } catch (e) { console.error('[CONFIRMATION] Non-active booking alert failed:', e.message); }
          }
        }
      }
      if (promoted) {
        depositPaid = true;
        console.log('[STRIPE] Deposit confirmed for', bookingNumber);

        // Send confirmation email + Slack notification now that payment is confirmed
        const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(booking.customer_id);
        const items = db.prepare('SELECT * FROM booking_items WHERE booking_id = ?').all(booking.id);
        if (customer?.email) {
          const contract = db.prepare('SELECT id FROM contracts WHERE booking_id = ?').get(booking.id);
          emailService.sendBookingConfirmation(
            { ...booking, payment_status: 'deposit_paid', deposit_paid: 1 },
            customer, items, contract?.id
          ).then(() => {
            db.prepare('UPDATE bookings SET confirmation_email_sent = 1 WHERE id = ?').run(booking.id);
          }).catch(err => console.error('[EMAIL ERROR]', err.message));
        }
        // Slack notification — payment confirmed
        notifyNewBooking({ ...booking, payment_status: 'deposit_paid' }, customer, items)
          .catch(err => console.error('[NOTIFY ERROR]', err.message));

        // Server-side Facebook Pixel — Purchase event
        const fbBooking = { ...booking, payment_status: 'deposit_paid', deposit_paid: 1 };
        facebookAds.sendPixelEvent('Purchase', {
          // Full booking value (matches the Google Ads conversion) so Facebook and
          // Google report the same sale amount and can be compared apples-to-apples.
          value: booking.total || booking.deposit_amount,
          currency: 'USD',
          content_name: 'Bounce House Rental',
          content_type: 'product',
          order_id: bookingNumber,
          // Shared with the browser pixel event for deduplication.
          event_id: bookingNumber,
          event_source_url: 'https://bouncemanrentals.com/booking/confirmation',
        }, {
          email: customer?.email,
          phone: customer?.phone,
          first_name: customer?.first_name,
          last_name: customer?.last_name,
        }).catch(err => console.error('[FB PIXEL ERROR]', err.message));

        // Google's counterpart. The browser tag on the confirmation page only fires
        // if the customer actually lands there; anyone who pays and closes the tab is
        // invisible to it. We now capture gclid at first touch, so upload server-side
        // from the same event that just fired the Meta pixel. Fire-and-forget with a
        // catch, exactly like the FB call — an ads API hiccup must never break a booking.
        try {
          const gclid = booking.attrib_gclid;
          if (gclid) {
            require('../services/google-ads')
              .uploadClickConversion(gclid, bookingNumber, booking.total || booking.deposit_amount)
              .then(() => console.log('[GOOGLE ADS] offline conversion uploaded for', bookingNumber))
              .catch(err => console.error('[GOOGLE ADS ERROR]', err.message));
          }
        } catch (err) { console.error('[GOOGLE ADS ERROR]', err.message); }
      }
    } catch (err) {
      console.error('[STRIPE CHECK ERROR]', err.message);
    }
  }

  // Google Enhanced Conversions for Web: hash the customer's email/phone server-side
  // (SHA-256 of normalized values) so only the HASHES reach the page — never raw PII.
  // gtag sends these with the conversion so Google can match ad clicks lost to
  // cookie/browser restrictions (~5-10% more conversions recovered).
  let ecEmailHash, ecPhoneHash;
  if (depositPaid) {
    const cust = db.prepare('SELECT email, phone FROM customers WHERE id = ?').get(booking.customer_id);
    const crypto = require('crypto');
    const sha = v => crypto.createHash('sha256').update(v).digest('hex');
    if (cust?.email) ecEmailHash = sha(cust.email.trim().toLowerCase());
    if (cust?.phone) {
      const digits = cust.phone.replace(/\D/g, '');
      const e164 = digits.length === 10 ? '+1' + digits : (digits.length === 11 && digits[0] === '1' ? '+' + digits : '+' + digits);
      ecPhoneHash = sha(e164);
    }
  }

  res.render('public/booking/confirmation', {
    title: 'Booking Confirmed! - Bounce Man',
    settings,
    bookingNumber,
    bookingId: booking.id,
    payDepositPath: bookingLinkPath('pay-deposit', bookingNumber), // token-bearing: this is the "Pay Your Deposit Now" button
    depositPaid,
    conversionValue: booking.total || booking.deposit_amount || 0,
    ecEmailHash,
    ecPhoneHash,
    page: 'booking'
  });
});

// Booking lookup
router.get('/lookup', (req, res) => {
  const settings = getSettings();
  res.render('public/booking/lookup', { title: 'Check Your Booking', settings, page: 'booking', booking: null, error: null });
});

router.post('/lookup', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const { booking_number, email } = req.body;

  const booking = db.prepare(`
    SELECT b.*, c.first_name, c.last_name, c.email, c.phone
    FROM bookings b
    JOIN customers c ON c.id = b.customer_id
    WHERE b.booking_number = ? AND c.email = ?
  `).get(booking_number, email);

  if (!booking) {
    return res.render('public/booking/lookup', {
      title: 'Check Your Booking', settings, page: 'booking',
      booking: null, error: 'Booking not found. Check your booking number and email.'
    });
  }

  const items = db.prepare('SELECT * FROM booking_items WHERE booking_id = ?').all(booking.id);
  const payments = db.prepare('SELECT * FROM payments WHERE booking_id = ? ORDER BY created_at DESC').all(booking.id);
  const contract = db.prepare('SELECT * FROM contracts WHERE booking_id = ?').get(booking.id);

  booking.rental_period = formatRentalPeriod(booking);
  booking.time_display = fmtTime12(booking.event_start_time) + ' - ' + fmtTime12(booking.event_end_time) + (rentalDays(booking) > 1 ? ' (each day)' : '');

  res.render('public/booking/lookup', {
    title: `Booking ${booking.booking_number}`, settings, page: 'booking',
    booking, items, payments, contract, error: null
  });
});

// ============================================
// PAY BALANCE ROUTES
// ============================================

// ---- Access control for /manage, /pay and /pay-deposit (October review Batch 0.4) ----------
// These three routes used to be keyed ONLY on the booking number, which leaked the customer's
// name, delivery address, event time and balance to anyone holding the number (it travels in
// texts, emails, Stripe URLs and screenshots).  Two ways in, both server-checked:
//   1. a signed link token (?t=...) minted by lib/booking-links.js -- what SMS/email/QR links
//      carry, so a customer standing in a driveway taps once and is in, with no typing;
//   2. a verify form: the email OR mobile number on the booking.  This is the fallback for
//      links minted before tokens existed and for customers with NO email (one booked entirely
//      by text) -- email-only (as POST /lookup requires) would lock them out.
// A bare booking number gets neither, and a bad/missing token renders the SAME form whether or
// not the booking exists, so the page is not an oracle for valid numbers.
const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15, // per IP; the booking number is not secret, so the contact guess is what we throttle
  message: 'Too many attempts. Please try again in a few minutes, or call (580) 308-9288.',
  standardHeaders: true,
  legacyHeaders: false,
  validate: false
});

const ACCESS_DESTS = ['manage', 'pay', 'pay-deposit'];

function renderVerify(res, bookingNumber, dest, error) {
  return res.status(error ? 401 : 200).render('public/booking/verify', {
    title: 'Confirm It\'s You', settings: getSettings(), page: 'booking',
    verifyBookingNumber: bookingNumber || '', verifyDest: dest, verifyError: error || ''
  });
}

// Returns true when the request carries a valid token; otherwise renders the verify form.
function requireBookingAccess(req, res, dest) {
  if (verifyBookingToken(req.params.bookingNumber, req.query.t)) return true;
  renderVerify(res, req.params.bookingNumber, dest, null);
  return false;
}

router.post('/verify', verifyLimiter, (req, res) => {
  const db = getDb();
  const number = String(req.body.booking_number || '').trim();
  const dest = ACCESS_DESTS.includes(req.body.dest) ? req.body.dest : 'manage'; // allowlist: no open redirect
  const contact = String(req.body.contact || '').trim();
  const row = number && contact ? db.prepare(
    'SELECT c.email, c.phone FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE b.booking_number = ?'
  ).get(number) : null;
  let ok = false;
  if (row) {
    if (contact.includes('@')) {
      ok = !!row.email && String(row.email).trim().toLowerCase() === contact.toLowerCase();
    } else {
      // Compare the last 10 digits so "+1 (580) 555-1234", "580-555-1234" and "5805551234" all match.
      const want = String(row.phone || '').replace(/\D/g, '').slice(-10);
      const got = contact.replace(/\D/g, '');
      ok = want.length === 10 && got.length >= 10 && got.slice(-10) === want;
    }
  }
  // One generic message for unknown booking / wrong contact -- never say which.
  if (!ok) return renderVerify(res, number, dest, 'That did not match our records. Check the email or mobile number you booked with.');
  const token = signBookingToken(number);
  if (!token) {
    console.error('[BOOKING ACCESS] no BOOKING_LINK_SECRET/JWT_SECRET configured -- cannot mint link token');
    return res.status(500).render('error', { title: 'Error', status: 500, message: 'Sorry, something went wrong. Please call or text (580) 308-9288.' });
  }
  return res.redirect(303, `/booking/${dest}/${encodeURIComponent(number)}?t=${token}`);
});

// Pay the DEPOSIT (used by the sign-before-pay flow: after signing the rental
// agreement, the customer lands here to pay the deposit via Stripe).
router.get('/pay-deposit/:bookingNumber', async (req, res) => {
  if (!requireBookingAccess(req, res, 'pay-deposit')) return;
  const db = getDb();
  const settings = getSettings();
  const booking = db.prepare(`
    SELECT b.*, c.email FROM bookings b JOIN customers c ON c.id = b.customer_id
    WHERE b.booking_number = ?
  `).get(req.params.bookingNumber);

  if (!booking) {
    return res.status(404).render('error', { title: 'Not Found', message: 'Booking not found', status: 404 });
  }
  // Deposit already paid — go straight to the confirmation page.
  if (booking.deposit_paid) {
    return res.redirect(`/booking/confirmation?booking_number=${booking.booking_number}`);
  }

  const depositAmount = parseFloat(booking.deposit_amount);
  const itemNames = db.prepare('SELECT item_name FROM booking_items WHERE booking_id = ?').all(booking.id).map(i => i.item_name).join(', ');
  const baseUrl = process.env.BASE_URL || 'https://bouncemanrentals.com';

  // No deposit due — Stripe rejects sub-$0.50 charges; mark settled (balance on delivery) and confirm.
  if (!(depositAmount >= 0.5)) {
    // Same promotion as above — a $0 booking has nothing owed, so it is fully paid.
    db.prepare(`UPDATE bookings SET deposit_paid = 1, payment_method = 'none',
      status = 'confirmed', payment_status = 'paid', balance_due = 0,
      updated_at = datetime('now') WHERE id = ?`).run(booking.id);

    // A paying booking gets its confirmation email and Slack card from the Stripe
    // webhook. No payment means no webhook, so a comped booking got neither: the
    // customer heard nothing and no card ever appeared in #bookings. Do it here.
    setTimeout(async () => {
      try {
        const fresh = db.prepare('SELECT * FROM bookings WHERE id = ?').get(booking.id);
        const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(fresh.customer_id);
        const items = db.prepare('SELECT * FROM booking_items WHERE booking_id = ?').all(booking.id);
        const contract = db.prepare('SELECT id FROM contracts WHERE booking_id = ?').get(booking.id);
        if (customer && customer.email && !fresh.confirmation_email_sent) {
          await require('../services/email').sendBookingConfirmation(fresh, customer, items, contract && contract.id);
          db.prepare('UPDATE bookings SET confirmation_email_sent = 1 WHERE id = ?').run(booking.id);
          console.log('[COMP BOOKING] confirmation email sent for', fresh.booking_number);
        }
        await require('../services/notifications').notifyNewBooking(fresh, customer, items);
        console.log('[COMP BOOKING] Slack card posted for', fresh.booking_number);
      } catch (e) {
        console.error('[COMP BOOKING] confirmation/Slack failed:', e.message);
      }
    }, 0);

    return res.redirect(`/booking/confirmation?booking_number=${booking.booking_number}`);
  }

  try {
    // Stripe throws "Invalid email address" on an empty string. A phone-booked customer
    // with no email on file hit exactly that, and the catch below then told her she was
    // "Booking Confirmed!" for 3 days while she could not pay (she finally used Cash App).
    // Omit the field entirely and Stripe collects an address on its own checkout page.
    // Same rule as /pay/:bookingNumber below (its inline regex is lib/validation's EMAIL_RE).
    const validEmail = isValidEmail(booking.email) ? String(booking.email).trim() : undefined;

    const session = await stripeService.createCheckoutSession({
      bookingId: booking.id,
      bookingNumber: booking.booking_number,
      depositAmount,
      customerEmail: validEmail,
      description: `${itemNames} — Deposit for ${booking.booking_number}`,
      successUrl: `${baseUrl}/booking/confirmation?booking_number=${booking.booking_number}`,
      cancelUrl: `${baseUrl}/booking/lookup?booking_number=${booking.booking_number}`
    });
    // APPEND, never overwrite: this used to SET internal_notes = the marker, which erased
    // the scheduler's "Auto-released: deposit unpaid" breadcrumb (the only record of why a
    // booking was cancelled). routes/sarah.js check-payment (and booking.js's own copy)
    // read the marker with an UNANCHORED, first-match /stripe_session:(cs_...)/, so a
    // plain append would be a regression: booking creation already wrote a marker for an
    // earlier session, and the parser would keep finding that stale one first. Demote any
    // older marker to a spelling the regex cannot match (history kept, not deleted; NOT
    // `superseded_stripe_session:` -- the unanchored regex would match inside that), then
    // append the fresh one so it is the only live `stripe_session:cs_...` in the field.
    db.prepare("UPDATE bookings SET payment_method = 'stripe' WHERE id = ?").run(booking.id);
    // The text after the actor tag is the exact deposit marker; office.js payment-link
    // notes are worded differently on purpose so they never match this regex. The
    // supersede-then-append dance this site used to open-code now lives in
    // recordStripeSessionMarker, shared with the two sites that had it wrong.
    recordStripeSessionMarker(db, booking.id, session.id, 'pay-deposit');
    return res.redirect(303, session.url);
  } catch (err) {
    console.error('[PAY DEPOSIT] Stripe error:', err.message);
    // Was: render "Booking Confirmed!" here. That is false -- the deposit is UNPAID and
    // the hold-release sweep will cancel the booking -- and it is why a customer kept
    // re-tapping this link believing she was done. Say so, and give a way to pay.
    // Same wording/shape as /pay/:bookingNumber's failure path.
    return res.status(500).render('error', { title: 'Payment Error', status: 500,
      message: `Sorry -- we could not start your deposit payment, so booking ${booking.booking_number} is NOT confirmed yet. Please try this link again in a minute, or call or text us on (580) 308-9288 and we will take the deposit for you.` });
  }
});

// Pay remaining balance - shows amount and redirects to Stripe
router.get('/pay/:bookingNumber', async (req, res) => {
  if (!requireBookingAccess(req, res, 'pay')) return;
  const db = getDb();
  const settings = getSettings();
  const booking = db.prepare(`
    SELECT b.*, c.first_name, c.last_name, c.email, c.phone
    FROM bookings b
    JOIN customers c ON c.id = b.customer_id
    WHERE b.booking_number = ?
  `).get(req.params.bookingNumber);

  if (!booking) {
    return res.status(404).render('error', { title: 'Not Found', message: 'Booking not found', status: 404 });
  }

  if (parseFloat(booking.balance_due) <= 0) {
    return res.render('public/booking/already-paid', { title: 'Already Paid', settings, booking });
  }

  // Create Stripe Checkout session for balance
  try {
    const stripe = require('../services/stripe');
    const baseUrl = process.env.BASE_URL || 'https://bouncemanrentals.com';

    // Stripe throws "Invalid email address" on an empty string, so a phone-taken
    // booking with no email on file used to 500 here. Omit the field entirely and
    // Stripe collects an address on its own checkout page.
    const validEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(booking.email || '').trim())
      ? String(booking.email).trim() : undefined;

    const session = await stripe.createCheckoutSession({
      bookingId: booking.id,
      bookingNumber: booking.booking_number,
      depositAmount: parseFloat(booking.balance_due),
      customerEmail: validEmail,
      description: `Balance payment for booking ${booking.booking_number} - Event ${booking.event_date}`,
      successUrl: `${baseUrl}/booking/pay/${booking.booking_number}/success?session_id={CHECKOUT_SESSION_ID}`,
      // Token rides on the cancel URL so "Try Again" works without re-verifying.
      cancelUrl: `${baseUrl}${bookingLinkPath('pay', booking.booking_number).replace(/(\?|$)/, '/cancel$1')}`
    });

    res.redirect(303, session.url);
  } catch (err) {
    console.error('[PAY BALANCE] Stripe error:', err.message);
    res.status(500).render('error', { title: 'Payment Error', status: 500,
      message: 'Sorry — we could not start the payment. Please call or text us on (580) 308-9288 and we will sort it out.' });
  }
});

// Payment success
router.get('/pay/:bookingNumber/success', async (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const { session_id } = req.query;

  const booking = db.prepare(`
    SELECT b.*, c.first_name, c.last_name, c.email, c.phone, c.id as cust_id
    FROM bookings b
    JOIN customers c ON c.id = b.customer_id
    WHERE b.booking_number = ?
  `).get(req.params.bookingNumber);

  // Same no-oracle rule as the gated routes: only a valid token may learn a number is unknown.
  const hasToken = verifyBookingToken(req.params.bookingNumber, req.query.t);
  if (!booking) {
    if (!hasToken) return renderVerify(res, req.params.bookingNumber, 'manage', null);
    return res.status(404).render('error', { title: 'Not Found', message: 'Booking not found', status: 404 });
  }

  // A paid Stripe session id that names THIS booking is itself proof of having paid it, so the
  // normal post-Checkout redirect (and office.js payment links, which carry no token) needs no
  // token.  Anything else needs one.
  let sessionProvesBooking = false;

  // Verify payment with Stripe
  if (session_id) {
    try {
      const stripe = require('../services/stripe');
      const session = await stripe.retrieveSession(session_id);

      // The session must have been CREATED FOR this booking.  This route used to trust any paid
      // session id in the query string: someone holding any paid session (their own $25 one) plus
      // a victim's booking number could credit that payment to the victim's booking and, because
      // the receipt email sat outside the dedupe guard, re-send the victim a receipt for the
      // wrong amount on every reload.  createCheckoutSession stamps metadata.booking_id on every
      // session (deposit, balance, office payment link), so this is a safe equality check.
      const sessionBookingId = session && session.metadata && session.metadata.booking_id;
      if (!sessionBookingId || sessionBookingId !== booking.id) {
        console.warn('[PAY BALANCE] session', session_id, 'metadata.booking_id', sessionBookingId || '(none)',
          'does not match booking', booking.booking_number, '-- ignored, nothing recorded or sent');
        return res.status(400).render('error', { title: 'Payment Not Found', status: 400,
          message: 'That payment does not belong to this booking. If you were charged, please call or text us on (580) 308-9288.' });
      }
      sessionProvesBooking = true;

      if (session.payment_status === 'paid') {
        const amountPaid = session.amount_total / 100;
        const intentId = (session.payment_intent && session.payment_intent.id) ? session.payment_intent.id : (session.payment_intent || session.id);

        // Record the payment -- idempotent: the Stripe webhook may have recorded it first
        // (both paths dedup on stripe_payment_id, so the balance is only ever counted once).
        const existing = db.prepare('SELECT id FROM payments WHERE stripe_payment_id = ?').get(intentId);
        if (!existing) {
          const paymentId = require('crypto').randomUUID();
          db.prepare(`INSERT INTO payments (id, booking_id, customer_id, amount, payment_type, payment_method, stripe_payment_id, status, created_at)
            VALUES (?, ?, ?, ?, 'charge', 'card', ?, 'completed', datetime('now'))`).run(paymentId, booking.id, booking.customer_id, amountPaid, intentId);

          // Mirror routes/webhooks.js checkout.session.completed (and lib/payments.js, fixed for
          // the same bug): derive everything from the SUM of completed payments and set
          // deposit_paid + status too.  This path used to set only balance_due/payment_status
          // (and compute 'paid'/'partial' from a subtraction), so a Stripe payment that beat the
          // webhook left deposit_paid=0 -- /booking/pay-deposit then charged the deposit a second
          // time -- and a pending booking never became confirmed.
          const totalPaid = db.prepare(
            "SELECT COALESCE(SUM(amount), 0) as paid FROM payments WHERE booking_id = ? AND status = 'completed'"
          ).get(booking.id).paid;
          const newBalance = Math.max(0, parseFloat(booking.total) - totalPaid);
          const depositPaid = totalPaid >= (parseFloat(booking.deposit_amount) || 0) ? 1 : 0;
          const newStatus = newBalance <= 0 ? 'paid' : (depositPaid ? 'deposit_paid' : 'partial');
          // Only PROMOTE pending -> confirmed; never resurrect cancelled/declined/completed.
          const bookingStatus = (depositPaid && booking.status === 'pending') ? 'confirmed' : booking.status;
          db.prepare("UPDATE bookings SET status = ?, payment_status = ?, balance_due = ?, deposit_paid = ?, updated_at = datetime('now') WHERE id = ?")
            .run(bookingStatus, newStatus, newBalance, depositPaid, booking.id);
          try { db.prepare('UPDATE customers SET total_revenue = total_revenue + ? WHERE id = ?').run(amountPaid, booking.customer_id); } catch (e) { /* non-critical */ }

          // Flip the existing Slack card(s) Payment Status in place -- no new card.  Inside the
          // dedupe guard: reloading this page must not re-fire it.  (If the webhook recorded the
          // payment first it has already refreshed the cards itself.)
          try {
            const notif = require('../services/notifications');
            await notif.refreshDeliveryCard(booking.id);
            await notif.updateBookingSlackCard(booking.id);
          } catch (e) { console.error('[PAY BALANCE] card refresh failed:', e.message); }

          console.log('[PAY BALANCE] $' + amountPaid.toFixed(2) + ' paid for ' + booking.booking_number);
        }

        // Receipt email: exactly once per Stripe payment, whoever recorded it.  It cannot simply
        // live inside `!existing` -- the webhook usually wins that race and sends a booking
        // CONFIRMATION, not a receipt, so the customer would never get one.  The claim row is
        // written synchronously (better-sqlite3) before any await, so concurrent reloads cannot
        // both pass the check.
        const receiptClaim = db.prepare("SELECT 1 FROM activity_log WHERE action = 'receipt_emailed' AND entity_type = 'payment' AND entity_id = ?").get(String(intentId));
        if (!receiptClaim) {
          db.prepare("INSERT INTO activity_log (id, action, entity_type, entity_id, details) VALUES (?, 'receipt_emailed', 'payment', ?, ?)")
            .run(require('crypto').randomUUID(), String(intentId), JSON.stringify({ booking_id: booking.id, amount: amountPaid }));
          const email = require('../services/email');
          const freshBooking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(booking.id) || booking;
          email.sendPaymentReceipt(freshBooking, { first_name: booking.first_name, last_name: booking.last_name, email: booking.email }, amountPaid)
            .catch(e => console.error('[EMAIL] Receipt failed:', e.message));
        }
      }
    } catch (err) {
      console.error('[PAY BALANCE] Stripe verification error:', err.message);
    }
  }

  if (!hasToken && !sessionProvesBooking) return renderVerify(res, req.params.bookingNumber, 'manage', null);

  if (booking) booking.rental_period = formatRentalPeriod(booking);
  res.render('public/booking/payment-success', { title: 'Payment Complete!', settings, booking });
});

// Payment cancelled
router.get('/pay/:bookingNumber/cancel', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  // Expose nothing but a retry link, and only with a valid token -- the full row used to be
  // handed to the view for anyone holding the booking number.
  const number = req.params.bookingNumber;
  const booking = verifyBookingToken(number, req.query.t)
    ? { booking_number: number, pay_path: bookingLinkPath('pay', number) }
    : null;

  res.render('public/booking/payment-cancel', { title: 'Payment Cancelled', settings, booking });
});

router.get('/manage/:bookingNumber', (req, res) => {
  if (!requireBookingAccess(req, res, 'manage')) return;
  const db = getDb();
  const settings = getSettings();
  const booking = db.prepare(`
    SELECT b.*, c.first_name, c.last_name, c.email, c.phone
    FROM bookings b
    JOIN customers c ON c.id = b.customer_id
    WHERE b.booking_number = ?
  `).get(req.params.bookingNumber);

  if (!booking) {
    return res.status(404).render('error', { title: 'Not Found', message: 'Booking not found', status: 404 });
  }

  const items = db.prepare('SELECT item_name FROM booking_items WHERE booking_id = ?').all(booking.id);
  const contract = db.prepare('SELECT * FROM contracts WHERE booking_id = ?').get(booking.id);
  const itemList = items.map(i => i.item_name).join(', ');

  booking.rental_period = formatRentalPeriod(booking);

  // linkToken lets the page's own "Pay online" button carry the capability forward.
  res.render('public/booking/manage', { title: 'Your Booking', settings, booking, contract, itemList, page: 'booking', payPath: bookingLinkPath('pay', booking.booking_number) });
});

module.exports = router;
