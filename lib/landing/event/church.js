// event page data for `church`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  badge: 'Church Events', name: 'Church Event', occasion: 'church event',
  serviceType: 'Bounce house rental for church events',
  h1: 'Bounce House Rentals for Church Events in Kay County, OK',
  subheading: 'VBS, fall festivals, and fellowship days — safe, clean inflatables the whole congregation will love.',
  title: 'Church Event Bounce House Rentals — Kay County, OK | Bounce Man',
  metaDescription: 'Bounce house & inflatable rentals for church events in Kay County, OK — VBS, fall festivals, trunk-or-treat & fellowship days. Free Tonkawa delivery, clean units, book online.',
  heroImage: '/assets/images/equipment/bounce-castle.jpg',
  imgAlt: 'Bounce house rental for a church event in Kay County OK',
  contentHeading: 'Draw a Crowd to Your Next Church Event',
  bodyHtml: `<p>Nothing brings families out to a <strong>church event</strong> like a bounce house. Whether it is Vacation Bible School, a fall festival, trunk-or-treat, or a Sunday fellowship day, Bounce Man delivers safe, sanitized inflatables to churches across Tonkawa, Ponca City, and all of Kay County, Oklahoma.</p><p>As a Christ-centered, family-owned business, we love partnering with local churches. We handle delivery, setup, and takedown so your volunteers can focus on ministry, not logistics.</p><h3 style="color:var(--bm-blue);margin-top:24px">Great for Every Church Gathering</h3><ul><li>Vacation Bible School (VBS)</li><li>Fall festivals &amp; trunk-or-treat</li><li>Easter egg hunts &amp; spring events</li><li>Fellowship days &amp; member appreciation</li><li>Youth group &amp; community outreach</li></ul><p>Need multiple units for a big event? Just ask. Call <strong>(580) 308-9288</strong> or book online.</p>`,
  faqs: [
    { q: 'Do you rent bounce houses for church events and festivals?', a: 'Absolutely — church events are some of our favorites. We serve VBS, fall festivals, trunk-or-treat, Easter events, and fellowship days throughout Kay County. For larger festivals we can provide multiple units; just call (580) 308-9288 to plan it out.' },
    { q: 'Can we rent more than one inflatable for a big church festival?', a: 'Yes. For fall festivals and VBS we often set up several units — a bounce house for little kids, a slide or obstacle course for older ones. Reach out early for multi-unit dates so we can reserve everything you need.' },
    { q: 'How much does a bounce house rental cost for a church event?', a: 'Single units run about $200-$375 per day including delivery and setup. Delivery is free in Tonkawa with a small distance fee elsewhere in Kay County, shown when you book. Ask about options for full-day festival rentals.' },
    { q: 'Are your inflatables safe and clean for lots of kids?', a: 'Yes. Every unit is sanitized between rentals and safety-inspected before delivery. We set up on a flat, secured surface and can walk your volunteers through simple attendant guidelines to keep the day running smoothly.' },
  ],
  relatedLinks: [
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' },
    { name: 'Ponca City', url: '/bounce-house-rental-ponca-city-ok' },
    { name: 'Birthday Parties', url: '/bounce-house-rental-birthday-party' },
    { name: 'School Field Days', url: '/school-field-day-bounce-house-rental' },
    { name: 'Kay County', url: '/water-slide-rental-kay-county-ok' },
  ],
};
