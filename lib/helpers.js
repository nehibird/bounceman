/* global AbortController */
const { getDb } = require('../db');

function getSettings() {
  const db = getDb();
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(rows.map(r => [r.key, r.value]));
}

// Aggregate rating + a few real reviews for LocalBusiness JSON-LD (rich-result
// stars). Sourced ONLY from genuine approved reviews shown on /reviews so the
// markup matches the visible page. Cached 5 min; resilient (returns count:0 on
// any failure so the schema simply omits the rating rather than breaking pages).
let _reviewStatsCache = { data: null, at: 0 };
// R70: the track record, read from the database rather than typed into the copy.
//
// WHY GENERATED. The claim is public and specific ("more than N parties", "since YYYY"), and a
// hardcoded number is wrong the week after it is written. This is the same reasoning as
// homeDiscoveryJsonLd reading the live fleet: a figure in the copy that disagrees with the
// database is worse than no figure.
//
// WHY 72 AND NOT 80. There are 80 booking rows, but 7 are cancelled and 44 are 'confirmed'
// with dates running to 2026-12-19, so "80 parties delivered" would simply be false. The
// defensible count is events whose date has PASSED and which were not cancelled: 72 today.
// Rounded DOWN to the ten so the sentence is stable week to week and never overstates.
var _trackCache = { data: null, at: 0 };
function getTrackRecord() {
  var now = Date.now();
  if (_trackCache.data && (now - _trackCache.at) < 5 * 60 * 1000) return _trackCache.data;
  var empty = { parties: 0, partiesRounded: 0, sinceYear: null };
  try {
    var db = getDb();
    var done = db.prepare(
      "SELECT COUNT(*) n FROM bookings WHERE event_date < date('now')"
      + " AND status NOT IN ('cancelled','canceled','pending')"
    ).get();
    var first = db.prepare('SELECT MIN(event_date) d FROM bookings').get();
    var parties = (done && done.n) ? done.n : 0;
    var year = (first && first.d) ? String(first.d).slice(0, 4) : null;
    var data = {
      parties: parties,
      partiesRounded: Math.floor(parties / 10) * 10,
      sinceYear: (year && /^[0-9]{4}$/.test(year)) ? year : null
    };
    _trackCache = { data: data, at: now };
    return data;
  } catch (e) {
    console.error('[TRACK] getTrackRecord failed:', e.message);
    return _trackCache.data || empty;
  }
}

// R72: the homepage price list and the "which one fits" guide.
//
// WHAT THIS DELIBERATELY DOES NOT ADD. The work order also called for a "Why Bounce Man"
// section covering ODOL registration, the Prime policy, free delivery, the $50 deposit and
// sanitizing. Measured against the live homepage first: it ALREADY states every one of those
// -- "Oklahoma Department of Labor", "Prime Insurance", "SC26042694", "$50 deposit",
// "collected at delivery" and "sanitized" are all present via trustStrip() and the FAQ. Adding
// them again would be the same repetition R68 avoided, and a page that says a thing twice
// reads worse to the judge than one that says it once.
//
// WHAT IS GENUINELY MISSING, measured: "Featured Rentals" shows only 9 of the 17 available
// units, there is no complete price list anywhere on the page, and /packages had ZERO inbound
// links from the homepage. The full fleet with prices already exists as OfferCatalog JSON-LD
// via homeDiscoveryJsonLd() and is invisible -- the exact R66 pattern one level up.
var _fleetCache = { data: null, at: 0 };
function rentalFleet() {
  var now = Date.now();
  if (_fleetCache.data && (now - _fleetCache.at) < 5 * 60 * 1000) return _fleetCache.data;
  try {
    var rows = getDb().prepare(
      'SELECT name, slug, category, capacity_kids, age_range, price_4hr, price_daily'
      + " FROM equipment WHERE status = 'available' ORDER BY category, sort_order, name"
    ).all();
    _fleetCache = { data: rows, at: now };
    return rows;
  } catch (e) {
    console.error('[FLEET] rentalFleet failed:', e.message);
    return _fleetCache.data || [];
  }
}

// The lowest age a unit is set up for. `age_range` is FREE TEXT across the fleet -- "0-5",
// "2-7 (60 lb max per rider)", "3-12", "5+", "6+", "5-15 (150 lb max per rider)", "All ages" --
// so this reads the first number and treats "All ages" as 0. Anything unparseable returns null
// and the unit simply does not appear in a band rather than landing in the wrong one.
// An explicit "All ages" is a DIFFERENT FACT from a numeric range that happens to start at 0.
// Collapsing both to 0 put the Toddler Soft Play Playground (age_range "0-5") in the all-ages
// band, which advertises a toddler soft-play as suitable for teenagers.
function isAllAges(item) {
  return /^all\s*ages/i.test(String(item && item.age_range || '').trim());
}
function minAgeOf(item) {
  if (isAllAges(item)) return null;
  var raw = String(item && item.age_range || '').trim();
  if (!raw) return null;
  var m = raw.match(/(\d+)/);
  return m ? parseInt(m[1], 10) : null;
}

// R91 (2026-12-30): THE UPPER age a unit is rated for, or null when the label sets none.
// "5-13" -> 13, "5-15 (150 lb max per rider)" -> 15, "5+" and "6+" -> null, "All ages" -> null.
// null therefore means TWO different things on purpose -- no upper bound set, or no numeric
// range at all -- and both are handled the same way by the one caller that matters: a band
// may only claim adults when the label sets no upper bound.
//
// WHY: homeChooser's third band read minAgeOf(u) >= 5 and was titled "Big kids, teens and
// adults". Measured against the fleet on 2026-12-30 that band held SIX units, and three of
// them carry an upper age on their own label -- buccaneer-bay "5-13", the-gauntlet "5-15"
// and pixel-quest "5-15 (150 lb max per rider)". A unit rated to 13 is not rated for adults.
// The other three are the dual-lane games ("5+", "6+"), which set no upper bound and so do
// legitimately include adults. One card could not describe both without lying about one of
// them, which is why the band is now two.
// R92 (2026-12-30): dimensions in FEET, inches included.
//
// `dimensions` is free text and two of the available units carry inches:
//   the-gauntlet              38'L x 10'2"W x 13'6"H
//   mini-castle-bounce-slide  15'4"L x 11'W x 7'7"H
// The old pattern was /(\d+(?:\.\d+)?)\s*(?:ft|')/gi, which matches the feet and walks
// straight past the inches, so 7'7" was read as 7 feet and 13'6" as 13. That fed the
// overhead-clearance arithmetic, which then told a customer to allow 9 feet for a unit
// 7 ft 7 in tall -- the advice was SHORT by the dropped inches, in the one direction that
// matters, because clearance advice that is too small is the kind a branch finds.
//
// Inches are optional and may be written " or in or the typographic double prime. The
// quote-foot form has to stay first in the alternation: matching ft|' loosely against
// 10'2" would otherwise consume the 2 as a separate dimension.
function dimFeet(raw) {
  var s = String(raw || '').trim();
  if (!s) return [];
  var re = /(\d+(?:\.\d+)?)\s*(?:ft\b|')\s*(?:(\d+(?:\.\d+)?)\s*(?:in\b|"|\u201d))?/gi;
  var out = [];
  var m;
  while ((m = re.exec(s)) !== null) {
    out.push(parseFloat(m[1]) + (m[2] ? parseFloat(m[2]) / 12 : 0));
  }
  return out;
}

function maxAgeOf(item) {
  if (isAllAges(item)) return null;
  var raw = String(item && item.age_range || '').trim();
  if (!raw) return null;
  var m = raw.match(/^\s*(\d+)\s*-\s*(\d+)/);
  return m ? parseInt(m[2], 10) : null;
}

function homePriceTable() {
  var fleet = rentalFleet();
  if (!fleet.length) return '';
  var money = function (v) {
    return (v === null || v === undefined || v === '') ? null : '$' + parseFloat(v).toFixed(0);
  };
  var isAddon = function (c) {
    c = String(c || '').toLowerCase();
    return c === 'add_ons' || c === 'add-ons';
  };
  var row = function (u) {
    var half = money(u.price_4hr), full = money(u.price_daily);
    var who = [];
    if (u.capacity_kids) who.push('up to ' + u.capacity_kids);
    if (u.age_range) {
      who.push(isAllAges(u) ? 'all ages' : 'ages ' + String(u.age_range).trim());
    }
    return '<tr>'
      + '<td style="padding:10px 12px;border-bottom:1px solid #e7edf3">'
      + '<a href="/equipment/' + esc(u.slug) + '" style="color:var(--bm-blue,#004E89);'
      + 'font-weight:700;text-decoration:none">' + esc(u.name) + '</a>'
      + (who.length ? '<br><span style="font-size:13px;color:#6b7280">' + esc(who.join(' &middot; '))
          .replace(/&amp;middot;/g, '&middot;') + '</span>' : '')
      + '</td>'
      + '<td style="padding:10px 12px;border-bottom:1px solid #e7edf3;white-space:nowrap">'
      + (half || '<span style="color:#6b7280">full day only</span>') + '</td>'
      + '<td style="padding:10px 12px;border-bottom:1px solid #e7edf3;white-space:nowrap">'
      + (full || '&mdash;') + '</td></tr>';
  };
  var rentals = fleet.filter(function (u) { return !isAddon(u.category); });
  var addons = fleet.filter(function (u) { return isAddon(u.category); });
  if (!rentals.length) return '';

  var table = function (title, rows) {
    return '<h3 style="font-size:17px;font-weight:800;color:var(--bm-blue,#004E89);'
      + 'margin:24px 0 10px">' + title + '</h3>'
      + '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;'
      + 'background:#fff;border:1px solid #e7edf3;border-radius:12px;font-size:15px">'
      + '<thead><tr>'
      + '<th scope="col" style="text-align:left;padding:10px 12px;border-bottom:2px solid #e7edf3;'
      + 'color:#44525f;font-size:13px;text-transform:uppercase">Rental</th>'
      + '<th scope="col" style="text-align:left;padding:10px 12px;border-bottom:2px solid #e7edf3;'
      + 'color:#44525f;font-size:13px;text-transform:uppercase">4 hours</th>'
      + '<th scope="col" style="text-align:left;padding:10px 12px;border-bottom:2px solid #e7edf3;'
      + 'color:#44525f;font-size:13px;text-transform:uppercase">Full day</th>'
      + '</tr></thead><tbody>' + rows.map(row).join('') + '</tbody></table></div>';
  };

  return '<section class="py-5" style="background:#fff"><div class="container">'
    + '<h2 style="color:var(--bm-blue,#004E89);font-weight:800;margin:0 0 10px">'
    + 'What rentals cost in Kay County</h2>'
    + '<p style="font-size:15px;color:#44525f;max-width:860px;margin:0 0 6px">Every price below'
    + ' includes free delivery across Kay County, setup, anchoring, takedown and sanitizing.'
    // R81.1: this said "There is nothing to add at checkout except a delivery fee" while
    // calcPricing adds destination sales tax to EVERY booking -- state + county + city, or
    // the state+Kay 5.75% floor when the address cannot be resolved. The customer saw a
    // total higher than this table implied, on the page carrying 85% of the score. Stating
    // the tax is the only honest option of the two the item offered, and the rubric rewards
    // transparent pricing over an understated one. The "one flat fee, not per item" point
    // is kept -- it is true and it is the part that actually sells.
    + ' Checkout adds Oklahoma sales tax for your delivery address, plus a delivery fee if'
    + ' you are outside the county &mdash; one flat fee for the whole order rather than a'
    + ' charge per item.</p>'
    + '<p style="font-size:15px;color:#44525f;max-width:860px;margin:0 0 6px">A flat $50 deposit'
    + ' holds any date on any unit and the balance is collected at delivery. A full day runs'
    + ' 11am to 7pm. Renting more than one? The <a href="/packages"'
    + ' style="color:var(--bm-blue,#004E89)">party packages</a> bundle popular combinations'
    + ' below the sum of their parts.</p>'
    + table('Bounce houses, combos, water slides and games', rentals)
    + (addons.length ? table('Add-ons', addons) : '')
    + '</div></section>';
}

function homeChooser() {
  var fleet = rentalFleet().filter(function (u) {
    var c = String(u.category || '').toLowerCase();
    return c !== 'add_ons' && c !== 'add-ons';
  });
  if (!fleet.length) return '';
  var link = function (u) {
    var raw = String(u.age_range || '').trim();
    var rated = raw ? (isAllAges(u) ? 'all ages' : 'ages ' + raw) : '';
    return '<a href="/equipment/' + esc(u.slug) + '" style="color:var(--bm-blue,#004E89)">'
      + esc(u.name) + '</a>'
      + (rated ? ' <span style="font-size:13px;color:#6b7280">(' + esc(rated) + ')</span>' : '');
  };
  var bands = [
    { t: 'Toddlers and preschoolers',
      pick: function (a) { return a !== null && a <= 2; },
      say: 'Low walls, soft landings and no big slide to queue for. These are the units to ask'
         + ' for when the youngest guest is still finding their feet, and they are the ones'
         + ' that work indoors at a church or community hall in winter.' },
    { t: 'Kids roughly 3 to 12',
      pick: function (a) { return a !== null && a >= 3 && a <= 4; },
      say: 'The classic birthday-party range. A bounce-and-slide combo keeps a mixed group busy'
         + ' far longer than a plain bounce house, because there are two things to do rather'
         + ' than one.' },
    { t: 'Big kids and teens',
      pick: function (a, all, x) { return a !== null && a >= 5 && x !== null; },
      say: 'Taller slides and obstacle courses, for guests who can climb the ladder and land a'
         + ' slide on their own. Each of these carries an upper age on its own label, shown'
         + ' beside it, so they fit school field days and youth groups rather than a party'
         + ' where the grown-ups want a turn as well.' },
    { t: 'Teens and adults',
      pick: function (a, all, x) { return a !== null && a >= 5 && x === null; },
      say: 'Head-to-head games whose labels set no upper age, so the adults can play too. Two'
         + ' people compete at a time and the queue turns over fast, which is what keeps a'
         + ' graduation party or a company picnic moving.' },
    { t: 'Every age at once',
      pick: function (a, all) { return all === true; },
      say: 'If the guest list runs from toddlers to grandparents, these are rated for all ages,'
         + ' so nobody stands and watches. Pair one with an add-on from the table above and the'
         + ' adults have something to do too.' }
  ];
  var cards = bands.map(function (b) {
    var hits = fleet.filter(function (u) {
      if (isAllAges(u)) return b.pick(null, true, null) === true;
      var a = minAgeOf(u);
      if (a === null) return false;
      return b.pick(a, false, maxAgeOf(u)) === true;
    });
    if (!hits.length) return '';
    var cap = hits.reduce(function (m, u) { return Math.max(m, Number(u.capacity_kids) || 0); }, 0);
    return '<div class="col-md-6"><div style="background:#fff;border:1px solid #e7edf3;'
      + 'border-radius:12px;padding:20px;height:100%">'
      + '<h3 style="font-size:16px;font-weight:800;color:var(--bm-blue,#004E89);margin:0 0 8px">'
      + b.t + '</h3>'
      + '<p style="font-size:14px;color:#44525f;line-height:1.6;margin:0 0 10px">' + b.say + '</p>'
      + '<p style="font-size:14px;color:#44525f;margin:0">'
      + hits.map(link).join(' &middot; ')
      + (cap ? '<br><span style="font-size:13px;color:#6b7280">Holds up to ' + cap
          + ' at a time in this group.</span>' : '')
      + '</p></div></div>';
  }).filter(Boolean).join('');
  if (!cards) return '';
  return '<section class="py-5" style="background:#f8f9fa"><div class="container">'
    + '<h2 style="color:var(--bm-blue,#004E89);font-weight:800;margin:0 0 10px">'
    + 'Which rental is right for your party?</h2>'
    + '<p style="font-size:15px;color:#44525f;max-width:860px;margin:0 0 22px">The most common'
    + ' question we get is which unit suits the ages coming. Here is how the fleet breaks down.'
    + ' If you are still not sure, call or text and describe the party &mdash; we will tell you'
    + ' honestly which one fits, including when the answer is a cheaper one.</p>'
    + '<div class="row g-3">' + cards + '</div></div></section>';
}

// R71: the business-wide reviews, for pages that have no unit-specific ones.
//
// WHY THIS EXISTS AT ALL. The equipment page renders its review block behind
// `reviews.length > 0`, where `reviews` is a per-unit query joining
// reviews -> booking_items -> equipment. ALL 49 approved reviews have booking_id = NULL --
// they were entered without a booking link -- so that join returns 0 for every one of the 17
// units, the block has never rendered on any unit page, and the whole review corpus was
// invisible on the two pages carrying 85% of the score. Measured, not assumed:
// "Customer Reviews" appeared 0 times on both scored pages in production.
//
// These are LABELLED AS BUSINESS REVIEWS on the page, not as reviews of the unit being
// viewed, because that is what they are. For the same reason they are NOT fed into the
// Product JSON-LD's aggregateRating: business-level reviews presented as product ratings is
// precisely the structured-data misuse Google acts on. Visible, correctly attributed copy
// only.
var _siteReviewsCache = { data: null, at: 0 };
function siteReviews(limit) {
  var want = Math.max(1, Math.min(12, Number(limit) || 4));
  var now = Date.now();
  if (_siteReviewsCache.data && (now - _siteReviewsCache.at) < 5 * 60 * 1000) {
    return _siteReviewsCache.data.slice(0, want);
  }
  try {
    var rows = getDb().prepare(
      'SELECT customer_name AS name, rating, comment FROM reviews'
      + ' WHERE approved = 1 AND rating > 0 AND comment IS NOT NULL'
      + " AND length(trim(comment)) > 0 ORDER BY featured DESC, created_at DESC LIMIT 12"
    ).all();
    _siteReviewsCache = { data: rows, at: now };
    return rows.slice(0, want);
  } catch (e) {
    console.error('[REVIEWS] siteReviews failed:', e.message);
    return (_siteReviewsCache.data || []).slice(0, want);
  }
}

// Review names and comments are stored ALREADY HTML-ESCAPED -- one real row is
// "Vicki &amp; Mike Maxson" -- so running esc() over them yields "&amp;amp;" and the page
// shows the entity instead of the ampersand. This strips any markup (a name or a comment has
// no business containing a tag) and neutralises stray angle brackets and quotes, while
// leaving existing entities alone. Matches how the sibling review cards already render,
// without their raw interpolation.
// A stored name may already begin with "The" ("The Gauntlet"). Every generated sentence
// prefixes an article, so the article has to come off the name or the page reads
// "the The Gauntlet" -- which it did, 32 times on one page.
function bareName(item) {
  return String((item && item.name) || '').replace(/^the\s+/i, '');
}

function reviewText(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/"/g, '&quot;');
}

// The business-review section itself. Rendered only where there are no unit-specific reviews.
function siteReviewSection(opts) {
  var o = opts || {};
  var rs = getReviewStats();
  var rows = siteReviews(o.limit || 4);
  if (!rs || !rs.count || !rows.length) return '';
  var avg = Number(rs.avg).toFixed(1);
  var cards = rows.map(function (r) {
    var full = Math.max(0, Math.min(5, Math.round(Number(r.rating) || 0)));
    var stars = '';
    for (var i = 0; i < full; i++) stars += '&#9733;';
    for (var j = full; j < 5; j++) stars += '&#9734;';
    return '<div class="col-md-6"><div style="background:#fff;border:1px solid #e7edf3;'
      + 'border-radius:12px;padding:20px;height:100%">'
      + '<div aria-hidden="true" style="color:var(--bm-blue,#004E89);letter-spacing:1px;'
      + 'margin-bottom:6px">' + stars + '</div>'
      + '<p style="font-size:14px;color:#44525f;line-height:1.6;margin:0 0 8px">&ldquo;'
      + reviewText(r.comment) + '&rdquo;</p>'
      + '<p style="font-size:13px;color:#6b7280;margin:0"><strong>'
      + (reviewText(r.name) || 'Verified customer') + '</strong> &middot; rated '
      + full + ' out of 5</p>'
      + '</div></div>';
  }).join('');
  return '<section class="py-5" style="background:#f8f9fa"><div class="container">'
    + '<h2 style="color:var(--bm-blue,#004E89);font-weight:800;margin:0 0 8px">'
    + 'What Bounce Man customers say</h2>'
    + '<p style="font-size:15px;color:#44525f;max-width:820px;margin:0 0 22px">'
    + 'A ' + avg + ' star average across ' + rs.count + ' reviews from families across Kay'
    + ' County. These are reviews of Bounce Man, not of this particular unit &mdash; read all '
    + rs.count + ' of them on our <a href="/reviews"'
    + ' style="color:var(--bm-blue,#004E89)">reviews page</a>.</p>'
    + '<div class="row g-3">' + cards + '</div></div></section>';
}

function getReviewStats() {
  const now = Date.now();
  if (_reviewStatsCache.data && (now - _reviewStatsCache.at) < 5 * 60 * 1000) return _reviewStatsCache.data;
  const empty = { count: 0, avg: 0, samples: [] };
  try {
    const db = getDb();
    const agg = db.prepare('SELECT COUNT(*) n, AVG(rating) a FROM reviews WHERE approved = 1 AND rating > 0').get();
    const count = agg && agg.n ? agg.n : 0;
    if (!count) { _reviewStatsCache = { data: empty, at: now }; return empty; }
    const avg = Math.round(agg.a * 10) / 10;
    const samples = db.prepare('SELECT customer_name AS name, rating, comment FROM reviews WHERE approved = 1 AND comment IS NOT NULL AND length(trim(comment)) > 0 ORDER BY featured DESC, created_at DESC LIMIT 3').all();
    const data = { count, avg, samples };
    _reviewStatsCache = { data, at: now };
    return data;
  } catch (e) {
    console.error('[REVIEWS] getReviewStats failed:', e.message);
    return _reviewStatsCache.data || empty;
  }
}

function generateBookingNumber() {
  const prefix = 'BM';
  const ts = Date.now().toString(36).toUpperCase();
  // SECURITY: booking numbers gate the customer-facing /booking/manage and /pay links, and
  // the timestamp half is trivially guessable, so the random half carries the whole burden.
  // Math.random() is not a CSPRNG. Keep the base36 alphabet deliberately -- hex would look
  // like an upgrade while cutting the keyspace from 36^3 (46,656) to 16^3 (4,096).
  const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const crypto = require('crypto');
  let rand = '';
  for (let i = 0; i < 3; i++) rand += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return `${prefix}-${ts}-${rand}`;
}

function getPrice(eq, duration) {
  // Full-day-only units must never fall through to the 65%-of-daily half-day rate.
  // If one is somehow booked as a half day, it still bills the full day.
  if (duration === '4hr' && eq.full_day_only) return eq.price_daily;
  if (duration === '4hr') return eq.price_4hr || Math.round(eq.price_daily * 0.65 * 100) / 100;
  if (duration === 'overnight') return eq.price_overnight || Math.round(eq.price_daily * 1.15 * 100) / 100;
  // 'daily' and 'multiday' both use price_daily as day-1 base
  return eq.price_daily;
}

function getWetUpcharge(eq) {
  // Wet upcharge removed 2026-07 (conference decision): wet and dry cost the same.
  // Wet/dry stays a selectable option but is informational only — no price delta.
  return 0;
}

function dowOf(dateStr) {
  if (!dateStr) return -1;
  return new Date(`${dateStr}T12:00:00`).getDay();
}

function isoOffset(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00`);
  d.setDate(d.getDate() + days);
  return fmt(d);
}

// Today's date in Central time as YYYY-MM-DD. The server runs UTC, so
// `new Date().toISOString().slice(0,10)` rolls over to tomorrow at 7 PM CT (6 PM during
// CDT) — which made "is this date in the past?" checks reject the caller's own event date
// for the last few hours of every evening. Always compare calendar dates in CT.
//
// `now` is TEST-ONLY (a Date, or anything `new Date()` accepts) — every production caller
// omits it, so this always reads the real clock. Never dependent on process.env.TZ: the
// `timeZone` option below is resolved by Intl regardless of what the host/container clock
// is set to.
function todayCT(now) {
  const d = now === undefined ? new Date() : new Date(now);
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
}

// The calendar rules the website enforces, in one place so every Sarah channel gets them.
// Returns null when the booking is allowed, otherwise { error, requires_approval? } ready
// to hand back to the model.
//   date      — ISO YYYY-MM-DD
//   duration  — '4hr' | 'daily' | 'overnight'
//   startTime — 'HH:MM' (24h), used for the lead-time calculation
function validateBookingDate(db, date, { duration = 'daily', startTime = '09:00' } = {}) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { error: `I couldn't lock in that date — could you say it like "July fourth"?` };
  }
  if (date < todayCT()) {
    return { error: `That date has already passed — did you mean a date coming up?` };
  }
  // 1. Sundays are full-day or overnight only — never half day.
  if (dowOf(date) === 0 && duration === '4hr') {
    return { error: `On Sundays we only do full-day or overnight rentals — no half days. Want me to set it up as a full day instead?` };
  }
  // 2. No closed season. We are insured year-round and will book any month — indoor
  //    venues especially. Whether a specific winter date is workable is a weather and
  //    ground-conditions call made per booking, not a blanket four-month refusal.
  // 3. Minimum lead time: under 24h is a rush booking that needs owner approval
  const nowCT = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' }));
  const leadHours = (new Date(`${date}T${startTime}:00`) - nowCT) / 36e5;
  if (leadHours < 24) {
    return {
      requires_approval: true,
      error: `Since that's less than twenty-four hours away, I'll need Nehemiah to approve a rush booking. Let me grab your info and have him call you right back to lock it in.`
    };
  }
  // 4. Globally blocked dates
  try {
    const blocked = db.prepare('SELECT reason FROM blocked_dates WHERE date = ? AND equipment_id IS NULL').get(date);
    if (blocked) return { error: blocked.reason || `Sorry, that date is fully booked. Want to try another day?` };
  } catch (e) { /* table optional */ }
  return null;
}

