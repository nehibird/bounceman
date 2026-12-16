// indoor page data for `lockin`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  path: '/church-lock-in-rentals-kay-county-ok',
  slugs: ['dual-lane-hoop-shot', 'dual-lane-blitz', 'dual-lane-axe-throw', 'the-gauntlet', 'cornhole-set', 'toddler-soft-play-playground'],
  title: 'Church Lock-In Rentals in Kay County OK | Games & Inflatables | Bounce Man',
  metaDescription: 'Games and obstacle courses for church lock-ins and youth nights in Kay County, OK. Set up in your gym or fellowship hall. Free delivery. Call (580) 308-9288.',
  badge: 'Church Lock-Ins',
  h1: 'Church Lock-In Rentals in Kay County, Oklahoma',
  subheading: 'Something for the youth group to do in your gym or fellowship hall, all night. We deliver and set up before the doors open.',
  h2: 'Rentals for Your Church Lock-In',
  heroImage: '/assets/images/equipment/hoop-shot-1.jpg',
  heroAlt: 'Dual lane hoop shot game rental for a church lock-in in Kay County OK',
  gridTitle: 'Good Fits for a Lock-In',
  gridSubtitle: 'All of these set up inside. Prices and sizes come straight from our booking page.',
  bodyHtml: `<p>A lock-in is a long night, and a youth group runs out of things to do before midnight. Bounce Man rents games and an obstacle course that set up in a church gym or fellowship hall, so the night has something going the whole way through. We are a family-owned company in Tonkawa with Christ-centered values, and we are glad to serve our local churches.</p>
<h3 style="color:var(--bm-blue);margin-top:24px">What Youth Groups Use</h3>
<ul>
<li><strong>Dual Lane Hoop Shot, Blitz and Axe Throw</strong> &mdash; two kids play at once, head to head, so the line moves twice as fast and the competition runs itself.</li>
<li><strong>The Gauntlet</strong> &mdash; a 38-foot obstacle course, run dry for a gym. It is our longest unit, so measure the floor and the ceiling height first.</li>
<li><strong>Cornhole</strong> &mdash; no power, no setup fuss, good for the kids who would rather stand around and talk.</li>
<li><strong>Toddler Soft Play Playground</strong> &mdash; for the nursery or the younger brothers and sisters. No power needed.</li>
</ul>
<h3 style="color:var(--bm-blue);margin-top:24px">Overnight Pricing</h3>
<p>Where a unit has an overnight rate it is shown on the card below, straight from our booking page. Tell us when your lock-in starts and ends when you call and we will work out the delivery and pickup times with you.</p>
<h3 style="color:var(--bm-blue);margin-top:24px">Gym Floors and Anchoring</h3>
<p>We anchor with sandbags on gym and hard floors, and <strong>sandbag anchoring is free</strong>. The inflatable and the games run off a standard 20-amp outlet near the setup spot.</p>
<h3 style="color:var(--bm-blue);margin-top:24px">Delivery</h3>
<p>Delivery is free across Kay County. Stillwater, Enid and Perry are a flat fee. Book online or call <strong>(580) 308-9288</strong>.</p>`,
  faqs: [
    { q: 'Can you set up in a church gym or fellowship hall?', a: 'Yes. Indoor rentals run all year. We deliver, set up on your floor, and take it down afterward. Call us with the room size and ceiling height and we will tell you what fits.' },
    { q: 'Is there a fee for anchoring on a gym floor?', a: 'No. We anchor with sandbags and sandbag anchoring is free. There is no surface fee.' },
    { q: 'What do we need to provide?', a: 'One standard 20-amp outlet near the setup spot for the inflatable and the dual-lane games. The cornhole set and the Toddler Soft Play Playground need no power.' },
    { q: 'Do you rent for church events outdoors too?', a: 'Yes. Our outdoor season runs April through November, with bounce houses and water slides for fall festivals, VBS and fellowship days.' }
  ],
  related: [
    { name: 'Indoor Rentals', url: '/indoor-bounce-house-rental-kay-county-ok' },
    { name: 'Church Events', url: '/church-event-bounce-house-rental' },
    { name: 'School Field Days', url: '/school-field-day-bounce-house-rental' },
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' }
  ]
};
