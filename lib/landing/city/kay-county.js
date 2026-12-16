// city page data for `kayCounty`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  name: 'Kay County',
  h1: 'Water Slide & Bounce House Rentals in Kay County, Oklahoma',
  subheading: "Bounce Man is Kay County's #1 party equipment rental company serving 40,000+ residents.",
  freeDelivery: true,
  deliveryFee: null,
  deliveryNote: null,
  title: 'Water Slide & Bounce House Rentals Kay County OK | Bounce Man',
  metaDescription: "Kay County's top bounce house & water slide rental. Bounce Man serves Tonkawa, Ponca City, Blackwell, Newkirk & all Kay County OK. FREE delivery. Book now!",
  bodyHtml: '<p><strong>Bounce Man LLC</strong> is proud to be Kay County\'s premier party equipment rental company. Based in Tonkawa, we serve the entire county including Ponca City, Blackwell, Newkirk, Kaw City, and surrounding communities. With <strong>free delivery throughout Kay County</strong>, we make it easy and affordable to add real excitement to any event.</p><p>Kay County, Oklahoma is a vibrant community of approximately 43,000 residents. We understand the unique needs of Kay County families — from large Ponca City birthday parties to intimate rural backyard celebrations near Kaw City. No location is too remote for Bounce Man!</p><h3 style="color:var(--bm-blue);margin-top:24px">Serving All of Kay County</h3><ul><li><strong>Tonkawa</strong> — Our home base, always free delivery</li><li><strong>Ponca City</strong> — Kay County\'s largest city, free delivery</li><li><strong>Blackwell</strong> — Southern Kay County, free delivery</li><li><strong>Newkirk</strong> — County seat, small delivery fee</li><li><strong>Kaw City</strong> — Eastern Kay County, free delivery</li></ul><h3 style="color:var(--bm-blue);margin-top:24px">Book Your Kay County Rental</h3><p>Call us at <strong>(580) 308-9288</strong>, seven days a week, 8 AM–7 PM, or book instantly at BounceManRentals.com. We accept all major credit cards and Stripe-secured online payments.</p>',
  nearbyCities: [
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' },
    { name: 'Ponca City', url: '/bounce-house-rental-ponca-city-ok' },
    { name: 'Blackwell', url: '/bounce-house-rental-blackwell-ok' },
    { name: 'Stillwater', url: '/bounce-house-rental-stillwater-ok' }
  ]
};
