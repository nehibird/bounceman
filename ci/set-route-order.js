// Saturday 2026-11-21 run order -- revised 2026-11-19 for two vehicles, in clock order:
//   1  Liz Leaming   7:50 am  Ponca City   truck (KJ & Joaquin) -- 9:00 start, hard deadline
//   2  Emily Benson  9:10 am  Fairfax      truck, same crew rolling east on US-60
//   3  Dale Evans   10:15 am  Tonkawa W    minivan, parallel run -- 11:00 start, 13 min out
// An earlier draft put Dale first at 7:00 am. That was only ever needed when ONE truck had
// to clear the west spur before heading east. With two vehicles there is no reason to be at
// a customer house at 7 in the morning.
const D = require("/app/node_modules/better-sqlite3");
const d = new D("/app/data/bounceman.db");
const DATE = "2026-11-21";
const order = { "BM-MVU1BP8W-NOT": 1, "BM-MW5H6VEM-MA2": 2, "BM-MW7DKI7K-17N": 3 };
const up = d.prepare(
  "UPDATE bookings SET delivery_route_order = ?, updated_at = datetime(:now) WHERE booking_number = ? AND event_date = ?"
);
let n = 0;
for (const [bn, o] of Object.entries(order)) n += up.run(o, bn, DATE, { now: "now" }).changes;
console.log("rows changed:", n);
console.log(JSON.stringify(d.prepare(
  "SELECT delivery_route_order o, delivery_city, event_start_time, assigned_crew FROM bookings WHERE event_date = ? ORDER BY o").all(DATE), null, 1));
