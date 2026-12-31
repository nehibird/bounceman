const express = require('express');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { shouldSkipGlobalLimiter } = require('./lib/global-limiter-skip');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const db = require('./db');
const apiRoutes = require('./routes/api');
const adminRoutes = require('./routes/admin');
const publicRoutes = require('./routes/public');
const authRoutes = require('./routes/auth');
const bookingRoutes = require('./routes/booking');
const webhookRoutes = require('./routes/webhooks');
const eventRoutes = require('./routes/event');
const sarahRoutes = require('./routes/sarah');
const callsRouter = require('./routes/calls');
const bankRoutes = require('./routes/bank');
const officeRoutes = require('./routes/office');

const cookieParser = require('cookie-parser');
const app = express();
const PORT = process.env.PORT || 3200;

// Make the HTML-escape helper available inside every EJS template (in scope via
// app.locals, same as other bare locals like `settings`) without touching every
// render() call. CRITICAL for admin views that interpolate user-controlled text
// (customer fields, inbound SMS bodies, review comments) via `<%- %>` + template
// literals, which do not auto-escape.
app.locals.esc = require('./lib/helpers').esc;
// Same reasoning as esc(): every admin view renders dates, and they were each doing it
// their own way -- raw ISO in six places and two copies of an inline time formatter.
// One implementation, reachable from every template.
app.locals.fmtDayDate = require('./lib/helpers').fmtDayDate;
app.locals.fmtDateShort = require('./lib/helpers').fmtDateShort;
app.locals.fmtTime12 = require('./lib/helpers').fmtTime12;
app.locals.fmtStamp = require('./lib/helpers').fmtStamp;
// Same story as the date formatters: 28 of 89 stored phone numbers are not in the
// canonical shape, and every view that printed one printed whatever was in the column.
// One formatter, reachable everywhere. It leaves anything that is not a plain ten-digit
// US number alone, so applying it is always safe.
app.locals.fmtPhone = require('./lib/helpers').formatPhoneUS;
// Same story as the date formatters: 28 of 89 stored phone numbers are not in the
// canonical shape, and every view that printed one printed whatever was in the column.
// One formatter, reachable everywhere. It leaves anything that is not a plain ten-digit
// US number alone, so applying it is always safe.
app.locals.fmtPhone = require('./lib/helpers').formatPhoneUS;
// Live review aggregate for LocalBusiness JSON-LD (rich-result stars). Exposed
// as a callable local so the shared layout can emit real, current numbers.
app.locals.getReviewStats = require('./lib/helpers').getReviewStats;
// S1: the trust block for the three scored key pages. A helper reachable from every
// template rather than markup pasted into each view -- the website-score rubric marks
// consistency of name/address/phone across copy and structured data, and duplicated
// blocks drift apart the first time one of them is edited.
app.locals.trustStrip = require('./lib/helpers').trustStrip;
app.locals.breadcrumbJsonLd = require('./lib/helpers').breadcrumbJsonLd;
app.locals.entryRate = require('./lib/helpers').entryRate;
// The named-customer section (2026-12-01). Registered here or the template throws.
app.locals.trustedBy = require('./lib/helpers').trustedBy;
// S3: the inline date check for the three scored key pages. A helper for the same reason
// as trustStrip -- one implementation, so the three pages cannot drift apart.
app.locals.dateCheck = require('./lib/helpers').dateCheck;
// S2: one FAQPage builder for /, the unit pages and /faq, plus the homepage's
// ItemList/OfferCatalog/GeoCircle. Helpers for the same reason as trustStrip --
// the rubric scores consistency of structured data, and three copies of a schema
// builder is three chances for them to disagree.
app.locals.faqJsonLd = require('./lib/helpers').faqJsonLd;
// R66: the visible half of the same FAQ. Registered here or the template throws, exactly as
// trustedBy() did. faqJsonLd alone emitted FAQPage schema with no matching on-page content.
app.locals.faqSection = require('./lib/helpers').faqSection;
app.locals.contactFaqQa = require('./lib/helpers').contactFaqQa;
app.locals.serviceAreaProse = require('./lib/helpers').serviceAreaProse;
app.locals.packageDetail = require('./lib/helpers').packageDetail;
app.locals.packagesFaqQa = require('./lib/helpers').packagesFaqQa;
app.locals.bookingPriceBands = require('./lib/helpers').bookingPriceBands;
app.locals.bookingFaqQa = require('./lib/helpers').bookingFaqQa;
app.locals.deliveryFaqQa = require('./lib/helpers').deliveryFaqQa;
// R68: delivery reach and occasions for a unit page. Registered here or the template throws.
app.locals.unitSpecProse = require('./lib/helpers').unitSpecProse;
// R71: business-wide reviews for unit pages, which have no unit-specific ones.
app.locals.siteReviewSection = require('./lib/helpers').siteReviewSection;
// R80: strips a leading "The" so generated sentences do not read "the The Gauntlet".
app.locals.bareName = require('./lib/helpers').bareName;
// R72: the homepage price list and the age-band chooser, both read from the live fleet.
app.locals.homePriceTable = require('./lib/helpers').homePriceTable;
app.locals.homeChooser = require('./lib/helpers').homeChooser;
app.locals.homeFaqQa = require('./lib/helpers').homeFaqQa;
app.locals.unitFaqQa = require('./lib/helpers').unitFaqQa;
app.locals.homeDiscoveryJsonLd = require('./lib/helpers').homeDiscoveryJsonLd;
// Readable event dates in the public booking views. step4-review.ejs printed the raw
// ISO value ("2026-11-28") to customers on the final review screen; fmtDate is what the
// rest of the site already uses, so expose it rather than reformat in the template.
app.locals.fmtDate = require('./lib/helpers').fmtDate;

