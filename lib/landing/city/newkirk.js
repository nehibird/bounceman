// city page data for `newkirk`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  name: 'Newkirk',
  h1: 'Bounce House Rentals in Newkirk, Oklahoma',
  subheading: 'Free delivery bounce house and water slide rentals for Newkirk, the Kay County seat.',
  freeDelivery: true,
  deliveryFee: null,
  deliveryNote: null,
  title: 'Bounce House Rentals in Newkirk OK | Bounce Man | Free Delivery',
  metaDescription: 'Bounce Man delivers bounce houses and water slides to Newkirk, OK for FREE. Serving the Kay County seat with birthday party and event rentals. Book online!',
  bodyHtml: '<p>Hosting a party in <strong>Newkirk, Oklahoma</strong>? Bounce Man delivers bounce houses and water slides right to your door in Newkirk, <strong>completely FREE</strong>. As the Kay County seat, Newkirk is part of our home territory, and we love bringing the fun to Newkirk families.</p><p>We have set up all over Newkirk, from backyards to church lots to community events near Kaw Lake. Every unit arrives clean, inspected, and fully set up by our team, so you can focus on the party.</p><h3 style="color:var(--bm-blue);margin-top:24px">Free Delivery to Newkirk</h3><p>Because Newkirk is right here in Kay County, <strong>delivery, setup, and pickup are always free</strong>. Popular Newkirk picks include our Buccaneer Bay dual-lane water slide and the Tropical Combo Bounce &amp; Slide.</p><h3 style="color:var(--bm-blue);margin-top:24px">Book Your Newkirk Rental</h3><p>Reserve online in minutes at BounceManRentals.com or call <strong>(580) 308-9288</strong>, seven days a week, 8 AM to 7 PM.</p>',
  nearbyCities: [
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' },
    { name: 'Ponca City', url: '/bounce-house-rental-ponca-city-ok' },
    { name: 'Kay County', url: '/water-slide-rental-kay-county-ok' }
  ]
};
