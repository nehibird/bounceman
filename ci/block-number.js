#!/usr/bin/env node
/**
 * block-number.js — manually block a phone number from calling or texting Bounce Man.
 *
 * Usage:  node block-number.js +17323138033 "reason_slug"          (dry run)
 *         node block-number.js +17323138033 "reason_slug" --apply   (commits)
 *
 * WHY THIS DOES TWO THINGS, NOT ONE
 * ---------------------------------
 * Inserting a blocked_numbers row is NOT enough on its own. routes/webhooks.js
 * twilio-entry runs its checks in order, and step 0b (direct_route, line ~1914)
 * returns a <Dial> to the owner's cell and RETURNS EARLY -- before step 2, the
 * explicit blocklist (line ~2001). The code comment says so outright: direct_route
 * sits "BEFORE the spam/blocklist logic, because someone we deliberately phoned is
 * by definition not spam."
 *
 * So if a direct_route:<number> settings row is live (72h after any outbound Slack
 * "Call"/"Call Back" to them), a blocklist row is INERT and their calls keep ringing
 * the owner's personal cell. Blocking means clearing that flag too.
 *
 * Both operations are idempotent: INSERT OR IGNORE, and DELETE of a row that may
 * already be gone. Safe to run twice.
 */
const path = '/app/data/bounceman.db';
const D = require('/app/node_modules/better-sqlite3');
const crypto = require('crypto');

const [, , rawNumber, rawReason, ...flags] = process.argv;
const APPLY = flags.includes('--apply');

if (!rawNumber) {
  console.error('usage: node block-number.js <+1XXXXXXXXXX> [reason] [--apply]');
  process.exit(2);
}

// The enforcement queries match the number EXACTLY as Twilio/VAPI present it, which is
// strict E.164. A number stored in any other shape silently never matches and the block
// looks applied but does nothing.
const number = String(rawNumber).trim();
if (!/^\+1[2-9]\d{9}$/.test(number)) {
  console.error(`REFUSING: "${number}" is not strict E.164 (+1 + area code 2-9 + 9 digits).`);
  console.error('The blocklist is matched by exact string equality, so a wrong shape = a silent no-op.');
  process.exit(2);
}
const reason = (rawReason && rawReason.trim()) || 'blocked_by_owner';

const db = new D(path);
const ct = (u) => { try { return new Date(/Z|\+/.test(u) ? u : u.replace(' ', 'T') + 'Z')
  .toLocaleString('en-US', { timeZone: 'America/Chicago', weekday: 'short', month: 'short',
    day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }); } catch { return u; } };

const drKey = 'direct_route:' + number;

function snapshot(label) {
  console.log(`\n--- ${label} ---`);
  const b = db.prepare('SELECT * FROM blocked_numbers WHERE number = ?').get(number);
  console.log('  blocked_numbers :', b ? `BLOCKED reason=${b.reason} auto=${b.auto_blocked} at=${ct(b.blocked_at)}` : 'not present');
  const dr = db.prepare('SELECT value FROM settings WHERE key = ?').get(drKey);
  if (!dr) { console.log('  direct_route    : not present'); }
  else {
    const [until, who] = String(dr.value).split('|');
    const live = new Date(until) > new Date();
    console.log(`  direct_route    : -> ${who || '(default agent)'} until ${ct(until)}  ${live ? '*** ACTIVE - BYPASSES THE BLOCK ***' : '(expired, harmless)'}`);
  }
  // This is the exact predicate the live code evaluates. Reproduce it rather than trust
  // the row's presence -- a block is only real if this returns a row.
  console.log('  enforcement query returns:',
    JSON.stringify(db.prepare('SELECT reason FROM blocked_numbers WHERE number = ?').get(number) || null));
}

// Guard: never block someone who is a real customer or has a booking. A block is
// permanent with no UI to lift it, and it silently kills their texts too.
const digits = number.slice(-10);
const cust = db.prepare(
  `SELECT c.id, c.first_name, c.last_name, c.phone,
          (SELECT COUNT(*) FROM bookings b WHERE b.customer_id = c.id) AS bookings
     FROM customers c
    WHERE replace(replace(replace(replace(c.phone,'-',''),' ',''),'(',''),')','') LIKE ?`
).all('%' + digits);
if (cust.length) {
  console.log('\n!!! THIS NUMBER BELONGS TO A CUSTOMER RECORD !!!');
  cust.forEach(c => console.log(`    ${c.first_name} ${c.last_name}  ${c.phone}  bookings=${c.bookings}`));
  console.log('Blocking also silences their SMS. Refusing automatically; re-run with --force-customer if truly intended.');
  if (!flags.includes('--force-customer')) process.exit(3);
}

snapshot('BEFORE');

if (!APPLY) {
  console.log('\n=== DRY RUN — nothing written. Would do: ===');
  console.log(`  1. INSERT OR IGNORE INTO blocked_numbers (id, number, reason, auto_blocked)`);
  console.log(`       VALUES ('<uuid>', '${number}', '${reason}', 0)`);
  console.log(`  2. DELETE FROM settings WHERE key = '${drKey}'   -- else the block is bypassed`);
  console.log('\nRe-run with --apply to commit.');
  process.exit(0);
}

const run = db.transaction(() => {
  const ins = db.prepare(
    `INSERT OR IGNORE INTO blocked_numbers (id, number, reason, auto_blocked) VALUES (?, ?, ?, 0)`
  ).run(crypto.randomUUID(), number, reason);
  const del = db.prepare('DELETE FROM settings WHERE key = ?').run(drKey);
  return { inserted: ins.changes, routesCleared: del.changes };
});

const res = run();
console.log(`\n=== APPLIED ===`);
console.log(`  blocked_numbers rows inserted : ${res.inserted} ${res.inserted ? '' : '(already blocked — no change)'}`);
console.log(`  direct_route rows cleared     : ${res.routesCleared}`);

snapshot('AFTER');
db.close();