// Cloudflare Turnstile site key for the lead-capture popup. Empty (e.g. on the
// sandbox) means the widget isn't rendered and /api/lead skips verification.
// Cache-busting for the two hand-versioned assets. The admin layout carried
// `admin.css?v=p215` -- a string typed by hand during P2-15 and never moved again, so
// every stylesheet change since then reached a returning browser only when its cache
// happened to expire. R3 is almost entirely CSS and rendered from the stale copy on
// the first try: the legend chips lost their fill and the blocked wash fell back to
// FullCalendar's default green, on a server that was serving the correct file.
//
// Hashed at boot rather than typed. The code is baked into the image, so the digest is
// fixed for the life of a deploy and changes exactly when the file does -- which is the
// only thing a cache-buster was ever supposed to mean.
const _assetVersion = (f) => {
  try {
    return require('crypto').createHash('sha1')
      .update(require('fs').readFileSync(require('path').join(__dirname, 'public', f)))
      .digest('hex').slice(0, 8);
  } catch (e) {
    console.error('[assets] could not hash ' + f + ': ' + e.message);
    return String(Date.now());   // never cache something we failed to read
  }
};
app.locals.vAdminCss = _assetVersion('assets/css/admin.css');
app.locals.vChartTheme = _assetVersion('assets/js/chart-theme.js');

app.locals.TURNSTILE_SITE_KEY = process.env.TURNSTILE_SITE_KEY || '';

// Flag the booking flow so the shared layout can drop the footer's outbound
// social links there — nothing on a checkout page should lead off-site.
app.use((req, res, next) => {
  // Pages where the customer is transacting, not browsing. Marketing furniture is
  // suppressed on all of them. The coupon is position:fixed at z-index 99999 and goes
  // full-bleed under 520px, so on a phone it sat on top of the equipment grid and the
  // signature pad and swallowed the taps — Playwright's actionability check named it
  // outright: "<img popup-art-v2.webp> from <div id=bml-root> subtree intercepts
  // pointer events". A $10-off advert must never outrank the button that takes the money.
  res.locals.isBookingFlow = /^\/(booking|contract|event|delivery|service-areas)(\/|$)/.test(req.path);
  next();
});

