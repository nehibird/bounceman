// city page data for `perry`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  name: 'Perry',
  h1: 'Bounce House Rentals in Perry, Oklahoma',
  subheading: 'Bounce house and water slide rentals delivered to Perry and Noble County.',
  freeDelivery: false,
  deliveryFee: 'Instant online quote',
  deliveryNote: 'Perry is a short drive south of our Kay County home base. A low distance-based delivery fee applies, shown instantly when you book online.',
  title: 'Bounce House and Water Slide Rentals in Perry OK | Bounce Man',
  metaDescription: 'Bounce Man delivers bounce houses and water slides to Perry, OK and Noble County. Birthday parties, church and school events. Instant online quote. Book now!',
  bodyHtml: '<p>Looking for a bounce house rental in <strong>Perry, Oklahoma</strong>? Bounce Man delivers bounce houses, water slides, and combo units to Perry and the Noble County area. Perry sits just south of our Kay County home base, so we can reach you easily with the same clean equipment and professional setup our neighbors trust.</p><p>Whether it is a backyard birthday, a church event, or a school field day, we handle delivery, setup, and pickup so your day stays stress free.</p><h3 style="color:var(--bm-blue);margin-top:24px">Simple, Upfront Pricing for Perry</h3><p>Perry is just outside Kay County, so a low distance-based delivery fee applies. You will see your exact total instantly on the booking page, no surprises and no waiting for a call back.</p><h3 style="color:var(--bm-blue);margin-top:24px">Book Your Perry Rental</h3><p>Reserve online at BounceManRentals.com or call <strong>(580) 308-9288</strong>, seven days a week, 8 AM to 7 PM.</p>',
  nearbyCities: [
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' },
    { name: 'Stillwater', url: '/bounce-house-rental-stillwater-ok' },
    { name: 'Kay County', url: '/water-slide-rental-kay-county-ok' }
  ]
};
