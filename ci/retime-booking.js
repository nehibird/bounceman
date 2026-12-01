#!/usr/bin/env node
/**
 * retime-booking.js — change a booking's event start/end time.
 *
 * Usage: node retime-booking.js <BOOKING#> <HH:MM start> <HH:MM end> [--apply]
 *
 * WHY THIS IS A SCRIPT AND NOT A CLICK
 * ------------------------------------
 * bookings.event_start_time / event_end_time are written ONLY at booking creation.
 * grep across routes/, services/ and lib/ finds no admin route and no edit view that
 * updates them -- every other reference is a READ (Slack cards, the nightly "TOMORROW"
 * SMS digest, the invoice PDF, the confirmation email). So there is no application-layer
 * path for a time change and this has to touch the row directly.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * --------------------------------
 *  - It does not touch contracts.content. A signed contract states the time the customer
 *    actually agreed to; rewriting it would be falsifying a signed record. The booking
 *    and the contract are allowed to disagree, and the operator is told they do.
 *  - It does not re-price. It REFUSES if the new window changes the billed duration,
 *    because booking_items carry duration_type ('4hr' vs 'daily') and a silent duration
 *    change would leave the customer charged the wrong rate.
 *  - It sends nothing. No email, no SMS, no Slack update.
 */
const D = require('/app/node_modules/better-sqlite3');
const [, , bn, newStart, newEnd, ...flags] = process.argv;
const APPLY = flags.includes('--apply');

if (!bn || !newStart || !newEnd) {
  console.error('usage: node retime-booking.js <BOOKING#> <HH:MM> <HH:MM> [--apply]');
  process.exit(2);
}
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
for (const [label, v] of [['start', newStart], ['end', newEnd]]) {
  if (!HHMM.test(v)) { console.error(`REFUSING: ${label} "${v}" is not 24-hour HH:MM.`); process.exit(2); }
}
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
if (mins(newEnd) <= mins(newStart)) { console.error('REFUSING: end is not after start.'); process.exit(2); }

const db = new D('/app/data/bounceman.db');
const b = db.prepare('SELECT * FROM bookings WHERE booking_number = ?').get(bn);
if (!b) { console.error(`REFUSING: no booking ${bn}`); process.exit(2); }

const fmt12 = (t) => {
  const h = Number(t.slice(0, 2)), m = t.slice(3, 5);
  const ap = h >= 12 ? 'PM' : 'AM', h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m} ${ap}`;
};

const oldDur = mins(b.event_end_time) - mins(b.event_start_time);
const newDur = mins(newEnd) - mins(newStart);

console.log(`booking    : ${b.booking_number}  (event_date ${b.event_date})`);
console.log(`current    : ${b.event_start_time}-${b.event_end_time}   ${fmt12(b.event_start_time)} - ${fmt12(b.event_end_time)}   (${oldDur / 60}h)`);
console.log(`requested  : ${newStart}-${newEnd}   ${fmt12(newStart)} - ${fmt12(newEnd)}   (${newDur / 60}h)`);

// --- duration guard -------------------------------------------------------------
if (oldDur !== newDur) {
  console.error(`\nREFUSING: billed duration would change (${oldDur / 60}h -> ${newDur / 60}h).`);
  console.error('booking_items are priced by duration_type, so this needs a re-price, not a retime.');
  process.exit(3);
}
console.log(`duration   : unchanged (${newDur / 60}h) -> pricing untouched`);

// --- conflict guard -------------------------------------------------------------
const others = db.prepare(
  `SELECT booking_number, event_start_time, event_end_time, status
     FROM bookings
    WHERE event_date = ? AND id != ? AND status NOT IN ('cancelled','declined')`
).all(b.event_date, b.id);
const clash = others.filter(o => o.event_start_time && o.event_end_time
  && mins(newStart) < mins(o.event_end_time) && mins(o.event_start_time) < mins(newEnd));
console.log(`same-day   : ${others.length} other booking(s); overlapping the new window: ${clash.length}`);
clash.forEach(o => console.log(`    !! ${o.booking_number} ${o.event_start_time}-${o.event_end_time} (${o.status})`));
if (clash.length) { console.error('\nREFUSING: new window overlaps another booking that day.'); process.exit(3); }

// --- tell the operator what will now be out of date -----------------------------
console.log('\nstale after this change (NOT fixed by this script):');
const contract = db.prepare('SELECT id, signed, signed_at, content FROM contracts WHERE booking_id = ?').get(b.id);
if (contract && contract.signed && /Event Time:/.test(contract.content || '')) {
  const line = (contract.content.match(/Event Time:.*/) || [''])[0];
  console.log(`  - SIGNED contract (${contract.signed_at}) still reads "${line.trim()}" — left as the signed record`);
}
if (b.confirmation_email_sent) console.log(`  - confirmation email already sent, quoting ${fmt12(b.event_start_time)} - ${fmt12(b.event_end_time)}`);
if (b.slack_message_ts) console.log(`  - Slack card ${b.slack_message_ts} in ${b.slack_message_channel} still shows the old time`);

if (!APPLY) {
  console.log('\n=== DRY RUN — nothing written. Would run: ===');
  console.log(`  UPDATE bookings SET event_start_time='${newStart}', event_end_time='${newEnd}',`);
  console.log(`         updated_at=datetime('now') WHERE id='${b.id}'`);
  console.log('\nRe-run with --apply to commit.');
  process.exit(0);
}

const r = db.prepare(
  `UPDATE bookings SET event_start_time = ?, event_end_time = ?, updated_at = datetime('now') WHERE id = ?`
).run(newStart, newEnd, b.id);

const after = db.prepare('SELECT event_start_time, event_end_time, updated_at FROM bookings WHERE id = ?').get(b.id);
console.log(`\n=== APPLIED (rows changed: ${r.changes}) ===`);
console.log(`  now: ${after.event_start_time}-${after.event_end_time}  = ${fmt12(after.event_start_time)} - ${fmt12(after.event_end_time)}`);
console.log(`  updated_at: ${after.updated_at}`);
db.close();
