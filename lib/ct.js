// R33: one Chicago-aware clock for the admin's date boundaries.
//
// WHY THIS EXISTS. routes/admin.js had 21 bare `dayjs()` calls and routes/api.js 2, each
// computing a date boundary -- "today", the start of the month, 7/30/90/365 days back, the
// last six month keys -- from the HOST clock. They were all correct in production only
// because docker-compose.yml:21 happens to set TZ=America/Chicago. That is a real
// dependency on an environment variable for a money figure: run the same code with TZ
// unset, as 41 of the gate scripts did until today, and `startOf('month')` lands in UTC.
// Between 6pm and midnight Central on the last day of a month, that is NEXT month -- the
// dashboard would show a month's revenue as roughly zero and nothing would flag it.
//
// So the boundary is pinned to the zone explicitly instead of inherited. dayjs's utc and
// timezone plugins ship inside the installed dayjs package (verified: node_modules/dayjs/
// plugin/utc.js and timezone.js both present), so this adds no dependency.
//
// It re-exports the extended `dayjs` as well, so a module can swap its own
// `require('dayjs')` for this and keep every other dayjs call working unchanged.
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
dayjs.extend(utc);
dayjs.extend(timezone);

const CT = 'America/Chicago';

// Now, in Central time, whatever the host clock is set to.
function nowCT() {
  return dayjs().tz(CT);
}

module.exports = { dayjs, nowCT, CT };
