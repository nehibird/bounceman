// Assembles the per-page indoor data so routes/public.js keeps ONE import and its
// existing `INDOOR_PAGES.<key>` usage is unchanged. The per-page files exist so each page
// can be dated independently -- see lib/public-pages.js.
module.exports = {
  indoor: require('./indoor/indoor'),
  lockin: require('./indoor/lockin'),
};
