#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# R25 gate: the business rules that live in DATA rather than in code.
#
# WHY THIS EXISTS. Some of this system's rules are settings rows, not source. Nothing gated
# them, so a row could change -- or vanish -- and no test, build or deploy would notice.
# The wet-to-dry rule is the case that prompted it: `wetdry_hours` is 0 in production, so the
# window has zero width and the rule can only fire on an exact tie, while four test suites
# seed 48 themselves and pass. Read quickly, those green suites look like evidence the rule
# is running. It is not.
#
# Nehemiah's decision, 2026-11-30: THE RULE STAYS OFF and the documentation was corrected
# instead. This gate holds that decision in place.
#
# THE HAZARD IT ACTUALLY GUARDS. lib/helpers.js falls back to `|| 48` when the setting is
# absent. '0' is a truthy string so the live value survives that expression intact, but if
# the ROW were deleted or blanked, the fallback would silently switch a booking-REFUSING
# rule back on -- no deploy, no error, nothing to see. Asserting the row is PRESENT and
# explicitly 0 is the whole point; asserting only "value is 0" would pass on a missing row.
#
# NO pipefail: grep -q plus pipefail turns a successful match into a failed pipeline.
set -u

WORK=/tmp/bm-settings-work
FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }

cleanup() { rm -rf "$WORK"; docker rm -f bm-settings-gate >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
mkdir -p "$WORK/data"
# a COPY. the live database is read-only outside the documented migration carve-out, and
# the behavioural check below needs to insert a wet booking to have anything to block.
cp /opt/bounceman/data/bounceman.db "$WORK/data/bounceman.db" || {
  echo "BROKEN GATE: could not copy the database"; exit 1; }

# ---- 1. the row is present, and explicitly 0 --------------------------------
RAW=$(docker run --rm -v "$WORK/data":/app/data -e DB_PATH=/app/data/bounceman.db \
  bounceman-web:candidate node -e '
  const db = require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db", {readonly:true});
  const r = db.prepare("SELECT value FROM settings WHERE key = ?").get("wetdry_hours");
  process.stdout.write(r === undefined ? "ABSENT" : "VALUE:" + String(r.value));
' 2>/dev/null)

case "$RAW" in
  ABSENT)
    bad "the wetdry_hours settings ROW IS MISSING -- lib/helpers.js would fall back to 48 and start refusing bookings" ;;
  VALUE:0)
    ok "wetdry_hours row is present and 0 (the rule is off, as decided 2026-11-30)" ;;
  VALUE:*)
    bad "wetdry_hours is ${RAW#VALUE:}, not 0 -- the wet-to-dry rule has been turned ON, which is a revenue decision" ;;
  *)
    echo "BROKEN GATE: could not read the setting (got [$RAW])"; echo "SETTINGS_FAILED=1"; exit 1 ;;
esac

# ---- 2. the fallback in the code is still 48, so the comment stays true -----
# If someone changes this, the long comment in lib/helpers.js describing the hazard becomes
# wrong, and the reasoning above needs revisiting rather than silently rotting.
if grep -qF 'Number(settings.wetdry_hours || 48)' /opt/bounceman/lib/helpers.js; then
  ok "the code's fallback is still 48, as the helpers.js comment describes"
else
  bad "the wetdry_hours fallback in lib/helpers.js changed -- revisit the comment that documents it"
fi

# ---- 3. BEHAVIOURAL: prove the rule is inert, do not just read the row ------
# Reading a row proves the configuration. Driving the function proves the CONSEQUENCE, which
# is what actually matters to a booking. Seeds a wet booking and asks for a dry one 20 hours
# later on the same unit -- squarely inside a 48-hour window, so it WOULD be blocked if the
# rule were live -- then asserts it is allowed.
OUT=$(docker run --rm -v "$WORK/data":/app/data -e DB_PATH=/app/data/bounceman.db \
  -e NODE_ENV=test -e TZ=America/Chicago bounceman-web:candidate node -e '
  const Database = require("/app/node_modules/better-sqlite3");
  const db = new Database("/app/data/bounceman.db");
  const h = require("/app/lib/helpers");
  const eq = db.prepare("SELECT id FROM equipment WHERE status = ? LIMIT 1").get("available");
  if (!eq) { console.log("NOEQUIP"); process.exit(0); }
  // every NOT NULL column without a default has to be supplied, or the insert throws and
  // the check reports nothing -- which is how this gate failed on its first run.
  const cust = db.prepare("SELECT id FROM customers LIMIT 1").get();
  if (!cust) { console.log("NOCUST"); process.exit(0); }
  const bid = "r25-gate-" + Date.now();
  db.prepare("INSERT INTO bookings (id, booking_number, customer_id, event_date, event_end_date, event_start_time, event_end_time, status, total) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(bid, "R25GATE", cust.id, "2027-07-01", "2027-07-01", "09:00", "14:00", "confirmed", 0);
  db.prepare("INSERT INTO booking_items (booking_id, equipment_id, item_name, unit_price, total_price, wet_option) VALUES (?,?,?,?,?,?)")
    .run(bid, eq.id, "R25 gate probe", 0, 0, 1);
  // 2027-07-02 10:00 is 20 hours after the wet booking ends -- inside any 48h window
  const blocked = h.isBlockedByWetDryRule(db, eq.id, "2027-07-02", "10:00", 0);
  console.log(blocked ? "BLOCKED" : "ALLOWED");
' 2>/dev/null | tail -1)

case "$OUT" in
  ALLOWED)
    ok "a dry request 20h after a wet booking is ALLOWED -- the rule is genuinely inert, not just configured off" ;;
  BLOCKED)
    bad "a dry request 20h after a wet booking was BLOCKED -- the rule is live in production and bookings are being refused" ;;
  NOEQUIP|NOCUST)
    bad "no equipment or customer row to test against -- the behavioural assertion did not run, so this gate proved less than it claims" ;;
  *)
    bad "the behavioural check produced no answer (got [$OUT]) -- treat as unproven, not as pass" ;;
esac

echo "SETTINGS_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
