// indoor page data for `indoor`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  path: '/indoor-bounce-house-rental-kay-county-ok',
  slugs: ['toddler-soft-play-playground', 'mini-castle-bounce-slide', 'the-gauntlet', 'dual-lane-axe-throw', 'dual-lane-hoop-shot', 'dual-lane-blitz', 'cornhole-set'],
  title: 'Indoor Bounce House & Party Rentals in Kay County OK | Bounce Man',
  metaDescription: 'Indoor party rentals in Kay County, OK, all year. Soft play, dual-lane games and a dry obstacle course for gyms and church halls. Free delivery. (580) 308-9288.',
  badge: 'Indoor Rentals',
  h1: 'Indoor Bounce House Rentals in Kay County, Oklahoma',
  subheading: 'Gyms, church halls and community centers, December through March too. We deliver, set up on your floor and pick up.',
  h2: 'Indoor Party Rentals in Kay County',
  heroImage: '/uploads/equipment/soft-play-venue.jpg',
  heroAlt: 'Toddler soft play playground set up indoors in Kay County OK',
  gridTitle: 'What Runs Indoors',
  gridSubtitle: 'Every rental here is set up inside a building. Prices and sizes come straight from our booking page.',
  bodyHtml: `<p>Our outdoor season runs April through November, but <strong>indoor rentals run all year</strong>. When it is too cold to be in the yard, the gym, fellowship hall or community center you already have can hold the party. Bounce Man delivers, sets up on your floor, and comes back to take it down.</p>
<h3 style="color:var(--bm-blue);margin-top:24px">What Works Inside</h3>
<ul>
<li><strong>Toddler Soft Play Playground</strong> &mdash; 12 x 12, needs no power, and sets up on an indoor floor. Ages 0-5.</li>
<li><strong>Dual Lane Hoop Shot, Blitz and Axe Throw</strong> &mdash; two-lane games that work in a gym and keep a line moving.</li>
<li><strong>Cornhole</strong> &mdash; no power at all.</li>
<li><strong>Mini Castle Bounce House &amp; Slide</strong> &mdash; a compact inflatable, run dry.</li>
<li><strong>The Gauntlet</strong> &mdash; our 38-foot obstacle course, run dry for a gym with the room for it.</li>
</ul>
<h3 style="color:var(--bm-blue);margin-top:24px">Gym Floors and Anchoring</h3>
<p>Stakes do not go into a gym floor, so we anchor with sandbags instead. <strong>Sandbag anchoring is free.</strong> There is no surface fee for hard floors.</p>
<h3 style="color:var(--bm-blue);margin-top:24px">What We Need From Your Space</h3>
<p>Inflatables run off a blower, so you need one standard 20-amp outlet within reach of the setup spot. The soft play and cornhole need no power. Measure the room and the ceiling height first, then call us with the numbers and we will tell you which units fit.</p>
<h3 style="color:var(--bm-blue);margin-top:24px">Delivery</h3>
<p>Delivery is free across Kay County: Tonkawa, Ponca City, Blackwell, Newkirk and the towns around them. Stillwater, Enid and Perry are a flat fee, quoted by ZIP code. Book online or call <strong>(580) 308-9288</strong>.</p>`,
  faqs: [
    { q: 'Do you rent bounce houses in the winter?', a: 'Yes. Our outdoor season is April through November, but indoor rentals run all year. Gyms, church halls and community centers book through the winter.' },
    { q: 'Is there an extra charge for setting up on a gym floor?', a: 'No. We anchor with sandbags on hard floors and sandbag anchoring is free. There is no surface fee.' },
    { q: 'Which rentals need no power?', a: 'The Toddler Soft Play Playground and the cornhole set need no power. The inflatables and the dual-lane games run off one standard 20-amp outlet.' },
    { q: 'Do you deliver indoor rentals outside Kay County?', a: 'Yes. Stillwater, Enid, Perry and other towns are a flat delivery fee, shown by ZIP code on our delivery page.' }
  ],
  related: [
    { name: 'Church Lock-Ins', url: '/church-lock-in-rentals-kay-county-ok' },
    { name: 'School Field Days', url: '/school-field-day-bounce-house-rental' },
    { name: 'Wedding Soft Play', url: '/wedding-soft-play-rental' },
    { name: 'Church Events', url: '/church-event-bounce-house-rental' }
  ]
};
