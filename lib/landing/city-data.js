// Assembles the per-page city data so routes/public.js keeps ONE import and its
// existing `CITY_DATA.<key>` usage is unchanged. The per-page files exist so each page
// can be dated independently -- see lib/public-pages.js.
module.exports = {
  tonkawa: require('./city/tonkawa'),
  poncaCity: require('./city/ponca-city'),
  blackwell: require('./city/blackwell'),
  stillwater: require('./city/stillwater'),
  kayCounty: require('./city/kay-county'),
  newkirk: require('./city/newkirk'),
  enid: require('./city/enid'),
  perry: require('./city/perry'),
};