// Security — HIGH-3: Real CSP, MED-7: HSTS max-age
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", 'https://js.stripe.com', 'https://www.googletagmanager.com', 'https://www.googleadservices.com', 'https://googleads.g.doubleclick.net', 'https://www.gstatic.com', 'https://connect.facebook.net', 'https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://static.cloudflareinsights.com', 'https://www.clarity.ms', 'https://cdn.plaid.com', 'https://challenges.cloudflare.com'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://static.cloudflareinsights.com', 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'data:', 'https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://static.cloudflareinsights.com', 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'https:', 'blob:'],
      connectSrc: ["'self'", 'https://api.stripe.com', 'https://www.google-analytics.com', 'https://region1.google-analytics.com', 'https://analytics.google.com', 'https://stats.g.doubleclick.net', 'https://ad.doubleclick.net', 'https://www.googletagmanager.com', 'https://www.google.com', 'https://google.com', 'https://www.googleadservices.com', 'https://googleads.g.doubleclick.net', 'https://www.facebook.com', 'https://connect.facebook.net', 'https://api.zippopotam.us', 'https://vapi.ai', 'https://cdn.jsdelivr.net', 'https://cdn.plaid.com', 'https://production.plaid.com'],
      frameSrc: ["'self'", 'https://js.stripe.com', 'https://cdn.plaid.com', 'https://www.facebook.com', 'https://td.doubleclick.net', 'https://challenges.cloudflare.com'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'", 'https://checkout.stripe.com', 'https://www.facebook.com'],
      scriptSrcAttr: ["'none'"],
      upgradeInsecureRequests: null,

    }
  },
  hsts: process.env.HTTPS_ONLY === 'true' ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
  crossOriginEmbedderPolicy: false
}));
// HIGH-2: Restrict CORS origin — no wildcard in production
app.use(cors({ origin: process.env.CORS_ORIGIN || 'https://bouncemanrentals.com' }));

// Trust proxy — required behind nginx so rate limiter sees real client IPs.
//
// R2-M4: deliberately left as `1` (trust the first hop's X-Forwarded-For literally),
// NOT changed to `'loopback'` (which would only trust a hop whose ACTUAL socket peer
// address is a loopback address). docker-compose.yml now binds this container's port to
// `127.0.0.1:3202:3200`, so only the host itself (nginx) can reach it — but Docker's
// bridge networking means a connection that ENTERS via that published port arrives at
// this process with a peer address of the docker bridge gateway (e.g. 172.17.0.1), NOT
// 127.0.0.1, regardless of what address the host-side caller connected to. Setting
// `trust proxy` to `'loopback'` here would therefore never actually match, silently
// trusting NOTHING — X-Forwarded-For would be ignored entirely and every request would
// appear to come from the same bridge-gateway address, breaking both the rate limiter
// and middleware/office-auth.js's per-IP failed-auth tracking far worse than the
// spoofing risk it would claim to fix. The remaining protection against a spoofed
// X-Forwarded-For is now that port 3202 itself is unreachable from outside the host (the
// docker-compose loopback binding above) plus Dan confirming nginx overwrites
// X-Forwarded-For before proxying — an ops/deploy responsibility, not something
// Express's `trust proxy` setting can enforce on its own.
app.set('trust proxy', 1);


