const express = require('express');
const router = express.Router();
// R61: the jurisdiction predicate shared with the dashboard panel, and the rate chart's
// effective quarter as data rather than a hardcoded string in the worksheet footer.
const { jurisdictionVerified } = require('../lib/tax-decision');
const { RATE_CHART } = require('../lib/ok-tax-data');

// An empty ride-along price means "this item has no add-on rate", not "it is free". Blank,
// zero and anything unparseable all store NULL so priceForBooking falls back to full price.
function addonInput(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = parseFloat(v);
  return (isNaN(n) || n <= 0) ? null : n;
}

// R35: `status` is load-bearing -- every public and admin booking query filters on
// status = 'available', so 'hidden' is what keeps a unit off the website. The edit form's
// <select> offered only available/maintenance/retired, so a row stored as 'hidden'
// rendered with NO option selected, the browser submitted the FIRST option, and
// `data.status || 'available'` stored it -- publishing the unit on a save that never
// touched the status field. An unrecognised value must never win: it falls back to what
// is already stored, so a status this form cannot represent survives a round trip.
const EQUIPMENT_STATUSES = ['available', 'hidden', 'maintenance', 'retired'];
function statusInput(v, current) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  if (EQUIPMENT_STATUSES.includes(s)) return s;
  return EQUIPMENT_STATUSES.includes(String(current || '')) ? String(current) : 'available';
}
const { getDb } = require('../db');
const plaidSync = require('../lib/plaid-sync');
const { requireAuth, requireAdmin } = require('./auth');
const multer = require('multer');
const path = require('path');
const { v4: uuid } = require('uuid');
const { dayjs, nowCT } = require('../lib/ct');  // R33: nowCT() pins the zone explicitly
const { taxBreakdown, STATE_RATE: OK_STATE_RATE, fmtTime12,
        BLOCKED_COUNT_SENTINEL, NON_STOCK_QUANTITY } = require('../lib/helpers');  // R26
const { recordManualPayment } = require('../lib/payments');
const listing = require('../lib/listing');
const bcrypt = require('bcryptjs');
const vapiSvc = require('../services/vapi');
const googleAds = require('../services/google-ads');
const facebookAds = require('../services/facebook-ads');


// File upload config
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(__dirname, '..', 'uploads', 'equipment');
    require('fs').mkdirSync(dir, { recursive: true, mode: 0o755 });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `${uuid()}${ext}`);
  }
});
// MED-6: Validate both file extension and MIME type for uploads
const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 }, fileFilter: (req, file, cb) => {
  const extOk = /jpeg|jpg|png|webp|gif/.test(path.extname(file.originalname).toLowerCase());
  const mimeOk = allowedMimes.includes(file.mimetype);
  cb(null, extOk && mimeOk);
}});

// Cookie parser for auth
const cookieParser = require('cookie-parser');
router.use(cookieParser());
router.use(requireAuth);

function getSettings() {
  const db = getDb();
  return Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value]));
}

// Dashboard
router.get('/', async (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const today = nowCT().format('YYYY-MM-DD');

  // Saturday carries 47 of the 71 live bookings -- 66% of the year happens on one
  // weekday -- so on a Saturday with work on the books the question is "what am I doing
  // today", not "how was the month". Land on Today instead. ?home=1 opts out, and the
  // sidebar's Dashboard link carries it on Saturdays so this is never a trap. Days with
  // nothing booked are left alone: bouncing him to an empty screen helps nobody.
  if (nowCT().day() === 6 && req.query.home === undefined) {
    const todayCount = db.prepare(
      "SELECT COUNT(*) AS c FROM bookings WHERE event_date = ? AND status NOT IN ('cancelled', 'declined')"
    ).get(today).c;
    if (todayCount > 0) return res.redirect('/admin/delivery');
  }
  const weekAgo = nowCT().subtract(7, 'day').format('YYYY-MM-DD');
  const monthStart = nowCT().startOf('month').format('YYYY-MM-DD');

  const stats = {
    todayBookings: db.prepare('SELECT COUNT(*) as c FROM bookings WHERE event_date = ?').get(today).c,
    weekBookings: db.prepare('SELECT COUNT(*) as c FROM bookings WHERE created_at >= ?').get(weekAgo).c,
    monthRevenue: db.prepare("SELECT COALESCE(SUM(total), 0) as r FROM bookings WHERE created_at >= ? AND status != 'cancelled'").get(monthStart).r,
    pendingBookings: db.prepare("SELECT COUNT(*) as c FROM bookings WHERE status = 'pending'").get().c,
    totalCustomers: db.prepare('SELECT COUNT(*) as c FROM customers').get().c,
    totalEquipment: db.prepare('SELECT COUNT(*) as c FROM equipment').get().c,
    // Was COUNT(*) over every unsigned contract ever written, which on 2026-11-17 read
    // 11: six belonged to CANCELLED bookings and four to events that had already
    // happened. One was real. A number that is ten-elevenths noise teaches you to
    // ignore it, so this counts only what can still be acted on -- a live booking whose
    // event has not passed.
    unsignedContracts: db.prepare(`SELECT COUNT(*) AS c FROM contracts ct
      JOIN bookings b ON b.id = ct.booking_id
      WHERE ct.signed = 0 AND b.event_date >= date('now')
        AND b.status NOT IN ('cancelled', 'declined')`).get().c,
    pendingReviews: db.prepare('SELECT COUNT(*) as c FROM reviews WHERE approved = 0').get().c
  };

  const upcoming = db.prepare(`
    SELECT b.*, c.first_name, c.last_name, c.phone
    FROM bookings b JOIN customers c ON c.id = b.customer_id
    WHERE b.event_date >= ? AND b.status NOT IN ('cancelled', 'declined')
    ORDER BY b.event_date, b.event_start_time LIMIT 10
  `).all(today);

  // The actual rows behind stats.unsignedContracts, so the alert can name the customer
  // and link straight to the booking instead of just showing a number.
  const unsignedContracts = db.prepare(`
    SELECT ct.id AS contract_id, b.id AS booking_id, b.booking_number, b.event_date,
      c.first_name, c.last_name, c.email
    FROM contracts ct
    JOIN bookings b ON b.id = ct.booking_id
    LEFT JOIN customers c ON c.id = b.customer_id
    WHERE ct.signed = 0 AND b.event_date >= date('now')
      AND b.status NOT IN ('cancelled', 'declined')
    ORDER BY b.event_date
  `).all().map(r => Object.assign({}, r, {
    name: [r.first_name, r.last_name].filter(Boolean).join(' ') || 'No name on file',
    when: r.event_date ? dayjs(r.event_date).format('ddd, MMM D') : 'No date',
    days: r.event_date ? dayjs(r.event_date).diff(dayjs(today), 'day') : null
  }));

  const recentActivity = db.prepare('SELECT * FROM activity_log ORDER BY created_at DESC LIMIT 15').all();

  // Financial analytics
  //
  // Four different things get conflated if you are not careful, so they are named
  // apart here: BOOKED (every live booking incl. future), EARNED (events that have
  // actually happened), COLLECTED (money that reached the payments ledger), and
  // BANKED (what the bank says). Only EARNED belongs in a profit or recovery figure.
  const totalRevenue = db.prepare("SELECT COALESCE(SUM(total), 0) as r FROM bookings WHERE status NOT IN ('cancelled', 'declined')").get().r;

  // Revenue for events that have already happened. Without the date bound, money for
  // next month's parties counted as "earned" and flattered every downstream number.
  const earnedRevenue = db.prepare(`SELECT COALESCE(SUM(total), 0) as r FROM bookings
    WHERE status NOT IN ('cancelled', 'declined') AND date(event_date) <= date('now','localtime')`).get().r;
  // Sales tax is the state's money, not income. Strip it from the numerator and strip
  // remittances from the denominator so the recovery ratio compares like with like.
  const earnedNetOfTax = db.prepare(`SELECT COALESCE(SUM(total - COALESCE(tax_amount,0)), 0) as r FROM bookings
    WHERE status NOT IN ('cancelled', 'declined') AND date(event_date) <= date('now','localtime')`).get().r;

  // Collected = the payments ledger, net of refunds. Derived from booking columns this
  // missed refunds entirely (nothing writes them back) and the deposit_paid gate hid
  // any booking paid in cash through the admin form.
  const cashCollected = db.prepare(`SELECT COALESCE(SUM(p.amount - COALESCE(p.refund_amount, 0)), 0) as r
    FROM payments p JOIN bookings b ON b.id = p.booking_id
    WHERE p.status = 'completed' AND b.status NOT IN ('cancelled', 'declined')`).get().r;
  const balanceOwed = db.prepare("SELECT COALESCE(SUM(balance_due), 0) as r FROM bookings WHERE status NOT IN ('cancelled', 'declined')").get().r;
  const totalExpenses = db.prepare('SELECT COALESCE(SUM(amount), 0) as t FROM expenses').get().t;
  // NULL-safe: a bare <> would silently drop uncategorised rows in SQLite.
  const operatingExpenses = db.prepare("SELECT COALESCE(SUM(amount), 0) as t FROM expenses WHERE category IS NULL OR category <> 'taxes'").get().t;
  const reimburseOwed = db.prepare('SELECT COALESCE(SUM(amount), 0) as t FROM expenses WHERE reimbursable = 1 AND reimbursed = 0').get().t;

  // --- Sales tax held for Oklahoma -------------------------------------------
  // OkTAP files on an EVENT-month basis, so tax becomes payable once the event has
  // happened. Remittances arrive as expenses with category='taxes' — the nightly bank
  // sync auto-tags anything matching OKLAHOMATAXPMTS — so this figure falls on its own
  // once a payment clears. Nothing to remember to do.
  const taxCollectedDelivered = db.prepare(`SELECT COALESCE(SUM(COALESCE(tax_amount,0)), 0) as t FROM bookings
    WHERE status NOT IN ('cancelled', 'declined') AND date(event_date) <= date('now','localtime')`).get().t;
  const taxRemitted = db.prepare("SELECT COALESCE(SUM(amount), 0) as t FROM expenses WHERE category = 'taxes'").get().t;
  const taxOwed = Math.round((taxCollectedDelivered - taxRemitted) * 100) / 100;
  // Collected on bookings whose event has not happened — not payable yet, but still
  // not his money. Shown separately so the two are never confused.
  const taxNotYetDue = db.prepare(`SELECT COALESCE(SUM(COALESCE(tax_amount,0)), 0) as t FROM bookings
    WHERE status NOT IN ('cancelled', 'declined') AND date(event_date) > date('now','localtime')`).get().t;

  const netPosition = earnedNetOfTax - operatingExpenses;
  const recoveryPct = operatingExpenses > 0 ? (earnedNetOfTax / operatingExpenses * 100) : 0;
  const avgTicketRow = db.prepare("SELECT COALESCE(AVG(total), 350) as a FROM bookings WHERE status NOT IN ('cancelled', 'declined') AND total > 0").get();
  const avgTicket = avgTicketRow.a || 350;

  // The three headline tiles must reconcile. A booking created with a pre-seeded
  // balance_due but no payment used to put money in BOOKED and in neither of the
  // other two, and nothing said so.
  //
  // Overpayments are NOT an imbalance: a customer who hands over $358.94 against a
  // $349.57 booking has genuinely paid that, and we keep it. Netting them out means
  // the banner only fires on real drift — a refund that never came off the booking,
  // or a deposit credited to a booking nobody paid for.
  const overpaid = db.prepare(`
    SELECT COALESCE(SUM(MAX(0, paid - b.total)), 0) AS o FROM (
      SELECT b2.id, b2.total,
             (SELECT COALESCE(SUM(p.amount - COALESCE(p.refund_amount,0)),0)
                FROM payments p WHERE p.booking_id = b2.id AND p.status = 'completed') AS paid
      FROM bookings b2 WHERE b2.status NOT IN ('cancelled','declined') AND b2.balance_due <= 0
    ) b`).get().o;
  const booksGap = Math.round((totalRevenue - cashCollected - balanceOwed + overpaid) * 100) / 100;
  const pipeline = db.prepare("SELECT COALESCE(SUM(total), 0) as r, COUNT(*) as c FROM bookings WHERE event_date > ? AND status IN ('confirmed', 'pending')").get(today);

  // Live break-even projection by booking pace (stable vs. lumpy one-time capital like equipment/insurance).
  // remaining deficit -> # more bookings at the recent avg ticket -> calendar time at the recent booking pace,
  // stretched for the ~5-month OK off-season (~6.5 active months/yr).
  const deficit = Math.max(0, operatingExpenses - earnedNetOfTax);
  // Bounded at BOTH ends. Open-ended, this swept in every future booking, so "recent
  // pace" was an all-time average wearing a recency label — it could not detect a
  // slowdown, and future bookings counted twice (shrinking the deficit AND inflating
  // the pace that pays it off). total > 0 keeps comped bookings out of the average.
  //
  // R9, 2026-11-18: there used to be a second figure next to this one on the dashboard,
  // bookingsToBreakEven, and the two DISAGREED -- ~50 against ~47. The comment that
  // stood here said excluding comped bookings would make them stop disagreeing. It did
  // not, because they were never the same quantity: this one divides the DEFICIT by a
  // 120-day average ticket, the other divided |netPosition| by the ALL-TIME average.
  // Two different numerators over two different denominators cannot be reconciled by
  // tidying one of the denominators. The other figure is gone; this is the one that
  // knows the Oklahoma season exists.
  const bk120 = db.prepare(`SELECT COUNT(*) as c, COALESCE(SUM(total),0) as r FROM bookings
    WHERE status NOT IN ('cancelled','declined') AND total > 0
      AND event_date >= ? AND date(event_date) <= date('now','localtime')`).get(nowCT().subtract(120, 'day').format('YYYY-MM-DD'));
  const bookingsPerMonth = bk120.c / 4;
  const recentTicket = bk120.c > 0 ? bk120.r / bk120.c : avgTicket;
  let breakEven;
  if (deficit <= 0) breakEven = { status: 'reached' };
  else if (bookingsPerMonth > 0 && recentTicket > 0) {
    const bookingsNeeded = Math.ceil(deficit / recentTicket);
    const calMonths = Math.round((bookingsNeeded / bookingsPerMonth) * (12 / 6.5));
    breakEven = { status: 'projected', months: calMonths, date: nowCT().add(calMonths, 'month').format('MMM YYYY'), bookingsNeeded };
  } else breakEven = { status: 'building' };

  // Monthly revenue — last 6 months
  const sixMonthsAgo = nowCT().subtract(5, 'month').startOf('month').format('YYYY-MM-DD');
  const rawMonthly = db.prepare(`
    SELECT strftime('%Y-%m', event_date) as month, COALESCE(SUM(total), 0) as revenue
    FROM bookings WHERE status NOT IN ('cancelled', 'declined') AND event_date >= ?
    GROUP BY month ORDER BY month
  `).all(sixMonthsAgo);
  const monthlyMap = Object.fromEntries(rawMonthly.map(r => [r.month, r.revenue]));
  const monthlyRevenue = [];
  for (let i = 5; i >= 0; i--) {
    const key = nowCT().subtract(i, 'month').format('YYYY-MM');
    // R15: 'MMM YY' renders "Nov 26", which reads as the 26th of November on a
    // screen full of dates. Brackets escape a literal in dayjs.
    const lbl = nowCT().subtract(i, 'month').format("MMM [']YY");
    monthlyRevenue.push({ month: key, label: lbl, revenue: monthlyMap[key] || 0 });
  }

  // Equipment utilization
  // The status test stays in the ON clause so units with zero bookings still show up,
  // but it must gate what we COUNT/SUM too. A LEFT JOIN only nulls b.* on a failed ON —
  // the booking_items row survives, so counting bi.* directly tallied cancelled bookings.
  // Counting b.id (NULLs ignored) and guarding the SUM is what actually excludes them.
  const equipmentUtil = db.prepare(`
    SELECT e.name,
           COUNT(DISTINCT b.id) as bookings,
           COALESCE(SUM(CASE WHEN b.id IS NOT NULL THEN bi.total_price END), 0) as revenue
    FROM equipment e
    LEFT JOIN booking_items bi ON bi.equipment_id = e.id
    LEFT JOIN bookings b ON b.id = bi.booking_id AND b.status NOT IN ('cancelled', 'declined')
    GROUP BY e.id ORDER BY revenue DESC LIMIT 8   -- R15: revenue, not job count
  `).all();

  // exclude_from_totals: an account that arrived on a shared Plaid connection but belongs to a
  // different business. FNBOK returned two accounts on one item -- ....7636 is Bounce Man's
  // operating account (178 txns back to April, every Stripe payout), ....8287 is True Light
  // Christmas, opened 2026-11-05. It was silently inflating Total Cash Position and, through it,
  // Safe to Spend. Excluded accounts keep syncing (the item covers both) but are left out of
  // every total and hidden from the account cards.
  const bankAccounts = db.prepare('SELECT * FROM bank_accounts WHERE COALESCE(exclude_from_totals,0) = 0 ORDER BY sort_order, name').all();

  let stripePayouts = null;
  try { stripePayouts = await require('../services/stripe').getPayoutSummary(); } catch (e) { console.error('[DASH] stripe payouts failed:', e.message); }

  // Total cash position: liquid bank balances (excluding credit lines) + money on the way
  // from Stripe. Prefer `available` over `current` — a pending debit is already spent, and
  // at these balances the difference decides whether something bounces.
  const bankCash = (bankAccounts || []).filter((a) => a.type !== 'credit')
    .reduce((s, a) => s + (parseFloat(a.available != null ? a.available : a.balance) || 0), 0);
  const stripeIncoming = stripePayouts ? stripePayouts.pendingCents / 100 : 0;
  const cardDebt = (bankAccounts || []).filter((a) => a.type === 'credit').reduce((s, a) => s + (parseFloat(a.balance) || 0), 0);
  // What is actually his: cash on hand, less the state's money sitting in the same account.
  // taxNotYetDue is subtracted too — spending it only means being short next month.
  // Recurring obligations come out for the same reason: storage rent, the repayment to
  // Reagan and personal rent are all already spoken for. Note they are NOT all expenses —
  // see lib/obligations.js — but every one of them is cash that leaves on a schedule,
  // and this figure answers "what can I spend", not "what is deductible".
  const obligations = require('../lib/obligations').reserved(db);
  const safeToSpend = Math.round((bankCash - taxOwed - taxNotYetDue - obligations.total) * 100) / 100;
  // Oldest sync across the linked accounts — the balance is only as fresh as its
  // laggiest account. Feeds the "as of" line and the stale warning on the tile.
  let bankSyncedAt = null;
  for (const a of (bankAccounts || [])) {
    if (!a.last_synced) continue;
    const t = new Date(a.last_synced).getTime();
    if (!isNaN(t) && (bankSyncedAt === null || t < bankSyncedAt)) bankSyncedAt = t;
  }
  const bankAgeMins = bankSyncedAt ? Math.round((Date.now() - bankSyncedAt) / 60000) : null;

  // ---- R12: a comparison for the figures that drive a decision ----------------
  //
  // THE CONSTRAINT THAT SHAPES ALL OF THIS: there is one season of history. The
  // earliest record is 2026-04-12. A year-over-year delta is impossible, and a
  // November-against-August delta is a seasonal artifact, not information. So there is
  // no generic "vs last period" helper here -- each figure gets the comparison that is
  // honest for it, and Net Liquid Position gets none, because it is a position rather
  // than a rate and "up $400 this month" says nothing about whether it is healthy.
  const _d = nowCT();
  const _dayOfMonth = _d.date();
  const _prevStart = _d.subtract(1, 'month').startOf('month').format('YYYY-MM-DD');
  // Same NUMBER OF DAYS into the previous month, not the whole of it. On the 18th,
  // comparing a part-month against a finished one reads as a 64% collapse every single
  // month until the 30th, which is worse than no comparison at all.
  const _prevCutoff = _d.subtract(1, 'month').startOf('month').add(_dayOfMonth, 'day').format('YYYY-MM-DD');
  const _prevSame = db.prepare(`SELECT COALESCE(SUM(total), 0) as r FROM bookings
    WHERE created_at >= ? AND created_at < ? AND status != 'cancelled'`).get(_prevStart, _prevCutoff).r;

  // Thirty-day direction of the cash itself. Excluded accounts are left out for the
  // same reason they are left out of Total Cash Position: ....8287 is True Light
  // Christmas and its money is not this business's money.
  const _cash30 = db.prepare(`SELECT COALESCE(SUM(t.amount), 0) as r
    FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id
    WHERE COALESCE(a.exclude_from_totals, 0) = 0 AND a.type != 'credit'
      AND t.posted_date >= date('now', '-30 day')`).get().r;

  // What is still owed is owed ON something. Balance is collected at delivery, so a
  // balance against a future event is not late -- saying "3 outstanding" without that
  // distinction invites chasing money that is not due.
  const _owedNext = db.prepare(`SELECT MIN(event_date) as d FROM bookings
    WHERE status NOT IN ('cancelled', 'declined') AND balance_due > 0`).get().d;
  const _owedOverdue = db.prepare(`SELECT COUNT(*) as c, MIN(event_date) as d FROM bookings
    WHERE status NOT IN ('cancelled', 'declined') AND balance_due > 0
      AND date(event_date) < date('now', 'localtime')`).get();

  const compare = {
    monthVsPrev: {
      prev: _prevSame,
      days: _dayOfMonth,
      // Only when there is something to compare against. A percentage off zero is not
      // a percentage.
      pct: _prevSame > 0 ? Math.round(((stats.monthRevenue - _prevSame) / _prevSame) * 100) : null
    },
    cash30: _cash30,
    owed: {
      next: _owedNext || null,
      overdueCount: _owedOverdue.c || 0,
      overdueSince: _owedOverdue.d || null
    }
  };

  const finance = {
    bankCash, stripeIncoming, cardDebt, bankSyncedAt, bankAgeMins,
    taxOwed, taxNotYetDue, obligations,
    cashPosition: bankCash + stripeIncoming,
    netLiquid: Math.round((bankCash + stripeIncoming - cardDebt) * 100) / 100,
    safeToSpend
  };

  // R61: the OkTAP worksheet already lists every booking whose jurisdiction was never
  // boundary-verified, with the dollars attached -- but you have to go and look at it.
  // Nothing told you to. This panel is the pointer, counted over the SAME filing month the
  // worksheet defaults to (last month) and with the same predicate, so the two figures agree
  // by construction; ci/verify-tax-review.sh asserts they still do.
  const taxReviewMonth = nowCT().subtract(1, 'month').format('YYYY-MM');
  const taxReviewRows = db.prepare(`
    SELECT b.tax_basis, b.tax_state_rate, b.tax_amount, b.tax_exempt_claimed, c.tax_exempt_cert
    FROM bookings b LEFT JOIN customers c ON c.id = b.customer_id
    WHERE b.status NOT IN ('cancelled','declined')
      AND strftime('%Y-%m', b.event_date) = ?
  `).all(taxReviewMonth);
  const taxReviewOpen = taxReviewRows.filter(r =>
    !(r.tax_exempt_claimed || r.tax_exempt_cert) && !jurisdictionVerified(r));
  const taxReview = {
    month: taxReviewMonth,
    count: taxReviewOpen.length,
    tax: Math.round(taxReviewOpen.reduce((a, r) => a + (r.tax_amount || 0), 0) * 100) / 100
  };

  res.render('admin/dashboard', {
    title: 'Dashboard - Bounce Man Admin',
    user: req.user, settings, stats, upcoming, recentActivity, unsignedContracts, taxReview,
    page: 'dashboard',
    analytics: {
      totalRevenue, earnedRevenue, earnedNetOfTax, cashCollected, balanceOwed,
      totalExpenses, operatingExpenses, netPosition, recoveryPct, avgTicket,
      pipeline, reimburseOwed, breakEven,
      taxOwed, taxNotYetDue, taxCollectedDelivered, taxRemitted, booksGap, overpaid
    },
    monthlyRevenue, equipmentUtil, bankAccounts, stripePayouts, finance, compare
  });
});