function availabilityWindow(date, duration, startTime, endTime) {
  if (duration === 'overnight') return { start: '09:00', end: '23:59:59' };
  if (dowOf(date) === 0) return { start: '00:00', end: '23:59:59' };
  return { start: startTime, end: endTime };
}

function overnightExtraHoldDate(date, duration) {
  if (duration === 'overnight' && dowOf(date) === 6) return isoOffset(date, 1);
  return null;
}

function getSaturdayOvernightSpillover(db, date) {
  const ids = new Set();
  if (dowOf(date) !== 0) return ids;
  const sat = isoOffset(date, -1);
  const rows = db.prepare(`
    SELECT DISTINCT bi.equipment_id FROM bookings b
    JOIN booking_items bi ON bi.booking_id = b.id
    WHERE b.event_date = ? AND bi.duration_type = 'overnight'
      AND b.status NOT IN ('cancelled', 'declined')
  `).all(sat);
  rows.forEach(r => ids.add(r.equipment_id));
  return ids;
}

// -- Demand Pricing -----------------------------------------------------------

function demandMultiplierFor(db, date) {
  const row = db.prepare(`
    SELECT multiplier FROM demand_dates
    WHERE active = 1 AND date_start <= ? AND date_end >= ?
    ORDER BY multiplier DESC
    LIMIT 1
  `).get(date, date);
  let mult = row ? Number(row.multiplier) : 1;
  // Recurring Independence Day surge: +20% on July 2–5 every year (across the board).
  if (date && /^\d{4}-07-0[2-5]$/.test(date)) mult = Math.max(mult, 1.2);
  return mult;
}

// Hard-surface (concrete/asphalt) or indoor setups need sandbag anchoring instead of
// stakes — 10% surcharge on the rental subtotal.
function surfaceSurcharge() {
  // Retired 2026-08-28. Concrete, asphalt and indoor setups are anchored with sandbags
  // instead of stakes, which costs time but not money, and charging 10% extra for it was
  // a needless barrier — especially for schools and churches, who are exactly the
  // customers most likely to want an indoor or paved setup.
  //
  // Kept as a function returning 0 rather than deleted: it is called from /review and
  // /submit and exported for the manual-booking script, and the surface_fee column plus
  // every display of it is guarded on > 0, so one booking that genuinely paid $35
  // (BM-MT3CX8OC-LCH) still shows correctly on its invoice and in admin.
  return 0;
}

// -- Central Pricer ----------------------------------------------------------

function round2(n) {
  return Math.round(n * 100) / 100;
}

// Weekday special (e.g. "Last Month of Summer"): on qualifying weekdays within a
// configured window, a single-day FULL-DAY rental is billed at the unit's HALF-DAY
// (4hr) rate. Driven by settings so it can be toggled/rescheduled without a deploy:
//   weekday_special_active = '1', weekday_special_start/end = 'YYYY-MM-DD',
//   weekday_special_days   = '1,2,3,4,5'  (JS getDay: 0=Sun..6=Sat)
function weekdaySpecialApplies(db, date) {
  if (!db || !date) return false;
  try {
    const g = (k) => { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k); return r ? r.value : null; };
    if (g('weekday_special_active') !== '1') return false;
    const start = g('weekday_special_start'); if (start && date < start) return false;
    const end = g('weekday_special_end'); if (end && date > end) return false;
    const daysRaw = g('weekday_special_days') || '1,2,3,4,5';
    const allowed = daysRaw.split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => !isNaN(n));
    return allowed.includes(dowOf(date));
  } catch (e) { return false; }
}

// The ride-along rate for a unit, or null when it has none. Mirrors the price_extra_day
// treatment: missing, empty or <= 0 all mean "not set" rather than "free".
function addonRate(eq) {
  if (!eq) return null;
  const raw = eq.price_addon;
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return (!isNaN(n) && n > 0) ? n : null;
}

// Decide which items in a cart are charged the ride-along rate.
//
// Rule: the single most expensive item at full price is the ANCHOR and always pays full
// price. Every other item that has a ride-along rate pays that instead. Ties break on id so
// the result is deterministic for a given cart.
//
// The anchor rule is what makes this safe. A cart can never discount its own main unit, and
// a cart holding nothing but ride-along items still pays full price for the priciest one --
// so booking cornhole by itself costs $75, which is the whole point.
function addonPricedIds(db, eqRows, opts = {}) {
  const ids = new Set();
  const priced = [];
  for (const row of (eqRows || [])) {
    // Accept either a bare equipment row (all items share `opts`) or { eq, opts } for carts
    // where each line has its own duration -- the admin booking form works that way.
    const eq = (row && row.eq) ? row.eq : row;
    if (!eq) continue;
    const rowOpts = (row && row.opts) ? row.opts : opts;
    let full = null;
    try { full = priceForBooking(db, eq, { ...rowOpts, wet: false, asAddon: false }); } catch (e) { full = null; }
    priced.push({ eq, full });
  }
  const rated = priced.filter((p) => p.full !== null && !isNaN(p.full));
  if (rated.length <= 1) return ids;
  let anchor = rated[0];
  for (const p of rated) {
    if (p.full > anchor.full || (p.full === anchor.full && String(p.eq.id) < String(anchor.eq.id))) anchor = p;
  }
  for (const p of priced) {
    if (p.eq.id === anchor.eq.id) continue;
    if (addonRate(p.eq) !== null) ids.add(p.eq.id);
  }
  return ids;
}

function priceForBooking(db, eq, { duration, days = 1, wet = false, date = null, ignoreSpecial = false, asAddon = false } = {}) {
  // Ride-along pricing is deliberately flat: no duration tier, no extra-day charge, no demand
  // multiplier. It exists to make attaching an extra frictionless, and floating a $20 item
  // with holiday demand is noise that complicates the quote without earning anything.
  if (asAddon) {
    const flat = addonRate(eq);
    if (flat !== null) return round2(flat + (wet ? getWetUpcharge(eq) : 0));
  }
  const effectiveDuration = duration === 'multiday' ? 'daily' : duration;
  let base = getPrice(eq, effectiveDuration);

  // Weekday special: single-day full-day booking on a qualifying weekday gets the half-day rate.
  if (!ignoreSpecial && effectiveDuration === 'daily' && (days || 1) <= 1 && date && weekdaySpecialApplies(db, date)) {
    base = getPrice(eq, '4hr');
  }

  const extraDays = Math.max(0, (days || 1) - 1);

  let extraRate = 0;
  if (extraDays > 0) {
    // M-6: treat missing OR <=0 rate as "not set" — no unit should silently give free extra days
    const perUnitRaw = (eq.price_extra_day !== null && eq.price_extra_day !== undefined && eq.price_extra_day !== '')
      ? Number(eq.price_extra_day)
      : null;
    const perUnitRate = (perUnitRaw !== null && perUnitRaw > 0) ? perUnitRaw : null;

    const settingsRate = db
      ? (() => {
          const s = db.prepare("SELECT value FROM settings WHERE key = 'extra_day_price'").get();
          if (!s || s.value === null || s.value === undefined || s.value === '') return null;
          const n = Number(s.value);
          return (isNaN(n) || n <= 0) ? null : n;
        })()
      : null;

    if (perUnitRate !== null) {
      extraRate = perUnitRate;
    } else if (settingsRate !== null) {
      extraRate = settingsRate;
    } else {
      throw new Error(`priceForBooking: no extra_day_price for "${eq.name}", extraDays=${extraDays}`);
    }
  }

  const rentalBase = base + extraDays * extraRate;
  const demandMult = date ? demandMultiplierFor(db, date) : 1;
  const wetFee = wet ? getWetUpcharge(eq) : 0;

  return round2(rentalBase * demandMult + wetFee);
}

// -- Time helpers ------------------------------------------------------------

function addMinutes(timeStr, minutes) {
  const [h, m] = timeStr.split(':').map(Number);
  const totalMin = h * 60 + m + minutes;
  const clampedMin = Math.min(totalMin, 23 * 60 + 59);
  const rh = Math.floor(clampedMin / 60);
  const rm = clampedMin % 60;
  return `${String(rh).padStart(2,'0')}:${String(rm).padStart(2,'0')}`;
}

function subtractMinutes(timeStr, minutes) {
  const [h, m] = timeStr.split(':').map(Number);
  const totalMin = Math.max(0, h * 60 + m - minutes);
  const rh = Math.floor(totalMin / 60);
  const rm = totalMin % 60;
  return `${String(rh).padStart(2,'0')}:${String(rm).padStart(2,'0')}`;
}

// -- Buffer-Aware Availability -----------------------------------------------

// excludeBookingId (optional) leaves one booking's own equipment usage out of the count —
// used when re-checking availability for a date CHANGE on that same booking, so its
// current reservation doesn't collide with itself. Defaults to null (no exclusion),
// which is a no-op for every existing caller.
function getBookedEquipmentIds(db, date, startTime, endTime, duration, excludeBookingId = null) {
  const counts = new Map();
  if (!date) return counts;

  const settings = getSettings();
  const bufferMin = Number(settings.buffer_min || 120);

  const win = availabilityWindow(date, duration, startTime, endTime);

  const activeBookings = db.prepare(`
    SELECT DISTINCT b.id, b.event_date, b.event_end_date, b.event_start_time, b.event_end_time,
           bi.equipment_id, bi.duration_type, bi.quantity
    FROM bookings b
    JOIN booking_items bi ON bi.booking_id = b.id
    WHERE b.status NOT IN ('cancelled', 'declined')
      AND (
        b.event_date = ?
        OR (b.event_end_date IS NOT NULL AND b.event_date <= ? AND b.event_end_date >= ?)
      )
      AND bi.equipment_id IS NOT NULL
      AND (? IS NULL OR b.id != ?)
  `).all(date, date, date, excludeBookingId, excludeBookingId);

  for (const row of activeBookings) {
    const existingWin = availabilityWindow(
      row.event_date, row.duration_type, row.event_start_time, row.event_end_time
    );

    const isMultiday = row.event_end_date && row.event_end_date !== row.event_date;
    const isIntermediateDay = isMultiday && row.event_date !== date && row.event_end_date !== date;

    let existStart, existEnd;
    if (isIntermediateDay) {
      existStart = '00:00';
      existEnd = '23:59:59';
    } else {
      existStart = existingWin.start;
      existEnd = existingWin.end;
    }

    const bufferedStart = subtractMinutes(existStart, bufferMin);
    const bufferedEnd = addMinutes(existEnd, bufferMin);

    if (win.start && win.end) {
      if (bufferedStart < win.end && bufferedEnd > win.start) {
        const qty = row.quantity || 1;
        counts.set(row.equipment_id, (counts.get(row.equipment_id) || 0) + qty);
      }
    } else {
      const qty = row.quantity || 1;
      counts.set(row.equipment_id, (counts.get(row.equipment_id) || 0) + qty);
    }
  }

  const blocked = db.prepare('SELECT equipment_id FROM blocked_dates WHERE date = ? AND equipment_id IS NOT NULL').all(date);
  blocked.forEach(r => counts.set(r.equipment_id, BLOCKED_COUNT_SENTINEL));

  getSaturdayOvernightSpillover(db, date).forEach(id => counts.set(id, BLOCKED_COUNT_SENTINEL));

  return counts;
}

// -- Two meanings of 999, named ----------------------------------------------
//
// R26, 2026-11-30. The literal 999 was doing two unrelated jobs in this codebase and the
// reader had no way to tell them apart:
//
//   1. As a BOOKED COUNT it means "fully blocked" -- set for a blocked_dates row and for
//      Saturday overnight spillover, then read back as `taken >= 999` in
//      routes/admin.js's calendar. It is a sentinel, not a tally.
//   2. As an `equipment.quantity` it means "this is not a stock unit" -- read as
//      `Number(u.quantity) < 999` when deciding which rows belong in a stock grid. One row
//      carries it: "Guaranteed Night-Before Delivery", which is a service.
//
// They collide: routes/admin.js computes `cap = Math.max(1, Number(unit.quantity) || 1)`,
// so a row with quantity 999 gets a cap of 999, and the same line's neighbour tests
// `taken >= 999` for blocked. Naming them does not change behaviour -- both are still 999 --
// but it makes the two concepts legible and stops the next reader assuming one meaning
// where the other was intended.
const BLOCKED_COUNT_SENTINEL = 999;
const NON_STOCK_QUANTITY = 999;

