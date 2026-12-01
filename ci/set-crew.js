// Saturday 2026-11-21, two vehicles (set 2026-11-19):
//   minivan  -- Dale Evans: Mini Castle (119 lb) + Cornhole. West spur.
//   truck    -- Liz Leaming then Emily Benson: Tropical Combo + Castle Clash. Straight east.
// delivery_route_order stays 1/2/3 so the sheet reads in clock order; the crew label is
// what says these are two vehicles running in parallel, not one truck doing three stops.
const D = require("/app/node_modules/better-sqlite3");
const d = new D("/app/data/bounceman.db");
const DATE = "2026-11-21";
const crew = {
  "BM-MW7DKI7K-17N": "Nehemiah - minivan",
  "BM-MVU1BP8W-NOT": "KJ & Joaquin - truck",
  "BM-MW5H6VEM-MA2": "KJ & Joaquin - truck",
};
const up = d.prepare(
  "UPDATE bookings SET assigned_crew = ?, updated_at = datetime(:now) WHERE booking_number = ? AND event_date = ?"
);
let n = 0;
for (const [bn, c] of Object.entries(crew)) n += up.run(c, bn, DATE, { now: "now" }).changes;
console.log("rows changed:", n);
console.log(JSON.stringify(d.prepare(
  "SELECT delivery_route_order o, delivery_city, assigned_crew, event_start_time FROM bookings WHERE event_date = ? ORDER BY o").all(DATE), null, 1));