// === BOOKINGS ===
router.get('/bookings', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const status = req.query.status;
  const date = req.query.date;

  // 75 of the 78 bookings have already happened. Reverse-chronological "everything"
  // means the screen is 96% history, and the three jobs that have not happened yet --
  // the only ones anything can still be done about -- are three rows in a wall of 78.
  // Default to those. The scope is explicit, counted and one click wide, so nothing is
  // hidden, it is just not first.
  //
  // When a status or a date IS specified, default to 'all' instead: "Completed" and
  // "upcoming" together is an empty screen, and an empty screen reads as breakage.
  const WHENS = ['upcoming', 'past', 'all'];
  const when = WHENS.indexOf(String(req.query.when || '')) >= 0
    ? String(req.query.when)
    : ((status || date) ? 'all' : 'upcoming');

  const baseConditions = [];
  const baseParams = [];
  if (status) { baseConditions.push('b.status = ?'); baseParams.push(status); }
  if (date) { baseConditions.push('b.event_date = ?'); baseParams.push(date); }

  const scopeSql = {
    upcoming: "b.event_date >= date('now')",
    past: "b.event_date < date('now')",
    all: null
  };

  const conditions = baseConditions.slice();
  if (scopeSql[when]) conditions.push(scopeSql[when]);

  let query = `SELECT b.*, c.first_name, c.last_name, c.email, c.phone
    FROM bookings b JOIN customers c ON c.id = b.customer_id`;
  if (conditions.length) query += ' WHERE ' + conditions.join(' AND ');
  // Only these expressions can ever reach the query text; the key from the URL is a
  // lookup into this map, never a fragment of SQL.
  const BOOKING_COLS = {
    customer: 'c.last_name COLLATE NOCASE, c.first_name COLLATE NOCASE',
    when: 'b.event_date',
    status: 'b.status COLLATE NOCASE',
    total: 'CAST(b.total AS REAL)',
    booking: 'b.id'
  };
  // The default stays what it was: soonest first when looking forward, because the next
  // job is the one that matters; most recent first when looking back.
  const sort = listing.parseSort(req.query, BOOKING_COLS,
    { key: 'when', dir: when === 'upcoming' ? 'ASC' : 'DESC' });
  const tiebreak = sort.key === 'when'
    ? (sort.dir === 'ASC' ? ', b.event_start_time ASC, b.created_at ASC'
      : ', b.created_at DESC')
    : ', b.event_date DESC';
  query += ' ORDER BY ' + sort.sql + tiebreak;

  let countQ = 'SELECT COUNT(*) AS n FROM bookings b JOIN customers c ON c.id = b.customer_id';
  if (conditions.length) countQ += ' WHERE ' + conditions.join(' AND ');
  const matching = db.prepare(countQ).get(...baseParams).n;
  const pageInfo = listing.parsePage(req.query, matching);
  const link = listing.linker('/admin/bookings', req.query);

  const bookings = db.prepare(query + ' LIMIT ? OFFSET ?')
    .all(...baseParams, pageInfo.perPage, pageInfo.offset);

  // Counts carry whatever other filters are active, so the tabs never promise rows the
  // filter would exclude.
  const countFor = (scope) => {
    const c = baseConditions.slice();
    if (scopeSql[scope]) c.push(scopeSql[scope]);
    let q = 'SELECT COUNT(*) AS n FROM bookings b JOIN customers c ON c.id = b.customer_id';
    if (c.length) q += ' WHERE ' + c.join(' AND ');
    return db.prepare(q).get(...baseParams).n;
  };
  const scopeCounts = {
    upcoming: countFor('upcoming'),
    past: countFor('past'),
    all: countFor('all')
  };

  res.render('admin/bookings/list', {
    title: 'Bookings - Admin', user: req.user, settings, bookings,
    activeStatus: status || 'all', activeDate: date || '',
    activeWhen: when, scopeCounts, page: 'bookings',
    sort, pageInfo, link, listing
  });
});

router.get('/bookings/new', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const equipment = db.prepare("SELECT * FROM equipment WHERE status = 'available' ORDER BY sort_order").all();
  res.render('admin/bookings/new', {
    title: 'New Booking - Admin', user: req.user, settings, equipment, page: 'bookings',
    crumbs: [CRUMB.bookings, { label: 'New booking' }]
  });
});

router.post('/bookings/create', async (req, res) => {
  const db = getDb();
  const { v4: uuid } = require('uuid');
  const helpersLib = require('../lib/helpers');
  const { generateBookingNumber, getBookedEquipmentIds, isBlockedByWetDryRule, priceForBooking, isoOffset, calcPricing, resolveDeliveryFee, getPrice, getWetUpcharge } = helpersLib;
  const data = req.body;

  const equipIds = Array.isArray(data.equipment_ids) ? data.equipment_ids : (data.equipment_ids ? [data.equipment_ids] : []);
  if (!data.event_date || !equipIds.length) {
    return res.status(400).render('admin/bookings/new', {
      title: 'New Booking - Admin', user: req.user, settings: getSettings(),
      equipment: db.prepare("SELECT * FROM equipment WHERE status = 'available' ORDER BY sort_order").all(),
      error: 'Event date and at least one equipment item are required.', page: 'bookings'
    });
  }

  const rentalDays = Math.min(30, Math.max(1, parseInt(data.rental_days) || 1));
  const eventEndDate = rentalDays > 1
    ? (data.event_end_date || isoOffset(data.event_date, rentalDays - 1))
    : null;

  // Normalize overnight window so an admin-created overnight occupies all of day 1
  // (9 AM drop-off, held through the night; 9 AM next-day pickup is display-only).
  const adminHasOvernight = equipIds.some(id => (data['duration_' + id] || 'daily') === 'overnight');
  if (adminHasOvernight) {
    data.event_start_time = '09:00';
    data.event_end_time = '23:59';
  }

  const checkStart = data.event_start_time || '11:00';
  const checkEnd = data.event_end_time || '19:00';

  // ── Availability guard (pre-check, read-only) ────────────────────────────
  let bookingConflict = null;
  for (const eqId of equipIds) {
    const eq = db.prepare('SELECT * FROM equipment WHERE id = ?').get(eqId);
    if (!eq) continue;
    const durationType = data['duration_' + eqId] || 'daily';
    // Day 1
    const bookedCounts = getBookedEquipmentIds(db, data.event_date, checkStart, checkEnd, durationType);
    const totalQty = eq.quantity || 1;
    if ((bookedCounts.get(eqId) || 0) >= totalQty) {
      bookingConflict = `${eq.name} is already booked on ${data.event_date} at that time.`;
      break;
    }
    // Wet/dry rule
    const isWet = (data['wet_' + eqId] === '1');
    if (!isWet && isBlockedByWetDryRule(db, eqId, data.event_date, checkStart, false)) {
      bookingConflict = `${eq.name} cannot be booked dry within 48h of a wet rental.`;
      break;
    }
    // Extra days for multiday
    for (let d = 1; d < rentalDays; d++) {
      const extraDate = isoOffset(data.event_date, d);
      const extraCounts = getBookedEquipmentIds(db, extraDate, '00:00', '23:59:59', 'daily');
      if ((extraCounts.get(eqId) || 0) >= totalQty) {
        bookingConflict = `${eq.name} is not available on day ${d+1} (${extraDate}) of this ${rentalDays}-day rental.`;
        break;
      }
    }
    if (bookingConflict) break;
  }

  if (bookingConflict) {
    return res.render('admin/bookings/new', {
      title: 'New Booking - Admin', user: req.user, settings: getSettings(),
      equipment: db.prepare("SELECT * FROM equipment WHERE status = 'available' ORDER BY sort_order").all(),
      error: bookingConflict, page: 'bookings', formData: data,
      crumbs: [CRUMB.bookings, { label: 'New booking' }]
    });
  }

  // ── Reprice using priceForBooking ──────────────────────────────────────────
  // Ride-along pricing, same anchor rule the booking flow uses. Each admin line carries its
  // own duration, so the anchor is resolved from per-item options rather than one shared set.
  const adminAddonIds = helpersLib.addonPricedIds(db, equipIds.map((id) => {
    const row = db.prepare('SELECT * FROM equipment WHERE id = ?').get(id);
    if (!row) return null;
    return { eq: row, opts: { duration: data['duration_' + id] || 'daily', days: rentalDays, date: data.event_date } };
  }).filter(Boolean));
  let subtotal = 0;
  const lineItemsForInsert = [];
  for (const eqId of equipIds) {
    const eq = db.prepare('SELECT * FROM equipment WHERE id = ?').get(eqId);
    if (!eq) continue;
    const durationType = data['duration_' + eqId] || 'daily';
    const isWet = (data['wet_' + eqId] === '1');
    let unitPrice;
    try {
      unitPrice = priceForBooking(db, eq, { duration: durationType, days: rentalDays, wet: isWet, date: data.event_date, asAddon: adminAddonIds.has(eq.id) });
    } catch(e) {
      const basePrice = getPrice(eq, durationType);
      unitPrice = isWet ? basePrice + getWetUpcharge(eq) : basePrice;
    }
    subtotal += unitPrice;
    lineItemsForInsert.push({ eqId, eq, durationType, isWet, unitPrice });
  }

  // Delivery
  const deliveryZip = data.delivery_zip || null;
  let delivery_fee = parseFloat(data.delivery_fee || 0);
  // Recalc if zip provided and no manual override
  if (deliveryZip && !data.delivery_fee_override) {
    try {
      const zr = await resolveDeliveryFee(db, deliveryZip);
      if (zr.fee >= 0) delivery_fee = zr.fee;
    } catch(e) {}
  }

  // Discount (canonical order — compute but don't subtract from subtotal)
  const adminHelpers = require('../lib/helpers');
  const adminDiscountRow = adminHelpers.lookupDiscount(db, data.discount_code);
  const adminIsComp = adminHelpers.isCompCode(adminDiscountRow);
  // Comp zeroes the taxable base; percent/fixed come off the subtotal only.
  let discount_amount = adminIsComp ? subtotal : adminHelpers.discountAmountFor(adminDiscountRow, subtotal);

  // Tax + totals (canonical: tax on undiscounted subtotal, discount off final total)
  const taxExempt = data.tax_exempt_claimed === '1';
  const settings = getSettings();
  // Same shape as routes/booking.js: test the real city/county boundary (4 s deadline, cached, falls back
  // silently to the typed/ZIP city) and pass the verified jurisdiction object to calcPricing in place of a name.
  const tax_city = await require('../lib/tax-decision').resolveTaxCityBounded(deliveryZip, data.delivery_city || null, { address: data.delivery_address, state: 'OK' }, 6000);
  const pricing = calcPricing(settings, subtotal, delivery_fee, tax_city, taxExempt);
  const taxDec = require('../lib/tax-decision').taxDecision(tax_city, pricing, taxExempt);
  const { taxRate: tax_rate, taxAmount: tax_amount, damageWaiverFee: damage_waiver_fee } = pricing;
  let total = Math.round((pricing.total - discount_amount) * 100) / 100;
  // Comp: delivery survives a subtotal discount, so zero the whole thing and record
  // the full comped value as the discount for the books.
  if (adminIsComp) { discount_amount = pricing.total; total = 0; }
  const deposit_amount = Math.min(parseFloat(settings.deposit_flat || '50'), total);  // flat $50 deposit
  const balance_due = Math.round((total - deposit_amount) * 100) / 100;
  if (adminDiscountRow) adminHelpers.redeemDiscount(db, adminDiscountRow.id);

  // H-2: Customer upsert + all INSERTs in ONE transaction to prevent TOCTOU double-booking race
  let bookingId, bookingNumber;
  db.transaction(() => {
    // Re-check availability inside the write transaction (TOCTOU guard)
    for (const eqId of equipIds) {
      const eq = db.prepare('SELECT * FROM equipment WHERE id = ?').get(eqId);
      if (!eq) continue;
      const durationType = data['duration_' + eqId] || 'daily';
      const bookedCounts = getBookedEquipmentIds(db, data.event_date, checkStart, checkEnd, durationType);
      const totalQty = eq.quantity || 1;
      if ((bookedCounts.get(eqId) || 0) >= totalQty) throw new Error(`double-booking: ${eq.name}`);
      for (let d = 1; d < rentalDays; d++) {
        const extraDate = isoOffset(data.event_date, d);
        const extraCounts = getBookedEquipmentIds(db, extraDate, '00:00', '23:59:59', 'daily');
        if ((extraCounts.get(eqId) || 0) >= totalQty) throw new Error(`double-booking day ${d+1}: ${eq.name}`);
      }
    }

    // Create or find customer
    bookingId = uuid();
    bookingNumber = generateBookingNumber();
    let customer = null;
    if (data.email) {
      customer = db.prepare('SELECT * FROM customers WHERE email = ?').get(data.email);
    }
    if (!customer) {
      const customerId = uuid();
      const nm = require('../lib/helpers').normalizeCustomerName(data.first_name, data.last_name);
      db.prepare(`INSERT INTO customers (id, first_name, last_name, email, phone, source)
        VALUES (?, ?, ?, ?, ?, 'admin')`).run(
        customerId, nm.first_name, nm.last_name, data.email || null, adminHelpers.formatPhoneUS(data.phone) || null
      );
      customer = { id: customerId };
    }

    db.prepare(`INSERT INTO bookings (id, booking_number, customer_id, status, event_date, event_end_date,
      event_start_time, event_end_time, event_type, surface_type,
      delivery_address, delivery_city, delivery_state, delivery_zip,
      subtotal, delivery_fee, discount_amount, tax_amount, tax_rate, damage_waiver_fee,
      total, deposit_amount, balance_due, payment_status, internal_notes, source,
      tax_basis, tax_county, tax_place, tax_state_rate, tax_county_rate, tax_city_rate, tax_resolved_at,
      created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin', ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`).run(
      bookingId, bookingNumber, customer.id, data.status || 'confirmed',
      data.event_date, eventEndDate,
      data.event_start_time || null, data.event_end_time || null,
      data.event_type || null, data.surface_type || null,
      data.delivery_address || null, data.delivery_city || null,
      data.delivery_state || 'OK', deliveryZip,
      subtotal, delivery_fee, discount_amount, tax_amount, tax_rate, damage_waiver_fee,
      total, deposit_amount, balance_due,
      data.payment_status || 'unpaid', data.internal_notes || null,
      taxDec.tax_basis, taxDec.tax_county, taxDec.tax_place, taxDec.tax_state_rate,
      taxDec.tax_county_rate, taxDec.tax_city_rate, taxDec.tax_resolved_at
    );

    // Add booking items
    for (const item of lineItemsForInsert) {
      db.prepare(`INSERT INTO booking_items (id, booking_id, equipment_id, item_name, item_type, quantity, unit_price, total_price, duration_type, rental_days)
        VALUES (?, ?, ?, ?, 'equipment', 1, ?, ?, ?, ?)`).run(
        uuid(), bookingId, item.eqId, item.eq.name, item.unitPrice, item.unitPrice, item.durationType, rentalDays
      );
    }
  })();

  console.log('[ADMIN] Booking created:', bookingNumber, 'for', data.first_name, data.last_name);
  res.redirect('/admin/bookings/' + bookingId);
});

