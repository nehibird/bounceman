// event page data for `birthday`, moved VERBATIM out of routes/public.js by R58.
// One file per page is deliberate: the sitemap dates each landing page from THIS
// file's mtime, so editing this copy moves only this page's <lastmod>. A single
// shared module would flatten all 15 landing pages onto one date -- the exact
// failure R46 measured and excluded shared files for.
module.exports = {
  badge: 'Birthday Parties', name: 'Birthday Party', occasion: 'birthday party',
  serviceType: 'Bounce house rental for birthday parties',
  h1: 'Bounce House Rentals for Birthday Parties in Kay County, OK',
  subheading: 'Make their big day unforgettable — bounce houses, water slides, and combos delivered right to your yard.',
  title: 'Birthday Party Bounce House Rentals — Kay County, OK | Bounce Man',
  metaDescription: 'Bounce house rentals for birthday parties in Tonkawa, Ponca City & all of Kay County, OK. Free delivery & setup, clean units, easy online booking. Ages 2-18.',
  heroImage: '/assets/images/equipment/tropical-combo.jpg',
  imgAlt: 'Bounce house rental for a birthday party in Kay County OK',
  contentHeading: 'The Easiest Way to Make a Birthday Party Unforgettable',
  bodyHtml: `<p>Renting a bounce house is the single easiest way to turn a <strong>birthday party</strong> into the one all the kids talk about. Bounce Man delivers bounce houses, water slides, and combo units to homes across Tonkawa, Ponca City, Blackwell, and all of Kay County, Oklahoma — we handle delivery, setup, and pickup so you can focus on cake and candles.</p><p>Our units are perfect for birthdays from toddlers to teens (ages 2-18). Add a water slide for a summer party, or a combo bounce-and-slide to keep every age group entertained for hours.</p><h3 style="color:var(--bm-blue);margin-top:24px">Why Parents Book Bounce Man for Birthdays</h3><ul><li>Free delivery &amp; setup in Tonkawa (low distance fee elsewhere, shown instantly online)</li><li>Clean, sanitized units inspected before every party</li><li>Book online in minutes — no waiting for a call back</li><li>Locally owned and operated, seven days a week</li></ul><p>Reserve online or call <strong>(580) 308-9288</strong>, 8 AM to 7 PM daily.</p>`,
  faqs: [
    { q: 'How much does it cost to rent a bounce house for a birthday party?', a: 'Rentals run about $200-$375 per day depending on the unit, and that includes delivery, setup, and takedown. Delivery is free within Tonkawa; a small distance-based fee applies elsewhere in Kay County and shows instantly when you book online.' },
    { q: 'What size bounce house is best for a kids birthday party?', a: 'For most backyard birthdays a standard bounce house or a combo bounce-and-slide is ideal — it fits a typical yard and keeps 6-10 kids bouncing at once. For summer birthdays, a water slide is the most popular pick. Each equipment page lists dimensions so you can check your space.' },
    { q: 'How far in advance should I book a bounce house for a birthday?', a: 'For weekend birthdays we recommend booking 2-3 weeks ahead, especially in spring and summer when dates fill up fast. That said, we often have last-minute availability — just check your date online or give us a call.' },
    { q: 'Do you set up the bounce house at our house?', a: 'Yes. We deliver, set up, inflate, and take everything down when the party is over — you do not lift a finger. We just need a mostly flat spot and access to a standard outlet (or ask about our generator).' },
  ],
  relatedLinks: [
    { name: 'Tonkawa', url: '/bounce-house-rental-tonkawa-ok' },
    { name: 'Ponca City', url: '/bounce-house-rental-ponca-city-ok' },
    { name: 'Church Events', url: '/church-event-bounce-house-rental' },
    { name: 'School Field Days', url: '/school-field-day-bounce-house-rental' },
    { name: 'Kay County', url: '/water-slide-rental-kay-county-ok' },
  ],
};
