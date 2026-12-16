// city page data for `poncaCity`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  name: 'Ponca City',
  h1: 'Bounce House Rentals in Ponca City, Oklahoma',
  subheading: 'Serving Ponca City with FREE delivery on bounce houses, water slides & combo rentals.',
  freeDelivery: true,
  deliveryFee: null,
  deliveryNote: null,
  title: 'Bounce House Rentals in Ponca City OK | Bounce Man | Free Delivery',
  metaDescription: 'Bounce Man delivers bounce houses & water slides to Ponca City, OK — FREE. Serving Kay County families. From $200/day. Call (580) 308-9288.',
  bodyHtml: '<p>Planning a party in <strong>Ponca City, Oklahoma</strong>? Bounce Man delivers bounce houses and water slides directly to your home, backyard, or venue — <strong>free of charge</strong>. We\'re just a short drive from Tonkawa, making us your most affordable rental partner in the Ponca City area.</p><p>Ponca City is one of our busiest service areas with a vibrant community of families, schools, and churches. Whether you\'re hosting a birthday bash for 20 kids or a company picnic for 200 people, we have the right equipment for your event.</p><h3 style="color:var(--bm-blue);margin-top:24px">Top Picks for Ponca City Events</h3><p>Our <strong>Blue Crush Water Slide</strong> is always a hit at summer events in Ponca City — kids love it and parents love the smiles. The <strong>Tropical Combo</strong> is perfect for mixed-age birthday parties. And the <strong>Monkey Jumper</strong> keeps the little ones entertained for hours.</p><h3 style="color:var(--bm-blue);margin-top:24px">Easy Online Booking</h3><p>Book your Ponca City rental in minutes at BounceManRentals.com. Pick your date, choose your equipment, confirm your details, and we handle the rest. Questions? Call us at <strong>(580) 308-9288</strong>, seven days a week, 8 AM–7 PM.</p>',
  nearbyCities: [
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' },
    { name: 'Blackwell', url: '/bounce-house-rental-blackwell-ok' },
    { name: 'Kay County', url: '/water-slide-rental-kay-county-ok' }
  ]
};