// /healthz — liveness + dead-man signal for uptime monitoring, the compose healthcheck and
// scripts/deploy.sh's rollback gate. Born from a gap, not a feature: before this, /health
// 404ed, a stopped scheduler or an unreadable DB logged to console.error and nothing else,
// and the owner would have learned of it from a customer on a Saturday.
//
// SCHEDULER SIGNAL: lastHoldTickAt is stamped when a hold-release pass FINISHES (success or
// failure, via .finally) - so it means "the 5-min loop is actually firing and not hung"; it
// cannot be faked by a timer that was merely armed at boot. A tick that throws still counts
// as alive (the failure is already console.error'd; failing health on a transient
// SQLITE_BUSY would make the deploy gate roll back good builds). A hung pass never reaches
// .finally, so it goes stale - exactly the failure we want to see. Threshold = 3 missed
// ticks. Before the first tick (first pass runs 60s after boot) grace is measured from boot.
// When DISABLE_SCHEDULER=true the loop is intentionally absent, so it is not judged.
//
// NO AUTH, deliberately: uptime monitors and the docker healthcheck cannot hold a secret
// safely, and the body is three coarse facts. It discloses NO version, path, row count,
// error text, env name or customer data - only ok/not-ok per subsystem and uptime seconds.
// Failure detail goes to the server log, never the response. Cost: one schema-page read.
const HOLD_TICK_MS = 5 * 60 * 1000;
const HOLD_STALE_MS = 3 * HOLD_TICK_MS;
const bootedAt = Date.now();
let lastHoldTickAt = 0;
app.get('/healthz', (req, res) => {
  let dbOk = false;
  let schedOk = true;
  try {
    // A sqlite_master read touches the file; a bare SELECT 1 would not notice a vanished DB.
    db.getDb().prepare('SELECT COUNT(*) AS n FROM sqlite_master').get();
    // ...but an UNLINKED db (file deleted/replaced while open) still reads fine from its
    // orphaned inode while every write vanishes, so also require the path to exist.
    dbOk = require('fs').existsSync(process.env.DB_PATH || path.join(__dirname, 'data', 'bounceman.db'));
  } catch (e) {
    console.error('[HEALTHZ] db check failed:', e.message);
  }
  try {
    if (process.env.DISABLE_SCHEDULER !== 'true') {
      const ref = lastHoldTickAt || bootedAt;
      schedOk = (Date.now() - ref) < HOLD_STALE_MS;
      if (!schedOk) console.error('[HEALTHZ] scheduler stale: no hold-release tick completed in', Math.round((Date.now() - ref) / 1000), 's');
    }
  } catch (e) {
    schedOk = false;
  }
  const ok = dbOk && schedOk;
  res.set('Cache-Control', 'no-store');
  res.status(ok ? 200 : 503).json({ ok, db: dbOk, scheduler: schedOk, uptime_s: Math.round(process.uptime()) });
});

// Rate limiting — only on public-facing endpoints, not server-to-server calls
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  // Skip rate limiting for authenticated server-to-server routes — see
  // lib/global-limiter-skip.js for why /office is included (M7).
  skip: (req) => shouldSkipGlobalLimiter(req.path)
});
app.use('/api/', limiter);

