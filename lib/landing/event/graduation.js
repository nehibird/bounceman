// event page data for `graduation`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  badge: 'Graduation Parties', name: 'Graduation Party', occasion: 'graduation party',
  serviceType: 'Water slide and bounce house rental for graduation parties',
  h1: 'Water Slide & Bounce House Rentals for Graduation Parties',
  subheading: 'Celebrate the grad — water slides and combos to beat the Oklahoma summer heat.',
  title: 'Graduation Party Rentals — Water Slides & Bounce Houses | Bounce Man',
  metaDescription: 'Water slide & bounce house rentals for graduation parties in Kay County, OK. Beat the summer heat with a backyard water slide. Free Tonkawa delivery, easy online booking.',
  heroImage: '/assets/images/equipment/water-slide.jpg',
  imgAlt: 'Water slide rental for a graduation party in Kay County OK',
  contentHeading: 'Send Off the Grad With a Summer Party to Remember',
  bodyHtml: `<p>Graduation season lands in the heat of an Oklahoma summer — which makes a backyard <strong>water slide</strong> the perfect centerpiece for the party. Bounce Man delivers water slides, combo units, and bounce houses to graduation celebrations across Tonkawa, Ponca City, and all of Kay County.</p><p>Our slides are a hit with every age at the party, from little cousins to the grads themselves. We deliver, set up, and take it all down, so the family can enjoy the celebration.</p><h3 style="color:var(--bm-blue);margin-top:24px">Why a Water Slide Wins Grad Season</h3><ul><li>Beats the May &amp; June Oklahoma heat</li><li>Fun for all ages, not just little kids</li><li>Combo units add a bounce house for the younger crowd</li><li>Free delivery &amp; setup in Tonkawa</li></ul><p>Summer dates book early — reserve online or call <strong>(580) 308-9288</strong>.</p>`,
  faqs: [
    { q: 'What rental is best for a graduation party?', a: 'A water slide is the top pick for graduation parties since they fall in the summer heat. Combo bounce-and-slide units are great too — the slide keeps teens and adults cool while a bounce house entertains younger guests.' },
    { q: 'Are water slides fun for teens and adults, not just little kids?', a: 'Definitely. Our larger water slides like Buccaneer Bay are built for all ages — plenty of grads and adults take the plunge. It is an easy way to keep a summer party going for hours.' },
    // R93: this said "Graduation weekends in May and June are our busiest dates", which is
    // a flat assertion about the business and the data contradicts it outright: ZERO of the
    // 73 non-cancelled bookings mention graduation in any field, and May and June hold 8
    // between them (11.0%) against August's 22. What IS true is the weekday pattern --
    // Friday, Saturday and Sunday are 64 of the 73, and Saturday alone is 48 -- so the
    // advice now rests on that instead of on a month.
    { q: 'When should I book a rental for a graduation party?', a: 'Saturdays are what fill up first, whatever the month, so give yourself 3-4 weeks if you can. Check your date online anytime or call (580) 308-9288 for last-minute availability.' },
    { q: 'How much does a water slide rental cost for a graduation party?', a: 'Water slides and combos run about $299-$375 per day including delivery and setup. Delivery is free in Tonkawa with a small distance fee elsewhere in Kay County, shown instantly when you book online.' },
  ],
  relatedLinks: [
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' },
    { name: 'Ponca City', url: '/bounce-house-rental-ponca-city-ok' },
    { name: 'Birthday Parties', url: '/bounce-house-rental-birthday-party' },
    { name: 'Church Events', url: '/church-event-bounce-house-rental' },
    { name: 'Kay County', url: '/water-slide-rental-kay-county-ok' },
  ],
};