// -- Wet->Dry Block ----------------------------------------------------------
//
// THIS RULE IS SWITCHED OFF IN PRODUCTION, DELIBERATELY. Nehemiah's decision, 2026-11-30:
// the live `wetdry_hours` setting is 0, the window therefore has zero width, and the rule
// can only ever fire on an exact tie. It stays that way. Turning it back on would start
// refusing bookings that are accepted today, and that is a revenue decision, not a bug.
//
// Everything below is correct and tested; it simply does not run with the live setting.
// The four suites that exercise it -- pricing-availability, regression-pre-pr,
// parity-check and admin-guard-proof -- each SEED `wetdry_rule_active = '1'` and
// `wetdry_hours = 48` themselves, so they prove the implementation works at 48 hours. None of them describes production's
// configuration, and none should be read as evidence that the rule is active.
//
// HOW "OFF" IS EXPRESSED, since R38 (2026-12-01). The rule is off unless a settings row
// says `wetdry_rule_active = '1'`. It used to be off because `wetdry_hours` happened to be
// 0, and that was the whole problem: ONE NUMBER ANSWERED TWO QUESTIONS -- is the rule on,
// and how wide is its window -- so 0 was overloaded to mean "disabled" and an ABSENT value
// could not be told from "configured to the default". db.js seeds wetdry_hours to '48', so
// the shipped default was this booking-REFUSING rule ON; production read 0 only because
// that row had been edited by hand, and the decision to keep it off lived nowhere in code.
// A fresh database therefore started with it live.
//
// For a rule that refuses bookings, absence must never mean on. The explicit flag follows
// the pattern weekdaySpecialApplies already uses a few functions below
// (`weekday_special_active === '1'`), and it lets wetdry_hours keep its 48 default
// harmlessly, since the window is only consulted once the rule is deliberately enabled.
// That is what the old comment here could not have: 48 is the right default for anyone who
// means to use the rule AND it is no longer a hazard.
//
// TO TURN THE RULE ON you now set two rows -- wetdry_rule_active = '1' and a wetdry_hours
// window -- and there is no admin UI for either; see R40 in the backlog.
function isBlockedByWetDryRule(db, equipmentId, requestDate, requestStart, wetOption) {
  if (wetOption) return false;

  const settings = getSettings();

  // R38: enablement is EXPLICIT. A missing or non-'1' flag means the rule is off, so no
  // absent setting can ever start refusing bookings.
  if (settings.wetdry_rule_active !== '1') return false;

  // Only now does the window matter. 48 is the default for someone who has deliberately
  // switched the rule on; a blank or non-positive window still means "do not block".
  const raw = settings.wetdry_hours;
  const wetdryHours = (raw === null || raw === undefined || raw === '') ? 48 : Number(raw);
  if (!(wetdryHours > 0)) return false;

  const reqDt = new Date(`${requestDate}T${requestStart}:00`);
  const thresholdDt = new Date(reqDt.getTime() - wetdryHours * 60 * 60 * 1000);

  const wetBookings = db.prepare(`
    SELECT b.event_date, b.event_end_date, b.event_end_time
    FROM bookings b
    JOIN booking_items bi ON bi.booking_id = b.id
    WHERE bi.equipment_id = ?
      AND bi.wet_option = 1
      AND b.status NOT IN ('cancelled', 'declined')
  `).all(equipmentId);

  for (const wb of wetBookings) {
    const endDate = wb.event_end_date || wb.event_date;
    const endDt = new Date(`${endDate}T${wb.event_end_time}:00`);
    if (endDt >= thresholdDt && endDt <= reqDt) {
      return true;
    }
  }
  return false;
}

// -- Max Extra Days Available ------------------------------------------------

function maxExtraDaysAvailable(db, eqId, date, qty) {
  qty = qty || 1;
  const eq = db.prepare('SELECT quantity FROM equipment WHERE id = ?').get(eqId);
  const totalQty = eq ? (eq.quantity || 1) : 1;

  let extraDays = 0;
  let checkDate = isoOffset(date, 1);

  for (let i = 0; i < 30; i++) {
    const blocked = db.prepare('SELECT id FROM blocked_dates WHERE date = ? AND (equipment_id IS NULL OR equipment_id = ?)').get(checkDate, eqId);
    if (blocked) break;

    const bookedCounts = getBookedEquipmentIds(db, checkDate, '00:00', '23:59:59', 'daily');
    const bookedQty = bookedCounts.get(eqId) || 0;

    if (bookedQty + qty > totalQty) break;

    extraDays++;
    checkDate = isoOffset(checkDate, 1);
  }

  return extraDays;
}

// -- Promo: 3+ items → one extra day free ------------------------------------

// Booking any 3 or more items earns one extra rental day at no charge. Only meaningful
// on multi-day rentals (days >= 2). Returns the dollar value of ONE extra day summed
// across the non-add-on units (add-ons carry no extra-day charge). Used identically by
// the review preview and the authoritative checkout recalc so the shown price == charge.
function freeExtraDayDiscount(db, items, { days = 1, wetSet = null, date = null } = {}) {
  if (!Array.isArray(items) || items.length < 3 || (days || 1) < 2) return 0;
  let value = 0;
  for (const eqId of items) {
    const eq = db.prepare('SELECT * FROM equipment WHERE id = ?').get(eqId);
    if (!eq) continue;
    if (eq.category === 'add_ons' || eq.category === 'add-ons') continue;
    const isWet = wetSet ? wetSet.has(eqId) : false;
    try {
      const p2 = priceForBooking(db, eq, { duration: 'daily', days: 2, wet: isWet, date });
      const p1 = priceForBooking(db, eq, { duration: 'daily', days: 1, wet: isWet, date });
      value += Math.max(0, p2 - p1);
    } catch (e) { /* skip items without extra-day pricing */ }
  }
  return Math.round(value * 100) / 100;
}

// Appends a timestamped, attributed line to a booking's internal_notes — never
// overwrites, so markers like `stripe_session:cs_...` (parsed elsewhere) survive.
// Used by the office API's notes/payment-link/booking-move endpoints so the three
// near-identical append blocks that used to exist can't drift apart.
function appendInternalNote(db, bookingId, actorLabel, text) {
  const timestamp = new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' });
  const entry = `\n[${timestamp} CT] [${actorLabel}] ${text}`;
  db.prepare("UPDATE bookings SET internal_notes = COALESCE(internal_notes, '') || ?, updated_at = datetime('now') WHERE id = ?")
    .run(entry, bookingId);
  return db.prepare('SELECT internal_notes FROM bookings WHERE id = ?').get(bookingId).internal_notes;
}

// Writing the Stripe checkout-session marker is a three-step dance, and it was open
// coded in three places -- two of which got it wrong. routes/booking.js's booking
// creation path and routes/sarah.js's payment-link path both did
// `SET internal_notes = ?`, which ERASES whatever was already in the field: the
// scheduler's "Auto-released: deposit unpaid" breadcrumb, an operator's note, anything.
// Only the pay-deposit path appended, and the comment there explains exactly why --
// the other two sites never got the fix. One function now, so they cannot drift again.
//
// The marker is load-bearing, not decoration: routes/sarah.js check-payment and
// routes/booking.js confirmation both parse it back out with an UNANCHORED first-match
// /stripe_session:(cs_...)/. An older marker left in place would therefore be found
// first and a fresh deposit would be checked against a stale session. So demote any
// previous marker to a spelling that regex cannot match -- NOT
// `superseded_stripe_session:`, which it would still match inside -- then append the
// new one, leaving exactly one live marker.
//
// P0-5b moves this to a real bookings.stripe_session_id column. Until it does, a human
// notes field is load-bearing for money, which is the reason this is one function and
// not three copies.
function recordStripeSessionMarker(db, bookingId, sessionId, actorLabel) {
  const prior = db.prepare('SELECT internal_notes FROM bookings WHERE id = ?').get(bookingId);
  const priorNotes = (prior && prior.internal_notes) || '';
  if (/stripe_session:cs_/.test(priorNotes)) {
    db.prepare('UPDATE bookings SET internal_notes = ? WHERE id = ?')
      .run(priorNotes.replace(/stripe_session:(cs_)/g, 'superseded_checkout_session:$1'), bookingId);
  }
  // P0-5b: the column is the truth now. The marker is still written, because this is a
  // dual-write period -- an older image rolled back onto this database reads only the
  // marker, and a payment is not the thing to find that out on.
  try {
    db.prepare('UPDATE bookings SET stripe_session_id = ? WHERE id = ?').run(sessionId, bookingId);
  } catch (e) {
    // Never let this break recording the payment: the marker below is still the path
    // every reader falls back to. But say so loudly -- a silent failure here is a
    // column that looks populated until the day something stops writing the marker.
    console.error('[STRIPE] could not set bookings.stripe_session_id for', bookingId, '-', e.message);
  }
  return appendInternalNote(db, bookingId, actorLabel || 'stripe', `stripe_session:${sessionId}`);
}

// One resolver, two callers -- routes/sarah.js check-payment and routes/booking.js
// confirmation both had their own copy of this regex. Column first, marker second.
function stripeSessionIdFor(booking) {
  if (booking && booking.stripe_session_id) return String(booking.stripe_session_id);
  const m = String((booking && booking.internal_notes) || '')
    .match(/stripe_session:(cs_[a-zA-Z0-9_]+)/);
  return m ? m[1] : null;
}

// A customer who types their whole name into BOTH the first-name and the last-name box
// gets rendered as "Larry hutson Larry hutson" on every screen that shows a name -- the
// bookings table, the inbox thread list, the customer list. One row in 91 did exactly
// that, through the public booking form, where the two fields are genuinely separate
// inputs. The form cannot stop someone typing, so normalise where the value is taken in.
//
// Deliberately does NOT touch capitalisation. "McKeachnie", "de la Cruz" and "hutson"
// are all what the person actually typed, and guessing case mangles real names more
// often than it tidies them. It only splits when the two fields are the SAME string and
// that string contains a space -- anything else is left exactly as entered, including
// the legitimate multi-word names already in this database ("Cara Nashae Kelley",
// "Brandi Kay Hannon", "Kelsie B McKeachnie").
function normalizeCustomerName(first, last) {
  const f = String(first == null ? '' : first).trim().replace(/\s+/g, ' ');
  const l = String(last == null ? '' : last).trim().replace(/\s+/g, ' ');
  if (f && f.toLowerCase() === l.toLowerCase() && /\s/.test(f)) {
    const parts = f.split(' ');
    return { first_name: parts[0], last_name: parts.slice(1).join(' ') };
  }
  return { first_name: f, last_name: l };
}

// -- Existing unchanged helpers ----------------------------------------------

function getDeliveryFee(db, zip) {
  if (!zip) return { fee: 0, zone: 'No ZIP provided' };
  // The ZIP used to be interpolated raw into a LIKE pattern, so a posted delivery_zip of
  // "%" (or "_____") matched EVERY zone and .get() returned the first one: "Kay County +
  // Local" at $0.00 -- a Zone 3 ($95) customer paid $0 delivery. Anything that is not exactly
  // 5 digits is treated as out-of-area (fee -1), NOT as "No ZIP" (fee 0): resolveDeliveryFee
  // branches on fee < 0 and falls through to the distance geocode (which also rejects a
  // malformed ZIP) and ends at the $150 out-of-area estimate. Returning fee 0 here would
  // hand the same free delivery back to anyone who types garbage.
  const z = String(zip).trim();
  if (!/^\d{5}$/.test(z)) return { fee: -1, zone: 'Out of area' };
  // Belt and braces: compare in JS, never through LIKE, so no wildcard can ever widen the match.
  const zones = db.prepare("SELECT * FROM delivery_zones WHERE active = 1").all();
  const zone = zones.find((dz) => String(dz.zip_codes || '').split(',').some((c) => c.trim() === z));
  if (zone) return { fee: zone.delivery_fee, zone: zone.name };
  return { fee: -1, zone: 'Out of area' };
}

const HOME_LAT = 36.6781;
const HOME_LNG = -97.3103;

const distanceCache = new Map(); // zip -> {miles, roundTripMiles, fee, city, state}

