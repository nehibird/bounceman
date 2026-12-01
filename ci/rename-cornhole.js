#!/usr/bin/env node
/**
 * R26 migration: give the hidden Cornhole row a distinguishable name.
 *
 * WHY, AND WHAT NEHEMIAH CORRECTED. The backlog item claimed two rows named "Cornhole Set"
 * were a data defect and should be merged. They are not. His correction, 2026-11-30:
 * "we had to make it as two different items for it to be an add-on price and a book single
 * price." One row carries the standalone rental price, one the add-on price. Merging them
 * would break the thing they exist to do, and booking_items.equipment_id points at both.
 *
 * So the defect is not the duplication -- it is that a human reading any unit-keyed admin
 * view sees one name twice and cannot tell which booking is on which row. This renames the
 * HIDDEN row only. The customer-facing add_ons row keeps its name exactly.
 *
 * MEASURED BEFORE WRITING ANYTHING:
 *   f4b1ac82  Cornhole Set  interactive-games  hidden     qty 1  price_addon null   0 bookings, NEVER BOOKED
 *   a1d6eae0  Cornhole Set  add_ons            available  qty 1  price_addon 20     1 booking, 2026-11-21
 * The row being renamed has zero bookings and is hidden from customers, so this cannot
 * change what any past booking says it was for and cannot change any public page.
 *
 * WORTH NEHEMIAH'S ATTENTION, and not fixed here because it is a business decision: the
 * half meant to be the "book single" price is the HIDDEN one, and it has never been booked
 * once. The standalone path is not actually reachable by a customer today -- only the add-on
 * is. Making it available is a pricing/catalogue choice, not a cleanup.
 *
 * Shape required by the data carve-out in /bounceman-admin-next: dry run by default,
 * --apply to commit, idempotent, timestamped backup before writing, before/after of every
 * affected row, nothing deleted.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('/app/node_modules/better-sqlite3');

const DB = process.env.DB_PATH || '/app/data/bounceman.db';
const APPLY = process.argv.includes('--apply');

const TARGET_ID_PREFIX = 'f4b1ac82';
const OLD_NAME = 'Cornhole Set';
const NEW_NAME = 'Cornhole Set (standalone rental)';

function main() {
  const db = new Database(DB, { readonly: !APPLY });

  // Identify by id prefix AND by the properties that make it the right row, so a wrong
  // database cannot be edited by accident.
  const rows = db.prepare(
    "SELECT id, name, category, status, quantity, price_addon FROM equipment WHERE name IN (?, ?) ORDER BY category"
  ).all(OLD_NAME, NEW_NAME);

  console.log('Cornhole rows found: ' + rows.length);
  for (const r of rows) {
    const n = db.prepare('SELECT COUNT(*) c FROM booking_items WHERE equipment_id = ?').get(r.id).c;
    console.log('  ' + r.id.slice(0, 8) + '  ' + JSON.stringify(r.name)
      + '  category=' + r.category + '  status=' + r.status + '  bookings=' + n);
  }

  const target = rows.find((r) => r.id.startsWith(TARGET_ID_PREFIX));
  if (!target) {
    console.log('\nThe target row ' + TARGET_ID_PREFIX + ' is not in this database. Nothing to do.');
    return 0;
  }

  // IDEMPOTENCE: already renamed is success, not an error. Proven by running twice.
  if (target.name === NEW_NAME) {
    console.log('\nAlready renamed. Nothing to do (idempotent).');
    return 0;
  }

  if (target.category !== 'interactive-games' || target.status !== 'hidden') {
    console.log('\nREFUSING: row ' + TARGET_ID_PREFIX + ' is category=' + target.category
      + ' status=' + target.status + ', expected interactive-games/hidden.'
      + ' The row this migration was written for is not the row in front of it.');
    return 1;
  }

  const bookings = db.prepare('SELECT COUNT(*) c FROM booking_items WHERE equipment_id = ?').get(target.id).c;
  if (bookings !== 0) {
    console.log('\nREFUSING: row now has ' + bookings + ' booking(s). It had 0 when this was'
      + ' written. A renamed row changes what those bookings display, so stop and re-decide.');
    return 1;
  }

  console.log('\nBEFORE: ' + target.id.slice(0, 8) + '  name=' + JSON.stringify(target.name));
  console.log('AFTER:  ' + target.id.slice(0, 8) + '  name=' + JSON.stringify(NEW_NAME));

  if (!APPLY) {
    console.log('\nDRY RUN. Nothing was written. Re-run with --apply to commit.');
    return 0;
  }

  // timestamped backup immediately before writing
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = path.join(path.dirname(DB), 'bounceman.db.r26-' + stamp + '.bak');
  fs.copyFileSync(DB, backup);
  console.log('\nBackup written: ' + backup + ' (' + fs.statSync(backup).size + ' bytes)');

  const info = db.prepare('UPDATE equipment SET name = ? WHERE id = ?').run(NEW_NAME, target.id);
  console.log('Rows changed: ' + info.changes);
  if (info.changes !== 1) {
    console.log('EXPECTED exactly 1 row changed. Restore from the backup above.');
    return 1;
  }

  const after = db.prepare('SELECT id, name, category, status FROM equipment WHERE id = ?').get(target.id);
  console.log('VERIFIED: ' + after.id.slice(0, 8) + '  name=' + JSON.stringify(after.name)
    + '  category=' + after.category + '  status=' + after.status);

  const stillDupe = db.prepare('SELECT COUNT(*) c FROM equipment WHERE name = ?').get(OLD_NAME).c;
  console.log('Rows still named ' + JSON.stringify(OLD_NAME) + ': ' + stillDupe + ' (expected 1)');
  return stillDupe === 1 ? 0 : 1;
}

process.exit(main());
