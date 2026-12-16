// Assembles the per-page event data so routes/public.js keeps ONE import and its
// existing `EVENT_DATA.<key>` usage is unchanged. The per-page files exist so each page
// can be dated independently -- see lib/public-pages.js.
module.exports = {
  birthday: require('./event/birthday'),
  church: require('./event/church'),
  school: require('./event/school'),
  wedding: require('./event/wedding'),
  graduation: require('./event/graduation'),
};
