// city page data for `stillwater`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  name: 'Stillwater',
  h1: 'Bounce House Rentals in Stillwater, Oklahoma',
  subheading: 'Serving OSU families, Greek life, and Stillwater events with water slides & bounce houses.',
  freeDelivery: false,
  deliveryFee: '$100',
  deliveryNote: 'Stillwater is about 60 miles from our Tonkawa base. A $100 delivery fee applies for extended travel. Still the best value for premium inflatables in Stillwater!',
  title: 'Bounce House & Water Slide Rentals in Stillwater OK | Bounce Man',
  metaDescription: 'Bounce Man delivers bounce houses & water slides to Stillwater OK, home of OSU. Perfect for Greek events, birthday parties & campus fairs. Call (580) 308-9288.',
  bodyHtml: '<p>Bounce Man serves <strong>Stillwater, Oklahoma</strong> — home of Oklahoma State University — with premium bounce house and inflatable water slide rentals. Stillwater is about 60 miles from our Tonkawa base, so a $100 extended delivery fee applies, but you still get the same professional setup, clean equipment, and friendly service.</p><p>Stillwater\'s diverse community of OSU students, faculty, families, and businesses creates a huge demand for unique event entertainment. Our inflatables have been a hit at Greek life events, graduation parties, tailgates, neighborhood gatherings, and kids\' birthday parties throughout Stillwater.</p><h3 style="color:var(--bm-blue);margin-top:24px">Great for Stillwater\'s Busy Event Season</h3><ul><li>OSU campus and Greek chapter events</li><li>Residential neighborhood parties</li><li>Church and community fundraisers</li><li>School field day &amp; carnival events</li><li>Corporate team-building and picnics</li></ul><h3 style="color:var(--bm-blue);margin-top:24px">Book in Advance — Stillwater Dates Fill Fast</h3><p>Stillwater events are popular and our schedule fills up quickly, especially in spring and fall. We recommend booking 2–4 weeks in advance. Call <strong>(580) 308-9288</strong> or book online today.</p>',
  nearbyCities: [
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' },
    { name: 'Ponca City', url: '/bounce-house-rental-ponca-city-ok' },
    { name: 'Kay County', url: '/water-slide-rental-kay-county-ok' }
  ]
};