// Body parsing — webhooks need raw body
app.use('/api/webhooks/stripe', express.raw({ type: 'application/json' }));
app.use('/event/webhook', express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '10mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true, verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(cookieParser());

// Ad attribution — must sit above the public routes so the click ID is banked before
// anything renders. Cookie-based because there is no session store. Never throws.
app.use(require('./middleware/attribution').attributionMiddleware);

// View engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Static assets
app.use('/assets', express.static(path.join(__dirname, 'public/assets')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use(express.static(path.join(__dirname, 'public'))); // serve /favicon.ico, /apple-touch-icon.png, etc. at root

// Routes
app.use('/', publicRoutes);
app.use('/auth', authRoutes);
app.use('/booking', bookingRoutes);
app.use('/admin', adminRoutes);

app.use('/api/sarah', sarahRoutes);
 app.use('/api/messenger', require('./routes/messenger'));
app.use('/api/call', callsRouter);
app.use('/api/webhooks', webhookRoutes);
app.use('/api/bank', bankRoutes);
app.use('/api/office/v1', officeRoutes);
app.use('/api', apiRoutes);
app.use('/event', eventRoutes);

// 404 catch-all (must be after all routes, before error handler)
app.use((req, res) => {
  const settings = require('./lib/helpers').getSettings();
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.status(404).render('public/404', {
    title: 'Page Not Found - Bounce Man',
    settings,
    page: '404'
  });
});

// Error handler
app.use((err, req, res, next) => {
  console.error('[ERROR]', err.message);
  const status = err.status || 500;
  if (req.path.startsWith('/api/')) {
    return res.status(status).json({ error: err.message });
  }
  const settings = require('./lib/helpers').getSettings();
  res.status(status).render('public/404', {
    title: 'Error - Bounce Man',
    settings,
    page: 'error'
  });
});

// Initialize DB and start
db.initialize();
app.listen(PORT, '0.0.0.0', () => {
  console.log(`[BounceMan] Server running on port ${PORT}`);
  console.log(`[BounceMan] Admin: http://localhost:${PORT}/admin`);
  console.log(`[BounceMan] Public: http://localhost:${PORT}`);

  // Daily delivery reminder check — runs at 8 AM CT (14:00 UTC)
  const { checkDeliveryReminders, sendTodayBrief, deliveryWatchdog, sendHazardChecks } = require('./services/notifications');
  function scheduleReminders() {
    // HOURLY, with a catch-up shortly after boot — not a single daily setTimeout.
    //
    // The old version scheduled one timer at startup for 14:00 UTC. Any restart after
    // that hour pushed it to the following day and skipped that day's run entirely, and
    // every deploy restarts the container. Combined with the reminder query only looking
    // at a single date, a booking could miss its one and only chance permanently — which
    // is what happened on 2026-08-11.
    //
    // Both jobs are idempotent (reminder flags per booking/event_date; the brief keys off
    // a settings row per day), so running them every hour is safe and means a booking
    // created at any hour is picked up within one, instead of never.
    const runReminders = () => {
      Promise.resolve(checkDeliveryReminders()).catch((e) => console.error('[REMINDER] run failed:', e.message));
      Promise.resolve(sendTodayBrief()).catch((e) => console.error('[BRIEF] run failed:', e.message));
      // Runs LAST and independently: it exists precisely for the case where the two
      // above believe they succeeded but nothing reached Slack.
      Promise.resolve(deliveryWatchdog()).catch((e) => console.error('[WATCHDOG] run failed:', e.message));
    };
    // Every 15 minutes, not hourly. The interval inherits whatever minute the container
    // last booted at, so an hourly tick would drift the 5 PM brief anywhere across the
    // hour (a boot at 10:26 sends it at 5:26). At 15 minutes it lands by 5:15 at worst,
    // and the extra sweeps cost two indexed queries that no-op once the flags are set.
    setTimeout(() => { runReminders(); setInterval(runReminders, 15 * 60 * 1000); }, 45 * 1000);
    // Hazard checks run HOURLY, not with the daily reminder. It's a safety text and
    // it has to reach short-notice bookings too, so it can't wait for one fixed hour
    // a day — a restart past that hour used to skip the run entirely. The
    // hazard_check_sent flag makes repeat runs a no-op, and the job self-gates to
    // daytime Central. First pass 90s after boot so it also acts as a catch-up.
    const runHazards = () => sendHazardChecks().catch((e) => console.error('[HAZARD] run failed:', e.message));
    setTimeout(() => { runHazards(); setInterval(runHazards, 60 * 60 * 1000); }, 90 * 1000);

    // Wind watch: texts the owner when a unit that is currently OUT is forecast to see
    // gusts over the threshold within the next few hours. Hourly is the right cadence —
    // a 5-hour lookahead checked every hour never leaves a gap, and the per-booking
    // dedupe keeps one windy afternoon down to a single text.
    const { checkWindAlerts } = require('./services/weather-watch');
    const runWindWatch = () => checkWindAlerts().catch((e) => console.error('[WIND] run failed:', e.message));
    setTimeout(() => { runWindWatch(); setInterval(runWindWatch, 60 * 60 * 1000); }, 120 * 1000);

    console.log('[BounceMan] Delivery reminders + 5 PM night-before brief: every 15 min (catch-up 45s after boot); hazard checks + wind watch hourly');
  }
  // Only the primary (production) instance runs the reminder scheduler. Dev/secondary
  // instances set DISABLE_SCHEDULER=true so they don't fire duplicate reminders, emails,
  // SMS, or Slack notifications to real customers.
  if (process.env.DISABLE_SCHEDULER === 'true') {
    console.log('[BounceMan] Scheduler DISABLED on this instance (DISABLE_SCHEDULER=true) — no reminders/emails/SMS sent from here');
  } else {
    scheduleReminders();
    // Auto-release abandoned unpaid holds so they stop reserving inventory: reminder at
    // 10 min, release at 30 min. Runs every 5 min (first pass 60s after boot) — at the
    // old 20-min cadence a 30-minute hold would not actually expire until 40-50 min.
    const { releaseExpiredHolds } = require('./services/scheduler');
    const runHoldRelease = () => releaseExpiredHolds().catch((e) => console.error('[HOLD] run failed:', e.message)).finally(() => { lastHoldTickAt = Date.now(); }); // feeds /healthz
    setTimeout(() => { runHoldRelease(); setInterval(runHoldRelease, 5 * 60 * 1000); }, 60 * 1000);
    console.log('[BounceMan] Hold auto-release scheduled (every 5 min; remind 10 min, release 30 min)');

    // Texts parked overnight by the quiet-hours guard in services/sms.js. This sits
    // inside the DISABLE_SCHEDULER gate deliberately: a dev instance draining the
    // queue would send real texts to real customers. Five-minute cadence so the
    // backlog clears within five minutes of 8 AM Central rather than on the hour;
    // a pass during quiet hours returns immediately without touching the DB.
    const { drainSmsQueue } = require('./services/sms');
    const runSmsDrain = () => drainSmsQueue().catch((e) => console.error('[SMS QUEUE] run failed:', e.message));
    setTimeout(() => { runSmsDrain(); setInterval(runSmsDrain, 5 * 60 * 1000); }, 90 * 1000);
    console.log('[BounceMan] Quiet-hours SMS queue drain scheduled (every 5 min; window 9 PM-8 AM CT)');
  }

  // Google Business Profile reviews — sync on startup + daily.
  // Safe on any instance: read-only pull from Google, writes only the local reviews table.
  const googleReviews = require('./lib/google-reviews');
  if (googleReviews.configured()) {
    const runReviewSync = () => googleReviews.syncGoogleReviews(db.getDb())
      .then((r) => console.log(`[BounceMan] Google reviews synced: ${r.stored} shown / ${r.fetched} total`))
      .catch((e) => console.error('[BounceMan] Google reviews sync failed:', e.message));
    setTimeout(runReviewSync, 8000);
    setInterval(runReviewSync, 24 * 60 * 60 * 1000);
  } else {
    console.log('[BounceMan] Google reviews sync skipped (GOOGLE_REVIEWS_* not configured)');
  }

  // Google Posts — auto-publish the weekend's availability every Thursday ~10 AM CT.
  // PRODUCTION ONLY: gated on DISABLE_SCHEDULER so the dev instance never posts to the live listing.
  if (process.env.DISABLE_SCHEDULER !== 'true') {
    const googlePosts = require('./lib/google-posts');
    if (googlePosts.configured()) {
      const runWeekendPost = () => googlePosts.publishWeekendPost(db.getDb(), {})
        .then((r) => console.log('[BounceMan] Google weekend post:', JSON.stringify(r)))
        .catch((e) => console.error('[BounceMan] Google weekend post failed:', e.message));
      const scheduleWeekendPost = () => {
        const now = new Date();
        const target = new Date(now);
        target.setUTCHours(15, 0, 0, 0); // ~10 AM CT
        while (target.getUTCDay() !== 4 || target <= now) target.setUTCDate(target.getUTCDate() + 1); // next Thursday
        setTimeout(() => { runWeekendPost(); setInterval(runWeekendPost, 7 * 24 * 60 * 60 * 1000); }, target - now);
        console.log(`[BounceMan] Google weekend post scheduled for ${target.toISOString()}`);
      };
      scheduleWeekendPost();
    }
  }
});

module.exports = app;