router.get('/bookings/:id', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const booking = db.prepare('SELECT b.*, c.*, b.id as id FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE b.id = ?').get(req.params.id);
  if (!booking) return res.redirect('/admin/bookings');

  const items = db.prepare(`SELECT bi.*, e.category,
    (SELECT image_path FROM equipment_images WHERE equipment_id = bi.equipment_id AND is_primary = 1 LIMIT 1) as image
    FROM booking_items bi LEFT JOIN equipment e ON e.id = bi.equipment_id WHERE bi.booking_id = ?`).all(req.params.id);
  const payments = db.prepare('SELECT * FROM payments WHERE booking_id = ? ORDER BY created_at DESC').all(req.params.id);
  // Calculate amount paid from payments
  const amountPaid = payments.reduce((sum, p) => sum + (p.status === 'completed' ? p.amount : 0), 0);
  booking.amount_paid = amountPaid;
  const contract = db.prepare('SELECT * FROM contracts WHERE booking_id = ?').get(req.params.id);
  // The roster is the users table -- the same source P0-1 uses to tell staff from
  // customers. One person today; it grows when he adds somebody.
  const roster = db.prepare(
    "SELECT name, email FROM users WHERE active = 1 AND name IS NOT NULL AND name <> '' ORDER BY name"
  ).all();
  const comms = db.prepare('SELECT * FROM communications WHERE booking_id = ? ORDER BY sent_at DESC').all(req.params.id);

  res.render('admin/bookings/detail', {
    // The browser tab and the admin header strip said "Booking BM-MW7DKI7K-17N",
    // which is the one thing on the page nobody is looking for. Name the human.
    title: [booking.first_name, booking.last_name].filter(Boolean).join(' ') +
      (booking.event_date ? ' \u00b7 ' + dayjs(booking.event_date).format('ddd, MMM D') : '') +
      ' - Admin',
    user: req.user, settings,
    booking, items, payments, contract, comms, roster, page: 'bookings',
    crumbs: [CRUMB.bookings, {
      label: [booking.first_name, booking.last_name].filter(Boolean).join(' ') || booking.booking_number
    }]
  });
});

router.get('/bookings/:id/contract', (req, res) => {
  const db = getDb();
  const contract = db.prepare('SELECT id FROM contracts WHERE booking_id = ?').get(req.params.id);
  if (!contract) return res.redirect('/admin/bookings/' + req.params.id);
  res.redirect('/contract/' + contract.id);
});

router.post('/bookings/:id/status', (req, res) => {
  const db = getDb();
  const { status } = req.body;
  db.prepare("UPDATE bookings SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, req.params.id);
  db.prepare('INSERT INTO activity_log (id, user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?)')
    .run(uuid(), req.user.id, 'booking_status_changed', 'booking', req.params.id, JSON.stringify({ status }));
  res.redirect(`/admin/bookings/${req.params.id}`);
});

router.post('/bookings/:id/notes', (req, res) => {
  const db = getDb();
  db.prepare("UPDATE bookings SET internal_notes = ?, updated_at = datetime('now') WHERE id = ?").run(req.body.notes, req.params.id);
  res.redirect(`/admin/bookings/${req.params.id}`);
});

router.post('/bookings/:id/crew', (req, res) => {
  const db = getDb();
  // The form has always posted crew_assigned while this read req.body.crew, so every
  // assignment silently stored NULL. Accept the roster pick, the free-text fallback, and
  // the old field name, so nothing that already points here breaks.
  const picked = String(req.body.crew || req.body.crew_assigned || '').trim();
  const crew = picked === '__other__'
    ? String(req.body.crew_other || '').trim()
    : picked;
  db.prepare("UPDATE bookings SET assigned_crew = ?, updated_at = datetime('now') WHERE id = ?")
    .run(crew || null, req.params.id);
  res.redirect(`/admin/bookings/${req.params.id}`);
});

// Record manual payment (cash, check, card on delivery)
router.post('/bookings/:id/payment', (req, res) => {
  const db = getDb();
  const { amount, payment_method, notes } = req.body;
  const bookingId = req.params.id;

  try {
    recordManualPayment(db, { bookingId, amount, paymentMethod: payment_method, notes, actor: req.user && (req.user.email || req.user.name) });
  } catch (err) {
    if (err.code === 'BOOKING_NOT_FOUND') return res.redirect('/admin/bookings?error=Booking+not+found');
    if (err.code === 'INVALID_AMOUNT') return res.redirect('/admin/bookings/' + bookingId + '?error=Invalid+amount');
    console.error('[ADMIN] payment recording failed:', err.message);
    return res.redirect('/admin/bookings/' + bookingId + '?error=Payment+failed');
  }

  res.redirect('/admin/bookings/' + bookingId + '?success=Payment+recorded');
});


// Bulk delete bookings
router.post('/api/bookings/bulk-delete', (req, res) => {
  const db = getDb();
  const { ids } = req.body;
  if (!ids || !Array.isArray(ids) || ids.length === 0) {
    return res.json({ success: false, error: 'No bookings selected' });
  }
  let deleted = 0;
  const del = db.transaction((bookingIds) => {
    for (const id of bookingIds) {
      db.prepare('DELETE FROM booking_items WHERE booking_id = ?').run(id);
      db.prepare('DELETE FROM payments WHERE booking_id = ?').run(id);
      db.prepare('DELETE FROM contracts WHERE booking_id = ?').run(id);
      db.prepare('DELETE FROM communications WHERE booking_id = ?').run(id);
      db.prepare('DELETE FROM reviews WHERE booking_id = ?').run(id);
      db.prepare('DELETE FROM delivery_route_stops WHERE booking_id = ?').run(id);
      db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
      deleted++;
    }
  });
  try {
    del(ids);
    console.log('[ADMIN] Bulk deleted', deleted, 'bookings');
    res.json({ success: true, deleted });
  } catch (e) {
    console.error('[ADMIN] Bulk delete error:', e.message);
    res.json({ success: false, error: e.message });
  }
});


// Bulk delete customers (only those without bookings)
router.post('/api/customers/bulk-delete', (req, res) => {
  const db = getDb();
  const { ids } = req.body;
  if (!ids || !Array.isArray(ids) || ids.length === 0) {
    return res.json({ success: false, error: 'No customers selected' });
  }

  // Check for customers with bookings
  const hasBookings = [];
  for (const id of ids) {
    const count = db.prepare('SELECT COUNT(*) as count FROM bookings WHERE customer_id = ?').get(id).count;
    if (count > 0) {
      const cust = db.prepare('SELECT first_name, last_name FROM customers WHERE id = ?').get(id);
      hasBookings.push(cust ? cust.first_name + ' ' + cust.last_name : id);
    }
  }
  if (hasBookings.length > 0) {
    return res.json({ success: false, error: 'Cannot delete customers with bookings: ' + hasBookings.join(', ') });
  }

  let deleted = 0;
  const del = db.transaction((customerIds) => {
    for (const id of customerIds) {
      db.prepare('DELETE FROM payments WHERE customer_id = ?').run(id);
      db.prepare('DELETE FROM communications WHERE customer_id = ?').run(id);
      db.prepare('DELETE FROM customers WHERE id = ?').run(id);
      deleted++;
    }
  });
  try {
    del(ids);
    console.log('[ADMIN] Bulk deleted', deleted, 'customers');
    res.json({ success: true, deleted });
  } catch (e) {
    console.error('[ADMIN] Customer bulk delete error:', e.message);
    res.json({ success: false, error: e.message });
  }
});

router.post('/bookings/:id/delete', (req, res) => {
  const db = getDb();
  const id = req.params.id;
  try {
    db.prepare('DELETE FROM booking_items WHERE booking_id = ?').run(id);
    db.prepare('DELETE FROM payments WHERE booking_id = ?').run(id);
    db.prepare('DELETE FROM contracts WHERE booking_id = ?').run(id);
    db.prepare('DELETE FROM communications WHERE booking_id = ?').run(id);
    db.prepare('DELETE FROM reviews WHERE booking_id = ?').run(id);
    db.prepare('DELETE FROM delivery_route_stops WHERE booking_id = ?').run(id);
    db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
    console.log('[ADMIN] Booking deleted:', id);
  } catch (e) {
    console.error('[ADMIN] Delete booking error:', e.message);
  }
  res.redirect('/admin/bookings');
});

// === EQUIPMENT ===
router.get('/equipment', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const equipment = db.prepare(`SELECT e.*,
    (SELECT image_path FROM equipment_images WHERE equipment_id = e.id AND is_primary = 1 LIMIT 1) as image
    FROM equipment e ORDER BY e.sort_order`).all();
  const categories = db.prepare('SELECT * FROM categories WHERE active = 1 ORDER BY sort_order').all();

  res.render('admin/equipment/list', {
    title: 'Equipment - Admin', user: req.user, settings, equipment, categories, page: 'equipment'
  });
});

router.get('/equipment/new', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const categories = db.prepare('SELECT * FROM categories WHERE active = 1 ORDER BY sort_order').all();
  res.render('admin/equipment/form', {
    title: 'Add Equipment - Admin', user: req.user, settings, categories,
    item: null, images: [], page: 'equipment',
    crumbs: [CRUMB.equipment, { label: 'Add equipment' }]
  });
});

