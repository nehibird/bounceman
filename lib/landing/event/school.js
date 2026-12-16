// event page data for `school`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  badge: 'School Field Days', name: 'School Field Day', occasion: 'school event',
  serviceType: 'Bounce house and obstacle course rental for school field days',
  h1: 'Bounce House & Obstacle Course Rentals for School Field Days',
  subheading: 'Field days, school carnivals & fundraisers — big fun that keeps students moving.',
  title: 'School Field Day Bounce House Rentals — Kay County, OK | Bounce Man',
  metaDescription: 'Bounce house, water slide & obstacle course rentals for school field days, carnivals & fundraisers in Kay County, OK. Multi-unit setups, free Tonkawa delivery, book online.',
  heroImage: '/assets/images/equipment/obstacle-course.jpg',
  imgAlt: 'Obstacle course rental for a school field day in Kay County OK',
  contentHeading: 'Make Field Day the Best Day of the School Year',
  bodyHtml: `<p>An inflatable <strong>obstacle course</strong> or bounce house turns an ordinary field day into the day students remember all year. Bounce Man supplies schools and PTOs across Tonkawa, Ponca City, Blackwell, and Kay County, Oklahoma with clean, high-capacity units built to handle class after class of energetic kids.</p><p>From field days and end-of-year parties to carnivals and fundraisers, we deliver, set up, and take down — so teachers and volunteers can run the fun, not the equipment.</p><h3 style="color:var(--bm-blue);margin-top:24px">Perfect for School Days</h3><ul><li>Field days &amp; end-of-year celebrations</li><li>Fall &amp; spring carnivals</li><li>PTO / PTA fundraisers</li><li>Reward days &amp; assemblies</li><li>Multiple units for large groups</li></ul><p>Planning a big day? Call <strong>(580) 308-9288</strong> to line up multiple units and staggered timing.</p>`,
  faqs: [
    { q: 'Do you rent inflatables for school field days and carnivals?', a: 'Yes — field days, carnivals, and fundraisers are a specialty. Our obstacle course (The Gauntlet), bounce houses, and water slides are built for high-volume use and keep students moving through the day. For big events we set up multiple units.' },
    { q: 'Can the school be invoiced for a field day rental?', a: 'We are happy to work with schools and PTOs on booking and payment for field days — just call (580) 308-9288 and we will sort out the details for your event.' },
    { q: 'How many kids can go through an obstacle course at once?', a: 'Our obstacle course is designed for continuous rotation, so students cycle through quickly — ideal for field-day stations. For a full grade level we recommend pairing it with a bounce house or slide so more kids are active at once.' },
    { q: 'How much does a school field day rental cost?', a: 'Individual units run about $200-$375 per day including delivery and setup, with free delivery in Tonkawa and a small distance fee elsewhere in Kay County. Ask about multi-unit field-day pricing.' },
  ],
  relatedLinks: [
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' },
    { name: 'Ponca City', url: '/bounce-house-rental-ponca-city-ok' },
    { name: 'Birthday Parties', url: '/bounce-house-rental-birthday-party' },
    { name: 'Church Events', url: '/church-event-bounce-house-rental' },
    { name: 'Kay County', url: '/water-slide-rental-kay-county-ok' },
  ],
};
