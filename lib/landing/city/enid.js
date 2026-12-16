// city page data for `enid`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  name: 'Enid',
  h1: 'Bounce House Rentals in Enid, Oklahoma',
  subheading: 'Premium bounce house and water slide rentals delivered to Enid and Garfield County.',
  freeDelivery: false,
  deliveryFee: 'Instant online quote',
  deliveryNote: 'Enid is about 35 miles from our Tonkawa base. A distance-based delivery fee applies. Get your exact delivery total instantly on the booking page, no waiting for a call back.',
  title: 'Bounce House and Water Slide Rentals in Enid OK | Bounce Man',
  metaDescription: 'Bounce Man delivers bounce houses and water slides to Enid, OK. Perfect for birthday parties, church events and school field days in Garfield County. Book online!',
  bodyHtml: '<p>Planning an event in <strong>Enid, Oklahoma</strong>? Bounce Man brings commercial-grade bounce houses and inflatable water slides to Enid and the surrounding Garfield County area. Enid is one of the largest cities we serve, with a busy schedule of birthday parties, church events, and school celebrations year round.</p><p>We deliver, set up, sanitize, and tear down every unit for you. Enid is about 35 miles from our Tonkawa base, so a distance-based delivery fee applies, but you can see your exact total instantly when you book online.</p><h3 style="color:var(--bm-blue);margin-top:24px">Great for Enid Events</h3><ul><li>Birthday parties for all ages</li><li>Church and community festivals</li><li>School field days and carnivals</li><li>Neighborhood and corporate gatherings</li></ul><h3 style="color:var(--bm-blue);margin-top:24px">Book Your Enid Rental Early</h3><p>Enid summer weekends fill up fast. We recommend booking 2 to 3 weeks ahead. Reserve online at BounceManRentals.com or call <strong>(580) 308-9288</strong>.</p>',
  nearbyCities: [
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' },
    { name: 'Ponca City', url: '/bounce-house-rental-ponca-city-ok' },
    { name: 'Kay County', url: '/water-slide-rental-kay-county-ok' }
  ]
};