router.post('/equipment', upload.array('images', 10), (req, res) => {
  const db = getDb();
  const data = req.body;

  // Validate price_extra_day is required
  if (!data.price_extra_day || parseFloat(data.price_extra_day) <= 0) {
    const categories = db.prepare('SELECT * FROM categories WHERE active = 1 ORDER BY sort_order').all();
    return res.status(422).render('admin/equipment/form', {
      title: 'Add Equipment - Admin', user: req.user, settings: getSettings(), categories,
      item: { ...data }, images: [], page: 'equipment',
      formError: 'Extra Day Price is required and must be greater than $0.'
    });
  }

  const itemId = uuid();
  const slug = data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

  db.prepare(`INSERT INTO equipment (id, name, slug, category, description, short_description,
    dimensions, weight_lbs, capacity_kids, age_range, setup_time_min, power_required,
    price_4hr, price_daily, price_overnight, price_wet, price_extra_day, price_addon, deposit_amount,
    replacement_cost, manufacturer, model, serial_number, purchase_date, condition, status, featured, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    itemId, data.name, slug, data.category, data.description, data.short_description,
    data.dimensions, data.weight_lbs || null, data.capacity_kids || null, data.age_range,
    data.setup_time_min || 15, data.power_required || '1 standard outlet',
    data.price_4hr || null, data.price_daily,
    data.price_overnight || null, data.price_wet || null,
    parseFloat(data.price_extra_day), addonInput(data.price_addon), data.deposit_amount || 50,
    data.replacement_cost || null, data.manufacturer, data.model, data.serial_number,
    data.purchase_date || null, data.condition || 'excellent', statusInput(data.status, 'available'),
    data.featured ? 1 : 0, data.sort_order || 0
  );

  // Handle uploaded images
  if (req.files?.length) {
    req.files.forEach((file, i) => {
      db.prepare('INSERT INTO equipment_images (id, equipment_id, image_path, is_primary, sort_order) VALUES (?, ?, ?, ?, ?)')
        .run(uuid(), itemId, `/uploads/equipment/${file.filename}`, i === 0 ? 1 : 0, i);
    });
  }

  db.prepare('INSERT INTO activity_log (id, user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?)')
    .run(uuid(), req.user.id, 'equipment_created', 'equipment', itemId, JSON.stringify({ name: data.name }));

  res.redirect('/admin/equipment');
});
router.get('/equipment/:id/edit', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const item = db.prepare('SELECT * FROM equipment WHERE id = ?').get(req.params.id);
  if (!item) return res.redirect('/admin/equipment');
  const images = db.prepare('SELECT * FROM equipment_images WHERE equipment_id = ? ORDER BY sort_order').all(req.params.id);
  const categories = db.prepare('SELECT * FROM categories WHERE active = 1 ORDER BY sort_order').all();

  res.render('admin/equipment/form', {
    title: `Edit ${item.name} - Admin`, user: req.user, settings,
    item, images, categories, page: 'equipment',
    crumbs: [CRUMB.equipment, { label: item.name }]
  });
});

router.post('/equipment/:id', upload.array('images', 10), (req, res) => {
  const db = getDb();
  const data = req.body;

  // Validate price_extra_day is required
  if (!data.price_extra_day || parseFloat(data.price_extra_day) <= 0) {
    const item = db.prepare('SELECT * FROM equipment WHERE id = ?').get(req.params.id) || { ...data, id: req.params.id };
    const images = db.prepare('SELECT * FROM equipment_images WHERE equipment_id = ? ORDER BY sort_order').all(req.params.id);
    const categories = db.prepare('SELECT * FROM categories WHERE active = 1 ORDER BY sort_order').all();
    return res.status(422).render('admin/equipment/form', {
      title: `Edit Equipment - Admin`, user: req.user, settings: getSettings(),
      item: { ...item, ...data }, images, categories, page: 'equipment',
      formError: 'Extra Day Price is required and must be greater than $0.'
    });
  }

  const slug = data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

  // R35: the stored status is the fallback when the submitted one is unrecognised.
  const prevStatus = (db.prepare('SELECT status FROM equipment WHERE id = ?')
    .get(req.params.id) || {}).status;

  db.prepare(`UPDATE equipment SET name=?, slug=?, category=?, description=?, short_description=?,
    dimensions=?, weight_lbs=?, capacity_kids=?, age_range=?, setup_time_min=?, power_required=?,
    price_4hr=?, price_daily=?, price_overnight=?, price_wet=?, price_extra_day=?, price_addon=?, deposit_amount=?,
    replacement_cost=?, manufacturer=?, model=?, serial_number=?, purchase_date=?, condition=?,
    status=?, featured=?, sort_order=?, updated_at=datetime('now')
    WHERE id=?`).run(
    data.name, slug, data.category, data.description, data.short_description,
    data.dimensions, data.weight_lbs || null, data.capacity_kids || null, data.age_range,
    data.setup_time_min || 15, data.power_required || '1 standard outlet',
    data.price_4hr || null, data.price_daily,
    data.price_overnight || null, data.price_wet || null,
    parseFloat(data.price_extra_day), addonInput(data.price_addon), data.deposit_amount || 50,
    data.replacement_cost || null, data.manufacturer, data.model, data.serial_number,
    data.purchase_date || null, data.condition || 'excellent', statusInput(data.status, prevStatus),
    data.featured ? 1 : 0, data.sort_order || 0, req.params.id
  );

  if (req.files?.length) {
    const existingCount = db.prepare('SELECT COUNT(*) as c FROM equipment_images WHERE equipment_id = ?').get(req.params.id).c;
    req.files.forEach((file, i) => {
      // Fix permissions so nginx/Docker can serve the file
      try { require('fs').chmodSync(file.path, 0o644); } catch {}
      const isPrimary = (existingCount === 0 && i === 0) ? 1 : 0;
      db.prepare('INSERT INTO equipment_images (id, equipment_id, image_path, is_primary, sort_order) VALUES (?, ?, ?, ?, ?)')
        .run(uuid(), req.params.id, `/uploads/equipment/${file.filename}`, isPrimary, existingCount + i);
    });
  }

  res.redirect('/admin/equipment/' + req.params.id + '/edit');
});


// Set image as primary/featured
router.get('/equipment/image/:imgId/set-primary', (req, res) => {
  const db = getDb();
  const img = db.prepare('SELECT * FROM equipment_images WHERE id = ?').get(req.params.imgId);
  if (!img) return res.redirect('/admin/equipment');

  // Clear all primary flags for this equipment, then set the selected one
  db.prepare('UPDATE equipment_images SET is_primary = 0 WHERE equipment_id = ?').run(img.equipment_id);
  db.prepare('UPDATE equipment_images SET is_primary = 1 WHERE id = ?').run(req.params.imgId);

  res.redirect('/admin/equipment/' + img.equipment_id + '/edit');
});

// Delete image
router.get('/equipment/image/:imgId/delete', (req, res) => {
  const db = getDb();
  const img = db.prepare('SELECT * FROM equipment_images WHERE id = ?').get(req.params.imgId);
  if (!img) return res.redirect('/admin/equipment');

  const equipmentId = img.equipment_id;
  db.prepare('DELETE FROM equipment_images WHERE id = ?').run(req.params.imgId);

  // If we deleted the primary, make the first remaining image primary
  if (img.is_primary) {
    const next = db.prepare('SELECT id FROM equipment_images WHERE equipment_id = ? ORDER BY sort_order LIMIT 1').get(equipmentId);
    if (next) db.prepare('UPDATE equipment_images SET is_primary = 1 WHERE id = ?').run(next.id);
  }

  // Try to delete the file from disk
  try {
    const filePath = path.join(__dirname, '..', img.image_path.startsWith('/uploads') ? img.image_path : 'public' + img.image_path);
    require('fs').unlinkSync(filePath);
  } catch { /* file may not exist or be in Docker volume */ }

  res.redirect('/admin/equipment/' + equipmentId + '/edit');
});

// Delete equipment item
router.post('/equipment/:id/delete', (req, res) => {
  const db = getDb();
  const id = req.params.id;
  try {
    // Delete related images first
    const images = db.prepare('SELECT image_path FROM equipment_images WHERE equipment_id = ?').all(id);
    db.prepare('DELETE FROM equipment_images WHERE equipment_id = ?').run(id);
    // Delete booking items referencing this equipment
    db.prepare('DELETE FROM booking_items WHERE equipment_id = ?').run(id);
    // Delete maintenance logs
    db.prepare('DELETE FROM maintenance_log WHERE equipment_id = ?').run(id);
    // Delete the equipment itself
    db.prepare('DELETE FROM equipment WHERE id = ?').run(id);
    console.log('[ADMIN] Equipment deleted:', id);
    // Try to delete image files
    images.forEach(img => {
      try {
        const filePath = require('path').join(__dirname, '..', img.image_path.startsWith('/uploads') ? img.image_path : 'public' + img.image_path);
        require('fs').unlinkSync(filePath);
      } catch { /* ignore */ }
    });
  } catch (e) {
    console.error('[ADMIN] Delete equipment error:', e.message);
  }
  res.redirect('/admin/equipment');
});

// === CUSTOMERS ===
router.get('/customers', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const search = req.query.q;

  // This list used to end in `LIMIT 100` with no pager and no notice, and there are 91
  // customers. At 101 it would simply have stopped showing people. A limit without a
  // pager is a silent lie about what exists -- so now every row is reachable.
  const CUSTOMER_COLS = {
    name: 'last_name COLLATE NOCASE, first_name COLLATE NOCASE',
    email: 'email COLLATE NOCASE',
    // Sort by the number, not by how it happens to be punctuated in the column.
    phone: "REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(phone,''),'(',''),')',''),'-',''),' ','')",
    // Sorting on the computed aliases, not on the stored columns -- P2-9 made these two
    // sortable while they were still wrong for a quarter of the list.
    bookings: 'booking_count',
    revenue: 'revenue_total',
    joined: 'created_at'
  };
  const sort = listing.parseSort(req.query, CUSTOMER_COLS, { key: 'joined', dir: 'DESC' });

  const where = search
    ? ' WHERE first_name LIKE ? OR last_name LIKE ? OR email LIKE ? OR phone LIKE ?'
    : '';
  const params = search ? [`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`] : [];

  const matching = db.prepare('SELECT COUNT(*) AS n FROM customers' + where).get(...params).n;
  const pageInfo = listing.parsePage(req.query, matching);
  const link = listing.linker('/admin/customers', req.query);

  // These two were read from stored columns that only some write paths maintain, so
  // they were wrong for 12 and 24 customers respectively. Computed here they cannot drift.
  const CUSTOMER_SELECT = `SELECT c.*,
      (SELECT COUNT(*) FROM bookings b WHERE b.customer_id = c.id) AS booking_count,
      (SELECT COALESCE(SUM(p.amount - COALESCE(p.refund_amount, 0)), 0) FROM payments p
         WHERE p.customer_id = c.id AND p.status = 'completed') AS revenue_total
    FROM customers c`;
  const customers = db.prepare(
    CUSTOMER_SELECT + where + ' ORDER BY ' + sort.sql + ', c.id DESC LIMIT ? OFFSET ?'
  ).all(...params, pageInfo.perPage, pageInfo.offset);

  res.render('admin/customers/list', {
    title: 'Customers - Admin', user: req.user, settings, customers,
    search: search || '', page: 'customers', sort, pageInfo, link, listing
  });
});

router.get('/customers/:id', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
  if (!customer) return res.redirect('/admin/customers');

  const bookings = db.prepare('SELECT * FROM bookings WHERE customer_id = ? ORDER BY event_date DESC').all(req.params.id);
  const payments = db.prepare('SELECT * FROM payments WHERE customer_id = ? ORDER BY created_at DESC').all(req.params.id);
  const comms = db.prepare('SELECT * FROM communications WHERE customer_id = ? ORDER BY sent_at DESC').all(req.params.id);

  res.render('admin/customers/detail', {
    title: `${customer.first_name} ${customer.last_name} - Admin`, user: req.user, settings,
    customer, bookings, payments, comms, page: 'customers', error: req.query.error,
    crumbs: [CRUMB.customers, {
      label: [customer.first_name, customer.last_name].filter(Boolean).join(' ') || 'Customer'
    }]
  });
});

router.post('/customers/:id/tax-exempt', (req, res) => {
  const db = getDb();
  const { tax_exempt, tax_exempt_cert } = req.body;
  // Only touch a field the form actually submitted. This used to NULL an existing
  // exemption certificate on any save that didn't happen to include the input —
  // and a lost certificate turns an exempt sale into an unbacked one, where the
  // burden of proof is on us (OAC 710:65-1-4(a)).
  if (typeof tax_exempt_cert !== 'undefined') {
    db.prepare("UPDATE customers SET tax_exempt_cert = ?, updated_at = datetime('now') WHERE id = ?")
      .run(String(tax_exempt_cert).trim() || null, req.params.id);
  }
  if (typeof tax_exempt !== 'undefined') {
    db.prepare("UPDATE customers SET tax_exempt = ?, updated_at = datetime('now') WHERE id = ?")
      .run([].concat(tax_exempt).includes('1') ? 1 : 0, req.params.id);
  }
  console.log('[ADMIN] Tax exempt updated for customer:', req.params.id, 'exempt:', tax_exempt);
  res.redirect('/admin/customers/' + req.params.id);
});

// Append a timestamped internal note to the customer record.
router.post('/customers/:id/notes', (req, res) => {
  const db = getDb();
  const note = (req.body.note || '').trim();
  if (note) {
    const cust = db.prepare('SELECT notes FROM customers WHERE id = ?').get(req.params.id);
    const stamp = new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' });
    const appended = (cust && cust.notes ? cust.notes + '\n\n' : '') + '[' + stamp + '] ' + note;
    db.prepare("UPDATE customers SET notes = ?, updated_at = datetime('now') WHERE id = ?").run(appended, req.params.id);
  }
  res.redirect('/admin/customers/' + req.params.id);
});

router.post('/customers/:id/delete', (req, res) => {
  const db = getDb();
  const id = req.params.id;

  // Protect customer data - don't delete if they have bookings
  const bookingCount = db.prepare('SELECT COUNT(*) as count FROM bookings WHERE customer_id = ?').get(id).count;
  if (bookingCount > 0) {
    console.log('[ADMIN] Cannot delete customer with', bookingCount, 'active bookings:', id);
    return res.redirect('/admin/customers/' + id + '?error=has_bookings');
  }

  // No bookings - safe to delete customer and their communications/payments
  db.prepare('DELETE FROM payments WHERE customer_id = ?').run(id);
  db.prepare('DELETE FROM communications WHERE customer_id = ?').run(id);
  db.prepare('DELETE FROM customers WHERE id = ?').run(id);
  console.log('[ADMIN] Customer deleted:', id);
  res.redirect('/admin/customers');
});
// === CALENDAR ===
router.get('/calendar', (req, res) => {
  const db = getDb();
  const settings = getSettings();

  const bookings = db.prepare(`
    SELECT b.id, b.booking_number, b.event_date, b.event_end_date, b.event_start_time, b.event_end_time, b.status,
      c.first_name, c.last_name,
      MAX(bi.rental_days) as rental_days,
      GROUP_CONCAT(bi.item_name, ', ') as items,
      -- R5. The headline on a calendar event is the unit, so it has to be the RIGHT
      -- unit. Alphabetical would have headlined "Cornhole Set" over "Mini Castle
      -- Bounce House & Slide", and GROUP_CONCAT's order is not defined anyway.
      -- Price picks it out cleanly: in every multi-item booking in the database the
      -- rental is the dearest line and the extras -- cornhole, a generator, the
      -- night-before delivery fee -- fall below it. item_name breaks ties so the
      -- choice is stable between page loads.
      (SELECT bi2.item_name FROM booking_items bi2 WHERE bi2.booking_id = b.id
         ORDER BY bi2.unit_price DESC, bi2.item_name ASC LIMIT 1) as primary_item,
      (SELECT COUNT(*) FROM booking_items bi3 WHERE bi3.booking_id = b.id) as item_count
    FROM bookings b
    JOIN customers c ON c.id = b.customer_id
    LEFT JOIN booking_items bi ON bi.booking_id = b.id
    WHERE b.status NOT IN ('cancelled', 'declined')
    GROUP BY b.id
    ORDER BY b.event_date
  `).all();

  // R1: blocked_dates is per-EQUIPMENT, not per-day -- 61 of its 63 rows carry an
  // equipment_id. The name is what makes the summary above the calendar say something
  // ("Castle Clash unavailable Jun 10 - Jun 14") rather than "3 units unavailable".
  const blocked = db.prepare(`
    SELECT bd.date, bd.reason, bd.equipment_id, e.name AS equipment_name
    FROM blocked_dates bd
    LEFT JOIN equipment e ON e.id = bd.equipment_id
    ORDER BY bd.date
  `).all();

  res.render('admin/calendar', {
    title: 'Calendar - Admin', user: req.user, settings, bookings, blocked, page: 'calendar'
  });
});

// === CALENDAR, BY UNIT (R16) ===
// The month grid answers "what is on the 14th". It cannot answer "what is the Castle
// doing", because one unit's month is scattered across thirty cells -- and on Saturday,
// the only column with real work in it, those cells overflow and clip. Here a unit is a
// ROW, so one unit's month is one line and a double-book is two marks on that line
// instead of two events that look exactly like two bookings on two different units.
//
// This is NOT an availability screen and nothing it renders uses that word. Nehemiah's
// framing, 2026-11-18: show what is BOOKED, and free is what is left over. The single
// assumption the page must not invite is that an empty cell can be hired -- a blocked day
// carries no booking at all, and every booking also holds buffer_min either side of
// itself. So blocks are drawn as marks and the buffer is stated in the footnote.
//
// Availability itself is never recomputed here. getBookedEquipmentIds() is the only
// correct source -- it is what the public booking flow asks -- and this route calls it
// once per day exactly as that flow does.
router.get('/calendar/units', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const { getBookedEquipmentIds, isoOffset, todayCT, fmtTime12 } = require('../lib/helpers');

  const DAYS = 28;
  const today = todayCT();
  const start = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(req.query.start || '')) ? req.query.start : today;
  const showAddons = req.query.addons === '1';
  const bufferMin = Number(settings.buffer_min || 120);

  const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const days = [];
  for (let i = 0; i < DAYS; i++) {
    const date = isoOffset(start, i);
    const dt = new Date(date + 'T12:00:00Z');
    const prev = i > 0 ? days[i - 1].date : null;
    days.push({
      date,
      dow: dt.getUTCDay(),
      dom: dt.getUTCDate(),
      monthLabel: MON[dt.getUTCMonth()],
      monthFirst: i === 0 || date.slice(5, 7) !== prev.slice(5, 7),
      isToday: date === today
    });
  }
  const end = days[days.length - 1].date;

  // An add-on is not a unit and a service is not stock: "Guaranteed Night-Before
  // Delivery" carries quantity 999. Both are hidden unless asked for.
  const allUnits = db.prepare(
    "SELECT id, name, COALESCE(category, '') category, COALESCE(quantity, 1) quantity FROM equipment"
  ).all();
  const units = allUnits.filter(u => showAddons || (u.category !== 'add_ons' && Number(u.quantity) < NON_STOCK_QUANTITY));

  const rows = db.prepare(`
    SELECT b.id, b.status, b.event_date, b.event_end_date, b.event_start_time, b.event_end_time,
           bi.equipment_id, c.first_name, c.last_name
    FROM bookings b
    JOIN booking_items bi ON bi.booking_id = b.id
    JOIN customers c ON c.id = b.customer_id
    WHERE b.status NOT IN ('cancelled', 'declined')
      AND bi.equipment_id IS NOT NULL
      AND ((b.event_date BETWEEN ? AND ?)
        OR (b.event_end_date IS NOT NULL AND b.event_date <= ? AND b.event_end_date >= ?))
  `).all(start, end, end, start);

  const blockedRows = db.prepare(
    'SELECT date, equipment_id, COALESCE(reason, \'\') reason FROM blocked_dates WHERE date BETWEEN ? AND ?'
  ).all(start, end);
  // A row with no equipment_id closes the whole day; getBookedEquipmentIds only reports
  // the per-unit ones, so the day-wide ones are carried separately.
  const dayWide = new Map();
  blockedRows.filter(b => !b.equipment_id).forEach(b => dayWide.set(b.date, b.reason));
  const unitBlockReason = new Map();
  blockedRows.filter(b => b.equipment_id).forEach(b => unitBlockReason.set(b.date + '|' + b.equipment_id, b.reason));

  const covers = (r, date) =>
    r.event_date === date || (r.event_end_date && r.event_date <= date && r.event_end_date >= date);

  const takenByDay = new Map();
  days.forEach(d => takenByDay.set(d.date, getBookedEquipmentIds(db, d.date, '00:00', '23:59:59', 'daily')));

  const nameOf = (r) => ((r.first_name || '') + ' ' + (r.last_name || '')).trim() || 'Booking';

  function cellFor(unit, day) {
    const mine = rows.filter(r => r.equipment_id === unit.id && covers(r, day.date));
    const cap = Math.max(1, Number(unit.quantity) || 1);
    const taken = takenByDay.get(day.date).get(unit.id) || 0;
    const blockedHere = taken >= BLOCKED_COUNT_SENTINEL || dayWide.has(day.date);
    const key = blockedHere ? 'blocked' : mine.map(r => r.id).sort().join(',');

    let kind = 'free', label = '', tip = unit.name + ' - nothing booked';
    if (blockedHere) {
      const why = unitBlockReason.get(day.date + '|' + unit.id) || dayWide.get(day.date) || '';
      kind = 'blocked';
      label = '&times;';
      tip = unit.name + ' - blocked' + (why ? ': ' + why : '') + ' - not offered to anyone';
    } else if (mine.length) {
      const counted = Math.min(taken || mine.length, BLOCKED_COUNT_SENTINEL);
      const allPending = mine.every(r => r.status === 'pending');
      if (counted > cap) { kind = 'double'; label = counted + '/' + cap; }
      else if (counted < cap) { kind = 'partial'; label = counted + '/' + cap; }
      else kind = allPending ? 'hold' : 'booked';
      tip = unit.name + ' - ' + mine.map(r =>
        nameOf(r) + ' (' + fmtTime12(r.event_start_time) + ' to ' + fmtTime12(r.event_end_time) +
        ', ' + r.status + ')').join('; ');
    }
    return { kind, label, tip, key, sat: day.dow === 6, today: day.isToday, monthFirst: day.monthFirst };
  }

  const CAT_ORDER = ['bounce-houses', 'combo-units', 'water-slides', 'obstacle-courses',
                     'interactive-games', 'soft-play', 'add_ons'];
  const CAT_LABEL = {
    'bounce-houses': 'Bounce houses', 'combo-units': 'Combos', 'water-slides': 'Water slides',
    'obstacle-courses': 'Obstacle courses', 'interactive-games': 'Interactive games',
    'soft-play': 'Soft play', 'add_ons': 'Add-ons'
  };
  const ordered = units.slice().sort((a, b) => {
    const ai = CAT_ORDER.indexOf(a.category), bi = CAT_ORDER.indexOf(b.category);
    if (ai !== bi) return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    return a.name.localeCompare(b.name);
  });

  const groups = [];
  ordered.forEach(u => {
    const cells = days.map(d => cellFor(u, d));
    // A booking that runs Friday to Sunday is one bar, not three squares: the radius and
    // the gap are dropped where the same booking (or the same block) continues.
    cells.forEach((c, i) => {
      c.contL = c.kind !== 'free' && i > 0 && cells[i - 1].key === c.key;
      c.contR = c.kind !== 'free' && i < cells.length - 1 && cells[i + 1].key === c.key;
      if (c.kind === 'blocked' && c.contL) c.label = '';
    });
    const g = groups.length && groups[groups.length - 1].category === u.category
      ? groups[groups.length - 1]
      : (groups.push({ category: u.category, label: CAT_LABEL[u.category] || u.category, units: [] }),
         groups[groups.length - 1]);
    g.units.push(Object.assign({}, u, { cells }));
  });

  const fmtRange = (iso) => {
    const dt = new Date(iso + 'T12:00:00Z');
    return MON[dt.getUTCMonth()] + ' ' + dt.getUTCDate();
  };

  res.render('admin/calendar-units', {
    title: 'Calendar by unit - Admin',
    user: req.user,
    settings,
    page: 'calendar',
    days,
    groups,
    bufferMin,
    start,
    showAddons,
    addonQS: showAddons ? '&addons=1' : '',
    prevStart: isoOffset(start, -DAYS),
    nextStart: isoOffset(start, DAYS),
    rangeLabel: fmtRange(start) + ' to ' + fmtRange(end) + ', ' + end.slice(0, 4)
  });
});

// Chasing a signature used to mean re-sending the whole booking confirmation to a
// customer who already had it, because the contract link only ever travelled inside
// that email and the delivery reminder. This sends only the signing link.
router.post('/bookings/:id/contract/send', async (req, res) => {
  const db = getDb();
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(req.params.id);
  if (!booking) return res.redirect('/admin/bookings');
  const back = '/admin/bookings/' + booking.id;

  const contract = db.prepare('SELECT * FROM contracts WHERE booking_id = ?').get(booking.id);
  if (!contract) return res.redirect(back + '?sent=nocontract');
  if (Number(contract.signed) === 1) return res.redirect(back + '?sent=already');

  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(booking.customer_id);
  if (!customer || !customer.email) return res.redirect(back + '?sent=noemail');

  try {
    await require('../services/email').sendContractForSignature(booking, customer, contract.id);
  } catch (err) {
    console.error('[CONTRACT SEND]', err.message);
    return res.redirect(back + '?sent=failed');
  }

  // There is no contracts.sent_at column, so the record of having asked lives where the
  // rest of a booking's history lives.
  db.prepare('INSERT INTO activity_log (id, user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?)')
    .run(uuid(), req.user && req.user.id ? req.user.id : null, 'contract_signature_requested',
      'booking', booking.id, 'Signing link emailed to ' + customer.email);
  require('../lib/helpers').appendInternalNote(
    db, booking.id, 'admin', 'Contract signing link emailed to ' + customer.email);

  res.redirect(back + '?sent=ok');
});

// Breadcrumb parents (P2-5). Named rather than inlined so a label or a URL changes in
// one place -- the nav already learned that lesson in P2-3.
const CRUMB = {
  bookings:  { label: 'Bookings',        href: '/admin/bookings' },
  customers: { label: 'Customers',       href: '/admin/customers' },
  equipment: { label: 'Equipment',       href: '/admin/equipment' },
  inbox:     { label: 'Inbox',           href: '/admin/inbox' },
  settings:  { label: 'Settings',        href: '/admin/settings' },
  events:    { label: 'Walk-up events',  href: '/admin/events' },
  ads:       { label: 'Ad dashboard',    href: '/admin/ads' }
};

// === GLOBAL SEARCH ===

// 78 bookings, 91 customers, 19 pieces of equipment -- 188 rows in all. At that size
// the honest implementation is to read them and filter in JS: it is one query per
// search, it handles the things SQL here cannot (phone numbers are stored both as
// "5806280870" and as "(580) 763-0516", so matching a typed number means normalising
// BOTH sides to digits), and it is sub-millisecond. If this ever grows past a few
// thousand rows it wants a real index instead -- that is the line to watch, not the
// query shape.
function searchDigits(v) {
  return String(v == null ? '' : v).replace(/\D/g, '');
}

// Exact beats prefix beats substring, so typing a full surname puts that person above
// everyone who merely contains those letters.
function searchScore(hay, needle) {
  const h = String(hay == null ? '' : hay).toLowerCase();
  if (!h) return 0;
  if (h === needle) return 100;
  if (h.startsWith(needle)) return 60;
  const at = h.indexOf(needle);
  if (at === 0) return 60;
  if (at > 0) return 25;
  return 0;
}

router.get('/search.json', (req, res) => {
  const q = String(req.query.q || '').trim();
  // One character matches most of the database, which is noise, not a search.
  if (q.length < 2) return res.json({ q, results: [] });

  const db = getDb();
  const needle = q.toLowerCase();
  const digits = searchDigits(q);
  const byDigits = digits.length >= 3;
  const results = [];

  const customers = db.prepare(`
    SELECT c.id, c.first_name, c.last_name, c.email, c.phone, c.city,
      (SELECT COUNT(*) FROM bookings b WHERE b.customer_id = c.id) AS bookings
    FROM customers c
  `).all();

  for (const c of customers) {
    const name = [c.first_name, c.last_name].filter(Boolean).join(' ');
    let score = Math.max(
      searchScore(name, needle),
      searchScore(c.last_name, needle),
      searchScore(c.first_name, needle),
      searchScore(c.email, needle)
    );
    if (byDigits && searchDigits(c.phone).indexOf(digits) >= 0) score = Math.max(score, 70);
    if (!score) continue;
    const bits = [];
    if (c.phone) bits.push(c.phone);
    if (c.city) bits.push(c.city);
    bits.push(c.bookings === 1 ? '1 booking' : c.bookings + ' bookings');
    results.push({
      kind: 'Customer',
      title: name || c.email || 'Unnamed customer',
      subtitle: bits.join(' · '),
      url: '/admin/customers/' + c.id,
      score: score + (c.bookings > 0 ? 5 : 0)
    });
  }

  const bookings = db.prepare(`
    SELECT b.id, b.booking_number, b.event_date, b.status, b.balance_due,
      b.delivery_address, b.delivery_city, c.first_name, c.last_name, c.phone
    FROM bookings b LEFT JOIN customers c ON c.id = b.customer_id
  `).all();

  for (const b of bookings) {
    const name = [b.first_name, b.last_name].filter(Boolean).join(' ');
    let score = Math.max(
      searchScore(b.booking_number, needle),
      searchScore(name, needle),
      searchScore(b.last_name, needle),
      searchScore(b.delivery_address, needle),
      searchScore(b.delivery_city, needle)
    );
    if (byDigits) {
      if (searchDigits(b.phone).indexOf(digits) >= 0) score = Math.max(score, 70);
      if (searchDigits(b.booking_number).indexOf(digits) >= 0) score = Math.max(score, 65);
    }
    if (!score) continue;
    const when = b.event_date ? dayjs(b.event_date).format('ddd, MMM D YYYY') : 'No date';
    const bits = [when];
    if (name) bits.push(name);
    if (b.delivery_city) bits.push(b.delivery_city);
    if (Number(b.balance_due) > 0) bits.push('$' + money2(b.balance_due) + ' due');
    results.push({
      kind: 'Booking',
      title: b.booking_number || 'Booking',
      subtitle: bits.join(' · '),
      url: '/admin/bookings/' + b.id,
      status: b.status || '',
      // A booking that has already happened is rarely what he is looking for.
      score: score + (b.event_date >= nowCT().format('YYYY-MM-DD') ? 8 : 0)
    });
  }

  const equipment = db.prepare('SELECT id, name, status FROM equipment').all();
  for (const e of equipment) {
    const score = searchScore(e.name, needle);
    if (!score) continue;
    results.push({
      kind: 'Equipment',
      title: e.name || 'Equipment',
      subtitle: e.status || '',
      url: '/admin/equipment',
      score
    });
  }

  results.sort((a, b) => (b.score - a.score) || a.title.localeCompare(b.title));
  res.json({ q, results: results.slice(0, 12) });
});

// === DELIVERY ROUTES ===

// fmtTime12() lived here until V7. It was a second copy of lib/helpers' fmtTime12, added
// by P0-2 without noticing that one existed. Deleted; its stricter hour check was folded
// into fmtTime12, which is now the only time formatter in the codebase.

function money2(n) {
  const v = Number(n);
  return (isFinite(v) ? v : 0).toFixed(2);
}

router.get('/delivery', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const raw = String(req.query.date || '').trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) && dayjs(raw).isValid()
    ? raw
    : nowCT().format('YYYY-MM-DD');

  // delivery_route_order is the operator's hand-set run order. It is null on every
  // booking today and delivery_route_stops is empty, so in practice this sorts by the
  // time the truck has to be there -- but when he does start ordering a run, that order
  // wins. NULLs sort last rather than first, which SQLite would otherwise do.
  const deliveries = db.prepare(`
    SELECT b.*, c.first_name, c.last_name, c.phone,
      GROUP_CONCAT(bi.item_name, ', ') as items
    FROM bookings b
    JOIN customers c ON c.id = b.customer_id
    LEFT JOIN booking_items bi ON bi.booking_id = b.id
    WHERE b.event_date = ? AND b.status NOT IN ('cancelled', 'declined')
    GROUP BY b.id
    ORDER BY
      CASE WHEN b.delivery_route_order IS NULL THEN 1 ELSE 0 END,
      b.delivery_route_order,
      COALESCE(NULLIF(b.setup_time, ''), NULLIF(b.event_start_time, ''), '99:99'),
      b.booking_number
  `).all(date);

  const stops = deliveries.map((d, i) => {
    const start = fmtTime12(d.event_start_time);
    const end = fmtTime12(d.event_end_time);
    const cityBits = [d.delivery_city, d.delivery_state].filter(Boolean).join(', ');
    const cityLine = [cityBits, d.delivery_zip].filter(Boolean).join(' ');
    const name = [d.first_name, d.last_name].filter(Boolean).join(' ') || 'No name on file';
    // The balance is what he collects at the door -- the standing rule is that the
    // balance is always taken at delivery, never earlier -- so it is the one figure on
    // this screen that costs money if it is wrong.
    const balance = Number(d.balance_due) > 0 ? Number(d.balance_due) : 0;
    return {
      n: i + 1,
      id: d.id,
      booking_number: d.booking_number || '',
      name,
      phone: d.phone || '',
      phoneHref: String(d.phone || '').replace(/[^0-9+]/g, ''),
      window: start && end ? start + ' \u2013 ' + end : (start || end || 'No time set'),
      setupLabel: fmtTime12(d.setup_time),
      pickupLabel: fmtTime12(d.pickup_time),
      address: d.delivery_address || '',
      cityLine,
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=' +
        encodeURIComponent([d.delivery_address, cityLine].filter(Boolean).join(', ')),
      balance,
      balanceLabel: money2(balance),
      signed: Number(d.contract_signed) === 1,
      crew: d.assigned_crew || '',
      items: d.items ? String(d.items).split(', ').filter(Boolean) : [],
      notes: d.delivery_notes || ''
    };
  });

  const toCollect = stops.reduce((sum, s) => sum + s.balance, 0);
  const todayStr = nowCT().format('YYYY-MM-DD');
  const isToday = date === todayStr;
  const d = dayjs(date);

  // Only looked up for the empty state, so the question "then when?" has an answer
  // instead of a dead end.
  let nextBooked = null;
  if (!stops.length) {
    const nb = db.prepare(`
      SELECT event_date, COUNT(*) AS c FROM bookings
      WHERE event_date > ? AND status NOT IN ('cancelled', 'declined')
      GROUP BY event_date ORDER BY event_date LIMIT 1
    `).get(date);
    if (nb) {
      nextBooked = {
        date: nb.event_date,
        count: nb.c,
        label: dayjs(nb.event_date).format('dddd, MMMM D')
      };
    }
  }

  const day = {
    date,
    isToday,
    prev: d.subtract(1, 'day').format('YYYY-MM-DD'),
    next: d.add(1, 'day').format('YYYY-MM-DD'),
    plainDate: d.format('dddd, MMMM D'),
    heading: isToday ? 'Today' : d.format('dddd, MMMM D'),
    subheading: isToday
      ? d.format('dddd, MMMM D') + ' \u2014 every stop, in the order you drive it'
      : (d.isBefore(dayjs(todayStr)) ? 'A past day' : 'An upcoming day') +
        ' \u2014 every stop, in the order you drive it',
    toCollect,
    toCollectLabel: money2(toCollect),
    unsigned: stops.filter(s => !s.signed).length,
    ordered: deliveries.some(x => x.delivery_route_order !== null),
    saturdayLanding: isToday && nowCT().day() === 6,
    nextBooked
  };

  res.render('admin/delivery', {
    title: (isToday ? 'Today' : 'Delivery Schedule') + ' - Admin',
    user: req.user, settings, stops, day, date, page: 'delivery'
  });
});

// === REPORTS ===
router.get('/reports', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const period = req.query.period || 'month';

  let dateFilter;
  if (period === 'week') dateFilter = nowCT().subtract(7, 'day').format('YYYY-MM-DD');
  else if (period === 'month') dateFilter = nowCT().subtract(30, 'day').format('YYYY-MM-DD');
  else if (period === 'quarter') dateFilter = nowCT().subtract(90, 'day').format('YYYY-MM-DD');
  else dateFilter = nowCT().subtract(365, 'day').format('YYYY-MM-DD');

  const revenue = db.prepare('SELECT COALESCE(SUM(total), 0) as total FROM bookings WHERE created_at >= ? AND status != \'cancelled\'').get(dateFilter);
  const bookingCount = db.prepare('SELECT COUNT(*) as c FROM bookings WHERE created_at >= ? AND status != \'cancelled\'').get(dateFilter);
  const avgTicket = db.prepare('SELECT COALESCE(AVG(total), 0) as avg FROM bookings WHERE created_at >= ? AND status != \'cancelled\'').get(dateFilter);

  // Group by the equipment row, not bi.item_name — item_name bakes the wet/dry choice
  // into the text ("Buccaneer Bay" vs "Buccaneer Bay (Wet)"), which split every unit in
  // half. Filter on event_date, not created_at: we want rentals that HAPPEN in the window
  // plus everything still upcoming, not bookings that happened to be created recently.
  const topItems = db.prepare(`
    SELECT e.name as item_name, COUNT(*) as rentals, SUM(bi.total_price) as revenue
    FROM booking_items bi
    JOIN bookings b ON b.id = bi.booking_id
    JOIN equipment e ON e.id = bi.equipment_id
    WHERE b.event_date >= ? AND b.status NOT IN ('cancelled', 'declined')
    GROUP BY e.id ORDER BY rentals DESC LIMIT 10
  `).all(dateFilter);

  const revenueByMonth = db.prepare(`
    SELECT strftime('%Y-%m', event_date) as month, SUM(total) as revenue, COUNT(*) as bookings
    FROM bookings WHERE status != 'cancelled' AND event_date >= date('now', '-12 months')
    GROUP BY month ORDER BY month
  `).all();

  const statusBreakdown = db.prepare(`
    SELECT status, COUNT(*) as c FROM bookings WHERE created_at >= ? GROUP BY status
  `).all(dateFilter);

  // B9: sales tax collected, bucketed by EVENT month (the correct OkTAP remittance basis).
  const taxByMonth = db.prepare(`
    SELECT strftime('%Y-%m', event_date) as month,
           COALESCE(SUM(tax_amount),0) as tax, COALESCE(SUM(total),0) as total, COUNT(*) as bookings
    FROM bookings
    WHERE status NOT IN ('cancelled','declined') AND tax_amount IS NOT NULL
      AND date(event_date) IS NOT NULL AND date(event_date) >= date('now','-18 months')
    GROUP BY month ORDER BY month DESC
  `).all();
  // Tax collected on bookings whose event hasn't happened yet (collected, not yet due).
  const taxCollectedFuture = db.prepare(`
    SELECT COALESCE(SUM(tax_amount),0) as tax FROM bookings
    WHERE status NOT IN ('cancelled','declined') AND event_date > date('now')
  `).get().tax;

  // B8: exemptions — flag any claim not backed by a certificate on file.
  // Prefer the certificate recorded against THIS sale; fall back to the customer's.
  // Also carry the 90-day documentation clock: under OAC 710:65-7-6(c)(2) the vendor
  // must hold the certificate within 90 days of the sale, or the sale is taxable and
  // the burden of proof sits with us.
  const exemptions = db.prepare(`
    SELECT b.booking_number, c.first_name, c.last_name,
           COALESCE(NULLIF(TRIM(b.tax_exempt_cert),''), c.tax_exempt_cert) AS tax_exempt_cert,
           b.total, b.tax_amount, b.event_date, b.status,
           CAST(julianday(date(b.event_date,'+90 day')) - julianday(date('now','localtime')) AS INTEGER) AS days_left,
           date(b.event_date,'+90 day') AS docs_due
    FROM bookings b JOIN customers c ON c.id = b.customer_id
    WHERE b.tax_exempt_claimed = 1 AND b.status NOT IN ('cancelled','declined')
    ORDER BY b.event_date DESC
  `).all();

  // === OkTAP return worksheet ==================================================
  // Everything needed to fill in form STS-20002-C plus the STS-20021 city/county
  // supplement for one filing period, so it is not reassembled by hand each month.
  //
  // The current form is STS-20002-C. STS-20002-A is superseded ("for Filing Returns
  // Prior to August 1, 2024") and its line numbers are shifted by one — filing on the
  // old form puts the city/county total into the State Tax box.
  const filingMonth = /^\d{4}-\d{2}$/.test(req.query.month || '')
    ? req.query.month
    : nowCT().subtract(1, 'month').format('YYYY-MM');

  const okReturn = (() => {
    const rows = db.prepare(`
      SELECT b.booking_number, b.event_date, b.delivery_city,
             b.subtotal, b.discount_amount, b.delivery_fee, b.surface_fee, b.damage_waiver_fee,
             b.tax_amount, b.total, b.tax_exempt_claimed,
             b.tax_basis, b.tax_county, b.tax_place, b.tax_state_rate, b.tax_county_rate, b.tax_city_rate,
             c.first_name, c.last_name, c.tax_exempt_cert
      FROM bookings b LEFT JOIN customers c ON c.id = b.customer_id
      WHERE b.status NOT IN ('cancelled','declined')
        AND strftime('%Y-%m', b.event_date) = ?
      ORDER BY b.event_date
    `).all(filingMonth);

    // Jurisdiction groups. A booking that STORED its decision (tax_basis NOT NULL) is filed under the
    // jurisdiction and rates that were actually charged; an older row has nothing stored, so it is
    // re-derived from the typed city exactly as before and tagged legacy (unverified guess).
    // 'boundary' = verified against the real city limits; 'typed_city'/'fallback_default' = the lookup
    // fell back at booking time, so that row is a name-based guess even though it was stored.
    const groups = {};
    let totalSales = 0, exemptSales = 0, deliveryExcluded = 0, taxCollected = 0, taxableSales = 0;
    let verifiedBase = 0, guessBase = 0, verifiedCount = 0, guessCount = 0;
    const lines = [];

    for (const r of rows) {
      // Gross receipts on the return exclude the tax itself.
      const gross = (r.total || 0) - (r.tax_amount || 0);
      // Separately-stated delivery is EXCLUDED from the tax base (OAC 710:65-19-70(b)),
      // but it IS part of gross receipts — so it goes in Line 1 and comes back out on
      // Schedule J, which is how Line 1 reconciles down to Line 5.
      const delivery = r.delivery_fee || 0;
      const base = (r.subtotal || 0) - (r.discount_amount || 0) + (r.surface_fee || 0) + (r.damage_waiver_fee || 0);
      const exempt = r.tax_exempt_claimed === 1;
      const stored = r.tax_basis != null && r.tax_state_rate != null;
      const legacyBd = stored ? null : taxBreakdown(r.delivery_city);
      const bd = stored ? {
        key: r.tax_place || ('UNINCORPORATED ' + r.tax_county), countyName: r.tax_county,
        countyRate: r.tax_county_rate || 0, cityRate: r.tax_city_rate || 0,
        total: (r.tax_state_rate || 0) + (r.tax_county_rate || 0) + (r.tax_city_rate || 0)
      } : legacyBd;
      const verified = stored && r.tax_basis === 'boundary';
      const sourceLabel = verified ? 'verified' : (stored ? 'stored-guess' : 'legacy');
      const city = (bd || {}).key || ((r.delivery_city || '').trim().toUpperCase() || '(NO CITY ON BOOKING)');

      totalSales += gross;
      deliveryExcluded += delivery;
      taxCollected += (r.tax_amount || 0);
      if (exempt) exemptSales += base;
      else {
        taxableSales += base;
        if (verified) { verifiedBase += base; verifiedCount++; } else { guessBase += base; guessCount++; }
        // Group by jurisdiction AND the rates charged, so a mid-month rate change cannot blend two rates.
        const gk = city + '|' + (bd ? bd.cityRate : 'x') + '|' + (bd ? bd.countyRate : 'x');
        const g = groups[gk] || (groups[gk] = { city, bd, base: 0, verifiedBase: 0, guessBase: 0 });
        g.base += base;
        if (verified) g.verifiedBase += base; else g.guessBase += base;
      }

      // Stored rows: the rate that was actually charged. Legacy rows: what the CURRENT rate table says the
      // typed city should carry. Either way a booking whose tax_amount disagrees is flagged below.
      const liveRate = exempt ? 0 : (bd ? bd.total : 0);
      const shouldBe = Math.round(base * liveRate * 100) / 100;
      lines.push({
        booking_number: r.booking_number, event_date: r.event_date,
        who: ((r.first_name || '') + ' ' + (r.last_name || '')).trim() || '—',
        city: r.delivery_city || '', jurisdiction: exempt ? '' : city, source: exempt ? 'exempt' : sourceLabel, basis: r.tax_basis || null,
        base, delivery, exempt,
        cert: r.tax_exempt_cert || '', taxCharged: r.tax_amount || 0, shouldBe,
        mismatch: Math.abs(shouldBe - (r.tax_amount || 0)) > 0.01,
        unresolved: !exempt && bd == null
      });
    }

    const stateTax = Math.round(taxableSales * OK_STATE_RATE * 100) / 100;

    // City lines for STS-20021.
    const r2 = (n) => Math.round(n * 100) / 100;
    const jurisdictions = Object.values(groups).map((g) => {
      const rate = g.bd ? g.bd.cityRate : 0;
      return { city: g.city, base: r2(g.base), rate, tax: r2(g.base * rate),
               county: g.bd ? g.bd.countyName : null, countyRate: g.bd ? g.bd.countyRate : 0, resolved: !!g.bd,
               verifiedBase: r2(g.verifiedBase), guessBase: r2(g.guessBase) };
    }).sort((a, b) => b.base - a.base);

    // County lines are billed on the whole taxable base for that county (at the rate charged), not per city.
    const countyGroups = {};
    for (const j of jurisdictions) {
      if (!j.county) continue;
      const k = j.county + '|' + j.countyRate;
      const cg = countyGroups[k] || (countyGroups[k] = { county: j.county, rate: j.countyRate, base: 0, verifiedBase: 0, guessBase: 0 });
      cg.base += j.base; cg.verifiedBase += j.verifiedBase; cg.guessBase += j.guessBase;
    }
    const counties = Object.values(countyGroups).map((c) => ({
      county: c.county, base: r2(c.base), rate: c.rate, tax: r2(c.base * c.rate),
      verifiedBase: r2(c.verifiedBase), guessBase: r2(c.guessBase)
    })).sort((a, b) => b.base - a.base);

    const localTax = Math.round((jurisdictions.reduce((s, j) => s + j.tax, 0)
      + counties.reduce((s, c) => s + c.tax, 0)) * 100) / 100;
    const totalDue = Math.round((stateTax + localTax) * 100) / 100;

    return {
      month: filingMonth, bookings: rows.length,
      totalSales: Math.round(totalSales * 100) / 100,
      exemptSales: Math.round(exemptSales * 100) / 100,
      deliveryExcluded: Math.round(deliveryExcluded * 100) / 100,
      taxableSales: Math.round(taxableSales * 100) / 100,
      stateTax, jurisdictions, counties, localTax, totalDue,
      provenance: { verifiedCount, guessCount, verifiedBase: r2(verifiedBase), guessBase: r2(guessBase) },
      taxCollected: Math.round(taxCollected * 100) / 100,
      outOfPocket: Math.round((totalDue - taxCollected) * 100) / 100,
      lines
    };
  })();

  // Only offer periods that actually have bookings.
  const filingMonths = db.prepare(`SELECT DISTINCT strftime('%Y-%m', event_date) m FROM bookings
    WHERE status NOT IN ('cancelled','declined') AND event_date IS NOT NULL
    ORDER BY m DESC`).all().map(r => r.m).filter(Boolean);

  res.render('admin/reports', {
    title: 'Reports - Admin', user: req.user, settings,
    revenue: revenue.total, bookingCount: bookingCount.c, avgTicket: avgTicket.avg,
    topItems, revenueByMonth, statusBreakdown, period, page: 'reports',
    taxByMonth, taxCollectedFuture, exemptions, okReturn, filingMonths,
    // R61: the worksheet used to hardcode "Jul-Sep 2026" in its footer. It now names the
    // quarter the rate table actually carries, and says so loudly when that quarter ended
    // before the period being filed -- filing December against a September chart is how a
    // return goes wrong quietly.
    rateChart: RATE_CHART,
    rateChartStale: RATE_CHART.effectiveThrough < (filingMonth + '-01')
  });
});

// === RECURRING OBLIGATIONS ===
// Money that leaves on a schedule. kind decides the accounting: 'expense' books to
// the expenses table, 'liability' repays a debt whose asset was already expensed,
// 'draw' is the owner's personal money. All three reduce Safe to Spend; only the
// first is a business cost. See lib/obligations.js.
router.get('/obligations', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const ob = require('../lib/obligations');
  const rows = db.prepare('SELECT * FROM recurring_obligations ORDER BY active DESC, day_of_month, name').all();
  const reserved = ob.reserved(db);
  const reservedById = {};
  reserved.items.forEach((i) => { reservedById[i.id] = i; });

  // R42: for anything still owed, look for the payment in the bank feed. Until this was
  // added the page could only say "overdue", while the debit had been sitting in
  // bank_transactions since the day it cleared.
  const list = rows.map((o) => {
    const next = reservedById[o.id] || null;
    return {
      ...o,
      next,
      bankMatch: next ? ob.bankMatches(db, o, next.period)[0] || null : null,
      balance: o.kind === 'liability' ? ob.liabilityBalance(db, o.id) : null,
      paidCount: db.prepare('SELECT COUNT(*) c FROM recurring_payments WHERE obligation_id = ?').get(o.id).c
    };
  });

  const history = db.prepare(`SELECT p.*, o.name, o.kind FROM recurring_payments p
    JOIN recurring_obligations o ON o.id = p.obligation_id
    ORDER BY p.paid_date DESC, p.period DESC LIMIT 40`).all();

  const monthlyTotal = rows.filter((o) => o.active)
    .reduce((s, o) => s + (parseFloat(o.amount) || 0), 0);

  res.render('admin/obligations', {
    title: 'Recurring Costs - Admin', user: req.user, settings, page: 'obligations',
    obligations: list, reserved, history,
    monthlyTotal: Math.round(monthlyTotal * 100) / 100,
    thisPeriod: new Date().toISOString().slice(0, 7)
  });
});

router.post('/obligations', (req, res) => {
  const db = getDb();
  const b = req.body || {};
  const kind = ['expense', 'liability', 'draw'].includes(b.kind) ? b.kind : 'expense';
  const amount = parseFloat(b.amount);
  if (!b.name || !isFinite(amount) || amount <= 0) return res.redirect('/admin/obligations?err=1');
  const day = Math.min(28, Math.max(1, parseInt(b.day_of_month, 10) || 1));
  db.prepare(`INSERT INTO recurring_obligations
    (id,name,amount,kind,category,day_of_month,payment_method,start_month,end_month,principal,active,notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,1,?)`)
    .run(require('crypto').randomUUID(), String(b.name).trim(), amount, kind,
      kind === 'expense' ? (b.category || 'other') : null, day,
      b.payment_method || null,
      b.start_month || new Date().toISOString().slice(0, 7),
      b.end_month || null,
      b.principal ? parseFloat(b.principal) : null,
      b.notes || null);
  res.redirect('/admin/obligations');
});

router.post('/obligations/:id/pay', (req, res) => {
  const db = getDb();
  const ob = require('../lib/obligations');
  const period = (req.body && req.body.period) || new Date().toISOString().slice(0, 7);
  try {
    ob.markPaid(db, req.params.id, period, {
      paid_date: (req.body && req.body.paid_date) || undefined,
      amount: (req.body && req.body.amount) || undefined
    });
  } catch (e) {
    console.error('[OBLIGATIONS] markPaid failed:', e.message);
    return res.redirect('/admin/obligations?err=' + encodeURIComponent(e.message));
  }
  res.redirect('/admin/obligations');
});

router.post('/obligations/:id/toggle', (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT active FROM recurring_obligations WHERE id = ?').get(req.params.id);
  if (row) db.prepare('UPDATE recurring_obligations SET active = ? WHERE id = ?').run(row.active ? 0 : 1, req.params.id);
  res.redirect('/admin/obligations');
});

// === SETTINGS ===

router.get('/settings', requireAdmin, (req, res) => {
  const settings = getSettings();
  const db = getDb();
  const users = db.prepare('SELECT id, email, name, role, active, created_at FROM users ORDER BY created_at').all();
  const emailTemplates = db.prepare('SELECT * FROM email_templates ORDER BY name').all();
  const zones = db.prepare('SELECT * FROM delivery_zones ORDER BY delivery_fee').all();
  const codes = db.prepare('SELECT * FROM discount_codes ORDER BY created_at DESC').all();

  res.render('admin/settings', {
    title: 'Settings - Admin', user: req.user, settings, users,
    emailTemplates, zones, codes, page: 'settings'
  });
});

// R40: the loop in POST /settings stores whatever arrives under whatever key arrives, with
// no validation at all. That is tolerable for a meta description and not for a rule that
// REFUSES BOOKINGS, so the two wet-to-dry settings are checked before anything is written.
// A rejected value writes NOTHING -- a partial save that quietly dropped the field the admin
// was actually editing would be worse than an error. Only these keys can fail, so every
// other setting behaves exactly as it did before.
const SETTING_VALIDATORS = {
  // '0' or '1' only. The form posts a <select>, so a missing key means the field was not on
  // the page at all (another form posting to this route), not "unchecked".
  wetdry_rule_active: (v) => (v === '0' || v === '1') ? v : null,
  // hours, 0 to 336 (two weeks). 0 is allowed and means a zero-width window, which blocks
  // nothing even when the rule is on -- the state production sat in before R38.
  wetdry_hours: (v) => {
    if (v === '') return '0';
    const n = Number(v);
    return (Number.isFinite(n) && n >= 0 && n <= 336) ? String(n) : null;
  },
};

router.post('/settings', requireAdmin, (req, res) => {
  const db = getDb();

  const rejected = [];
  for (const [key, validate] of Object.entries(SETTING_VALIDATORS)) {
    if (!Object.prototype.hasOwnProperty.call(req.body, key)) continue;
    const clean = validate(String(req.body[key]).trim());
    if (clean === null) rejected.push(key);
    else req.body[key] = clean;
  }
  if (rejected.length) {
    return res.redirect('/admin/settings?error=' + encodeURIComponent(rejected.join(', ')));
  }

  const update = db.prepare("UPDATE settings SET value = ?, updated_at = datetime('now') WHERE key = ?");
  const insert = db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))");

  for (const [key, value] of Object.entries(req.body)) {
    if (key.startsWith('_')) continue;
    const exists = db.prepare('SELECT key FROM settings WHERE key = ?').get(key);
    if (exists) update.run(value, key);
    else insert.run(key, value);
  }

  res.redirect('/admin/settings?saved=1');
});

// === REVIEWS (admin) ===
router.get('/reviews', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const reviews = db.prepare(`
    SELECT r.*, b.booking_number
    FROM reviews r LEFT JOIN bookings b ON b.id = r.booking_id
    ORDER BY r.approved ASC, r.created_at DESC
  `).all();

  res.render('admin/reviews', {
    title: 'Reviews - Admin', user: req.user, settings, reviews, page: 'reviews'
  });
});

router.post('/reviews/:id/approve', (req, res) => {
  getDb().prepare('UPDATE reviews SET approved = 1 WHERE id = ?').run(req.params.id);
  res.redirect('/admin/reviews');
});

router.post('/reviews/:id/respond', (req, res) => {
  getDb().prepare('UPDATE reviews SET response = ? WHERE id = ?').run(req.body.response, req.params.id);
  res.redirect('/admin/reviews');
});

router.post('/reviews/:id/delete', (req, res) => {
  getDb().prepare('DELETE FROM reviews WHERE id = ?').run(req.params.id);
  console.log('[ADMIN] Review deleted:', req.params.id);
  res.redirect('/admin/reviews');
});

// === COMMUNICATIONS ===
// === INBOX (P0-1) =========================================================
// One timeline per person across every channel.
//
// Before this there were three destinations for one conversation --
// Communications, Calls and Messages -- and Messages was a strict SUBSET of
// Communications: the same `communications` table filtered to type='sms'.
// Calls lived in a different table entirely (`call_log`).
//
// Threads key on the CUSTOMER where we know them, so a text, an email, a
// contact form and a phone call from the same person land in one place. Rows
// with no customer fall back to a phone-digit key, then an email key.
//
// Staff's own numbers are split into a separate "Alerts" tab. That is not
// cosmetic: 324 of the 1,020 SMS rows are outbound operator notices to
// Nehemiah's own cell ("nothing booked tomorrow", "customer sent a text"),
// 32% of all traffic and 10x the largest real conversation. Threaded in with
// customers it would be the top thread permanently and bury all of them.
// Staff are identified from the `users` table (email or phone), not hardcoded.

const inboxDigits = (v) => String(v || '').replace(/\D/g, '').slice(-10);

function inboxStamp(t) {
  try {
    return new Date(String(t).replace(' ', 'T') + 'Z').toLocaleString('en-US', {
      timeZone: 'America/Chicago', weekday: 'short', month: 'short',
      day: 'numeric', hour: 'numeric', minute: '2-digit'
    }) + ' CT';
  } catch { return String(t || ''); }
}

function inboxPrettyPhone(n) {
  const d = inboxDigits(n);
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(n || '');
}

// call_log is the inbound spam-gate log (number, status, time). The substance of
// a call -- Vapi id, duration, summary -- is only in activity_log as
// 'sarah_call_completed', and the two tables share no key (call_log.vapi_call_id
// holds a Twilio CallSid). So detail is matched on caller number within a time
// window, each completed record consumed at most once so redials don't all
// inherit the same conversation. Lifted verbatim from the old /calls handler.
function attachCallDetail(db, calls) {
  const completed = db.prepare(
    "SELECT entity_id, details, created_at FROM activity_log WHERE action = 'sarah_call_completed' ORDER BY created_at DESC LIMIT 400"
  ).all().map(r => {
    let d = {};
    try { d = JSON.parse(r.details || '{}'); } catch { d = {}; }
    return {
      vapiCallId: r.entity_id, at: r.created_at,
      digits: inboxDigits(d.caller), durationSec: d.duration_sec,
      endedReason: d.ended_reason, summary: d.summary, used: false
    };
  });
  const WINDOW_MS = 2 * 60 * 60 * 1000;
  const ts = (v) => { const t = Date.parse(String(v).replace(' ', 'T') + 'Z'); return Number.isNaN(t) ? null : t; };

  for (const cl of calls) {
    const d = inboxDigits(cl.caller_number);
    const start = ts(cl.called_at);
    if (start == null || d.length !== 10) continue;
    let best = null;
    for (const c of completed) {
      if (c.used || c.digits !== d) continue;
      const end = ts(c.at);
      if (end == null || end < start || end - start > WINDOW_MS) continue;
      if (!best || ts(c.at) < ts(best.at)) best = c;
    }
    if (best) {
      best.used = true;
      cl.vapi_call_id_real = best.vapiCallId;
      cl.duration = vapiSvc.formatDuration(best.durationSec != null ? best.durationSec : null);
      cl.ended_reason = best.endedReason || '';
      cl.summary = best.summary || '';
    }
  }
}

router.get('/inbox', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const sarahSms = require('../services/sarah-sms');

  // --- who is who ----------------------------------------------------------
  const custById = new Map(), custByDigits = new Map(), custByEmail = new Map();
  for (const c of db.prepare('SELECT id, first_name, last_name, phone, email FROM customers').all()) {
    const rec = {
      id: c.id,
      name: `${c.first_name || ''} ${c.last_name || ''}`.trim(),
      phone: c.phone || '', email: c.email || ''
    };
    custById.set(c.id, rec);
    const d = inboxDigits(c.phone);
    if (d.length === 10 && !custByDigits.has(d)) custByDigits.set(d, rec);
    const e = String(c.email || '').toLowerCase();
    if (e && !custByEmail.has(e)) custByEmail.set(e, rec);
  }

  const staff = db.prepare('SELECT email, phone FROM users').all();
  const staffEmails = new Set(staff.map(u => String(u.email || '').toLowerCase()).filter(Boolean));
  const staffDigits = new Set(staff.map(u => inboxDigits(u.phone)).filter(d => d.length === 10));

  const threads = new Map();

  // Resolve a row to a thread: customer first, then phone, then email.
  function locate(customerId, phone, email) {
    let rec = custById.get(customerId) || null;
    if (!rec) {
      const d = inboxDigits(phone);
      if (d.length === 10) rec = custByDigits.get(d) || null;
    }
    if (!rec) {
      const e = String(email || '').toLowerCase();
      if (e) rec = custByEmail.get(e) || null;
    }
    let key, seed;
    if (rec) {
      key = `c:${rec.id}`;
      seed = { customerId: rec.id, name: rec.name, phone: rec.phone, email: rec.email };
    } else {
      const d = inboxDigits(phone);
      const e = String(email || '').toLowerCase();
      if (d.length === 10) { key = `p:${d}`; seed = { phone: String(phone || '') }; }
      else if (e) { key = `e:${e}`; seed = { email: e }; }
      else { key = 'x:unknown'; seed = {}; }
    }
    if (!threads.has(key)) {
      threads.set(key, Object.assign({
        key, customerId: null, name: '', phone: '', email: '', smsTo: '',
        items: [], last: '', channels: new Set()
      }, seed));
    }
    return threads.get(key);
  }

  // --- messages, emails, contact forms, messenger --------------------------
  for (const m of db.prepare(
    'SELECT id, customer_id, type, direction, subject, body, recipient, sent_at FROM communications ORDER BY sent_at ASC'
  ).all()) {
    const r = String(m.recipient || '');
    const isEmail = r.includes('@');
    const t = locate(m.customer_id, isEmail ? '' : r, isEmail ? r : '');
    if (!t.phone && !isEmail && r) t.phone = r;
    if (!t.email && isEmail) t.email = r;
    // the EXACT recipient string the /admin/messages/* POST endpoints key on
    if (m.type === 'sms' && r) t.smsTo = r;
    t.items.push({
      kind: m.type || 'sms', direction: m.direction || 'outbound',
      body: m.body || '', subject: m.subject || '',
      at: m.sent_at, when: inboxStamp(m.sent_at)
    });
    t.channels.add(m.type || 'sms');
    if (String(m.sent_at || '') > String(t.last)) t.last = m.sent_at;
  }

  // --- phone calls ---------------------------------------------------------
  const calls = db.prepare('SELECT * FROM call_log ORDER BY called_at DESC LIMIT 400').all();
  attachCallDetail(db, calls);
  for (const cl of calls) {
    const t = locate(null, cl.caller_number, '');
    if (!t.phone) t.phone = cl.caller_number || '';
    t.items.push({
      kind: 'call', direction: 'inbound', body: cl.summary || '', subject: '',
      at: cl.called_at, when: inboxStamp(cl.called_at),
      callId: cl.vapi_call_id_real || '', duration: cl.duration || '',
      status: cl.status || '', blockReason: cl.block_reason || ''
    });
    t.channels.add('call');
    if (String(cl.called_at || '') > String(t.last)) t.last = cl.called_at;
  }

  // --- finish --------------------------------------------------------------
  const all = [...threads.values()];
  for (const t of all) {
    t.items.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    t.display = t.name || inboxPrettyPhone(t.phone) || t.email || 'Unknown';
    t.sub = t.name ? (inboxPrettyPhone(t.phone) || t.email) : (t.phone && t.email ? t.email : '');
    t.channelList = [...t.channels];
    const lastItem = t.items[t.items.length - 1] || {};
    t.preview = lastItem.kind === 'call'
      ? `Phone call${lastItem.duration ? ' · ' + lastItem.duration : ''}`
      : String(lastItem.body || lastItem.subject || '').replace(/\s+/g, ' ').trim();
    t.isAlert = (!!t.email && staffEmails.has(String(t.email).toLowerCase()))
      || (inboxDigits(t.phone).length === 10 && staffDigits.has(inboxDigits(t.phone)));
    t.paused = false;
    if (t.smsTo) { try { t.paused = sarahSms.isThreadPaused(t.smsTo); } catch { t.paused = false; } }
  }
  all.sort((a, b) => String(b.last || '').localeCompare(String(a.last || '')));

  const convos = all.filter(t => !t.isAlert);
  const alerts = all.filter(t => t.isAlert);
  const tab = req.query.tab === 'alerts' ? 'alerts' : 'conversations';
  const list = tab === 'alerts' ? alerts : convos;

  // ?t=<key> selects. ?to=<raw number> is kept so the old /admin/messages links
  // and the existing POST redirects still land on the right thread.
  let activeKey = req.query.t || '';
  if (!activeKey && req.query.to) {
    const d = inboxDigits(req.query.to);
    const hit = all.find(t => inboxDigits(t.smsTo || t.phone) === d);
    if (hit) activeKey = hit.key;
  }
  const explicitSelection = !!(req.query.t || req.query.to);
  let active = all.find(t => t.key === activeKey) || null;
  if (!active && !explicitSelection) active = list[0] || null;

  res.render('admin/inbox', {
    title: 'Inbox - Bounce Man Admin', user: req.user, settings, page: 'inbox',
    threads: list, active, tab, explicitSelection,
    counts: { conversations: convos.length, alerts: alerts.length },
    sarahEnabled: sarahSms.isEnabled()
  });
});

// The three pages the inbox replaced. Kept as redirects so bookmarks, and the
// existing /admin/messages/* POST handlers' own redirects, keep working.
router.get('/communications', (req, res) => res.redirect('/admin/inbox'));
router.get('/messages', (req, res) => res.redirect(
  '/admin/inbox' + (req.query.to ? '?to=' + encodeURIComponent(req.query.to) : '')));
router.get('/calls', (req, res) => res.redirect('/admin/inbox'));


router.post('/communications/:id/delete', (req, res) => {
  getDb().prepare('DELETE FROM communications WHERE id = ?').run(req.params.id);
  res.redirect('/admin/communications');
});

router.post('/communications/:id/bot-pause', (req, res) => {
  getDb().prepare('UPDATE communications SET bot_paused = 1 WHERE id = ?').run(req.params.id);
  res.redirect('/admin/communications');
});

router.post('/communications/:id/bot-resume', (req, res) => {
  getDb().prepare('UPDATE communications SET bot_paused = 0 WHERE id = ?').run(req.params.id);
  res.redirect('/admin/communications');
});

// Call log + click-to-call back (uses /api/call/dial)
//
// call_log is the inbound spam-gate log (one row per attempt: number, status, time).
// The substance of a call — Vapi id, duration, summary, recording — is only written to
// activity_log as 'sarah_call_completed'. The two tables have no shared key
// (call_log.vapi_call_id actually holds a Twilio CallSid), so completed-call detail is
// attached here by matching on caller number within a time window; each completed
// record is consumed at most once so redials don't all inherit the same conversation.


// Call detail — audio player + transcript + summary + call back.
// :id is the Vapi call id (the 019f… uuid stored in activity_log.entity_id).
router.get('/calls/:id', async (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const vapiCallId = req.params.id;

  // Cached copy from the end-of-call webhook, so the page still renders if Vapi is down.
  const row = db.prepare("SELECT entity_id, details, created_at FROM activity_log WHERE action = 'sarah_call_completed' AND entity_id = ? ORDER BY created_at DESC LIMIT 1").get(vapiCallId);
  let cached = {};
  if (row) { try { cached = JSON.parse(row.details || '{}'); } catch { cached = {}; } }

  let call = null;
  let vapiError = null;
  try {
    call = vapiSvc.normalizeCall(await vapiSvc.getCall(vapiCallId));
  } catch (e) {
    vapiError = e.message;
    console.error('[ADMIN CALLS] Vapi lookup failed for', vapiCallId, '-', e.message);
  }

  if (!call && !row) return res.status(404).render('admin/call-detail', {
    title: 'Call - Admin', user: req.user, settings, page: 'inbox',
    vapiCallId, call: null, vapiError, customerName: '', when: '', notFound: true
  });

  // Merge: live Vapi data wins, cached webhook values fill the gaps.
  const merged = {
    id: vapiCallId,
    caller: (call && call.caller) || cached.caller || null,
    durationSec: (call && call.durationSec != null) ? call.durationSec : (cached.duration_sec != null ? cached.duration_sec : null),
    endedReason: (call && call.endedReason) || cached.ended_reason || 'unknown',
    cost: (call && call.cost != null) ? call.cost : null,
    summary: (call && call.summary) || cached.summary || null,
    transcript: (call && call.transcript) || null,
    successEvaluation: call ? call.successEvaluation : null,
    hasRecording: call ? call.hasRecording : !!cached.recording_url,
    startedAt: call ? call.startedAt : null
  };
  merged.duration = vapiSvc.formatDuration(merged.durationSec);

  const digits = String(merged.caller || '').replace(/\D/g, '').slice(-10);
  const cust = digits.length === 10
    ? db.prepare("SELECT first_name, last_name FROM customers WHERE replace(replace(replace(replace(phone,'-',''),' ',''),'(',''),')','') LIKE ? LIMIT 1").get('%' + digits)
    : null;
  const customerName = cust ? ((cust.first_name || '') + ' ' + (cust.last_name || '')).trim() : '';

  let when = '';
  const stamp = merged.startedAt || (row ? new Date(String(row.created_at).replace(' ', 'T') + 'Z') : null);
  if (stamp) { try { when = stamp.toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short' }) + ' CT'; } catch { when = String(stamp); } }

  res.render('admin/call-detail', {
    title: 'Call ' + (merged.caller || vapiCallId) + ' - Admin',
    user: req.user, settings, page: 'inbox',
    vapiCallId, call: merged, vapiError, customerName, when, notFound: false,
    crumbs: [CRUMB.inbox, { label: customerName ? 'Call with ' + customerName : 'Call' }]
  });
});

// Recording proxy — Vapi's stored recording URL points at a private bucket and 400s.
// Redirect to a freshly minted presigned URL (they expire ~30 min after minting, so this
// must be resolved per click and can never be baked into a Slack card).
router.get('/calls/:id/recording', async (req, res) => {
  try {
    const url = await vapiSvc.getRecordingUrl(req.params.id);
    if (!url) return res.status(404).send('No recording available for this call.');
    res.redirect(302, url);
  } catch (e) {
    console.error('[ADMIN CALLS] recording lookup failed for', req.params.id, '-', e.message);
    res.status(502).send('Could not fetch the recording from Vapi: ' + e.message);
  }
});

// SMS chat — threads grouped by number


router.post('/messages/send', async (req, res) => {
  const { to, body } = req.body;
  if (!to || !body) return res.redirect('/admin/messages');
  try { await require('../services/sms').sendSms(to, body, { skipQuietHours: true }); } catch (e) { console.error('[MSG SEND] failed:', e.message); }
  try { require('../services/sarah-sms').pauseThread(to); } catch (e) { /* */ }
  res.redirect('/admin/messages?to=' + encodeURIComponent(to));
});

router.post('/sarah-sms/toggle', (req, res) => {
  const sarahSms = require('../services/sarah-sms');
  sarahSms.setEnabled(!sarahSms.isEnabled());
  res.redirect(req.get('referer') || '/admin/messages');
});

router.post('/messages/pause', (req, res) => {
  try { require('../services/sarah-sms').pauseThread(req.body.to); } catch (e) { /* */ }
  res.redirect('/admin/messages?to=' + encodeURIComponent(req.body.to || ''));
});

router.post('/messages/resume', (req, res) => {
  try { require('../services/sarah-sms').resumeThread(req.body.to); } catch (e) { /* */ }
  res.redirect('/admin/messages?to=' + encodeURIComponent(req.body.to || ''));
});

router.post('/messages/delete', (req, res) => {
  try { getDb().prepare("DELETE FROM communications WHERE type='sms' AND recipient = ?").run(req.body.to); } catch (e) { console.error('[MSG DELETE]', e.message); }
  res.redirect('/admin/messages');
});

// === MAINTENANCE LOG ===
router.get('/maintenance', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const logs = db.prepare(`
    SELECT m.*, e.name as equipment_name
    FROM maintenance_log m JOIN equipment e ON e.id = m.equipment_id
    ORDER BY m.performed_at DESC
  `).all();
  const equipment = db.prepare('SELECT id, name FROM equipment ORDER BY name').all();

  res.render('admin/maintenance', {
    title: 'Maintenance Log - Admin', user: req.user, settings, logs, equipment, page: 'maintenance'
  });
});

router.post('/maintenance', (req, res) => {
  const db = getDb();
  const { equipment_id, type, description, cost, next_due } = req.body;
  db.prepare(`INSERT INTO maintenance_log (id, equipment_id, type, description, cost, performed_by, next_due)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(uuid(), equipment_id, type, description, cost || 0, req.user.name, next_due || null);
  res.redirect('/admin/maintenance');
});

// === DELIVERY ZONES CRUD ===
router.get('/settings/zones/new', requireAdmin, (req, res) => {
  const settings = getSettings();
  res.render('admin/zone-form', { title: 'New Delivery Zone - Admin', user: req.user, settings, zone: null, page: 'settings',
    crumbs: [CRUMB.settings, { label: 'New delivery zone' }] });
});

router.get('/settings/zones/:id/edit', requireAdmin, (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const zone = db.prepare('SELECT * FROM delivery_zones WHERE id = ?').get(req.params.id);
  if (!zone) return res.redirect('/admin/settings');
  res.render('admin/zone-form', { title: 'Edit Delivery Zone - Admin', user: req.user, settings, zone, page: 'settings',
    crumbs: [CRUMB.settings, { label: zone && zone.zone_name ? zone.zone_name : 'Delivery zone' }] });
});

router.post('/settings/zones', requireAdmin, (req, res) => {
  const db = getDb();
  const { name, zip_codes, delivery_fee, active } = req.body;
  db.prepare('INSERT INTO delivery_zones (id, name, zip_codes, delivery_fee, active) VALUES (?, ?, ?, ?, ?)').run(
    uuid(), name, zip_codes, parseFloat(delivery_fee) || 0, active ? 1 : 0
  );
  res.redirect('/admin/settings');
});

router.post('/settings/zones/:id', requireAdmin, (req, res) => {
  const db = getDb();
  const { name, zip_codes, delivery_fee, active } = req.body;
  db.prepare('UPDATE delivery_zones SET name = ?, zip_codes = ?, delivery_fee = ?, active = ? WHERE id = ?').run(
    name, zip_codes, parseFloat(delivery_fee) || 0, active ? 1 : 0, req.params.id
  );
  res.redirect('/admin/settings');
});

router.post('/settings/zones/:id/delete', requireAdmin, (req, res) => {
  getDb().prepare('DELETE FROM delivery_zones WHERE id = ?').run(req.params.id);
  res.redirect('/admin/settings');
});

// === DISCOUNT CODES CRUD ===
router.get('/settings/codes/new', requireAdmin, (req, res) => {
  const settings = getSettings();
  res.render('admin/code-form', { title: 'New Discount Code - Admin', user: req.user, settings, code: null, page: 'settings',
    crumbs: [CRUMB.settings, { label: 'New discount code' }] });
});

router.get('/settings/codes/:id/edit', requireAdmin, (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const code = db.prepare('SELECT * FROM discount_codes WHERE id = ?').get(req.params.id);
  if (!code) return res.redirect('/admin/settings');
  res.render('admin/code-form', { title: 'Edit Discount Code - Admin', user: req.user, settings, code, page: 'settings',
    crumbs: [CRUMB.settings, { label: code && code.code ? code.code : 'Discount code' }] });
});

router.post('/settings/codes', requireAdmin, (req, res) => {
  const db = getDb();
  const { code, type, value, min_order, max_uses, valid_from, valid_until, active } = req.body;
  db.prepare(`INSERT INTO discount_codes (id, code, type, value, min_order, max_uses, valid_from, valid_until, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    uuid(), code.toUpperCase(), type || 'percent', parseFloat(value) || 0,
    parseFloat(min_order) || 0, max_uses ? parseInt(max_uses) : null,
    valid_from || null, valid_until || null, active ? 1 : 0
  );
  res.redirect('/admin/settings');
});

router.post('/settings/codes/:id', requireAdmin, (req, res) => {
  const db = getDb();
  const { code, type, value, min_order, max_uses, valid_from, valid_until, active } = req.body;
  db.prepare(`UPDATE discount_codes SET code = ?, type = ?, value = ?, min_order = ?, max_uses = ?,
    valid_from = ?, valid_until = ?, active = ? WHERE id = ?`).run(
    code.toUpperCase(), type || 'percent', parseFloat(value) || 0,
    parseFloat(min_order) || 0, max_uses ? parseInt(max_uses) : null,
    valid_from || null, valid_until || null, active ? 1 : 0, req.params.id
  );
  res.redirect('/admin/settings');
});

router.post('/settings/codes/:id/delete', requireAdmin, (req, res) => {
  getDb().prepare('DELETE FROM discount_codes WHERE id = ?').run(req.params.id);
  res.redirect('/admin/settings');
});

router.post('/settings/codes/:id/toggle', requireAdmin, (req, res) => {
  const db = getDb();
  db.prepare('UPDATE discount_codes SET active = CASE WHEN active = 1 THEN 0 ELSE 1 END WHERE id = ?').run(req.params.id);
  res.redirect('/admin/settings');
});

// === USERS CRUD ===
router.get('/settings/users/new', requireAdmin, (req, res) => {
  const settings = getSettings();
  res.render('admin/user-form', { title: 'New User - Admin', user: req.user, settings, editUser: null, page: 'settings',
    crumbs: [CRUMB.settings, { label: 'New user' }] });
});

router.get('/settings/users/:id/edit', requireAdmin, (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const editUser = db.prepare('SELECT id, email, name, role, phone, active, created_at FROM users WHERE id = ?').get(req.params.id);
  if (!editUser) return res.redirect('/admin/settings');
  res.render('admin/user-form', { title: 'Edit User - Admin', user: req.user, settings, editUser, page: 'settings',
    crumbs: [CRUMB.settings, { label: editUser && editUser.name ? editUser.name : 'User' }] });
});

router.post('/settings/users', requireAdmin, (req, res) => {
  const db = getDb();
  const { email, name, password, role, phone } = req.body;
  if (!email || !name || !password) return res.redirect('/admin/settings/users/new');
  const hash = bcrypt.hashSync(password, 10);
  db.prepare('INSERT INTO users (id, email, password_hash, name, role, phone) VALUES (?, ?, ?, ?, ?, ?)').run(
    uuid(), email, hash, name, role || 'staff', phone || null
  );
  res.redirect('/admin/settings');
});

router.post('/settings/users/:id', requireAdmin, (req, res) => {
  const db = getDb();
  const { email, name, password, role, phone, active } = req.body;
  if (password && password.trim()) {
    const hash = bcrypt.hashSync(password, 10);
    db.prepare("UPDATE users SET email = ?, name = ?, password_hash = ?, role = ?, phone = ?, active = ?, updated_at = datetime('now') WHERE id = ?").run(
      email, name, hash, role || 'staff', phone || null, active ? 1 : 0, req.params.id
    );
  } else {
    db.prepare("UPDATE users SET email = ?, name = ?, role = ?, phone = ?, active = ?, updated_at = datetime('now') WHERE id = ?").run(
      email, name, role || 'staff', phone || null, active ? 1 : 0, req.params.id
    );
  }
  res.redirect('/admin/settings');
});

router.post('/settings/users/:id/delete', requireAdmin, (req, res) => {
  // Deactivate instead of hard delete to preserve audit trail
  getDb().prepare("UPDATE users SET active = 0, updated_at = datetime('now') WHERE id = ?").run(req.params.id);
  res.redirect('/admin/settings');
});

// ==================== WALK-UP EVENTS ====================

// List all events
router.get('/events', requireAuth, (req, res) => {
  const db = getDb();
  const settings = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value]));
  const events = db.prepare(`SELECT e.*,
    (SELECT COUNT(*) FROM walk_up_registrations r WHERE r.event_id = e.id AND r.payment_status = 'completed') as reg_count,
    (SELECT COALESCE(SUM(r.kid_count), 0) FROM walk_up_registrations r WHERE r.event_id = e.id AND r.payment_status = 'completed') as total_kids,
    (SELECT COALESCE(SUM(r.amount_paid), 0) FROM walk_up_registrations r WHERE r.event_id = e.id AND r.payment_status = 'completed') as total_revenue
    FROM walk_up_events e ORDER BY e.event_date DESC`).all();

  res.render('admin/events', { title: 'Walk-Up Events', settings, events, page: 'events', user: req.user });
});

// Create event
router.post('/events', requireAuth, (req, res) => {
  const { name, event_date, location, price_per_kid } = req.body;
  const db = getDb();
  db.prepare('INSERT INTO walk_up_events (id, name, event_date, location, price_per_kid, active) VALUES (?, ?, ?, ?, ?, 1)')
    .run(uuid(), name, event_date, location || '', parseFloat(price_per_kid || 15));
  res.redirect('/admin/events');
});

// Edit event (name, date, location, price)
router.post('/events/:id/edit', requireAuth, (req, res) => {
  const { name, event_date, location, price_per_kid } = req.body;
  const db = getDb();
  db.prepare('UPDATE walk_up_events SET name = ?, event_date = ?, location = ?, price_per_kid = ? WHERE id = ?')
    .run(name, event_date, location || '', parseFloat(price_per_kid || 0), req.params.id);
  res.redirect('/admin/events');
});

// Toggle event active/inactive
router.post('/events/:id/toggle', requireAuth, (req, res) => {
  const db = getDb();
  const event = db.prepare('SELECT active FROM walk_up_events WHERE id = ?').get(req.params.id);
  if (event) {
    db.prepare('UPDATE walk_up_events SET active = ? WHERE id = ?').run(event.active ? 0 : 1, req.params.id);
  }
  res.redirect('/admin/events');
});

// Delete event
router.post('/events/:id/delete', requireAuth, (req, res) => {
  const db = getDb();
  const regCount = db.prepare('SELECT COUNT(*) as cnt FROM walk_up_registrations WHERE event_id = ?').get(req.params.id);
  if (regCount.cnt > 0) {
    return res.redirect('/admin/events?error=has_registrations');
  }
  db.prepare('DELETE FROM walk_up_events WHERE id = ?').run(req.params.id);
  res.redirect('/admin/events');
});

// Delete selected registrations
router.post('/events/:id/registrations/delete', requireAuth, (req, res) => {
  const db = getDb();
  const ids = [].concat(req.body.ids || []);
  if (ids.length > 0) {
    const placeholders = ids.map(() => '?').join(',');
    db.prepare('DELETE FROM walk_up_registrations WHERE id IN (' + placeholders + ') AND event_id = ?').run(...ids, req.params.id);
  }
  res.redirect('/admin/events/' + req.params.id);
});

// Event detail with registrations
router.get('/events/:id', requireAuth, (req, res) => {
  const db = getDb();
  const settings = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value]));
  const event = db.prepare('SELECT * FROM walk_up_events WHERE id = ?').get(req.params.id);
  if (!event) return res.redirect('/admin/events');

  const registrations = db.prepare(`SELECT * FROM walk_up_registrations
    WHERE event_id = ? ORDER BY created_at DESC`).all(req.params.id);

  const stats = db.prepare(`SELECT
    COUNT(*) as registrations,
    COALESCE(SUM(kid_count), 0) as kids,
    COALESCE(SUM(amount_paid), 0) as revenue
    FROM walk_up_registrations
    WHERE event_id = ? AND payment_status = 'completed'`).get(req.params.id);

  res.render('admin/event-detail', { title: event.name, settings, event, registrations, stats, page: 'events', user: req.user,
    crumbs: [CRUMB.events, { label: event.name }] });
});


// ==================== AD MANAGEMENT ====================

/**
 * Which bookings each channel produced, over the last N days.
 *
 * This is the number that decides whether either platform keeps its budget. It reads
 * `bookings.source`, written on every booking path since 2026-08-03 by
 * middleware/attribution.js. Rows created before that carry 'unknown_pre_tracking' and
 * are reported separately rather than being folded into a channel they'd flatter.
 */
function bookingsBySource(db, since) {
  return db.prepare(`
    SELECT ifnull(nullif(source, ''), 'unset') AS src,
           COUNT(*)                 AS bookings,
           ROUND(SUM(total), 2)     AS revenue
    FROM bookings
    WHERE date(created_at) >= ?
      AND status != 'cancelled'
    GROUP BY src
    ORDER BY revenue DESC, bookings DESC
  `).all(since);
}

/** Cutoff before which no booking has real attribution — see the migration. */
const ATTRIBUTION_START = '2026-08-03';

/**
 * Resolve a requested lookback into the window we can honestly report on.
 *
 * Spend and bookings MUST cover the same days. Asking for 30 days a week after
 * tracking went live would otherwise put 30 days of spend against 3 days of
 * attributed bookings and make every channel look worthless. Clamp to the day
 * attribution started and say so.
 */
function attributionWindow(days) {
  const until = new Date();
  const fmt = (d) => d.toISOString().slice(0, 10);
  const requested = fmt(new Date(until.getTime() - days * 86400000));
  const since = requested < ATTRIBUTION_START ? ATTRIBUTION_START : requested;
  return { since, until: fmt(until), requested, clamped: since !== requested, days };
}

// GET /admin/ads — Main ad dashboard
router.get('/ads', requireAdmin, (req, res) => {
  const db = getDb();
  const settings = getSettings();

  const campaigns = db.prepare('SELECT * FROM ad_campaigns ORDER BY created_at DESC').all();
  const rules = db.prepare('SELECT * FROM ad_rules ORDER BY created_at ASC').all();

  // ad_performance is only populated by the internal sync, which has never run — using
  // it for the headline numbers showed $0.00 / 0 bookings on a page whose whole job is
  // reporting spend. Live spend comes from the platforms via /api/ads/attribution;
  // the booking side is local and renders immediately.
  const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
  const win = attributionWindow(days);
  const sources = bookingsBySource(db, win.since);
  const paid = sources.filter(r => r.src === 'google_cpc' || r.src === 'facebook_cpc');

  res.render('admin/ads-dashboard', {
    title: 'Ad Management',
    settings,
    campaigns,
    rules,
    days,
    win,
    sources,
    attributionStart: ATTRIBUTION_START,
    stats: {
      totalBookings: sources.reduce((a, r) => a + r.bookings, 0),
      totalRevenue: sources.reduce((a, r) => a + (r.revenue || 0), 0).toFixed(2),
      paidBookings: paid.reduce((a, r) => a + r.bookings, 0),
      paidRevenue: paid.reduce((a, r) => a + (r.revenue || 0), 0).toFixed(2),
    },
    page: 'ads',
    user: req.user
  });
});

/**
 * GET /admin/api/ads/attribution?days=30
 * Joins live platform spend to locally attributed bookings. Loaded asynchronously by
 * the dashboard so a slow or broken ads API never blocks the page.
 */
router.get('/api/ads/attribution', requireAdmin, async (req, res) => {
  const db = getDb();
  const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
  const win = attributionWindow(days);

  const sources = bookingsBySource(db, win.since);
  const bySrc = Object.fromEntries(sources.map(r => [r.src, r]));

  // Fire both platforms in parallel; either one failing must not lose the other.
  const [google, facebook] = await Promise.all([
    googleAds.getAccountSpend(win.since, win.until).catch(e => ({ error: e.message })),
    facebookAds.getAccountSpend(win.since, win.until).catch(e => ({ error: e.message })),
  ]);

  const channel = (label, src, live) => {
    const b = bySrc[src] || { bookings: 0, revenue: 0 };
    const spend = live && !live.error ? live.spend : null;
    return {
      channel: label,
      source: src,
      spend: spend === null ? null : Number(spend.toFixed(2)),
      clicks: live && !live.error ? live.clicks : null,
      impressions: live && !live.error ? live.impressions : null,
      bookings: b.bookings,
      revenue: Number((b.revenue || 0).toFixed(2)),
      // Null, not zero: "we spent money and got nothing" and "we know nothing" are
      // different answers and must not render the same.
      costPerBooking: spend !== null && b.bookings > 0 ? Number((spend / b.bookings).toFixed(2)) : null,
      roas: spend ? Number(((b.revenue || 0) / spend).toFixed(2)) : null,
      error: (live && live.error) || null,
    };
  };

  res.json({
    days,
    since: win.since,
    until: win.until,
    requestedSince: win.requested,
    clamped: win.clamped,
    attributionStart: ATTRIBUTION_START,
    channels: [
      channel('Google Ads', 'google_cpc', google),
      channel('Meta Ads', 'facebook_cpc', facebook),
    ],
    sources,
  });
});

// GET /admin/ads/google
router.get('/ads/google', requireAdmin, (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const campaigns = db.prepare("SELECT * FROM ad_campaigns WHERE platform = 'google' ORDER BY created_at DESC").all();
  const config = Object.fromEntries(
    db.prepare("SELECT key, value FROM ad_config WHERE platform = 'google'").all().map(r => [r.key, r.value])
  );
  res.render('admin/ads-google', { title: 'Google Ads Manager', settings, campaigns, config, page: 'ads', user: req.user,
    crumbs: [CRUMB.ads, { label: 'Google Ads' }] });
});

// GET /admin/ads/facebook
router.get('/ads/facebook', requireAdmin, (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const campaigns = db.prepare("SELECT * FROM ad_campaigns WHERE platform = 'facebook' ORDER BY created_at DESC").all();
  const config = Object.fromEntries(
    db.prepare("SELECT key, value FROM ad_config WHERE platform = 'facebook'").all().map(r => [r.key, r.value])
  );
  res.render('admin/ads-facebook', { title: 'Facebook Ads Manager', settings, campaigns, config, page: 'ads', user: req.user,
    crumbs: [CRUMB.ads, { label: 'Facebook Ads' }] });
});

// GET /admin/ads/rules
router.get('/ads/rules', requireAdmin, (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const rules = db.prepare('SELECT * FROM ad_rules ORDER BY created_at ASC').all();
  res.render('admin/ads-rules', { title: 'Ad Rules', settings, rules, page: 'ads', user: req.user,
    crumbs: [CRUMB.ads, { label: 'Rules' }] });
});

// GET /admin/ads/reports
router.get('/ads/reports', requireAdmin, (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const { from, to, platform } = req.query;
  const where = [];
  const params = [];
  if (from) { where.push('p.date >= ?'); params.push(from); }
  if (to) { where.push('p.date <= ?'); params.push(to); }
  if (platform && platform !== 'all') { where.push('c.platform = ?'); params.push(platform); }
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const rows = db.prepare(`
    SELECT p.*, c.name as campaign_name, c.platform
    FROM ad_performance p
    LEFT JOIN ad_campaigns c ON c.id = p.campaign_id
    ${whereSql}
    ORDER BY p.date DESC LIMIT 200
  `).all(...params);
  res.render('admin/ads-reports', { title: 'Ad Reports', settings, rows, page: 'ads', user: req.user,
    crumbs: [CRUMB.ads, { label: 'Reports' }],
    filter: { from: from || '', to: to || '', platform: platform || 'all' } });
});

// --- JSON API ---

// GET /admin/api/ads/dashboard
router.get('/api/ads/dashboard', requireAdmin, (req, res) => {
  const db = getDb();
  const campaigns = db.prepare('SELECT * FROM ad_campaigns ORDER BY created_at DESC').all();
  const perf = db.prepare('SELECT COALESCE(SUM(spend),0) as spend, COALESCE(SUM(conversions),0) as conversions, COALESCE(SUM(clicks),0) as clicks, COALESCE(SUM(impressions),0) as impressions FROM ad_performance').get();
  res.json({ campaigns, stats: perf });
});

// GET /admin/api/ads/campaigns
router.get('/api/ads/campaigns', requireAdmin, (req, res) => {
  const db = getDb();
  res.json(db.prepare('SELECT * FROM ad_campaigns ORDER BY created_at DESC').all());
});

// POST /admin/api/ads/campaigns
router.post('/api/ads/campaigns', requireAdmin, (req, res) => {
  const db = getDb();
  const id = uuid();
  const { platform, name, daily_budget, target_keywords, target_audience, start_date, end_date } = req.body;
  if (!platform || !name) return res.status(400).json({ error: 'platform and name required' });
  db.prepare(`INSERT INTO ad_campaigns (id, platform, name, daily_budget, target_keywords, target_audience, start_date, end_date, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'paused')`)
    .run(id, platform, name, parseFloat(daily_budget || 5), target_keywords || null, target_audience || null, start_date || null, end_date || null);
  res.json({ success: true, id });
});

// PATCH /admin/api/ads/campaigns/:id
router.patch('/api/ads/campaigns/:id', requireAdmin, (req, res) => {
  const db = getDb();
  const { name, status, daily_budget, target_keywords, target_audience, start_date, end_date } = req.body;
  db.prepare(`UPDATE ad_campaigns SET name=COALESCE(?,name), status=COALESCE(?,status), daily_budget=COALESCE(?,daily_budget),
    target_keywords=COALESCE(?,target_keywords), target_audience=COALESCE(?,target_audience),
    start_date=COALESCE(?,start_date), end_date=COALESCE(?,end_date), updated_at=datetime('now')
    WHERE id=?`)
    .run(name||null, status||null, daily_budget ? parseFloat(daily_budget) : null,
      target_keywords||null, target_audience||null, start_date||null, end_date||null, req.params.id);
  res.json({ success: true });
});

// DELETE /admin/api/ads/campaigns/:id
router.delete('/api/ads/campaigns/:id', requireAdmin, (req, res) => {
  getDb().prepare('DELETE FROM ad_campaigns WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// GET /admin/api/ads/performance
router.get('/api/ads/performance', requireAdmin, (req, res) => {
  const db = getDb();
  const { campaign_id, from, to } = req.query;
  let q = 'SELECT p.*, c.name as campaign_name, c.platform FROM ad_performance p LEFT JOIN ad_campaigns c ON c.id = p.campaign_id WHERE 1=1';
  const params = [];
  if (campaign_id) { q += ' AND p.campaign_id = ?'; params.push(campaign_id); }
  if (from) { q += ' AND p.date >= ?'; params.push(from); }
  if (to) { q += ' AND p.date <= ?'; params.push(to); }
  q += ' ORDER BY p.date DESC LIMIT 500';
  res.json(db.prepare(q).all(...params));
});

// PATCH /admin/api/ads/rules/:id — toggle enabled
router.patch('/api/ads/rules/:id', requireAdmin, (req, res) => {
  const db = getDb();
  const rule = db.prepare('SELECT id, enabled FROM ad_rules WHERE id = ?').get(req.params.id);
  if (!rule) return res.status(404).json({ error: 'Rule not found' });
  const newEnabled = req.body.enabled !== undefined ? (req.body.enabled ? 1 : 0) : (rule.enabled ? 0 : 1);
  db.prepare('UPDATE ad_rules SET enabled = ? WHERE id = ?').run(newEnabled, req.params.id);
  res.json({ success: true, enabled: newEnabled });
});


// ── Google OAuth ─────────────────────────────────────────────────────────────

// GET /admin/ads/google/connect — start OAuth flow
router.get('/ads/google/connect', requireAdmin, (req, res) => {
  try {
    const url = googleAds.getAuthUrl();
    res.redirect(url);
  } catch (e) {
    console.error('[GOOGLE ADS] getAuthUrl error:', e.message);
    res.redirect('/admin/ads/google?error=' + encodeURIComponent(e.message));
  }
});


// ── Google API routes ─────────────────────────────────────────────────────────

// GET /admin/api/ads/google/status
router.get('/api/ads/google/status', requireAdmin, async (req, res) => {
  try {
    const connected = googleAds.isConnected();
    res.json({ connected });
  } catch (e) {
    res.json({ connected: false, error: e.message });
  }
});

// GET /admin/api/ads/google/campaigns
router.get('/api/ads/google/campaigns', requireAdmin, async (req, res) => {
  try {
    if (!googleAds.isConnected()) return res.json({ campaigns: [], connected: false });
    const campaigns = await googleAds.getCampaigns();
    res.json({ campaigns, connected: true });
  } catch (e) {
    console.error('[GOOGLE ADS] getCampaigns error:', e.message);
    res.status(502).json({ error: e.message });
  }
});

// POST /admin/api/ads/google/campaigns
router.post('/api/ads/google/campaigns', requireAdmin, async (req, res) => {
  try {
    const result = await googleAds.createCampaign(req.body);
    res.json({ success: true, ...result });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// PATCH /admin/api/ads/google/campaigns/:id
router.patch('/api/ads/google/campaigns/:id', requireAdmin, async (req, res) => {
  try {
    const { status, budget } = req.body;
    const results = {};
    if (status) results.status = await googleAds.updateCampaignStatus(req.params.id, status);
    if (budget) results.budget = await googleAds.updateCampaignBudget(req.params.id, budget);
    res.json({ success: true, results });
  } catch (e) {
    console.error('[GOOGLE ADS] update campaign error:', e.message);
    res.status(502).json({ error: e.message });
  }
});

// ── Facebook API routes ───────────────────────────────────────────────────────

// GET /admin/api/ads/facebook/status
router.get('/api/ads/facebook/status', requireAdmin, async (req, res) => {
  try {
    const [connected, tokenInfo] = await Promise.all([facebookAds.isConnected(), facebookAds.getTokenInfo()]);
    res.json({ connected, token_info: tokenInfo });
  } catch (e) {
    res.json({ connected: false, error: e.message });
  }
});

// GET /admin/api/ads/facebook/campaigns
router.get('/api/ads/facebook/campaigns', requireAdmin, async (req, res) => {
  try {
    const campaigns = await facebookAds.getCampaigns();
    res.json({ campaigns, connected: true });
  } catch (e) {
    console.error('[FB ADS] getCampaigns error:', e.message);
    res.status(502).json({ error: e.message });
  }
});

// POST /admin/api/ads/facebook/campaigns
router.post('/api/ads/facebook/campaigns', requireAdmin, async (req, res) => {
  try {
    const result = await facebookAds.createCampaign(req.body);
    res.json({ success: true, ...result });
  } catch (e) {
    console.error('[FB ADS] createCampaign error:', e.message);
    res.status(400).json({ error: e.message });
  }
});

// PATCH /admin/api/ads/facebook/campaigns/:id
router.patch('/api/ads/facebook/campaigns/:id', requireAdmin, async (req, res) => {
  try {
    const { status, budget } = req.body;
    const results = {};
    if (status) results.status = await facebookAds.updateCampaignStatus(req.params.id, status);
    if (budget) results.budget = await facebookAds.updateCampaignBudget(req.params.id, budget);
    res.json({ success: true, results });
  } catch (e) {
    console.error('[FB ADS] update campaign error:', e.message);
    res.status(502).json({ error: e.message });
  }
});

// POST /admin/api/ads/facebook/pixel/event
router.post('/api/ads/facebook/pixel/event', requireAdmin, async (req, res) => {
  try {
    const { event_name, event_data, user_data } = req.body;
    if (!event_name) return res.status(400).json({ error: 'event_name required' });
    const result = await facebookAds.sendPixelEvent(event_name, event_data || {}, user_data || {});
    res.json({ success: true, result });
  } catch (e) {
    console.error('[FB PIXEL] manual event error:', e.message);
    res.status(502).json({ error: e.message });
  }
});

// ─── Expenses ────────────────────────────────────────────────────────────────

router.get('/expenses', (req, res) => {
  const db = getDb();
  const settings = getSettings();
  const { category, year } = req.query;

  let query = 'SELECT * FROM expenses';
  const params = [];
  const conditions = [];

  if (category) { conditions.push('category = ?'); params.push(category); }
  if (year) { conditions.push("strftime('%Y', date) = ?"); params.push(year); }
  if (conditions.length) query += ' WHERE ' + conditions.join(' AND ');
  query += ' ORDER BY date DESC';

  const expenses = db.prepare(query).all(...params);

  const totals = db.prepare(`
    SELECT category, SUM(amount) as total FROM expenses GROUP BY category ORDER BY total DESC
  `).all();

  const grandTotal = db.prepare('SELECT COALESCE(SUM(amount),0) as t FROM expenses').get().t;

  const thisMonthStart = nowCT().startOf('month').format('YYYY-MM-DD');
  const monthTotal = db.prepare(
    'SELECT COALESCE(SUM(amount),0) as t FROM expenses WHERE date >= ?'
  ).get(thisMonthStart).t;

  const years = db.prepare(
    "SELECT DISTINCT strftime('%Y', date) as y FROM expenses ORDER BY y DESC"
  ).all().map(r => r.y);

  const totalRevenue = db.prepare("SELECT COALESCE(SUM(total), 0) as r FROM bookings WHERE status NOT IN ('cancelled', 'declined')").get().r;

  // Reimbursement tracking: owner-paid business costs awaiting / done reimbursement from the BounceMan account
  const reimburseOwed = db.prepare('SELECT COALESCE(SUM(amount),0) as t FROM expenses WHERE reimbursable = 1 AND reimbursed = 0').get().t;
  const reimburseDone = db.prepare('SELECT COALESCE(SUM(amount),0) as t FROM expenses WHERE reimbursable = 1 AND reimbursed = 1').get().t;

  res.render('admin/expenses', { title: 'Expenses - Admin', user: req.user, settings, expenses, totals, grandTotal, monthTotal, totalRevenue, years, reimburseOwed, reimburseDone, filter: { category, year }, page: 'expenses' });
});

// Toggle whether a reimbursable expense has been reimbursed
router.post('/expenses/:id/reimburse', (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT reimbursed FROM expenses WHERE id = ?').get(req.params.id);
  if (row) {
    const now = row.reimbursed ? 0 : 1;
    db.prepare('UPDATE expenses SET reimbursable = 1, reimbursed = ?, reimbursed_date = ? WHERE id = ?')
      .run(now, now ? nowCT().format('YYYY-MM-DD') : null, req.params.id);
  }
  res.redirect('/admin/expenses');
});

router.post('/expenses', (req, res) => {
  const db = getDb();
  const { date, category, vendor, description, amount, payment_method, notes } = req.body;
  if (!date || !category || !description || !amount) return res.redirect('/admin/expenses?error=missing');
  db.prepare(`INSERT INTO expenses (id, date, category, vendor, description, amount, payment_method, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(uuid(), date, category, vendor || null, description, parseFloat(amount), payment_method || 'card', notes || null);
  res.redirect('/admin/expenses');
});

// R42: a bare DELETE did not stick. The importer rebuilds an auto-imported expense's id
// from the bank transaction ('ccimport-' + txn.id) and re-inserts it on the next run, so a
// row removed from the books came back the following morning -- learned on 2026-08-24 when
// three deletions reappeared, and recorded in scripts/cron-bank-sync.js ever since.
// expense_import_exclusions is the suppression list that script already consults; nothing
// in the app could write to it, so the only way to make a deletion permanent was a
// hand-written SQL statement. The table is created here as well as there so neither file
// depends on the other having run first.
router.post('/expenses/:id/delete', (req, res) => {
  const db = getDb();
  const id = req.params.id;
  db.exec(`CREATE TABLE IF NOT EXISTS expense_import_exclusions (
    txn_id TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    added_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  const run = db.transaction(() => {
    if (id.startsWith('ccimport-')) {
      const txnId = id.slice('ccimport-'.length);
      db.prepare('INSERT OR IGNORE INTO expense_import_exclusions (txn_id, reason) VALUES (?, ?)')
        .run(txnId, 'Deleted from /admin/expenses on ' + new Date().toISOString().slice(0, 10));
    }
    db.prepare('DELETE FROM expenses WHERE id = ?').run(id);
  });
  run();
  res.redirect('/admin/expenses');
});

router.post('/expenses/:id/edit', (req, res) => {
  const db = getDb();
  const { date, category, vendor, description, amount, payment_method, notes } = req.body;
  db.prepare('UPDATE expenses SET date=?, category=?, vendor=?, description=?, amount=?, payment_method=?, notes=? WHERE id=?')
    .run(date, category, vendor || null, description, parseFloat(amount), payment_method || 'card', notes || null, req.params.id);
  res.redirect('/admin/expenses');
});

// === BANKS (Plaid) ===
router.get('/banks', (req, res) => {
  const db = getDb();
  const items = db.prepare('SELECT * FROM plaid_items ORDER BY institution_name').all();
  res.render('admin/banks', { title: 'Connected Banks - Bounce Man Admin', user: req.user, settings: getSettings(), items, page: 'banks' });
});
router.post('/banks/link-token', async (req, res) => {
  // item_id present = update mode (repair that bank in place); absent = brand-new connection as before.
  try { res.json({ link_token: await plaidSync.createLinkToken((req.user && req.user.id) || 'owner', (req.body && req.body.item_id) || null) }); }
  catch (e) { res.json({ error: e.message }); }
});
// Update-mode Link completion. Link still fires onSuccess with a public_token, but in update mode it must NOT be
// exchanged (the item and its access_token already exist); we just re-sync, and syncItem flips status back to 'ok'.
router.post('/banks/resync', async (req, res) => {
  try { res.json(await plaidSync.syncItem(req.body.item_id)); }
  catch (e) { res.json({ error: e.message }); }
});
router.post('/banks/remove', async (req, res) => {
  try { res.json(await plaidSync.removeItem(req.body.item_id)); }
  catch (e) { res.json({ error: e.message }); }
});
router.post('/banks/exchange', async (req, res) => {
  try { res.json(await plaidSync.exchangeAndStore(req.body.public_token)); }
  catch (e) { res.json({ error: e.message }); }
});
router.post('/banks/sync', async (req, res) => {
  try { res.json(await plaidSync.syncAll()); }
  catch (e) { res.json({ error: e.message }); }
});

module.exports = router;


// POST credit card debt update from dashboard
// R10: POST /settings/credit-card-debt is gone with the card that posted to it. It
// wrote the same settings key scripts/cron-bank-sync.js refreshes from the live Chase
// balance every night, so every value it accepted was reverted within a day. An endpoint
// that takes input and quietly discards it is worse than no endpoint.
//
// The setting itself still exists and the cron still maintains it; nothing in this
// application reads it any more.
