// city page data for `tonkawa`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  name: 'Tonkawa',
  h1: 'Bounce House Rentals in Tonkawa, Oklahoma',
  subheading: 'Your local bounce house & water slide rental company — right here in Tonkawa, Kay County.',
  freeDelivery: true,
  deliveryFee: null,
  deliveryNote: null,
  title: 'Bounce House & Water Slide Rentals in Tonkawa OK | Bounce Man',
  metaDescription: 'Bounce Man is your local bounce house rental company in Tonkawa, OK. FREE delivery in town. Water slides, bounce houses & combos from $200/day. Book online!',
  bodyHtml: '<p>Looking for a bounce house rental in <strong>Tonkawa, Oklahoma</strong>? You\'ve found your local source! Bounce Man LLC is based right here in Tonkawa at 113 North Barrick Way, making us the most convenient and affordable party equipment rental option in town.</p><p>We carry water slides, bounce houses, and combo units — everything you need to make your birthday party, church event, school carnival, or backyard bash truly unforgettable. As a locally owned and operated business, we take pride in serving our Tonkawa neighbors with top-quality, sanitized equipment and friendly service every time.</p><h3 style="color:var(--bm-blue);margin-top:24px">Delivery Right to Your Door in Tonkawa</h3><p><strong>Delivery is always FREE within Tonkawa.</strong> We haul, set up, inflate, and take everything down when the party is over. You don\'t lift a finger. Our units arrive clean, inspected, and ready to use.</p><h3 style="color:var(--bm-blue);margin-top:24px">Perfect for Any Tonkawa Event</h3><ul><li>Birthday parties (ages 2–18)</li><li>School &amp; church events</li><li>Community fundraisers</li><li>Neighborhood block parties</li><li>Sports team celebrations</li></ul><p>We operate seven days a week, 8 AM to 7 PM. Book online or call us at <strong>(580) 308-9288</strong>.</p>',
  nearbyCities: [
    { name: 'Ponca City', url: '/bounce-house-rental-ponca-city-ok' },
    { name: 'Blackwell', url: '/bounce-house-rental-blackwell-ok' },
    { name: 'Stillwater', url: '/bounce-house-rental-stillwater-ok' },
    { name: 'Kay County', url: '/water-slide-rental-kay-county-ok' }
  ]
};
