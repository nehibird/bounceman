// city page data for `blackwell`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  name: 'Blackwell',
  h1: 'Bounce House Rentals in Blackwell, Oklahoma',
  subheading: 'Free delivery bounce house and water slide rentals for Blackwell, OK and surrounding Kay County areas.',
  freeDelivery: true,
  deliveryFee: null,
  deliveryNote: null,
  title: 'Bounce House Rentals in Blackwell OK | Bounce Man | Kay County',
  metaDescription: 'Rent bounce houses & water slides in Blackwell, OK with FREE delivery from Bounce Man. Perfect for birthday parties, church events & more. Book online today!',
  bodyHtml: '<p>Bounce Man is proud to serve the <strong>Blackwell, Oklahoma</strong> community with top-quality bounce house and inflatable water slide rentals. Our Blackwell deliveries are always free — we set up and take down at no extra cost to you.</p><p>Blackwell families have trusted us for birthday parties, school carnivals, church events, and more. With just a short drive from our Tonkawa base, we bring the fun straight to you.</p><h3 style="color:var(--bm-blue);margin-top:24px">What We Offer in Blackwell</h3><ul><li><strong>Blue Crush Water Slide</strong> — $375/day (2 units available)</li><li><strong>Tropical Combo Bounce &amp; Slide</strong> — $299/day</li><li><strong>Monkey Jumper Bounce House</strong> — $200/day</li><li><strong>Bluetooth Speaker Add-On</strong> — $75/day</li><li><strong>Portable Generator</strong> — $75/day</li></ul><h3 style="color:var(--bm-blue);margin-top:24px">Book Your Blackwell Rental</h3><p>Ready to book? Use our easy online booking system or call <strong>(580) 308-9288</strong>. We\'re available seven days a week, 8 AM–7 PM. Early booking is recommended for summer weekends!</p>',
  nearbyCities: [
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' },
    { name: 'Ponca City', url: '/bounce-house-rental-ponca-city-ok' },
    { name: 'Kay County', url: '/water-slide-rental-kay-county-ok' }
  ]
};