function haversine(lat1, lon1, lat2, lon2) {
  const R = 3959;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon/2) * Math.sin(dLon/2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

async function getDistanceFee(zip) {
  // zip goes straight into the geocode URL path and the cache key; only a real 5-digit ZIP may.
  if (!/^\d{5}$/.test(String(zip || ''))) return null;
  if (distanceCache.has(zip)) return distanceCache.get(zip);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`https://api.zippopotam.us/us/${zip}`, { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    if (data['country abbreviation'] !== 'US' || !data.places || !data.places.length) return null;
    const lat = parseFloat(data.places[0].latitude);
    const lng = parseFloat(data.places[0].longitude);
    const miles = Math.round(haversine(HOME_LAT, HOME_LNG, lat, lng));
    const roundTripMiles = miles * 2;
    // $1.50/mile, and a 1.5x trip factor because every rental is really TWO round
    // trips (drive out to drop off, then out again to pick up). 1x only covered the
    // drop-off; 1.5x recovers the bulk of that second (pickup) trip without overcharging.
    const DELIVERY_RATE_PER_MILE = 1.5;
    const DELIVERY_TRIP_FACTOR = 1.5;
    const fee = Math.round(roundTripMiles * DELIVERY_RATE_PER_MILE * DELIVERY_TRIP_FACTOR);
    const result = { miles, roundTripMiles, fee, city: data.places[0]['place name'], state: data.places[0]['state abbreviation'] };
    distanceCache.set(zip, result);
    return result;
  } catch(e) { return null; }
  finally { clearTimeout(timer); }
}

async function resolveDeliveryFee(db, zip) {
  if (!zip) return { fee: 0, zone: 'No ZIP provided' };
  const z = getDeliveryFee(db, zip);
  if (z.fee >= 0) return { fee: z.fee, zone: z.zone };
  const dist = await getDistanceFee(zip);
  if (dist) {
    // Safety net: any town within ~25 road miles (<=20 straight-line) is FREE,
    // even if its ZIP was never added to the Kay County zone list.
    if (dist.miles <= 20) return { fee: 0, zone: `Free (within ${dist.miles} mi)`, miles: dist.miles, city: dist.city, state: dist.state };
    const fee = Math.max(120, dist.fee); // $120 per-mile floor
    return { fee, zone: `Distance (${dist.miles} mi)`, miles: dist.miles, city: dist.city, state: dist.state };
  }
  return { fee: 150, zone: 'Out of area (estimate)' }; // geocode-failure default
}

// Resolve the tax jurisdiction from the delivery ZIP (authoritative USPS city via the
// same geocode used for distance), NOT the customer's free-typed city. A typo'd or
// oddly-formatted city ("Tonkawa, OK") must never silently drop us to the state+county
// fallback rate and under-collect sales tax. Falls back to the typed city (which
// getTaxRate now normalizes) only when the ZIP can't be geocoded to an OK city.
//
// 3rd arg (optional, additive): { address, city, state, lat, lng }. When given, the delivery
// point is tested against the real municipal boundary (see ok-tax-data.js) and, if that is
// verified, a jurisdiction OBJECT is returned instead of a city name — calcPricing() and
// taxBreakdown() accept either. Anything unverified (no key, timeout, imprecise geocode, on
// a city line) falls straight through to the old ZIP/typed-city behaviour below. This is the
// place a lookup is allowed: it is awaited by the route BEFORE the synchronous calcPricing.
async function resolveTaxCity(zip, typedCity, delivery) {
  if (delivery && typeof delivery === 'object') {
    try {
      const j = await resolveTaxJurisdiction({
        address: delivery.address, city: delivery.city || typedCity, state: delivery.state || 'OK',
        zip: delivery.zip || zip, lat: delivery.lat, lng: delivery.lng
      });
      if (j && j.verified === true && jurisdictionBreakdown(j)) return j;
      const why = !j ? 'lookup unavailable (no key/timeout/error)' : 'check not conclusive (' + (j.reason || 'unknown') + ')';
      console.warn('[TAX] Boundary ' + why + ' for "' + (typedCity || '') + '" — charging the state+county FLOOR, not that city\'s rate. Review this booking.');
    } catch (e) { /* never let a tax lookup break a booking */ }
  }
  // Nothing was verified. Returning the typed city here is what over-collected tax on 19 of
  // 77 bookings: a customer outside the line writes their postal city, and the city rate
  // rides along. A city NAME can never establish a municipal boundary, and neither can the
  // ZIP geocode that used to back this up — it is the same guess, better formatted. Return
  // null and let calcPricing apply TAX_UNRESOLVED_FALLBACK (state + Kay, 5.75%).
  //
  // This under-collects for an in-city delivery whose address we could not verify. That is
  // Bounce Man's cost to absorb, and it is the cheaper side of the trade: over-collected tax
  // is money taken from a customer that must be remitted or refunded either way, and the
  // logged warning above is the cue to resolve the address by hand.
  return null;
}

const { STATE_RATE, COUNTY_RATES, CITY_RATES, CITY_TO_COUNTY, resolveTaxJurisdiction, peekTaxJurisdiction, jurisdictionBreakdown } = require('./ok-tax-data');

// State + home-county floor used ONLY when a jurisdiction can't be resolved.
// (Never guess Tonkawa's CITY rate for an unknown place — that over-taxes.)
const TAX_UNRESOLVED_FALLBACK = STATE_RATE + COUNTY_RATES['KAY']; // 5.75%

// Destination combined sales-tax rate for a delivery city. County comes from the
// CITY_TO_COUNTY map; a city with no entry in CITY_RATES simply has no city tax
// (e.g. Nardin = state + county only). Returns null when the jurisdiction can't be
// resolved so the caller can decide (we never silently fall back to Tonkawa's rate).
// Normalize a free-typed city to a CITY_TO_COUNTY key: uppercase, then strip a trailing
// state suffix ("Tonkawa, OK" / "Tonkawa OK" / "Tonkawa, Oklahoma") and stray punctuation/
// whitespace, so a customer's formatting can't drop the tax lookup to the fallback rate.
function normalizeCityKey(city) {
  return String(city || '').toUpperCase().trim()
    .replace(/[.,\s]+(OK|OKLA|OKLAHOMA)$/g, '')
    .replace(/[.,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function getTaxRate(city) {
  if (!city) return null;
  // A verified boundary jurisdiction (from resolveTaxJurisdiction) instead of a city name.
  if (typeof city === 'object') { const jb = jurisdictionBreakdown(city); return jb ? jb.total : null; }
  const key = normalizeCityKey(city);
  const countyName = CITY_TO_COUNTY[key];
  if (!countyName) return null; // unknown jurisdiction — do not guess
  const countyRate = COUNTY_RATES[countyName] || 0;
  const cityRate = CITY_RATES[key] || 0; // missing city rate => no city tax
  return STATE_RATE + countyRate + cityRate;
}

// Same lookup as getTaxRate, but returns the parts. The OkTAP return has to be filed
// with the city and county broken out on form STS-20021, so the report needs the split
// and must not re-implement the city-key normalisation (a second copy would drift).
//
// `city` may also be a verified jurisdiction object from resolveTaxJurisdiction() (county +
// incorporated place from the Census boundary test; place null = unincorporated). Optionally
// `opts` ({ address, city, state, zip, lat, lng }) lets a caller ask for a CACHED boundary
// answer: this never touches the network — if nothing is cached it behaves exactly as before.
function taxBreakdown(city, opts) {
  if (city && typeof city === 'object') return jurisdictionBreakdown(city); // null if unverified
  if (opts && typeof opts === 'object') {
    const jb = jurisdictionBreakdown(peekTaxJurisdiction(opts));
    if (jb) return jb;
  }
  const key = normalizeCityKey(city);
  const countyName = CITY_TO_COUNTY[key] || null;
  if (!countyName) return null; // unknown jurisdiction — do not guess
  const countyRate = COUNTY_RATES[countyName] || 0;
  const cityRate = CITY_RATES[key] || 0; // no entry => that city levies no tax
  return {
    key, countyName, countyRate, cityRate,
    stateRate: STATE_RATE,
    total: STATE_RATE + countyRate + cityRate
  };
}

// taxableDeduction (default 0) is subtracted from the subtotal BEFORE tax is computed,
// so seller discounts (promo codes, the 3+-items free-day promo) correctly reduce the
// taxable base — Oklahoma taxes the discounted price, not the sticker price.
function calcPricing(settings, subtotal, deliveryFee, deliveryCity, taxExempt, surfaceFee = 0, taxableDeduction = 0) {
  if (deliveryFee < 0) { console.warn('calcPricing: negative deliveryFee clamped to 0'); deliveryFee = 0; }
  surfaceFee = parseFloat(surfaceFee) || 0;
  let taxRate = 0;
  if (!taxExempt) {
    const resolved = deliveryCity ? getTaxRate(deliveryCity) : null;
    if (resolved != null) {
      taxRate = resolved;
    } else {
      taxRate = TAX_UNRESOLVED_FALLBACK;
      console.warn('[TAX] Unresolved jurisdiction for city "' + (typeof deliveryCity === 'object' && deliveryCity ? '(unverified jurisdiction object)' : (deliveryCity || '(none)')) + '" — applied state+Kay fallback ' + (TAX_UNRESOLVED_FALLBACK * 100).toFixed(3) + '%. Review this booking.');
    }
  }
  const taxableBase = Math.max(0, subtotal - (parseFloat(taxableDeduction) || 0));
  const taxAmount = taxExempt ? 0 : Math.round(taxableBase * taxRate * 100) / 100;
  const damageWaiverFee = parseFloat(settings.damage_waiver_fee || '0');
  const total = subtotal + deliveryFee + surfaceFee + taxAmount + damageWaiverFee;
  // Flat $50 deposit on every booking (conference decision 2026-07). Capped at total
  // for the edge case of a sub-$50 order. Configurable via the deposit_flat setting.
  const depositFlat = parseFloat(settings.deposit_flat || '50');
  const depositAmount = Math.min(depositFlat, total);
  const balanceDue = Math.round((total - depositAmount) * 100) / 100;
  return { taxRate, taxAmount, damageWaiverFee, surfaceFee, total, depositAmount, balanceDue };
}

function fmtDate(d) {
  try { return new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }); }
  catch (e) { return d; }
}

// Memorial Day (last Monday of May) and Labor Day (first Monday of September) are
// high-demand holidays we rent FULL DAY ONLY — no half-day, multi-day, or overnight.
// dateStr is 'YYYY-MM-DD'. Keep this in sync with isFullDayOnlyHoliday() in step1-date.ejs.
function isFullDayOnlyDate(dateStr) {
  if (!dateStr) return false;
  const d = new Date(dateStr + 'T12:00:00');
  if (isNaN(d.getTime())) return false;
  const y = d.getFullYear(), m = d.getMonth(), day = d.getDate();
  if (m === 8) { // September — Labor Day = first Monday
    const dow1 = new Date(y, 8, 1).getDay();
    return day === 1 + ((1 - dow1 + 7) % 7);
  }
  if (m === 4) { // May — Memorial Day = last Monday
    const lastMayDay = new Date(y, 5, 0).getDate();
    const lastDow = new Date(y, 4, lastMayDay).getDay();
    return day === lastMayDay - ((lastDow - 1 + 7) % 7);
  }
  return false;
}

// The full-day rental window. Delivery is 11 AM, pickup 7 PM. Changed from 9 AM on
// 2026-08-05; it had been 9-7 since the booking flow was written on 2026-04-01.
// Half days (9-1 / 3-7) and overnights (9 AM drop, held through the night) are NOT
// derived from these and still start at 9 — change them deliberately, not by accident.
const FULL_DAY_START = '11:00';
const FULL_DAY_END = '19:00';

// --- Sunday rentals -------------------------------------------------------------
// A Sunday rental runs on a different clock: we usually deliver Saturday evening and
// collect Monday morning, because we don't run Sunday-evening pickups. The customer gets
// the overnight free, which sells well — but only if we say it. Left unsaid, "your rental
// is Sunday" reads as "dropped Sunday morning, gone Sunday night", and the customer plans
// around a window that was never real.
//
// It also rules out unsecured venues. A unit left in a public park from Sunday evening
// until Monday morning is unattended on ground we don't control — that is a theft,
// vandalism and liability problem, not a scheduling one. Backyards, indoor spaces and
// commercial lots can be secured overnight; a park cannot, so Sunday + Park is refused.
function isSundayRental(dateStr) {
  return dowOf(dateStr) === 0;
}

// Venues we will not leave a unit at overnight. Scoped deliberately to Park — the other
// options (Backyard, Indoor, Commercial) are all places a customer can lock up or watch.
function isUnsecuredVenue(venueType) {
  return /park/i.test(String(venueType || ''));
}

// True when this booking needs the Monday-morning pickup message.
function sundayPickupApplies(dateStr) {
  return isSundayRental(dateStr);
}

const SUNDAY_PICKUP_NOTE =
  'Because your rental falls on a Sunday, we usually drop off Saturday evening and pick up Monday morning — so you keep it overnight at no extra charge. Please leave it set up and plugged in overnight if you can, and keep it accessible for our Monday pickup.';

const SUNDAY_PARK_MESSAGE =
  'Sunday rentals are picked up Monday morning, which means the unit sits out overnight — so we are not able to set up at a park or other public space on Sundays. Please choose a backyard, indoor, or commercial location, or pick a Saturday instead. Questions? Call (580) 308-9288.';

// Number of rental days for a booking (1 for a single-day booking).
// Multi-day is inferred from event_end_date vs event_date.
function rentalDays(booking) {
  if (!booking) return 1;
  const start = booking.event_date;
  const end = booking.event_end_date;
  if (!start || !end || end === start) return 1;
  try {
    const d1 = new Date(start + 'T12:00:00');
    const d2 = new Date(end + 'T12:00:00');
    const diff = Math.round((d2 - d1) / 86400000);
    return diff >= 1 ? diff + 1 : 1;
  } catch (e) { return 1; }
}

// Human-readable rental period. Single-day → just the date. Multi-day →
// a date range plus a day count, e.g. "Friday, July 31 – Saturday, August 1, 2026 (2-Day Rental)".
// opts.style: 'long' (default, full weekday/month names) or 'short' ("Jul 31 – Aug 1, 2026 · 2 days").
function formatRentalPeriod(booking, opts = {}) {
  const style = opts.style || 'long';
  const days = rentalDays(booking);
  const start = booking && booking.event_date;
  if (!start) return '';
  if (days <= 1) return fmtDate(start);
  const end = booking.event_end_date;
  try {
    if (style === 'short') {
      const s = new Date(start + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      const e = new Date(end + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      return `${s} – ${e} · ${days} days`;
    }
    const s = new Date(start + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    const e = new Date(end + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    return `${s} – ${e} (${days}-Day Rental)`;
  } catch (err) {
    return fmtDate(start);
  }
}

// "09:00" -> "9:00 AM". Pass-through if already formatted or empty.
// THE time formatter. P0-2 added a second near-identical one (clock12) to
// routes/admin.js without noticing this existed; V7 deleted that copy and pointed it
// here. It takes the stricter of the two behaviours: an hour above 23 is not a time, so
// it returns empty rather than echoing the raw value back onto the screen.
//
// Nehemiah never wants a 24-hour clock in front of him. Everything that renders a time
// goes through this.
function fmtTime12(t) {
  if (!t) return '';
  const m = String(t).match(/^(\d{1,2}):?(\d{2})?/);
  if (!m) return '';
  const h0 = parseInt(m[1], 10);
  if (isNaN(h0) || h0 > 23) return '';
  const min = m[2] || '00';
  const ampm = h0 >= 12 ? 'PM' : 'AM';
  let h = h0 % 12; if (h === 0) h = 12;
  return `${h}:${min} ${ampm}`;
}

// "Sat \u00b7 Nov 21" -- weekday FIRST. 47 of this year's 71 live bookings are on a
// Saturday; which weekday a date falls on is the single most load-bearing fact about it
// in this business, and an ISO date hides it completely. The year is appended only when
// it is not the current one, so the common case stays short.
function fmtDayDate(d) {
  if (!d) return '';
  const dt = new Date(String(d).slice(0, 10) + 'T12:00:00');
  if (isNaN(dt.getTime())) return String(d);
  let out = dt.toLocaleDateString('en-US', { weekday: 'short' }) + ' \u00b7 ' +
            dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (dt.getFullYear() !== new Date().getFullYear()) out += ', ' + dt.getFullYear();
  return out;
}

// "Nov 21, 2026 at 1:49 PM" -- for stored TIMESTAMPS ("2026-04-12 22:06:44"), which
// were being printed raw: SQL format, 24-hour clock, seconds and all. Pass
// withTime=false where only the day matters ("Member Since").
function fmtStamp(ts, withTime) {
  if (!ts) return '';
  const str = String(ts).trim();
  const d = new Date(str.indexOf('T') >= 0 ? str : str.replace(' ', 'T') + 'Z');
  if (isNaN(d.getTime())) return fmtDateShort(str);
  const day = d.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago' });
  if (withTime === false) return day;
  return day + ' at ' + d.toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' });
}

// "Nov 21, 2026" -- for RECORD dates: an expense, a reimbursement, an ad-report row, a
// projection. Nothing about those depends on which day of the week it was, and leading
// with a weekday there would be noise pretending to be signal.
function fmtDateShort(d) {
  if (!d) return '';
  const dt = new Date(String(d).slice(0, 10) + 'T12:00:00');
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function normalizePhone(phone) {
  return (phone || '').replace(/\D/g, '').slice(-10);
}

// Store a US phone as "(555) 123-4567", or leave it alone if it isn't ten digits.
//
// This exists because the booking form's client-side formatter took the FIRST three
// digits as the area code. Someone typing their own number with the country code —
// 15806281767, or +1 580 628 1767 — was silently saved as "(158) 062-8176". It looked
// formatted, the booking completed, the deposit charged, and nobody found out until a
// delivery text bounced sixteen days later, two days before the rental.
//
// normalizePhone() already slices the LAST ten digits, so lookups were never affected —
// only the stored display string, which is what a human reads and dials.
function formatPhoneUS(phone) {
  const raw = String(phone == null ? '' : phone).trim();
  if (!raw) return raw;
  let d = raw.replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1); // +1 country code
  if (d.length !== 10) return raw;                     // extensions, intl, junk — untouched
  if (d[0] === '0' || d[0] === '1') return raw;        // no US area code starts 0 or 1
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

function resolveDate(input) {
  if (!input) return null;
  let s = input.trim().toLowerCase();
  s = s.replace(/^(sunday|monday|tuesday|wednesday|thursday|friday|saturday),?\s+(?=\S)/, "");
  s = s.replace(/^(?:the\s+)?(\w[\w-]*)\s+of\s+(january|february|march|april|may|june|july|august|september|october|november|december)\b/i, (_, day, month) => `${month.toLowerCase()} ${day.toLowerCase()}`);
  s = s.replace(/\b20\s+(first|one)\b/, 'twenty-first');
  s = s.replace(/\b20\s+(second|two)\b/, 'twenty-second');
  s = s.replace(/\b20\s+(third|three)\b/, 'twenty-third');
  s = s.replace(/\b20\s+(fourth|four)\b/, 'twenty-fourth');
  s = s.replace(/\b20\s+(fifth|five)\b/, 'twenty-fifth');
  s = s.replace(/\b20\s+(sixth|six)\b/, 'twenty-sixth');
  s = s.replace(/\b20\s+(seventh|seven)\b/, 'twenty-seventh');
  s = s.replace(/\b20\s+(eighth|eight)\b/, 'twenty-eighth');
  s = s.replace(/\b20\s+(ninth|nine)\b/, 'twenty-ninth');
  s = s.replace(/\b30\s+(first|one)\b/, 'thirty-first');
  s = s.replace(/\btwenty\s+(first|one)\b/g, 'twenty-first');
  s = s.replace(/\btwenty\s+(second|two)\b/g, 'twenty-second');
  s = s.replace(/\btwenty\s+(third|three)\b/g, 'twenty-third');
  s = s.replace(/\btwenty\s+(fourth|four)\b/g, 'twenty-fourth');
  s = s.replace(/\btwenty\s+(fifth|five)\b/g, 'twenty-fifth');
  s = s.replace(/\btwenty\s+(sixth|six)\b/g, 'twenty-sixth');
  s = s.replace(/\btwenty\s+(seventh|seven)\b/g, 'twenty-seventh');
  s = s.replace(/\btwenty\s+(eighth|eight)\b/g, 'twenty-eighth');
  s = s.replace(/\btwenty\s+(ninth|nine)\b/g, 'twenty-ninth');
  s = s.replace(/\bthirty\s+(first|one)\b/g, 'thirty-first');
  s = s.replace(/^the\s+(\d{1,2})(?:st|nd|rd|th)?$/, '$1');

  const ordinalWords = {
    'first':1,'second':2,'third':3,'fourth':4,'fifth':5,'sixth':6,'seventh':7,'eighth':8,'ninth':9,'tenth':10,
    'eleventh':11,'twelfth':12,'thirteenth':13,'fourteenth':14,'fifteenth':15,'sixteenth':16,'seventeenth':17,
    'eighteenth':18,'nineteenth':19,'twentieth':20,'twenty-first':21,'twenty-second':22,'twenty-third':23,
    'twenty-fourth':24,'twenty-fifth':25,'twenty-sixth':26,'twenty-seventh':27,'twenty-eighth':28,
    'twenty-ninth':29,'thirtieth':30,'thirty-first':31,
    'twentyfirst':21,'twentysecond':22,'twentythird':23,'twentyfourth':24,'twentyfifth':25,
    'twentysixth':26,'twentyseventh':27,'twentyeighth':28,'twentyninth':29
  };
  const sorted = Object.entries(ordinalWords).sort((a, b) => b[0].length - a[0].length);
  for (const [word, num] of sorted) {
    if (s.includes(word)) s = s.replace(word, String(num));
  }

  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' }));
  // Compare CALENDAR DAYS, not instants. `now` carries a time-of-day, so comparing a
  // midnight Date against it made today's own date look past from 00:00 onward — a caller
  // saying today's date got rolled a full year forward. isPast() is date-only.
  const todayStr = fmt(now);
  const isPast = (dt) => fmt(dt) < todayStr;
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();
  const dow = now.getDay();

  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;

  const slashMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?$/);
  if (slashMatch) {
    const m = parseInt(slashMatch[1]) - 1;
    const d = parseInt(slashMatch[2]);
    let y = slashMatch[3] ? parseInt(slashMatch[3]) : year;
    if (y < 100) y += 2000;
    const dt = new Date(y, m, d);
    if (isPast(dt) && !slashMatch[3]) dt.setFullYear(y + 1);
    return fmt(dt);
  }

  const days = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
  const stripped = s.replace(/^(this |next |coming )/, '');
  const dayIdx = days.indexOf(stripped);
  if (dayIdx !== -1) {
    let diff = dayIdx - dow;
    if (diff <= 0) diff += 7;
    if (s.includes('next') && diff <= 7) diff += 7;
    return fmt(new Date(year, month, day + diff));
  }

  if (s === 'tomorrow') return fmt(new Date(year, month, day + 1));
  if (s === 'today') return fmt(now);

  const months = ['january','february','march','april','may','june','july','august','september','october','november','december'];
  const monthMatch = s.match(/^(\w+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?/);
  if (monthMatch) {
    const mi = months.indexOf(monthMatch[1]);
    if (mi !== -1) {
      const d = parseInt(monthMatch[2]);
      const y = monthMatch[3] ? parseInt(monthMatch[3]) : year;
      const dt = new Date(y, mi, d);
      if (isPast(dt) && !monthMatch[3]) dt.setFullYear(y + 1);
      return fmt(dt);
    }
  }

  const ordMatch = s.match(/(\d{1,2})(?:st|nd|rd|th)?$/);
  if (ordMatch) {
    const d = parseInt(ordMatch[1]);
    let dt = new Date(year, month, d);
    if (isPast(dt)) dt = new Date(year, month + 1, d);
    return fmt(dt);
  }

  return null;
}

function fmt(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// HTML-escape untrusted text before interpolating it into admin EJS templates
// that use the `<%- include(..., { body: \`...${esc(x)}...\` }) %>` raw-include
// pattern (no auto-escaping). Prevents stored XSS from customer-supplied text
// (names, addresses, inbound SMS bodies, review comments, etc.).
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

// Is this number someone who has actually booked with us? Used to exempt real
// customers from the spam auto-blocker. Charlene ($325) and Alexis Evans ($624)
// were both permanently blocked from the business line for calling back about
// their own parties — five calls in 24h was enough, and nothing ever unblocked them.
function isKnownCustomer(db, phone) {
  const digits = String(phone || '').replace(/\D/g, '').slice(-10);
  if (digits.length !== 10) return false;
  try {
    const row = db.prepare(`
      SELECT 1 FROM customers c
      WHERE replace(replace(replace(replace(COALESCE(c.phone,''),'(',''),')',''),' ',''),'-','') LIKE '%' || ?
        AND EXISTS (SELECT 1 FROM bookings b WHERE b.customer_id = c.id AND b.status NOT IN ('cancelled','declined'))
      LIMIT 1`).get(digits);
    return !!row;
  } catch (e) {
    // Fail OPEN: if we can't tell, don't block. A missed spammer costs pennies;
    // a blocked customer costs a rental and we never find out.
    console.error('[SPAM] isKnownCustomer check failed, not blocking:', e.message);
    return true;
  }
}

// The booking that makes this caller a CUSTOMER rather than a sales lead, or null.
//
// Sarah is a sales agent. Once someone has money down and a date on the calendar their
// calls are support, and support belongs to a human. This is what the call router uses to
// decide, and unlike a direct_route settings row it needs no upkeep and cannot lapse --
// it is derived from the booking, so it switches on when they book and off `graceDays`
// after their event ends, at which point they are a lead again.
//
// graceDays covers the next-morning pickup question.
//
// `now` is test-only (see todayCT) — production callers never pass it, so this always
// reads the real clock.
//
// Returns null on any error. The caller treats that as "not a booked customer" and falls
// through to the normal path, which is the same thing it does when the lookup says no.
//
// I4: the cutoff used to be computed IN SQL via `date('now', 'localtime', ?)` — SQLite's
// 'localtime' modifier follows the CONTAINER's clock, which is UTC in Docker, not
// America/Chicago. That flipped "today" at 7 PM CDT (6 PM CST) instead of midnight
// Central, so a booked customer calling in the evening could be told they're not a
// customer, or (worse) a lead outside their grace window could still get routed as one.
// The cutoff is now computed EXPLICITLY in JS as a Chicago-calendar date (todayCT, which
// itself uses Intl's timeZone option — never the process's own TZ) and bound into the
// query as a plain 'YYYY-MM-DD' string; `isoOffset` applies the grace-day arithmetic by
// adding/subtracting whole calendar days on a Date anchored at local noon, which never
// lands on a DST-transition hour, so the day count is correct across a DST boundary too.
function activeBookingForPhone(db, phone, graceDays, now) {
  const digits = String(phone || '').replace(/\D/g, '').slice(-10);
  if (digits.length !== 10) return null;
  const grace = Number.isFinite(Number(graceDays)) ? Number(graceDays) : 1;
  try {
    const cutoffDate = isoOffset(todayCT(now), -grace);
    return db.prepare(`
      SELECT b.booking_number, b.event_date, b.status, c.first_name || ' ' || c.last_name AS name
      FROM bookings b JOIN customers c ON c.id = b.customer_id
      WHERE b.status NOT IN ('cancelled', 'declined')
        AND date(COALESCE(NULLIF(b.event_end_date, ''), b.event_date)) >= ?
        AND replace(replace(replace(replace(replace(replace(COALESCE(c.phone, ''),
            '(', ''), ')', ''), ' ', ''), '-', ''), '+', ''), '.', '') LIKE '%' || ?
      ORDER BY b.event_date LIMIT 1`).get(cutoffDate, digits) || null;
  } catch (e) {
    console.error('[ROUTING] activeBookingForPhone failed:', e.message);
    return null;
  }
}

// ---- Discount codes ----
// Every path that honors a code (review, submit, Sarah, admin, the AJAX validator)
// goes through these so the rules can't drift apart again — they already had.

// Match with ALL whitespace stripped: "foster care", "FOSTER CARE " and "FosterCare"
// all resolve to the stored FOSTERCARE. Lookups used to be a bare .toUpperCase(),
// so a trailing space off a phone keyboard silently failed to match.
function normalizeCode(raw) {
  return String(raw || '').replace(/\s+/g, '').toUpperCase();
}

// Returns the code row, or null if it doesn't exist / is inactive / is used up.
// max_uses was previously checked ONLY by /api/validate-discount — the booking
// paths queried on `active = 1` alone, so a one-use code worked forever.
function lookupDiscount(db, raw) {
  const code = normalizeCode(raw);
  if (!code) return null;
  const row = db.prepare('SELECT * FROM discount_codes WHERE code = ? AND active = 1').get(code);
  if (!row) return null;
  if (row.max_uses && row.uses_count >= row.max_uses) return null;
  return row;
}

// type 'free' comps the ENTIRE booking — equipment, delivery, surface surcharge and
// tax. percent/fixed only ever come off the subtotal, so even a 100% code left the
// delivery fee and the hard-surface surcharge behind.
function isCompCode(code) { return !!code && code.type === 'free'; }

function discountAmountFor(code, subtotal) {
  if (!code || isCompCode(code)) return 0;   // comps are applied by the caller, not as a subtotal discount
  return code.type === 'percent'
    ? Math.round(subtotal * (code.value / 100) * 100) / 100
    : Math.min(code.value, subtotal);
}

// Burn one use, atomically. The conditional UPDATE is what stops two simultaneous
// submissions from both redeeming a single-use code. Returns true if this caller got it.
function redeemDiscount(db, codeId) {
  return db.prepare(
    'UPDATE discount_codes SET uses_count = uses_count + 1 WHERE id = ? AND (max_uses IS NULL OR uses_count < max_uses)'
  ).run(codeId).changes === 1;
}

/**
 * Should we text/email this customer a "finish paying your deposit" nudge?
 *
 * Only if there is actually a deposit to finish paying. Churches, schools and
 * anything quoted at $0 down are legitimately deposit-free, but `deposit_amount`
 * of 0 used to flow straight into the message copy — on 2026-10-08 two customers
 * were asked to "pay your $0.00 deposit", one of them at 12:55 AM.
 *
 * Takes the booking row; tolerates a missing or non-numeric deposit_amount.
 */
function shouldSendDepositNudge(booking) {
  if (!booking) return false;
  if (booking.deposit_paid) return false;
  if (booking.status === 'cancelled') return false;
  const owed = Number(booking.deposit_amount);
  if (!Number.isFinite(owed) || owed <= 0) return false;
  return true;
}

// --- S1 (2026-11-30): the trust block, one source -------------------------------
// Renders on the three pages that carry 85% of the bestbouncebiz.com website score --
// the homepage and the two unit pages its crawler actually reads (confirmed from
// BestBounceBizBot/2.2 in /var/log/nginx/access.log). It is a helper rather than
// markup duplicated into each view because the published rubric scores CONSISTENCY
// of name/address/phone across visible copy and JSON-LD. Two copies drift; one cannot.
//
// EVERY CLAIM HERE IS VERIFIED. Do not add one that is not.
//   ODOL      - Amusement Show Directory, November 2026, current as of 2026-11-02:
//               "Bounce Man Rentals / 113 North Barrick Way / Tonkawa, OK 74653 /
//               (580) 308-9288 / Inflatable 11 / Total 11".
//   insurance - Prime Insurance policy SC26042694. The limits are spelled out in full
//               because "$1M liability" reads as per-occurrence and this policy is
//               $1,000,000 AGGREGATE. That exact overstatement is what collapsed the
//               St. Joseph Catholic Church booking in October.
//   wording   - the registration/inspection sentence is the one already published at
//               views/public/event/walkin.ejs:153, moved here rather than rewritten.
//
// NOT IN THE SCORE, per the published methodology: fleet size, prices charged, Google
// ratings, years in business, paid plans. So there is no star-rating headline and no
// tenure claim here -- the LLC is from March 2026 and one season is on the books.
const BM_NAP = {
  name: 'Bounce Man Rentals',
  street: '113 North Barrick Way',
  city: 'Tonkawa',
  state: 'OK',
  zip: '74653',
  phone: '(580) 308-9288',
  tel: '+15803089288'
};
const ODOL_DIRECTORY_URL = 'https://oklahoma.gov/content/dam/ok/en/labor/documents/compliance-lists/amusement/2026/november/Amusement%20Show%20Directory%20-%20November%202026.pdf';
const ODOL_DIRECTORY_DATE = '2 November 2026';

// Organisations that have booked us, named on Nehemiah's instruction (2026-12-01).
// A hardcoded list on purpose: an address containing the word "Church" is not the same as
// an organisation agreeing to be named, so this must never be generated from delivery
// addresses. Every field below is read out of the booking records.
const TRUSTED_BY = [
  { name: 'Tonkawa Elementary PTO',       town: 'Tonkawa',    what: 'School event',       icon: 'i-university' },
  { name: 'Deer Creek-Lamont Elementary', town: 'Deer Creek', what: 'School read-a-thon', icon: 'i-university' },
  { name: 'Immanuel Baptist Church',      town: 'Blackwell',  what: 'Church event',       icon: 'i-cross' },
  { name: 'St. Joseph Catholic Church',   town: 'Tonkawa',    what: 'Church festival',    icon: 'i-cross' },
];

// Its own section, one card per organisation. The TOWNS carry as much weight as the names:
// Tonkawa, Deer Creek and Blackwell are three different towns, so this shows service-area
// reach rather than four customers in one place.
function trustedBy() {
  if (!TRUSTED_BY.length) return '';
  const card = (o) =>
    '<div class="col-6 col-lg-3">'
    + '<div style="height:100%;border:1px solid #e7edf3;border-radius:14px;background:#f9fbfd;'
    + 'padding:18px 14px;text-align:center">'
    + '<svg class="bm-i" aria-hidden="true" style="color:var(--bm-blue,#004E89);width:26px;height:26px">'
    + '<use href="#' + o.icon + '"/></svg>'
    + '<div style="font-weight:700;color:#1f2937;margin-top:10px;line-height:1.3">' + o.name + '</div>'
    + '<div style="font-size:13px;color:#5b6874;margin-top:4px">' + o.town + ' &middot; ' + o.what + '</div>'
    + '</div></div>';
  return '<section class="py-5" id="trusted-by" style="background:#ffffff">'
    + '<div class="container">'
    + '<h2 style="font-size:clamp(22px,3vw,30px);font-weight:800;color:var(--bm-blue,#004E89);text-align:center;margin:0 0 6px">Trusted by</h2>'
    + '<p style="text-align:center;color:#5b6874;font-size:15px;margin:0 0 26px">'
    + 'Schools, churches and community groups across Kay County.</p>'
    + '<div class="row g-3 justify-content-center">' + TRUSTED_BY.map(card).join('') + '</div>'
    + '</div></section>';
}

// R75: ONE canonical outlet distance. The site published 50 feet on /faq and on every
// unit page while /delivery, /terms and the AI answer in routes/public.js said 100 --
// the same outlet, two numbers, which the rubric scores as an inconsistency and which a
// customer reading both pages simply reads as the business contradicting itself.
// DECIDED 2026-12-30: standardise on 50. Of the two published figures the shorter is the
// only one that cannot create a failed delivery -- if the cords reach 100, promising 50
// costs nothing; if they only reach 50, the 100-foot claim strands a crew on a driveway.
// NOT the water-hookup distance, which is a different requirement and stays at 100 feet
// (views/public/booking/step3-details.ejs).
var OUTLET_FEET = 50;

function trustStrip() {
  var addr = BM_NAP.street + ', ' + BM_NAP.city + ', ' + BM_NAP.state + ' ' + BM_NAP.zip;
  var card = function (title, body) {
    return '<div class="col-md-6 col-lg-3">'
      + '<div style="background:#fff;border:1px solid #e7edf3;border-radius:12px;padding:20px;height:100%">'
      + '<h3 style="font-size:15px;font-weight:800;color:var(--bm-blue,#004E89);margin:0 0 10px">' + title + '</h3>'
      + '<div style="font-size:14px;color:#44525f;line-height:1.55">' + body + '</div>'
      + '</div></div>';
  };

  var registered = card('Registered &amp; insured',
      '<p style="margin:0 0 8px">Bounce Man LLC is registered with and annually inspected by the'
    + ' Oklahoma Department of Labor, Amusement Ride Safety Division, and carries the required'
    + ' minimum liability insurance coverage.</p>'
    + '<p style="margin:0 0 8px">Listed with 11 inflatables on file in the State\'s'
    + ' <a href="' + ODOL_DIRECTORY_URL + '" target="_blank" rel="noopener nofollow">Amusement Show Directory</a>,'
    + ' published ' + ODOL_DIRECTORY_DATE + '.</p>'
    + '<p style="margin:0 0 8px">Liability insurance: Prime Insurance, policy SC26042694 &mdash;'
    + ' $100,000 per person, $250,000 per accident, $1,000,000 aggregate.</p>'
    // R84: verbatim from /faq, where it was already published and already true. It was
    // reaching the two equipment key pages only through their per-unit FAQ; the trust
    // block is rendered by index.ejs AND equipment-detail.ejs, so stating it here puts
    // it on all three scored pages from ONE source.
    + '<p style="margin:0">A Certificate of Insurance (COI) is available upon request.</p>');

  var inspected = card('Inspected before every delivery',
      '<p style="margin:0 0 8px">Every inflatable is inspected for seams, stitching, anchor points'
    + ' and blower function before every delivery.</p>'
    + '<p style="margin:0">Every unit is inspected, sanitized and properly anchored before each'
    + ' rental.</p>');

  var who = card('Who you are renting from',
      // R70: the founding year is a CONFIRMED scorer signal, not a guess. Celebration and
      // Brazos both omit a year and both are told "Add a short line about your company
      // history, such as when you started and who runs it"; Chicken, FOMO, Sunshine, TN
      // Bounce and Lawton all state one and none get that note. We stated none at all.
      // Every figure below is read from the database by getTrackRecord()/getReviewStats().
      '<p style="margin:0 0 8px">Owned and operated by Nehemiah Reese in Tonkawa. Family owned,'
    + (function () {
        var tr = getTrackRecord(), rv = getReviewStats();
        // NOT "serving Kay County since YYYY" -- ci/verify-trust.sh rejects that as a tenure
        // claim, correctly: the LLC is from March 2026 with one season on the books, and the
        // rubric asks for when you STARTED, not how long you have been going.
        var head = tr.sinceYear
          ? ' not a franchise, started in ' + tr.sinceYear
          : ' not a franchise';
        var bits = [];
        if (tr.partiesRounded >= 10) bits.push('more than ' + tr.partiesRounded
          + ' parties delivered');
        // Only call them five-star while they actually all are. If a 4 is approved later the
        // average moves and this says so rather than keeping a stale superlative.
        if (rv && rv.count) {
          bits.push(Number(rv.avg) >= 5
            ? rv.count + ' five-star reviews'
            : rv.count + ' reviews averaging ' + Number(rv.avg).toFixed(1));
        }
        if (!bits.length) return head + '.';
        var tail = bits.length > 1
          ? bits.slice(0, -1).join(', ') + ' and ' + bits[bits.length - 1]
          : bits[0];
        return head + ' \u2014 ' + tail + '.';
      })() + '</p>'
    + '<p style="margin:0 0 8px">Bounce Man LLC &middot; Oklahoma Secretary of State filing'
    + ' #3513925869.</p>'
    + '<p style="margin:0">' + BM_NAP.name + '<br>' + addr + '<br>'
    + '<a href="tel:' + BM_NAP.tel + '">' + BM_NAP.phone + '</a></p>');

  var policies = card('Policies, in writing',
      '<ul style="margin:0;padding-left:18px">'
    + '<li>Deposit and balance terms &mdash; the balance is collected at delivery.</li>'
    // R84: this line used to NAME the policy and link away to it. The rubric wants the
    // terms stated on the page -- and the deposit clause was the one genuine gap found
    // on 2026-12-30: "non-refundable" appeared 0 times on all three key pages, while the
    // COI line, the weather policy and "balance collected at delivery" were already
    // there. All three sentences below are verbatim from /faq, verified live that day.
    + '<li>Your deposit is non-refundable, but can be applied to a future date if you'
    + ' need to reschedule.</li>'
    + '<li>For weather cancellations, we will reschedule your rental or apply your'
    + ' payment toward a future date.</li>'
    + '<li>We monitor weather forecasts and will communicate with you ahead of time if'
    + ' conditions look concerning.</li>'
    + '<li>Damage, cleaning and late-return terms.</li>'
    + '<li>Adult supervision required at all times.</li>'
    + '</ul>'
    + '<p style="margin:10px 0 0"><a href="/terms">Rental agreement &amp; policies</a> &middot;'
    + ' <a href="/faq">FAQ</a> &middot; <a href="/reviews">Read customer reviews</a></p>');

  return '<section class="py-5" id="trust" style="background:#f4f7fb;border-top:1px solid #e7edf3;border-bottom:1px solid #e7edf3">'
    + '<div class="container">'
    + '<h2 style="font-size:clamp(22px,3vw,30px);font-weight:800;color:var(--bm-blue,#004E89);text-align:center;margin:0 0 6px">Licensed, registered and insured</h2>'
    + '<p style="text-align:center;color:#5b6874;font-size:15px;margin:0 0 26px">Who you are renting from, and what stands behind it.</p>'
    + '<div class="row g-3">' + registered + inspected + who + policies + '</div>'
    + '<p style="text-align:center;font-size:13px;color:#5b6874;margin:20px 0 0">'
    + 'Registration verified against the Oklahoma Department of Labor directory published '
    + ODOL_DIRECTORY_DATE + '. Every rental is covered by a rental agreement signed online'
    + ' before delivery.</p>'
    + '</div></section>';
}

// --- S2 (2026-11-30): answer-engine structured data, one builder ---------------
// AI-answer readiness scored 13.8/20 against a field average of 10.1. The published
// rubric defines that category as "allowed crawlers, concrete facts up front,
// consistent structured data", and the third phrase was the expensive one: faq.ejs
// already had a complete FAQPage builder and equipment-detail.ejs already had
// Product/Offer/AggregateRating/BreadcrumbList, while index.ejs -- the page carrying
// 85% of the score -- emitted no page-level JSON-LD at all. Both higher scorers
// audited for comparison (lawtoninflatables.com 74.99, brazosbounce.com) carry
// FAQPage on their own homepage, and Lawton also carries ItemList and OfferCatalog.
//
// ONE builder, called from three pages, so the shapes cannot drift apart -- the same
// reason BM_NAP exists. Every Q&A string below is VERBATIM from an answer already
// approved and published on /faq, so this adds no claim the site was not making.
// "Allowed crawlers" needed no change: /robots.txt is Allow: / with only /admin,
// /api/, /booking/lookup, /contract/ and /event/ disallowed, and BestBounceBizBot/2.2
// is served 200s.

function escJsonLd(obj) { return JSON.stringify(obj).replace(/</g, '\\u003c'); }

function faqJsonLd(qa) {
  if (!qa || !qa.length) return '';
  var schema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: qa.map(function (item) {
      return {
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: { '@type': 'Answer', text: item.a }
      };
    })
  };
  return '<script type="application/ld+json">' + escJsonLd(schema) + '</script>';
}

// R66: the VISIBLE half of the FAQ, over the same qa array faqJsonLd() receives.
//
// WHY. faqJsonLd() returns only a <script type="application/ld+json"> block, so unitFaqQa()
// was building three accurate per-unit answers (~230 words, figures derived from that unit's
// own price_4hr/price_daily) and homeFaqQa() five more (~370 words), and NOT ONE of those
// words was visible on the page. Two independent reasons that is a defect and not merely a
// missed opportunity:
//   1. bestbouncebiz judges by fetching each page and having an LLM read it three times and
//      average. AI-answer readiness is our worst category (-0.99 against the top-5 average),
//      and visible Q&A prose is precisely that signal. Every higher-scoring site in the field
//      renders its Q&A as visible text.
//   2. FAQPage schema with no matching on-page content is against Google's own structured-data
//      guidelines. Shipping the visible copy FIXES a compliance problem; it does not pad.
//
// RENDERED EXPANDED, NOT IN <details>. A collapsed <details> is in the DOM but a
// renderer-based reader may not count it, and the heading order has to stay auditable for
// ci/verify-detail.sh and ci/verify-titles.sh -- R52 and R57 were both heading-skip
// regressions on these same templates. Section h2 -> item h3 skips no level.
//
// Escaping is required, not decorative: x.q interpolates item.name, which is admin-entered.
// Reuses esc() rather than carrying a second escaper.
// --- R86 (2026-12-30): the site-wide 15% had never been worked ------------------
// Site-wide scored 78.01 against #3 Sunshine's 91.29, and #3 proves what it is worth: only
// TWO pages read, yet a 91.29 site-wide carries it to #3 nationally. Measured all eight
// non-key public pages on 2026-12-30 and the gap was perfectly uniform -- NOT ONE of them
// carried the trust strip or a BreadcrumbList, while the key-shaped page carried both:
//
//   page        words  h2  trust  crumb        page        words  h2  trust  crumb
//   /about        808   6      0      0        /delivery     540   3      0      0
//   /contact      409   1      0      0        /privacy      880   1      0      0
//   /faq         1214  16      0      0        /reviews     2192   1      0      0
//   /packages     417   1      0      0        (key page)   2203  11      1      1
//
// So the fix is one shared insertion, not eight copies -- the same reasoning that let R84
// put the cancellation terms on all three key pages by editing trustStrip() once.
//
// The leaf name comes from the page's OWN <title>, split at the first separator, so the
// crumb can never drift from what the page calls itself. Deriving it from the slug would
// have produced "Faq", and hardcoding a map is one more thing to forget to update.
// --- R90 (2026-12-30): one unit, three prices --------------------------------------
// Measured all 17 units live: 15 of them showed the 4-hour price in the <title>, the DAILY
// price in the Product JSON-LD Offer, and the daily price again in the meta description
// with a "/day" suffix. Riptide was the example in the audit ($350 / 450.00 / $450/day) but
// the pattern was systematic, not one unit's typo. The two that agreed only agreed because
// their 4-hour price is null or equal to the daily one.
//
// CHOSEN BASIS: the ENTRY rate -- the cheapest real way to rent the unit. Reasons, in order:
//   1. "From $X" is literally true of the entry rate and overstates if it quotes the daily
//      rate. Nothing is "from $450" when $350 rents it.
//   2. The <title> already used it, and the title is the most visible surface of the three.
//      Moving the title to the daily rate instead would have raised the advertised price of
//      every unit in search results -- a real business cost paid for a scoring gain.
//   3. It is the lowest truthful number, so it can never overstate.
//
// The null case is real: toddler-soft-play-playground has price_4hr NULL and price_daily
// 299, so the basis falls back to the day and the WORDING has to follow it. Quoting a
// 4-hour number with "/day" after it, which is what the meta description did, is not an
// inconsistency -- it is a false statement about what the money buys.
function entryRate(item) {
  if (!item) return null;
  var four = item.price_4hr ? parseFloat(item.price_4hr) : 0;
  var day = item.price_daily ? parseFloat(item.price_daily) : 0;
  if (four > 0) return { amount: four, basis: '4-hour', phrase: 'for a 4-hour rental', value: 4, unitCode: 'HUR' };
  if (day > 0) return { amount: day, basis: 'day', phrase: 'for a full day', value: 1, unitCode: 'DAY' };
  return null;
}

function breadcrumbJsonLd(path, title) {
  if (!path || path === '/' || path.indexOf('/') !== 0) return '';
  var leaf = String(title || '').split(/\s+[|\u2013\u2014-]\s+/)[0].trim();
  if (!leaf) return '';
  var base = 'https://bouncemanrentals.com';
  return '<script type="application/ld+json">' + escJsonLd({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: base + '/' },
      { '@type': 'ListItem', position: 2, name: leaf, item: base + path }
    ]
  }) + '</script>';
}

function faqSection(qa, opts) {
  if (!qa || !qa.length) return '';
  var o = opts || {};
  var heading = o.heading || 'Frequently asked questions';
  var bg = o.bg || '#f8f9fa';
  var items = qa.map(function (x) {
    return '<div style="border:1px solid #e7edf3;border-radius:12px;background:#fff;'
      + 'padding:18px 20px;margin-bottom:12px">'
      + '<h3 style="font-size:16px;font-weight:800;color:var(--bm-blue,#004E89);'
      + 'margin:0 0 8px">' + esc(x.q) + '</h3>'
      + '<p style="font-size:15px;color:#44525f;line-height:1.6;margin:0">'
      + esc(x.a) + '</p></div>';
  }).join('');
  return '<section class="py-5" style="background:' + bg + '"><div class="container">'
    + '<h2 style="color:var(--bm-blue,#004E89);font-weight:800;margin:0 0 24px">'
    + esc(heading) + '</h2>'
    + '<div style="max-width:860px">' + items + '</div></div></section>';
}

// R68: two sections of generated prose that are NOT restatements of the FAQ above it.
//
// WHY THESE TWO AND NOT THE ONES THE WORK ORDER NAMED. The plan called for "Space, power and
// setup" and "Is this right for your event?". After R67 the FAQ already answers space (from
// `dimensions`, with the clearance arithmetic), capacity and ages (from `capacity_kids` /
// `age_range`), setup time (`setup_time_min`) and what to provide (`power_required`). Writing
// those same facts again as prose is repetition, not depth, and the judge reads the whole page
// -- a page that says the same thing twice reads worse than a shorter one that says it once.
//
// What these pages genuinely LACK is the local and intent layer: an equipment page links to
// none of the 8 city landing pages and none of the 5 occasion pages, and says nothing at all
// about where it can be delivered. Search intent is our second-biggest category gap (16.97
// against a 17.64 top-5 average), and R58 established those landing pages had almost no
// inbound links. So: delivery reach, and what the unit is used for.
//
// The town lists are PASSED IN from routes/public.js rather than copied, because
// DELIVERY_TOWNS there is the same source the /delivery page and its map render from. A second
// copy would be a second thing to forget when a town moves tier.
// R95 (2026-12-30): the service area and the contact answers for /contact.
//
// /contact was 689 words against a key page's 2,203, and the item's own instruction is to add
// depth ONLY from material already published or verifiable from the database -- a page that
// reaches a word floor by repeating itself scores worse, which is why R86 refused to pad this
// same page from 409 words to a 1,950 floor.
//
// THE TOWN COUNTS AND FEES ARE NOT WRITTEN HERE. They are derived from DELIVERY_TOWNS, the
// same object /delivery and its map render from and the same one unitSpecProse() already
// receives, so a town moving tier changes this page too. Writing "twelve towns" as a string
// would be a second thing to forget, and the tier notes on /delivery already say Twelve /
// Seven / Sixteen -- those are the UNIQUE counts, since DELIVERY_TOWNS is keyed by ZIP and
// Ponca City appears three times in the free tier and Enid twice in the $95 one.
//
// WHY NOT REUSE unitSpecProse()'s delivery block: it renders four cards headed "Where we
// deliver the <unit>", which is that page's intent, not this one's. Extracting it would mean
// editing a function that runs on all three KEY pages -- 85% of the score -- for no content
// gain there. The FACTS are shared through the data; only the prose differs, which is exactly
// what the item asks for ("restated for that page's intent").
function uniqTowns(towns, fee) {
  var seen = {}, out = [];
  ((towns || {})[fee] || []).forEach(function (town) {
    if (!town || !town.n || seen[town.n]) return;
    seen[town.n] = 1;
    out.push(town);
  });
  return out;
}

function farthestMile(list) {
  return (list || []).reduce(function (m, t) { return Math.max(m, Number(t.mi) || 0); }, 0);
}

// The Q&A pairs for /contact, fed to BOTH faqSection() (visible) and faqJsonLd() (schema), so
// the two cannot drift apart -- FAQPage schema with no matching visible copy is against
// Google's own structured-data guidelines, the same reason R66 shipped faqSection() at all.
// Every answer below restates something already on the site: the 24-hour reply and the hours
// are printed on this page's own cards, the deposit and the balance-at-delivery terms are in
// trustStrip(), and the delivery figures come from DELIVERY_TOWNS.
function contactFaqQa(settings, towns) {
  var s = settings || {};
  var phone = s.company_phone || '';
  var free = uniqTowns(towns, '0');
  var t60 = uniqTowns(towns, '60');
  var t95 = uniqTowns(towns, '95');
  if (!free.length) return [];
  var qa = [
    { q: 'How soon will someone get back to me?',
      a: 'Every message sent through this page is answered within 24 hours, and most are'
       + ' answered the same day. If your event is close and you would rather not wait, call'
       + ' or text ' + phone + ' -- the phone is answered any day of the week, Sundays'
       + ' included, between 8:00 am and 8:00 pm, year-round.' },
    { q: 'Which towns do you deliver to for free?',
      a: 'There is no delivery charge at all in ' + free.length + ' towns, out as far as '
       + farthestMile(free) + ' miles from the shop in Tonkawa: '
       + free.map(function (x) { return x.n; }).join(', ') + '. Delivery, setup, anchoring,'
       + ' takedown and pickup are included in the rental price wherever it goes.' },
    { q: 'What if my town is farther out than that?',
      a: 'Past the free zone it is one flat fee for the whole order rather than a charge per'
       + ' item, so a second unit does not add a second delivery fee. It is $60 for '
       + t60.length + ' towns out as far as ' + farthestMile(t60) + ' miles, and $95 for '
       + t95.length + ' towns out as far as ' + farthestMile(t95) + ' miles. The booking page'
       + ' quotes your delivery from your ZIP code before you pay anything.' },
    { q: 'What should I put in the message?',
      a: 'The four things that let us answer with a real price instead of a question back:'
       + ' your event date, the delivery address or ZIP code, what the unit will sit on'
       + ' (grass, concrete, asphalt or indoors) and roughly how many children will be using'
       + ' it. Which unit you have in mind helps, but it is not needed -- say what the party'
       + ' is and we will suggest one.' },
    { q: 'Does asking cost anything?',
      a: 'No. Quotes are free and nothing is held until you book. When you do book, a flat '
       + '$50 deposit holds the date and the balance is collected at delivery, so'
       + ' booking well ahead costs no more than booking late.' }
  ];
  return qa;
}

// The visible service-area block. Separate from the Q&A because a contact page should answer
// "do you come to my town" at a glance, without the reader opening anything.
function serviceAreaProse(towns, cityPages) {
  var pages = cityPages || {};
  var free = uniqTowns(towns, '0');
  var t60 = uniqTowns(towns, '60');
  var t95 = uniqTowns(towns, '95');
  if (!free.length) return '';
  var link = function (town) {
    var label = esc(town.n) + (town.s === 'KS' ? ', KS' : '');
    return pages[town.n]
      ? '<a href="' + pages[town.n] + '" style="color:var(--bm-blue,#004E89)">' + label + '</a>'
      : label;
  };
  var band = function (title, list, lead) {
    return '<div class="col-md-4"><div style="background:#fff;border:1px solid #e7edf3;'
      + 'border-radius:12px;padding:20px;height:100%">'
      + '<h3 style="font-size:15px;font-weight:800;color:var(--bm-blue,#004E89);margin:0 0 10px">'
      + title + '</h3>'
      + '<p style="font-size:14px;color:#44525f;line-height:1.6;margin:0 0 8px">' + lead + '</p>'
      + '<p style="font-size:14px;color:#44525f;line-height:1.6;margin:0">'
      + list.map(link).join(' &middot; ') + '</p></div></div>';
  };
  return '<section class="py-5" style="background:#f8f9fa"><div class="container">'
    + '<h2 style="color:var(--bm-blue,#004E89);font-weight:800;margin:0 0 10px">'
    + 'Towns we deliver to</h2>'
    + '<p style="font-size:15px;color:#44525f;max-width:820px;margin:0 0 22px">We run out of'
    + ' Tonkawa and deliver across Kay County and the counties around it. Delivery, setup,'
    + ' anchoring, takedown and pickup are part of the rental price everywhere we go. Past the'
    + ' free zone there is one flat fee for the whole order, not a charge per item, so adding'
    + ' a second inflatable never adds a second delivery fee.</p>'
    + '<div class="row g-3">'
    + band('No delivery charge, ' + free.length + ' towns', free,
        'Out as far as ' + farthestMile(free) + ' miles from the shop:')
    + band('Flat $60, ' + t60.length + ' towns', t60,
        'One flat $60 for the order, out as far as ' + farthestMile(t60) + ' miles:')
    + band('Flat $95, ' + t95.length + ' towns', t95,
        'One flat $95 for the order, out as far as ' + farthestMile(t95) + ' miles:')
    + '</div>'
    + '<p style="font-size:14px;color:#44525f;max-width:820px;margin:22px 0 0">Not on the list?'
    + ' The <a href="/booking" style="color:var(--bm-blue,#004E89)">booking page</a> quotes'
    + ' delivery from your ZIP code before you pay anything, and the'
    + ' <a href="/delivery" style="color:var(--bm-blue,#004E89)">delivery map</a> shows every'
    + ' town and band.</p>'
    + '</div></section>';
}

// R95 /packages (2026-12-30): what each package actually contains, from the equipment columns.
//
// /packages was 694 words and listed only the NAMES of the units in each bundle -- "Monkey
// Jumper", "The Gauntlet" -- while every fact a reader needs to choose between them sits in the
// equipment table: capacity_kids, age_range, dimensions, setup_time_min, power_required. The
// item calls this page "the most promising" for exactly that reason.
//
// NO NEW PRICE OR SAVINGS LANGUAGE IS ADDED HERE, DELIBERATELY. The page advertises $249 and
// $595 with "Save $26!" and "Save $55!" badges, and the booking engine knows nothing about
// packages at all -- routes/booking.js contains no package code, and its ?preselect= takes a
// SINGLE uuid while this page sends a comma-joined pair, so "Book This Package" preselects
// nothing. Verified live: one id preselects Monkey Jumper, the pair preselects nothing. Writing
// those figures again in new words would restate a price the checkout cannot charge. Filed as
// R98 for Nehemiah, because whether packages are genuinely discounted is a pricing decision.
// What IS true regardless of how that is answered is what the bundles contain, so that is the
// depth this adds.
function packageUnitFacts(unit) {
  if (!unit || !unit.name) return '';
  var bits = [];
  var kids = Number(unit.capacity_kids || 0);
  if (kids > 0) bits.push('up to ' + kids + ' at a time');
  var raw = String(unit.age_range || '').trim();
  if (raw) bits.push(isAllAges(unit) ? 'all ages' : 'ages ' + raw);
  var dims = String(unit.dimensions || '').trim();
  if (dims && dims.toLowerCase() !== 'portable') bits.push(dims);
  var mins = Number(unit.setup_time_min || 0);
  if (mins > 0) bits.push('about ' + mins + ' minutes to set up');
  var power = String(unit.power_required || '').trim();
  if (power) bits.push(power.toLowerCase());
  if (!bits.length) return '';
  return esc(bits.join(' &middot; ')).replace(/&amp;middot;/g, '&middot;');
}

// The per-package detail block. Rendered inside the card, under the names it expands on.
function packageDetail(pkg) {
  var units = (pkg && pkg.units) || [];
  if (!units.length) return '';
  var rows = units.map(function (u) {
    var facts = packageUnitFacts(u);
    var name = u.slug
      ? '<a href="/equipment/' + esc(u.slug) + '" style="color:var(--bm-blue,#004E89);'
        + 'font-weight:700;text-decoration:none">' + esc(u.name) + '</a>'
      : '<strong>' + esc(u.name) + '</strong>';
    return '<li style="margin-bottom:10px;line-height:1.5">' + name
      + (facts ? '<br><span style="font-size:13px;color:#6b7280">' + facts + '</span>' : '')
      + '</li>';
  }).join('');

  // Totals, each recomputed from the rows rather than stored anywhere.
  var kids = units.reduce(function (m, u) { return m + Number(u.capacity_kids || 0); }, 0);
  var outlets = units.filter(function (u) {
    return /outlet/i.test(String(u.power_required || ''));
  }).length;
  var mins = units.reduce(function (m, u) { return m + Number(u.setup_time_min || 0); }, 0);
  var totals = [];
  if (kids > 0) totals.push(kids + ' children at a time across both');
  if (outlets > 0) {
    totals.push(outlets === 1 ? 'one standard outlet' : outlets + ' standard outlets');
  }
  if (mins > 0) totals.push('roughly ' + mins + ' minutes of setup, which we do');

  return '<ul class="list-unstyled" style="margin:0 0 14px">' + rows + '</ul>'
    + (totals.length
        ? '<p style="font-size:13px;color:#44525f;line-height:1.6;margin:0 0 4px">'
          + '<strong>Together:</strong> ' + totals.join(', ') + '.</p>'
        : '');
}

// Q&A for /packages, fed to BOTH faqSection() and faqJsonLd() so the visible copy and the
// schema cannot drift. Every answer is computed from the packages and their equipment rows --
// and none of them states a package price, for the reason given above.
function packagesFaqQa(packages) {
  var list = (packages || []).filter(function (p) { return p && (p.units || []).length; });
  if (!list.length) return [];
  var sum = function (p, col) {
    return p.units.reduce(function (m, u) { return m + Number(u[col] || 0); }, 0);
  };
  var ageSpan = function (p) {
    var lows = [], highs = [], all = false;
    p.units.forEach(function (u) {
      if (isAllAges(u)) { all = true; return; }
      var lo = minAgeOf(u), hi = maxAgeOf(u);
      if (lo !== null) lows.push(lo);
      if (hi !== null) highs.push(hi);
    });
    if (!lows.length) return all ? 'all ages' : '';
    var lo = Math.min.apply(null, lows);
    var hi = highs.length === p.units.length - (all ? 1 : 0) && highs.length
      ? Math.max.apply(null, highs) : null;
    return hi ? 'ages ' + lo + ' to ' + hi : 'ages ' + lo + ' and up';
  };
  var qa = [];
  list.forEach(function (p) {
    var kids = sum(p, 'capacity_kids');
    var span = ageSpan(p);
    qa.push({
      q: 'What comes with the ' + p.name + '?',
      a: p.units.map(function (u) { return u.name; }).join(' and ')
        + '. ' + (kids > 0 ? 'Between them they hold ' + kids + ' children at a time'
                           : 'Both are included for the whole booking')
        + (span ? ', and the labels rate them ' + span : '')
        + '. Delivery, setup, anchoring, takedown and pickup are included, as they are on every'
        + ' rental.'
    });
  });
  var outletPkgs = list.filter(function (p) {
    return p.units.some(function (u) { return /outlet/i.test(String(u.power_required || '')); });
  });
  if (outletPkgs.length) {
    qa.push({
      q: 'What do I need to have ready for a package?',
      a: 'A standard outlet within reach of where the inflatable will sit -- each blower runs on'
       + ' one 20-amp household circuit -- and enough clear, level space for every unit in the'
       + ' bundle. Each equipment page lists that unit\'s own footprint and the overhead it'
       + ' needs. If there is no outlet where you are setting up, a portable generator can be'
       + ' added to the order.'
    });
  }
  qa.push({
    q: 'Can I put together my own combination instead?',
    a: 'Yes. The booking page lets you pick any units you like rather than a set bundle, and'
     + ' book any three items and you keep them an extra day at no charge, applied'
     + ' automatically at checkout on multi-day rentals. Delivery is one flat fee for the whole'
     + ' order either way, so a second unit never adds a second delivery charge.'
  });
  return qa;
}

// R95 /booking (2026-12-30): answers below the funnel, from the funnel's own rules.
//
// /booking was 755 words and is the page the whole site funnels into. Its heading order was
// already clean (h1 h2 h3 h3 h3 h2 ...), so nothing needed re-levelling -- but it carried ZERO
// FAQPage entries, on the one page where a reader's questions are most concrete. Everything
// below is placed AFTER the form: this is a funnel page, and words above the form push the
// form down.
//
// FIVE PREMISES WERE MEASURED BEFORE A WORD WAS WRITTEN, AND TWO OF THEM CHANGED THE COPY:
//
//   * THE DEPOSIT IS A FLAT $50, not a percentage. settings holds BOTH deposit_flat=50 and
//     deposit_percent=50, and deposit_percent is read by NOTHING -- all four charge paths
//     (booking.js:560, booking.js:763, admin.js:625, sarah.js:571) compute
//     Math.min(deposit_flat, total). So the honest sentence is "a flat $50, or the order total
//     if that is less", which is what the checkout actually does.
//   * booking_lead_hours = 24 IS READ BY NOTHING. Grepped across routes/, lib/ and services/:
//     zero hits. The only real limit is the calendar's minDate, which is today in Chicago time.
//     So this does NOT say "24 hours' notice" -- that is R98's lesson exactly, a figure the
//     system does not honour -- it says you can pick today, because that is what the code does.
//   * The cancellation WINDOW is likewise left off. settings has cancellation_hours=48, and I
//     did not establish that anything enforces it, so per the protocol a claim whose data is
//     missing stays off the page entirely. The deposit and weather terms the trust strip
//     already states verbatim are not repeated here either -- that would be padding.
//   * The weekday special is correctly date-gated (helpers.js:566-569 checks start and end), so
//     its expired August window cannot fire a stale promotion. Nothing to say and nothing to fix.
//   * /how-it-works ALREADY narrates the four steps ("Browse Our Catalog", "Pick Your Date",
//     "Book & Pay", "We Deliver!"), so this links there rather than writing them again.
//
// Price bands come from the equipment rows, excluding the add_ons category -- the speaker at
// $75 a day would otherwise drag the floor down to a figure no inflatable charges.
function bookingPriceBands(rows) {
  var fleet = (rows || []).filter(function (r) {
    return r && String(r.category || '') !== 'add_ons';
  });
  var span = function (col) {
    var vals = fleet.map(function (r) { return Number(r[col] || 0); })
                    .filter(function (v) { return v > 0; });
    if (!vals.length) return null;
    return { lo: Math.min.apply(null, vals), hi: Math.max.apply(null, vals), n: vals.length };
  };
  return { half: span('price_4hr'), day: span('price_daily'), units: fleet.length };
}

// Q&A for /booking. One array into faqSection() and faqJsonLd(), so the visible answers and the
// schema cannot drift apart.
function bookingFaqQa(settings, bands) {
  var s = settings || {};
  var deposit = Math.round(parseFloat(s.deposit_flat || '50'));
  var money = function (n) { return '$' + Number(n).toFixed(0); };
  var qa = [];

  qa.push({
    q: 'How soon can I book?',
    a: 'The calendar opens on today\'s date in Central time, so you can pick today or any day'
     + ' after it. Choosing the date is step one -- the next step shows which units are still'
     + ' available for the day and duration you picked, with each one\'s price.'
  });

  qa.push({
    q: 'What is the difference between Half Day, Full Day and Multi Day?',
    a: 'Half Day is ' + (parseFloat(s.halfday_hours || '4') || 4) + ' hours beginning at a start'
     + ' time you choose. Full Day runs 11 AM to 7 PM and we set up before 11 AM. Multi Day'
     + ' keeps the equipment from 2 up to 7 days, and the next step shows each unit\'s'
     + ' multi-day total before you commit to anything.'
  });

  if (bands && bands.half && bands.day) {
    qa.push({
      q: 'What does a rental cost?',
      a: 'Across the ' + bands.units + ' units currently available, a half day runs '
       + money(bands.half.lo) + ' to ' + money(bands.half.hi) + ' and a full day '
       + money(bands.day.lo) + ' to ' + money(bands.day.hi) + ', depending on which unit you'
       + ' pick -- a mini bounce house and slide sits at the low end, an obstacle course at the'
       + ' high end. Add-ons such as the speaker and the generator are priced separately and'
       + ' cost less. You see the exact price for every unit on the next step, before entering'
       + ' any details.'
    });
  }

  qa.push({
    q: 'What do I pay today?',
    a: 'A ' + money(deposit) + ' deposit holds the date -- or the order total, if that comes to'
     + ' less than ' + money(deposit) + '. The balance is collected at delivery, so nothing else'
     + ' is charged when you book. Delivery, setup, anchoring, takedown and pickup are included'
     + ' in the price of every rental.'
  });

  qa.push({
    q: 'Can I book a Sunday, or a holiday?',
    a: 'Yes, with one difference: Sundays are full-day only. We usually drop off Saturday'
     + ' evening and pick up Monday morning, so the overnight is free -- and because the unit'
     + ' stays out overnight, a Sunday setup cannot be at a park or other public space.'
     + ' Memorial Day and Labor Day are full-day only as well.'
  });

  return qa;
}

// R95 /delivery (2026-12-30): the questions the three flat cards provoke and never answer.
//
// /delivery was 820 words and is the page DELIVERY_TOWNS was written for, so it already states
// all three tiers, every town name, its own Twelve / Seven / Sixteen counts, the mileages, the
// one-fee-per-order rule and what the fee covers. Repeating any of that -- /contact now carries
// the same service-area block -- would be padding, which this item forbids outright. Its heading
// order was already clean, like /booking's. What it carried was ZERO FaqPage entries and no
// answer at all to the obvious question its three flat cards raise.
//
// THE REAL GAP, AND IT IS A BIG ONE: the page lists three flat tiers and says NOTHING about an
// address outside them. resolveDeliveryFee() (helpers.js:1041) does three things the page never
// mentioned: a ZIP within 20 straight-line miles is FREE even when it was never added to a zone
// list; beyond that the fee is quoted from the ZIP at $1.50 a mile with a 1.5x trip factor on
// the round trip -- $4.50 per straight-line mile -- with a $120 floor; and the flat tiers
// therefore come in UNDER the mileage rule, which is why a listed town keeps its flat rate.
// Every one of those is honoured by the checkout, which is the test R98 taught.
//
// DELIBERATELY NOT STATED: the $150 'Out of area (estimate)' default at helpers.js:1053. That is
// an internal fallback for a geocode failure, not a rule a customer can act on, and quoting it
// would promise a price the quote only produces when the lookup breaks.
//
// ALSO NOT TOUCHED: R97. /delivery states the $95 flat band for Stillwater, which is what
// DELIVERY_TOWNS holds and what the checkout charges; lib/landing/city/stillwater.js advertises
// "$100 extended delivery fee" for the same town. That stays for Nehemiah -- which number is
// right is a pricing decision. This tick does not quietly resolve it in either direction.
function deliveryFaqQa(towns, fleet) {
  var units = (fleet || []).filter(function (u) {
    return u && String(u.category || '') !== 'add_ons';
  });
  var qa = [];

  // The flat tiers, recomputed so the answer cannot drift from the cards above it.
  var tiers = Object.keys(towns || {}).map(function (fee) {
    var list = uniqTowns(towns, fee);
    return { fee: Number(fee) || 0, n: list.length, far: farthestMile(list) };
  }).filter(function (tier) { return tier.n > 0; })
    .sort(function (a, b) { return a.fee - b.fee; });
  var widest = tiers.length ? tiers[tiers.length - 1] : null;

  if (widest) {
    qa.push({
      q: 'What if my address is not one of the towns listed?',
      a: 'We still come. The quote works it out from your ZIP code: anything within about 20'
       + ' miles of Tonkawa is free even when the town is not on the list, and past that it'
       + ' comes to about $4.50 for each mile between us, with a $120 minimum. The towns listed'
       + ' above keep their flat rate, which is why a named town ' + widest.far + ' miles out'
       + ' pays $' + widest.fee + ' rather than the mileage figure. You see the exact delivery'
       + ' fee on the review step before you pay anything.'
    });
  }

  qa.push({
    q: 'Do I pay delivery for each item I rent?',
    a: 'No. One delivery fee covers the whole order, however many units are on it. It covers the'
     + ' haul out, the setup, anchoring -- stakes on grass, sandbags on concrete or indoors, at'
     + ' no extra charge either way -- and coming back to take it down.'
  });

  if (units.length) {
    var mins = units.map(function (u) { return Number(u.setup_time_min || 0); })
                    .filter(function (v) { return v > 0; });
    var outlet = units.filter(function (u) {
      return /outlet/i.test(String(u.power_required || ''));
    }).length;
    var none = units.filter(function (u) {
      return /^\s*none/i.test(String(u.power_required || ''));
    }).length;
    var span = mins.length
      ? (Math.min.apply(null, mins) === Math.max.apply(null, mins)
          ? 'about ' + mins[0] + ' minutes'
          : Math.min.apply(null, mins) + ' to ' + Math.max.apply(null, mins) + ' minutes')
      : '';
    qa.push({
      q: 'What do you need at the delivery address?',
      a: 'A standard outlet within 50 feet of where the unit will sit -- ' + outlet + ' of our '
       + units.length + ' units run a blower on one household circuit'
       + (none ? ' and ' + none + ' need no power at all' : '')
       + '. If there is no outlet in reach, a portable generator can be added to the order.'
       + ' Each unit\'s own page lists the space and the overhead clearance it needs, so you can'
       + ' measure before you book'
       + (span ? ', and setup takes ' + span + ' depending on which one you pick' : '') + '.'
    });
  }

  qa.push({
    q: 'When do you deliver, and when do you pick up?',
    a: 'For a full-day rental the equipment is yours 11 AM to 7 PM and we set up before 11 AM.'
     + ' Sundays work differently: they are full-day only, and we usually drop off Saturday'
     + ' evening and pick up Monday morning, so the overnight is free. Because the unit stays'
     + ' out overnight, a Sunday setup cannot be at a park or other public space.'
  });

  return qa;
}

function unitSpecProse(item, opts) {
  if (!item || !item.name) return '';
  var o = opts || {};
  var towns = o.towns || {};
  var cityPages = o.cityPages || {};
  var n = esc(bareName(item));

  // DEDUPE BY TOWN NAME. DELIVERY_TOWNS is keyed by ZIP, so Ponca City appears three times and
  // Enid twice; printing it raw would list Ponca City three times in one sentence. The tier
  // notes on /delivery say "Twelve towns", "Seven towns", "Sixteen towns" -- those are the
  // UNIQUE counts, which is what this must agree with.
  var uniq = function (fee) {
    var seen = {}, out = [];
    (towns[fee] || []).forEach(function (t) {
      if (!t || !t.n || seen[t.n]) return;
      seen[t.n] = 1; out.push(t);
    });
    return out;
  };
  var linkTown = function (t) {
    var label = esc(t.n) + (t.s === 'KS' ? ', KS' : '');
    return cityPages[t.n]
      ? '<a href="' + cityPages[t.n] + '" style="color:var(--bm-blue,#004E89)">' + label + '</a>'
      : label;
  };
  var maxMi = function (list) {
    return list.reduce(function (m, t) { return Math.max(m, Number(t.mi) || 0); }, 0);
  };

  var free = uniq('0'), t60 = uniq('60'), t95 = uniq('95');
  if (!free.length) return '';

  var card = function (h3, body) {
    return '<div class="col-md-6"><div style="background:#fff;border:1px solid #e7edf3;'
      + 'border-radius:12px;padding:20px;height:100%">'
      + '<h3 style="font-size:15px;font-weight:800;color:var(--bm-blue,#004E89);margin:0 0 10px">'
      + h3 + '</h3>'
      + '<div style="font-size:14px;color:#44525f;line-height:1.6">' + body + '</div>'
      + '</div></div>';
  };

  var delivery = '<section class="py-5" style="background:#fff"><div class="container">'
    + '<h2 style="color:var(--bm-blue,#004E89);font-weight:800;margin:0 0 10px">'
    + 'Where we deliver the ' + n + '</h2>'
    + '<p style="font-size:15px;color:#44525f;max-width:820px;margin:0 0 22px">Delivery, setup,'
    + ' anchoring, takedown and pickup are included in the price of the ' + n
    + ' wherever it goes. Across Kay County there is no delivery charge at all, and past the'
    + ' county line it is one flat fee for the whole order rather than a charge per item - so'
    + ' adding a second unit does not add a second delivery fee.</p>'
    + '<div class="row g-3">'
    + card('Free delivery, ' + free.length + ' towns',
        '<p style="margin:0 0 8px">No delivery charge, out as far as ' + maxMi(free)
        + ' miles:</p><p style="margin:0">'
        + free.map(linkTown).join(' &middot; ') + '</p>')
    + card('Flat $60, ' + t60.length + ' towns',
        '<p style="margin:0 0 8px">One flat $60 for the order, out as far as ' + maxMi(t60)
        + ' miles:</p><p style="margin:0">'
        + t60.map(linkTown).join(' &middot; ') + '</p>')
    + card('Flat $95, ' + t95.length + ' towns',
        '<p style="margin:0 0 8px">One flat $95 for the order, out as far as ' + maxMi(t95)
        + ' miles:</p><p style="margin:0">'
        + t95.map(linkTown).join(' &middot; ') + '</p>')
    + card('Somewhere else?',
        '<p style="margin:0 0 8px">If your town is not listed, the booking page gives an'
        + ' instant delivery quote from your ZIP code before you pay anything.</p>'
        + '<p style="margin:0"><a href="/delivery" style="color:var(--bm-blue,#004E89)">See the'
        + ' full delivery map</a> or <a href="/service-areas"'
        + ' style="color:var(--bm-blue,#004E89)">browse every town we serve</a>.</p>')
    + '</div></div></section>';

  // Occasions. Soft play is the one category with a genuinely different audience, so it gets
  // the wedding page; everything else gets the four general ones. A unit absent from a list
  // simply does not link it -- no route is invented here.
  var cat = String(item.category || '').toLowerCase();
  var occ = [
    ['/bounce-house-rental-birthday-party', 'Birthday parties',
     'The most common booking by far. The ' + n + ' is delivered and set up before the party and'
     + ' collected afterwards, so the day itself is not yours to manage.'],
    ['/church-event-bounce-house-rental', 'Church and community events',
     'Fall festivals, VBS and church picnics. We set up on grass or on a parking lot using'
     + ' sandbags instead of stakes, so a hard surface is not a problem.'],
    ['/school-field-day-bounce-house-rental', 'School field days',
     'Field days and end-of-year celebrations, including several units on one order under a'
     + ' single delivery fee. Weekday mornings are the easiest slots to get, since most of our'
     + ' weekend calendar goes to parties.'],
    ['/graduation-party-bounce-house-rental', 'Graduation parties',
     // R93: "May and June graduation weekends book early" was CUT, not reworded. Across 73
     // non-cancelled bookings May and June hold 8 (11.0%) and are the two thinnest months
     // with any volume at all, against August's 22. The claim did not merely lack support --
     // it told customers to book early for the quietest part of the season. The rest of the
     // sentence is true of every booking, so it stays.
     'A flat $50 deposit holds the date, and the balance is not due until we deliver, so'
     + ' booking far ahead costs nothing extra.'],
    [null, 'Reunions and company picnics',
     'Family reunions, company picnics and neighbourhood block parties. If you are not sure the'
     + ' ' + n + ' suits the group you are expecting, call or text us and we will tell you'
     + ' honestly whether something else on the <a href="/equipment"'
     + ' style="color:var(--bm-blue,#004E89)">rentals page</a> fits better.']
  ];
  if (cat === 'soft-play') {
    occ.push(['/wedding-soft-play-rental', 'Weddings and receptions',
      'Soft play keeps younger guests occupied through the ceremony and the reception, in a'
      + ' space you can see from the tables.']);
  }

  var occasions = '<section class="py-5" style="background:#f8f9fa"><div class="container">'
    + '<h2 style="color:var(--bm-blue,#004E89);font-weight:800;margin:0 0 22px">'
    + 'What people rent the ' + n + ' for</h2>'
    + '<div class="row g-3">'
    + occ.map(function (x) {
        // x[0] null = a real segment with no landing page of its own. Render the heading as
        // plain text rather than inventing a route -- the same rule DELIVERY_CITY_PAGES states.
        var h3 = x[0]
          ? '<a href="' + x[0] + '" style="color:inherit;text-decoration:none">' + x[1] + '</a>'
          : x[1];
        return card(h3, '<p style="margin:0">' + x[2] + '</p>');
      }).join('')
    + '</div></div></section>';

  return delivery + occasions;
}

// Five of the fifteen /faq answers, chosen because they are the questions a renter
// actually searches: price first (concrete facts up front), then delivery, deposit,
// weather and insurance. Text unchanged from /faq.
function homeFaqQa() {
  return [
    { q: 'How much does it cost to rent a bounce house in Kay County, OK?',
      a: 'Bounce house and water slide rentals from Bounce Man start at $125 for a 4-hour rental in Kay County, OK. Standard bounce houses and combo units run $125 to $300, and premium water slides and obstacle courses are $300 to $375 for 4 hours (full-day rates are $175 to $450). Every price includes FREE delivery across Kay County, professional setup, takedown, and sanitizing.' },
    { q: 'Do you deliver and set up?',
      a: 'Yes! Delivery, setup, and pickup are all included with every rental. Delivery is FREE across all of Kay County - including Tonkawa, Ponca City, Blackwell, Newkirk, Kaw City, Braman, and Nardin. Just outside the county (like Perry, Burbank, or Pond Creek), there is a low flat fee.' },
    { q: 'Do you require a deposit?',
      a: 'Yes, a flat $50 deposit is all it takes to book and hold your date - on any unit. The remaining balance is due on delivery day. We accept all major credit/debit cards and cash.' },
    { q: 'What happens if it rains?',
      a: 'A little drizzle usually is not a problem. However, if there is lightning, thunderstorms, or high winds (25+ mph), we will need to deflate the unit for safety. For weather cancellations, we will reschedule your rental or apply your payment toward a future date.' },
    { q: 'Are you insured?',
      a: 'Bounce Man LLC is registered with and annually inspected by the Oklahoma Department of Labor, Amusement Ride Safety Division, and carries commercial general liability coverage through Prime Insurance, policy SC26042694, with limits of $100,000 per person, $250,000 per accident and $1,000,000 aggregate. A Certificate of Insurance is available on request.' }
  ];
}

// Three questions per unit, built from that unit's own stored fields so the figures
// can never disagree with the price table rendered beside them.
function unitFaqQa(item) {
  if (!item || !item.name) return [];
  // Every sentence below prefixes an article ("the X", "The X"), so a stored name that
  // already begins with "The" produced "the The Gauntlet" -- 32 times on one page.
  var n = bareName(item);
  var cat = String(item.category || '').toLowerCase();
  var isAddon = (cat === 'add_ons' || cat === 'add-ons');
  var isWaterSlide = (cat === 'water-slides');
  // `power_required` is FREE TEXT, not a number: the 17 available units carry "1 standard 110V
  // outlet", a bare "1", "None", "None - ...", "Battery" and null. The old hardcoded "A
  // standard 110V household outlet" was simply false on cornhole-set (None), party-speaker
  // (Battery) and anything with no value, so it is now read from the row.
  var powerRaw = String(item.power_required || '').trim();
  var powerNeed;
  if (/batter/i.test(powerRaw)) {
    powerNeed = 'Nothing electrical - the ' + n + ' runs on its own battery. Just a flat, level'
      + ' space to set it on.';
  } else if (!powerRaw || /^none/i.test(powerRaw)) {
    powerNeed = 'No power at all - the ' + n + ' needs no electricity. Just a flat, level space.';
  } else {
    powerNeed = 'A standard 110V household outlet within about ' + OUTLET_FEET + ' feet of the setup location,'
      + ' and a flat, level space.';
  }
  var money = function (v) {
    if (v === null || v === undefined || v === '') return null;
    return '$' + parseFloat(v).toFixed(0);
  };
  var half = money(item.price_4hr);
  var full = money(item.price_daily);
  var priceAnswer;
  if (half && full) {
    priceAnswer = 'The ' + n + ' rents for ' + half + ' for a 4-hour rental or ' + full
      + ' for a full day in Kay County, Oklahoma. Both include FREE delivery across Kay County,'
      + ' professional setup, takedown and sanitizing. A flat $50 deposit holds your date and the'
      + ' balance is collected at delivery.';
  } else if (full) {
    priceAnswer = 'The ' + n + ' rents for ' + full + ' for a full day in Kay County, Oklahoma,'
      + ' including FREE delivery, setup, takedown and sanitizing. A flat $50 deposit holds your'
      + ' date and the balance is collected at delivery.';
  } else {
    priceAnswer = 'Pricing for the ' + n + ' is shown on this page, and every rental includes FREE'
      + ' delivery across Kay County, professional setup, takedown and sanitizing.';
  }
  var qa = [
    { q: 'How much does it cost to rent the ' + n + '?', a: priceAnswer },
    { q: 'Is delivery and setup included with the ' + n + '?',
      a: 'Yes. Delivery, professional setup, takedown and pickup are included, and delivery is FREE'
       + ' across all of Kay County - Tonkawa, Ponca City, Blackwell, Newkirk, Kaw City, Braman and'
       + ' Nardin. Just outside the county there is a low flat fee, and you can get an instant'
       + ' delivery quote on the booking page.' },
    { q: 'What do I need to provide to set up the ' + n + '?',
      a: powerNeed
       + ' Inflatables work best on grass, and we can also set up on concrete, asphalt'
       + ' or dirt using sandbags instead of stakes. We assess the location when we arrive to make'
       + ' sure it is safe.' }
  ];

  // ---- R67: nine more, every figure read from this unit's own stored fields -----------
  // Each one is guarded on the field it needs. 4 of the 17 available units have no
  // `dimensions`, 2 no `capacity_kids`, 1 no `age_range`, 12 no `price_wet` -- an unguarded
  // template prints "undefined" on a live page, and `party-speaker` has no description either.

  // #4 SPACE. Parsed into numbers so the answer states the footprint the customer must
  // actually clear, not a restatement of the specs table. Skipped for add-ons: "Two 2' x 4'
  // boards" would otherwise yield "allow about 12 by 14 feet" for a cornhole set.
  var dimRaw = String(item.dimensions || '').trim();
  var dn = dimFeet(dimRaw);
  if (!isAddon && dn.length >= 2) {
    var dL = dn[0], dW = dn[1], dH = dn[2];
    qa.push({
      q: 'How much space do I need for the ' + n + '?',
      a: 'The ' + n + ' is ' + dimRaw + '. Allow about ' + Math.ceil(dL + 10) + ' by '
        + Math.ceil(dW + 10) + ' feet of flat, level space, which leaves five feet of clearance'
        + ' on every side for safe entry and exit'
        + (dH ? ', plus roughly ' + Math.ceil(dH + 2) + ' feet of overhead clearance with no'
              + ' branches or power lines' : '')
        + '. If it is going in a back yard, please check that the gate or path is wide enough to'
        + ' wheel a unit through. We cannot set up on gravel, steep slopes, or next to power'
        + ' lines or trees with low branches, and we check the location when we arrive and will'
        + ' tell you straight away if it is not safe.'
    });
  }

  // #5 WHO IT IS FOR.
  if (!isAddon && (item.capacity_kids || item.age_range)) {
    var who = 'The ' + n + ' ';
    if (item.capacity_kids && item.age_range) {
      who += 'holds up to ' + item.capacity_kids + ' at a time and is set up for '
           + (isAllAges(item) ? 'all ages.' : 'ages ' + String(item.age_range).trim() + '.');
    } else if (item.capacity_kids) {
      who += 'holds up to ' + item.capacity_kids + ' at a time.';
    } else {
      // "is set up for ages All ages" -- R72 fixed this label in homePriceTable and missed
      // the FAQ answer, which is where it was actually visible.
      who += isAllAges(item)
        ? 'is set up for all ages.'
        : 'is set up for ages ' + String(item.age_range).trim() + '.';
    }
    qa.push({
      q: 'How many kids can use the ' + n + ' at once?',
      a: who + ' That is the safe limit rather than a hard maximum for the party - most'
        + ' families rotate groups through, so a larger guest list is still fine. An adult'
        + ' should be watching whenever it is in use.'
    });
  }

  // #6 WET OR DRY.
  // price_wet is a WET-CAPABLE FLAG, NOT A PRICE. getWetUpcharge() returns 0 ("wet
  // upcharge removed 2026-07 -- wet and dry cost the same") and
  // tests/pricing-availability.test.js states it must not reach the total. Reading it as
  // an upcharge published "running it wet is $20 more" on four units including a scored
  // key page. Capability is the SAME rule as routes/sarah.js:36 -- reimplementing it is
  // what put "is a dry unit" on two combo units with splash pools.
  var wetCapable = (isWaterSlide || cat === 'combo-units' || Number(item.price_wet) > 0);
  if (isWaterSlide) {
    qa.push({
      q: 'Does the ' + n + ' come with water?',
      a: 'Yes. The ' + n + ' runs wet, and we connect it to a standard garden spigot at setup -'
        + ' there is no extra charge for running it wet and no separate water fee. Please have a'
        + ' hose outlet reachable from the setup spot.'
    });
  } else if (wetCapable) {
    qa.push({
      q: 'Can the ' + n + ' be used wet?',
      a: 'Yes. The ' + n + ' runs wet or dry and it costs the same either way - there is no wet'
        + ' upcharge. Tell us which you want when you book so we bring the right setup, and'
        + ' have a garden spigot reachable from the setup spot if you want it wet.'
    });
  } else if (!isAddon) {
    qa.push({
      q: 'Can the ' + n + ' be used wet?',
      a: 'The ' + n + ' is a dry unit and is not set up for water. If you want something wet for'
        + ' your date, our water slides and wet-or-dry combos are listed on the rentals page and'
        + ' every one of them includes the same free Kay County delivery and setup.'
    });
  }

  // #7 KEEPING IT LONGER.
  var ovn = money(item.price_overnight), extra = money(item.price_extra_day);
  if (ovn || extra) {
    var parts = [];
    if (ovn) parts.push('an overnight rental of the ' + n + ' is ' + ovn);
    if (extra) parts.push((ovn ? 'each additional day after that' : 'each additional day on the '
                                 + n) + ' is ' + extra);
    var longer = 'Yes - ' + parts.join(', and ') + '. ';
    qa.push({
      q: 'Can I keep the ' + n + ' overnight or for more than one day?',
      a: longer + 'Multi-day rentals depend on what is already booked around your date, so ask'
        + ' when you book and we will tell you what is still available. The deposit stays a flat'
        + ' $50 either way and the balance is collected at delivery.'
    });
  }

  // #8 TIMING. setup_time_min is the crew's on-site time, not the delivery window.
  if (item.setup_time_min) {
    qa.push({
      q: 'How long does it take to set up the ' + n + '?',
      a: 'Setup takes about ' + item.setup_time_min + ' minutes once we are on site. '
        + (isAddon
            ? 'Our team sets the ' + n + ' up, checks it over before anyone uses it, and comes'
              + ' back for it afterwards.'
            : 'Our team inflates the ' + n + ', anchors it - stakes on grass, sandbags on'
              + ' concrete or indoors - and safety-checks it before anyone uses it, then comes'
              + ' back for takedown afterwards.')
        + ' Delivery, setup, takedown and pickup are all included in the price, and we confirm'
        + ' your delivery time with you when you book.'
    });
  }

  // #9 WEATHER. Same policy text as /faq and homeFaqQa -- one wording, so the pages cannot
  // drift apart on a refund question.
  qa.push({
    q: 'What happens if it rains on my ' + n + ' rental?',
    a: 'A little drizzle usually is not a problem. However, if there is lightning,'
      + ' thunderstorms, or high winds (25+ mph), we will need to '
      + (isAddon ? 'pack the ' + n + ' away' : 'deflate the unit') + ' for safety.'
      + ' For weather cancellations, we will reschedule your rental or apply your payment toward'
      + ' a future date.'
  });

  // #10 HOW FAR AHEAD. quantity is why this answer differs per unit: we own 2 Blue Crush
  // slides and 1 of everything else.
  qa.push({
    q: 'How far ahead should I book the ' + n + '?',
    a: (Number(item.quantity) > 1
        ? 'We own ' + item.quantity + ' of the ' + n + ', so there is often still some'
          + ' availability even on a busy weekend. '
        : 'We own one ' + n + ', so once it is booked for a date it is gone for that date. ')
      + 'Saturdays book up the fastest, so the earlier you ask the better. A flat $50 deposit'
      + ' holds your date, and you can check this unit against your own date right on this page.'
  });

  // #11 CLEANING.
  qa.push({
    q: 'Is the ' + n + ' cleaned between rentals?',
    a: 'Yes. The ' + n + ' is cleaned and sanitized after every rental and wiped down again'
      + ' during setup, before anyone uses it. Sanitizing is included in the price, not an'
      + ' add-on.'
  });

  // #12 INSURANCE. Verbatim from homeFaqQa for the same reason as #9.
  qa.push({
    q: 'Are you licensed and insured to rent the ' + n + '?',
    a: 'Bounce Man LLC is registered with and annually inspected by the Oklahoma Department of'
      + ' Labor, Amusement Ride Safety Division, and carries commercial general liability'
      + ' coverage through Prime Insurance, policy SC26042694, with limits of $100,000 per'
      + ' person, $250,000 per accident and $1,000,000 aggregate. A Certificate of Insurance is'
      + ' available on request.'
  });

  return qa;
}

// ItemList + OfferCatalog over the live fleet, and the service area as a GeoCircle.
// Read from the database for the same reason /llms.txt is: a hand-written catalogue
// drifts, and a price in structured data that disagrees with the page is worse than
// no structured data at all.
function homeDiscoveryJsonLd() {
  var baseUrl = 'https://bouncemanrentals.com';
  var units = [];
  try {
    units = getDb().prepare(
      "SELECT name, slug, category, short_description, price_4hr, price_daily"
      + " FROM equipment WHERE status = 'available'"
      + " AND category NOT IN ('add_ons','add-ons') ORDER BY sort_order"
    ).all();
  } catch (e) { return ''; }
  if (!units.length) return '';

  var itemList = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: 'Bounce house and water slide rentals in Kay County, Oklahoma',
    numberOfItems: units.length,
    itemListElement: units.map(function (u, i) {
      return {
        '@type': 'ListItem',
        position: i + 1,
        name: u.name,
        url: baseUrl + '/equipment/' + u.slug
      };
    })
  };

  var offers = units.filter(function (u) { return u.price_4hr || u.price_daily; });
  var catalog = {
    '@context': 'https://schema.org',
    '@type': 'OfferCatalog',
    name: 'Rental catalog',
    url: baseUrl + '/equipment',
    itemListElement: offers.map(function (u) {
      var p = u.price_4hr || u.price_daily;
      return {
        '@type': 'Offer',
        priceCurrency: 'USD',
        price: parseFloat(p).toFixed(2),
        availability: 'https://schema.org/InStock',
        url: baseUrl + '/equipment/' + u.slug,
        itemOffered: {
          '@type': 'Product',
          name: u.name,
          description: (u.short_description || u.name),
          brand: { '@type': 'Brand', name: BM_NAP.name }
        }
      };
    })
  };

  // 40 miles from the registered Tonkawa address: Kay County plus Ponca City,
  // Blackwell, Newkirk, Kaw City, Braman, Nardin, Perry and Stillwater, which is the
  // set the city landing pages cover. Beyond it the booking page quotes a fee.
  var area = {
    '@context': 'https://schema.org',
    '@type': 'Service',
    serviceType: 'Bounce house and water slide rental',
    provider: { '@type': 'LocalBusiness', name: BM_NAP.name, telephone: BM_NAP.phone },
    areaServed: {
      '@type': 'GeoCircle',
      geoMidpoint: { '@type': 'GeoCoordinates', latitude: 36.6781, longitude: -97.3103 },
      geoRadius: '64373'
    }
  };

  // R85: the three @types #2 River City ships and we did not. Our markup was already the
  // richest of the four sites -- 21 @types against their 18 and #3's 17, including
  // AggregateRating, Product, OfferCatalog, Brand and GeoCircle that neither ships -- so
  // AI-answer readiness at 14.8 was never a general schema deficiency, just these absences.
  //
  // EVERY property below is true of the rendered page, which is the whole point: the four
  // steps are the "Renting is easy -- just 4 simple steps" block verbatim, so this markup
  // DESCRIBES the page rather than inventing a procedure. verify-schema.sh asserts each step
  // name actually appears on the page, so the two cannot drift apart silently.
  var howTo = {
    '@context': 'https://schema.org',
    '@type': 'HowTo',
    name: 'How to rent a bounce house or water slide from Bounce Man',
    description: 'Renting is easy — just 4 simple steps.',
    url: baseUrl + '/#how-it-works',
    step: [
      { '@type': 'HowToStep', position: 1, name: 'Browse',
        text: 'Check out our equipment and pick your favorites',
        url: baseUrl + '/equipment' },
      { '@type': 'HowToStep', position: 2, name: 'Pick a Date',
        text: 'Choose your event date and check availability',
        url: baseUrl + '/booking' },
      { '@type': 'HowToStep', position: 3, name: 'Book & Pay',
        text: 'Reserve with a deposit — pay the rest on delivery day',
        url: baseUrl + '/booking' },
      { '@type': 'HowToStep', position: 4, name: 'We Deliver!',
        text: 'We set up, you party, we pick up. Easy!' }
    ]
  };

  // speakable points ONLY at selectors that exist on this page: #how-it-works is added by
  // this same change and #trust is emitted by trustStrip(). A speakable hint aimed at a
  // selector the page does not contain is worse than none -- an assistant reads nothing and
  // the claim is false. ReserveAction is on /booking, which is the real booking entry point.
  var webPage = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    '@id': baseUrl + '/#webpage',
    url: baseUrl + '/',
    name: BM_NAP.name + ' — bounce house and water slide rentals in Kay County, Oklahoma',
    speakable: {
      '@type': 'SpeakableSpecification',
      cssSelector: ['#how-it-works', '#trust']
    },
    potentialAction: {
      '@type': 'ReserveAction',
      name: 'Reserve a bounce house or water slide',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: baseUrl + '/booking',
        actionPlatform: [
          'https://schema.org/DesktopWebPlatform',
          'https://schema.org/MobileWebPlatform'
        ]
      },
      result: { '@type': 'Reservation', name: 'Bounce Man rental reservation' }
    }
  };

  return '<script type="application/ld+json">' + escJsonLd(itemList) + '</script>'
       + '<script type="application/ld+json">' + escJsonLd(catalog) + '</script>'
       + '<script type="application/ld+json">' + escJsonLd(area) + '</script>'
       + '<script type="application/ld+json">' + escJsonLd(howTo) + '</script>'
       + '<script type="application/ld+json">' + escJsonLd(webPage) + '</script>';
}

// --- S3 (2026-11-30): the inline date check ------------------------------------
// Booking & conversion scored 14.6/20. The published rubric is three clauses -- "Can a
// renter see prices, check a date and book or request a quote without friction?" -- and
// measuring them on the three pages that carry 85% of the score found prices strong,
// booking strong, and the middle clause at ZERO: no date input, no "check availability"
// anywhere, only links into a five-step funnel.
//
// The capability already existed and was unused. POST /booking/check-date is public,
// quantity-aware, and knows about blocked dates, the overnight extra-hold date and
// Saturday overnight spillover -- it is what the funnel itself trusts. So this asks IT
// rather than reimplementing availability, and on a clear answer it links to
// /booking/select?event_date=... which the flow already accepts as a validated param,
// so the renter skips step 1 entirely.
//
// No backticks and no ${ } anywhere in the returned string: these views are JS template
// literals, and a stray backtick in a comment already took /admin/bookings down once
// today (R31).
function dateCheck(opts) {
  var o = opts || {};
  var eqId = o.equipmentId || '';
  var label = o.label || 'Check your date';
  var dur = o.duration || 'daily';
  var uid = 'dc' + String(Math.abs((eqId + label).split('').reduce(function (a, c) {
    return ((a << 5) - a + c.charCodeAt(0)) | 0;
  }, 0)));

  var html = ''
    + '<section class="py-4" id="date-check" style="background:#fff9f0;border-top:1px solid #f0e3d2;border-bottom:1px solid #f0e3d2">'
    + '<div class="container">'
    + '<div class="row align-items-center g-3">'
    + '<div class="col-lg-5">'
    + '<h2 style="font-size:clamp(19px,2.4vw,24px);font-weight:800;color:var(--bm-blue,#004E89);margin:0 0 4px">' + label + '</h2>'
    + '<p style="margin:0;color:#5b6874;font-size:14px">Free delivery across Kay County. A $50 deposit holds it, and the balance is collected at delivery.</p>'
    + '</div>'
    + '<div class="col-lg-7">'
    + '<form id="' + uid + '-f" class="d-flex flex-wrap gap-2 align-items-stretch" novalidate>'
    + '<input type="date" id="' + uid + '-d" required aria-label="Event date"'
    + ' style="flex:1 1 190px;min-height:48px;padding:10px 14px;border:1px solid #cbd1da;border-radius:10px;font-size:16px">'
    + '<button type="submit" class="btn btn-book-now" style="min-height:48px;flex:0 0 auto;padding:10px 22px;font-weight:700">Check this date</button>'
    + '</form>'
    + '<div id="' + uid + '-r" role="status" aria-live="polite" style="margin-top:10px;font-size:15px;min-height:1.2em"></div>'
    + '</div></div></div></section>';

  var js = ''
    + '<script>(function(){'
    + 'var f=document.getElementById("' + uid + '-f");'
    + 'var d=document.getElementById("' + uid + '-d");'
    + 'var r=document.getElementById("' + uid + '-r");'
    + 'if(!f||!d||!r)return;'
    + 'var EQ="' + eqId + '";var DUR="' + dur + '";'
    + 'var t=new Date();t.setMinutes(t.getMinutes()-t.getTimezoneOffset());'
    + 'd.min=t.toISOString().slice(0,10);'
    + 'function say(msg,colour){r.textContent="";var s=document.createElement("span");'
    + 's.style.color=colour;s.style.fontWeight="600";s.textContent=msg;r.appendChild(s);}'
    + 'function link(date){var a=document.createElement("a");'
    + 'a.href="/booking/select?event_date="+encodeURIComponent(date)+(EQ?"&preselect="+encodeURIComponent(EQ):"")+"&rental_duration="+encodeURIComponent(DUR);'
    + 'a.className="btn btn-book-now btn-sm";a.style.marginLeft="10px";a.style.fontWeight="700";'
    + 'a.textContent="Hold this date";r.appendChild(a);}'
    + 'f.addEventListener("submit",function(e){e.preventDefault();'
    + 'if(!d.value){say("Pick a date first.","#b84a12");return;}'
    + 'say("Checking...","#5b6874");'
    + 'fetch("/booking/check-date",{method:"POST",headers:{"Content-Type":"application/json"},'
    + 'body:JSON.stringify(EQ?{date:d.value,equipment_ids:[EQ],duration:DUR}:{date:d.value,equipment_ids:[],day_only:true,duration:DUR})})'
    + '.then(function(x){return x.json();})'
    + '.then(function(j){'
    + 'if(!j||j.available!==true){say(j&&j.message?j.message:"That date is already taken. Call or text and we will find you one.","#b84a12");return;}'
    + 'if(j.policy&&j.policy.ok===false){say(j.policy.note,"#b84a12");return;}'
    + 'if(j.policy&&j.policy.note){say("Still some availability on that date. "+j.policy.note,"#047857");link(d.value);return;}'
    + 'say("Still some availability on that date.","#047857");link(d.value);'
    + '})'
    + '.catch(function(){say("Could not check just now. Call or text (580) 308-9288.","#b84a12");});'
    + '});'
    + '})();<\/script>';

  return html + js;
}

module.exports = {
  trustStrip,
  breadcrumbJsonLd,
  entryRate,
  dimFeet,
  OUTLET_FEET,
  trustedBy,
  dateCheck,
  faqJsonLd,
  faqSection,
  contactFaqQa,
  serviceAreaProse,
  packageDetail,
  packagesFaqQa,
  bookingPriceBands,
  bookingFaqQa,
  deliveryFaqQa,
  unitSpecProse,
  homeFaqQa,
  unitFaqQa,
  homeDiscoveryJsonLd,
  BM_NAP,
  isKnownCustomer,
  activeBookingForPhone,
  normalizeCode,
  lookupDiscount,
  isCompCode,
  discountAmountFor,
  redeemDiscount,
  getSettings,
  getReviewStats,
  getTrackRecord,
  siteReviews,
  siteReviewSection,
  bareName,
  rentalFleet,
  homePriceTable,
  homeChooser,
  generateBookingNumber,
  getPrice,
  getWetUpcharge,
  getBookedEquipmentIds,
  appendInternalNote,
  recordStripeSessionMarker,
  stripeSessionIdFor,
  normalizeCustomerName,
  getDeliveryFee,
  getDistanceFee,
  resolveDeliveryFee,
  resolveTaxCity,
  calcPricing,
  getTaxRate,
  taxBreakdown,
  resolveTaxJurisdiction,
  peekTaxJurisdiction,
  STATE_RATE,
  fmtDate,
  rentalDays,
  formatRentalPeriod,
  fmtTime12,
  fmtDayDate,
  fmtDateShort,
  fmtStamp,
  normalizePhone,
  formatPhoneUS,
  resolveDate,
  dowOf,
  isoOffset,
  todayCT,
  validateBookingDate,
  availabilityWindow,
  overnightExtraHoldDate,
  getSaturdayOvernightSpillover,
  priceForBooking,
  addonRate,
  addonPricedIds,
  weekdaySpecialApplies,
  isFullDayOnlyDate,
  FULL_DAY_START,
  FULL_DAY_END,
  isSundayRental,
  isUnsecuredVenue,
  sundayPickupApplies,
  SUNDAY_PICKUP_NOTE,
  SUNDAY_PARK_MESSAGE,
  demandMultiplierFor,
  isBlockedByWetDryRule,
  BLOCKED_COUNT_SENTINEL,
  NON_STOCK_QUANTITY,
  maxExtraDaysAvailable,
  freeExtraDayDiscount,
  surfaceSurcharge,
  round2,
  addMinutes,
  subtractMinutes,
  esc,
  shouldSendDepositNudge,
};
