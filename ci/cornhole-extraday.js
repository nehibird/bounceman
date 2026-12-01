#!/usr/bin/env node
/**
 * R36 — cornhole: set the standalone extra-day rate, and retire the redundant duplicate.
 *
 * NEHEMIAH'S DECISION, 2026-12-01: "extra day for cornhole is probably never gonna happen,
 * make it ten dollars." So the rate is $10, NOT the $75 this item originally proposed. That
 * is a deliberate change of direction: the row currently says 20, so a 2-day standalone
 * cornhole goes DOWN from $120 to $110 rather than up to $175. His reasoning is that nobody
 * books cornhole alone for multiple days, so a simple cheap number beats a "correct" one.
 *
 * WHAT IS WRONG. price_extra_day = 20 on the surviving add-on row is a leftover from the
 * pre-price_addon hack, where every price on that row was overwritten with the $20
 * ride-along figure. Ride-along pricing never reads it -- priceForBooking's asAddon branch
 * returns the flat rate before any extra-day maths -- so the value is consumed ONLY when
 * cornhole is booked on its own, which is precisely the case it was wrong for.
 *
 * AND THE DUPLICATE. scripts/setup-cornhole.js created two rows because "the schema carries
 * one price per equipment row, so a single row cannot express both". price_addon, added
 * later, expresses both on one row -- db.js names cornhole as the case it exists for. So the
 * second row has been redundant ever since. It has NEVER been booked. R35 closed the trap
 * that made it dangerous (the admin form could not represent 'hidden', so one save would
 * have published it beside the $20 row -- two listings, one physical set). Moving it to
 * 'retired' says what it actually is, and 'retired' is a value the form can represent.
 * Nothing is deleted; the row and its history stay.
 *
 * Shape required by the data carve-out in /bounceman-admin-next: dry run by default,
 * --apply to commit, idempotent, timestamped backup before writing, before/after of every
 * affected row, row count verified afterwards, nothing deleted.
 *
 *   node ci/cornhole-extraday.js
 *   node ci/cornhole-extraday.js --apply
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const Database = require('/app/node_modules/better-sqlite3');

const APPLY = process.argv.includes('--apply');
const DB = process.env.BM_DB || '/app/data/bounceman.db';

const ADDON_ID = 'a1d6eae0-aba0-418e-a4bd-325e965b961e';   // Cornhole Set, add_ons, live
const DUP_ID   = 'f4b1ac82-8de7-480b-84f5-1c3fa2c62693';   // Cornhole Set (standalone rental)
const NEW_EXTRA_DAY = 10;
const NEW_DUP_STATUS = 'retired';

const log = (...a) => console.log((APPLY ? '[apply] ' : '[dry]   ') + a.join(' '));

const db = new Database(DB);
const COLS = 'id, name, category, status, quantity, price_4hr, price_daily, price_extra_day, price_addon';
const get = (id) => db.prepare(`SELECT ${COLS} FROM equipment WHERE id = ?`).get(id);
const bookings = (id) => db.prepare(
  'SELECT COUNT(*) c FROM booking_items WHERE equipment_id = ?').get(id).c;

const addon = get(ADDON_ID);
const dup = get(DUP_ID);

console.log('=== BEFORE ===');
for (const [label, row] of [['add-on row ', addon], ['duplicate  ', dup]]) {
  if (!row) { console.log(label + ' MISSING'); continue; }
  console.log(label + JSON.stringify(row) + '  bookings=' + bookings(row.id));
}
console.log();

// ---- preconditions. refuse rather than guess -------------------------------------
const problems = [];
if (!addon) problems.push('the add-on row ' + ADDON_ID + ' is missing');
if (!dup) problems.push('the duplicate row ' + DUP_ID + ' is missing');
if (addon) {
  if (addon.name !== 'Cornhole Set') problems.push('add-on row is named "' + addon.name + '", not "Cornhole Set"');
  if (addon.category !== 'add_ons') problems.push('add-on row is in category "' + addon.category + '", not add_ons');
  if (addon.status !== 'available') problems.push('add-on row status is "' + addon.status + '", not available');
  if (Number(addon.price_addon) !== 20) problems.push('add-on row price_addon is ' + addon.price_addon + ', not 20 -- the ride-along rate changed, so revisit this migration');
  if (Number(addon.price_extra_day) !== 20 && Number(addon.price_extra_day) !== NEW_EXTRA_DAY) {
    problems.push('add-on row price_extra_day is ' + addon.price_extra_day + ', which is neither the expected 20 nor the target ' + NEW_EXTRA_DAY);
  }
}
if (dup) {
  if (dup.status !== 'hidden' && dup.status !== NEW_DUP_STATUS) {
    problems.push('duplicate row status is "' + dup.status + '", which is neither the expected hidden nor the target ' + NEW_DUP_STATUS);
  }
  const n = bookings(DUP_ID);
  if (n !== 0) problems.push('the duplicate row has ' + n + ' booking item(s) -- it is NOT unused, do not retire it');
}
if (problems.length) {
  console.log('REFUSING. The database does not look the way this migration expects:');
  problems.forEach((p) => console.log('  - ' + p));
  process.exit(2);
}

// ---- what would change ------------------------------------------------------------
const changes = [];
if (Number(addon.price_extra_day) !== NEW_EXTRA_DAY) {
  changes.push(['price_extra_day', ADDON_ID, addon.price_extra_day, NEW_EXTRA_DAY]);
}
if (dup.status !== NEW_DUP_STATUS) {
  changes.push(['status', DUP_ID, dup.status, NEW_DUP_STATUS]);
}

if (!changes.length) {
  console.log('Nothing to do -- already migrated. (This is the idempotency check passing.)');
  process.exit(0);
}
changes.forEach(([f, id, from, to]) => log(f + ' on ' + id.slice(0, 8) + ': ' + from + ' -> ' + to));
console.log();

if (!APPLY) {
  console.log('DRY RUN. Nothing was written. Re-run with --apply to commit.');
  process.exit(0);
}

// ---- timestamped backup, immediately before writing -------------------------------
// VACUUM INTO, not fs.copyFileSync. The database is in WAL mode, so copying bounceman.db
// alone omits every commit since the last checkpoint -- R41 found 43 gates doing exactly
// that and auditing stale data. A BACKUP that silently loses recent writes is worse than
// a stale gate: it is the thing you restore from when something has gone wrong.
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);  // 14, not 15: 15 keeps the dot before the millis and yields "..bak"
const backup = path.join(path.dirname(DB), 'bounceman.db.r36-' + stamp + '.bak');
db.exec("VACUUM INTO '" + backup + "'");
const bSize = fs.statSync(backup).size;
console.log('Backup written: ' + backup + ' (' + bSize + ' bytes, VACUUM INTO so the WAL is included)');
const bdb = new Database(backup, { readonly: true });
const bRows = bdb.prepare('SELECT COUNT(*) c FROM equipment').get().c;
const bSettings = bdb.prepare('SELECT COUNT(*) c FROM settings').get().c;
const lSettings = db.prepare('SELECT COUNT(*) c FROM settings').get().c;
bdb.close();
if (bRows < 1 || bSettings < lSettings) {
  console.log('ABORTING: the backup is not a faithful copy (equipment=' + bRows
    + ', settings=' + bSettings + ' vs live ' + lSettings + ').');
  process.exit(3);
}
console.log('Backup verified: ' + bRows + ' equipment rows, ' + bSettings + ' settings rows.');
console.log();

// ---- write ------------------------------------------------------------------------
const tx = db.transaction(() => {
  let n = 0;
  n += db.prepare("UPDATE equipment SET price_extra_day = ?, updated_at = datetime('now') WHERE id = ?")
    .run(NEW_EXTRA_DAY, ADDON_ID).changes;
  n += db.prepare("UPDATE equipment SET status = ?, updated_at = datetime('now') WHERE id = ?")
    .run(NEW_DUP_STATUS, DUP_ID).changes;
  return n;
});
const changed = tx();

console.log('=== AFTER ===');
for (const [label, id] of [['add-on row ', ADDON_ID], ['duplicate  ', DUP_ID]]) {
  console.log(label + JSON.stringify(get(id)) + '  bookings=' + bookings(id));
}
console.log();
console.log('rows changed: ' + changed + ' (expected ' + changes.length + ')');
if (changed !== changes.length) {
  console.log('UNEXPECTED row count. Restore from the backup above:');
  console.log('  cp ' + backup + ' ' + DB);
  process.exit(4);
}
console.log('OK.');
