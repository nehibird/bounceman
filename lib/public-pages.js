// ONE SOURCE OF TRUTH FOR THE PUBLIC PAGE LIST.
//
// WHY THIS FILE EXISTS. On 2026-12-15 the site had 46 public pages and three separate
// hardcoded lists in routes/public.js claiming to describe them, none of which agreed:
//   sitemap.xml declared 43 -- it omitted /privacy, /terms and /data-deletion, all of
//     which return 200 and are ALL THREE linked from the footer of every page.
//   llms.txt declared 9 -- it omitted /about (the first item on bestbouncebiz's own
//     site-wide read list, and a page its crawler fetches), the three policy pages, and
//     all sixteen city/event/indoor landing pages.
// bestbouncebiz names "machine-readable files such as robots.txt and the sitemap" as part
// of the site-wide check that is 15% of the score, so three files disagreeing about what
// the site contains is not cosmetic.
//
// Equipment pages are NOT listed here. They come from the database, so the sitemap derives
// them from `SELECT slug, updated_at FROM equipment WHERE status = 'available'` and llms.txt
// already publishes each one under "## What we rent" as `- Page: <baseUrl>/equipment/<slug>`.
// Adding them here would create a fourth list to drift.
//
// `view` feeds R46's per-page <lastmod> -- it is the file whose mtime dates the page, and
// mtime equals the git commit date here because `COPY . .` preserves it.
//
// `data` (R58) is the second source, for the 15 landing pages whose COPY lives in a module
// rather than in the view. Before R58 that copy sat in routes/public.js, which R46 excludes
// (it holds the sitemap builder, so including it would bump every page's date), and the
// consequence was that editing a city's words did NOT move its <lastmod> -- 21 of the 46
// urls were stuck together on the template's date. One file per page, not one shared
// module, because a shared file flattens every date onto itself -- measured in R46.
//
// /statement-of-faith is deliberately absent. It returns 200 but is linked from nowhere, so
// adding it to the sitemap would PUBLISH a page the owner has chosen not to surface. That is
// a content decision, not a defect fix. Filed as R60 for Nehemiah.

const PUBLIC_PAGES = [
  { loc: '/',              view: 'views/public/index.ejs',              priority: '1.0', changefreq: 'weekly'  },
  { loc: '/equipment',     view: 'views/public/equipment.ejs',          priority: '0.9', changefreq: 'weekly'  },
  { loc: '/packages',      view: 'views/public/packages.ejs',           priority: '0.8', changefreq: 'monthly' },
  { loc: '/booking',       view: 'views/public/booking/step1-date.ejs', priority: '0.9', changefreq: 'weekly'  },
  { loc: '/how-it-works',  view: 'views/public/how-it-works.ejs',       priority: '0.7', changefreq: 'monthly' },
  { loc: '/about',         view: 'views/public/about.ejs',              priority: '0.6', changefreq: 'monthly' },
  { loc: '/contact',       view: 'views/public/contact.ejs',            priority: '0.7', changefreq: 'monthly' },
  { loc: '/faq',           view: 'views/public/faq.ejs',                priority: '0.6', changefreq: 'monthly' },
  { loc: '/reviews',       view: 'views/public/reviews.ejs',            priority: '0.5', changefreq: 'weekly'  },
  // Canonical URL only -- /service-areas 301s here, and a redirecting URL does not belong
  // in a sitemap.
  { loc: '/delivery',      view: 'views/public/delivery.ejs',           priority: '0.8', changefreq: 'monthly' },
  { loc: '/bounceintobiz', view: 'views/public/bounceintobiz.ejs',      priority: '0.5', changefreq: 'monthly' },

  // City landing pages
  { loc: '/bounce-house-rental-tonkawa-ok', data: 'lib/landing/city/tonkawa.js',     view: 'views/public/city-landing.ejs', priority: '0.9', changefreq: 'monthly' },
  { loc: '/bounce-house-rental-ponca-city-ok', data: 'lib/landing/city/ponca-city.js',  view: 'views/public/city-landing.ejs', priority: '0.9', changefreq: 'monthly' },
  { loc: '/bounce-house-rental-blackwell-ok', data: 'lib/landing/city/blackwell.js',   view: 'views/public/city-landing.ejs', priority: '0.8', changefreq: 'monthly' },
  { loc: '/bounce-house-rental-stillwater-ok', data: 'lib/landing/city/stillwater.js',  view: 'views/public/city-landing.ejs', priority: '0.8', changefreq: 'monthly' },
  { loc: '/water-slide-rental-kay-county-ok', data: 'lib/landing/city/kay-county.js',   view: 'views/public/city-landing.ejs', priority: '0.9', changefreq: 'monthly' },
  { loc: '/bounce-house-rental-newkirk-ok', data: 'lib/landing/city/newkirk.js',     view: 'views/public/city-landing.ejs', priority: '0.9', changefreq: 'monthly' },
  { loc: '/bounce-house-rental-enid-ok', data: 'lib/landing/city/enid.js',        view: 'views/public/city-landing.ejs', priority: '0.8', changefreq: 'monthly' },
  { loc: '/bounce-house-rental-perry-ok', data: 'lib/landing/city/perry.js',       view: 'views/public/city-landing.ejs', priority: '0.8', changefreq: 'monthly' },

  // Event-type landing pages
  { loc: '/bounce-house-rental-birthday-party', data: 'lib/landing/event/birthday.js',      view: 'views/public/event-landing.ejs', priority: '0.8', changefreq: 'monthly' },
  { loc: '/church-event-bounce-house-rental', data: 'lib/landing/event/church.js',        view: 'views/public/event-landing.ejs', priority: '0.8', changefreq: 'monthly' },
  { loc: '/school-field-day-bounce-house-rental', data: 'lib/landing/event/school.js',    view: 'views/public/event-landing.ejs', priority: '0.8', changefreq: 'monthly' },
  { loc: '/graduation-party-bounce-house-rental', data: 'lib/landing/event/graduation.js',    view: 'views/public/event-landing.ejs', priority: '0.8', changefreq: 'monthly' },
  { loc: '/wedding-soft-play-rental', data: 'lib/landing/event/wedding.js',                view: 'views/public/event-landing.ejs', priority: '0.8', changefreq: 'monthly' },

  // Year-round indoor landing pages. These paths MUST equal INDOOR_PAGES[*].path in
  // routes/public.js, where the page copy lives; ci/verify-pagelist.sh asserts that.
  { loc: '/indoor-bounce-house-rental-kay-county-ok', data: 'lib/landing/indoor/indoor.js', view: 'views/public/indoor-landing.ejs', priority: '0.8', changefreq: 'monthly' },
  { loc: '/church-lock-in-rentals-kay-county-ok', data: 'lib/landing/indoor/lockin.js',     view: 'views/public/indoor-landing.ejs', priority: '0.8', changefreq: 'monthly' },

  // Policy pages. All three are linked in the footer of every page and all three were
  // missing from BOTH machine-readable files until 2026-12-15.
  { loc: '/privacy',       view: 'views/public/privacy.ejs',       priority: '0.3', changefreq: 'yearly' },
  { loc: '/terms',         view: 'views/public/terms.ejs',         priority: '0.3', changefreq: 'yearly' },
  { loc: '/data-deletion', view: 'views/public/data-deletion.ejs', priority: '0.3', changefreq: 'yearly' }
];

module.exports = { PUBLIC_PAGES };
