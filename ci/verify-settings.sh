#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# R25 gate, rewritten for R38: the business rules that live in DATA rather than in code.
#
# WHY THIS EXISTS. Some of this system's rules are settings rows, not source. Nothing gated
# them, so a row could change -- or vanish -- and no test, build or deploy would notice.
#
# Nehemiah's decision, 2026-11-30: THE WET-TO-DRY RULE STAYS OFF. This gate holds that in
# place, and since R38 it holds it in place a different and better way.
#
# WHAT R38 CHANGED (2026-12-01). The rule used to be off because `wetdry_hours` happened to
# be 0. That was the defect, not the mechanism: ONE NUMBER ANSWERED TWO QUESTIONS -- is the
# rule on, and how wide is its window -- so 0 was overloaded to mean "disabled" and an
# ABSENT value could not be told from "configured to the default". db.js seeds wetdry_hours
# to '48', so the SHIPPED DEFAULT was this booking-REFUSING rule ON; production read 0 only
# because that row had been hand-edited, and the decision to keep it off lived nowhere in
# code. Any fresh database started with it live.
#
# Enablement is now explicit: `wetdry_rule_active = '1'` or the rule returns false. So this
# gate no longer asserts a magic 0, and no longer asserts a literal source string (its old
# section 2 required `Number(settings.wetdry_hours || 48)` to appear in lib/helpers.js,
# which was always a proxy for the behaviour rather than the behaviour). It drives the
# function instead, in three directions:
#   A. with the flag ABSENT and a 48-hour window set, a blockable request must be ALLOWED
#      -- absence must never enable a rule that refuses bookings.
#   B. with the flag '1' and the same window, it must be BLOCKED -- otherwise R38 would have
#      quietly deleted the feature instead of gating it, and A would pass for the wrong reason.
#   C. a database built FRESH from db.js must have the rule off.
#
# NO pipefail: grep -q plus pipefail turns a successful match into a failed pipeline.
set -u

WORK=/tmp/bm-settings-work
IMG=bounceman-web:candidate
FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }

cleanup() { rm -rf "$WORK"; docker rm -f bm-settings-ui-gate >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
mkdir -p "$WORK/data" "$WORK/fresh" "$WORK/probe"
# A CONSISTENT SNAPSHOT, not a file copy. The live database is read-only outside the
# documented migration carve-out, and the behavioural checks below need to insert a wet
# booking to have anything to block -- so they need their own copy.
#
# `cp bounceman.db` is NOT that copy. The database runs in WAL mode, so commits sit in
# bounceman.db-wal until SQLite checkpoints them, and copying one of the three files silently
# drops everything since the last checkpoint. Measured 2026-12-01: the .db was stamped 03:00,
# the -wal 14:29 with 650 KB in it; a bare copy had 125 settings rows against production's
# 126. The missing row was the one this gate had just been taught to look for, which is the
# only reason anyone noticed.
#
# VACUUM INTO from a READ-ONLY connection writes a consistent single file including the WAL,
# touches nothing in data/, and needs no checkpoint of the live database (a checkpoint would
# be a write). See R41 for the same fix across the other gates and the titan seed.
docker run --rm -v /opt/bounceman/data:/src:ro -v "$WORK/data":/dst "$IMG" node -e '
  const Database = require("/app/node_modules/better-sqlite3");
  const db = new Database("/src/bounceman.db", { readonly: true });
  // the SQL needs single quotes round the path, and a literal one would end the shell
  // string this script is wrapped in -- so build it rather than type it.
  const q = String.fromCharCode(39);
  db.exec("VACUUM INTO " + q + "/dst/bounceman.db" + q);
' >/dev/null 2>&1
if [ ! -s "$WORK/data/bounceman.db" ]; then
  echo "BROKEN GATE: could not snapshot the database"; exit 1
fi
# Prove the snapshot is not the stale file: it must hold at least as many settings as the
# live database, or the WAL was not included and every assertion below is about old data.
LIVE_N=$(docker exec bounceman-web-1 node -e '
  const db = require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db", {readonly:true});
  process.stdout.write(String(db.prepare("SELECT COUNT(*) c FROM settings").get().c));' 2>/dev/null)
SNAP_N=$(docker run --rm -v "$WORK/data":/app/data "$IMG" node -e '
  const db = require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db", {readonly:true});
  process.stdout.write(String(db.prepare("SELECT COUNT(*) c FROM settings").get().c));' 2>/dev/null)
if [ -n "$LIVE_N" ] && [ -n "$SNAP_N" ] && [ "$SNAP_N" -ge "$LIVE_N" ]; then
  ok "snapshot includes the WAL ($SNAP_N settings rows, live has $LIVE_N)"
else
  bad "the snapshot has $SNAP_N settings rows but the live database has $LIVE_N -- the WAL was not captured, so every assertion below is about stale data"
fi

read_setting() {  # $1 = db dir, $2 = key
  docker run --rm -v "$1":/app/data -e DB_PATH=/app/data/bounceman.db "$IMG" node -e '
    const db = require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db", {readonly:true});
    const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(process.argv[1]);
    process.stdout.write(r === undefined ? "ABSENT" : "VALUE:" + String(r.value));
  ' "$2" 2>/dev/null
}

# ---- 1. the enablement flag says the rule is off, explicitly -------------------
FLAG=$(read_setting "$WORK/data" wetdry_rule_active)
case "$FLAG" in
  VALUE:0)
    ok "wetdry_rule_active is present and '0' -- the rule is off, as decided 2026-11-30" ;;
  ABSENT)
    bad "the wetdry_rule_active row is MISSING. The rule is still off (absence is safe since R38), but the decision is no longer recorded in the data -- db.js seeds it '0', so a missing row means something deleted it" ;;
  VALUE:1)
    bad "wetdry_rule_active is '1' -- THE WET-TO-DRY RULE HAS BEEN TURNED ON and bookings are being refused. That is a revenue decision, not a config tweak" ;;
  VALUE:*)
    bad "wetdry_rule_active is ${FLAG#VALUE:}, which is neither '0' nor '1' -- the rule is off by default but the value is meaningless; set it to '0' or '1'" ;;
  *)
    echo "BROKEN GATE: could not read wetdry_rule_active (got [$FLAG])"; echo "SETTINGS_FAILED=1"; exit 1 ;;
esac

# The window is now just a width, so no particular value is required -- but the row should
# exist, so the configuration stays explicit rather than relying on the code's default.
HOURS=$(read_setting "$WORK/data" wetdry_hours)
case "$HOURS" in
  ABSENT) bad "the wetdry_hours row is missing -- the window is no longer explicit in the data" ;;
  VALUE:*) ok "wetdry_hours row is present (window = ${HOURS#VALUE:} hours; only consulted when the flag is '1')" ;;
  *) bad "could not read wetdry_hours (got [$HOURS])" ;;
esac

# ---- 2. BEHAVIOURAL: drive the rule in both directions ------------------------
# Seeds a wet booking, then asks for a dry one 20 hours later on the same unit -- squarely
# inside a 48-hour window, so it WOULD be blocked if the rule were live.
cat > "$WORK/probe/probe.js" <<'PJS'
const Database = require('/app/node_modules/better-sqlite3');
const db = new Database('/app/data/bounceman.db');
const h = require('/app/lib/helpers');
const mode = process.argv[2];           // 'absent' | 'active' | 'live'
// argv[2], NOT argv[1]: for `node script.js arg` argv[1] is the script path. It is
// argv[1] only for `node -e`, which is the form read_setting() uses above. Getting
// this wrong made all three probes test the same configuration, and two of them
// pass for the wrong reason.
if (!['absent', 'active', 'live'].includes(mode)) {
  console.log('BADMODE:' + String(mode));
  process.exit(0);
}

if (mode === 'absent') {
  db.prepare("DELETE FROM settings WHERE key = 'wetdry_rule_active'").run();
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('wetdry_hours', '48')").run();
} else if (mode === 'active') {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('wetdry_rule_active', '1')").run();
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('wetdry_hours', '48')").run();
}
// 'live' touches nothing: it asks production's own configuration.

const eq = db.prepare('SELECT id FROM equipment WHERE status = ? LIMIT 1').get('available');
if (!eq) { console.log('NOEQUIP'); process.exit(0); }
// every NOT NULL column without a default has to be supplied, or the insert throws and the
// check reports nothing -- which is how this gate failed on its first run back in R25.
const cust = db.prepare('SELECT id FROM customers LIMIT 1').get();
if (!cust) { console.log('NOCUST'); process.exit(0); }
const bid = 'r38-gate-' + Date.now();
db.prepare('INSERT INTO bookings (id, booking_number, customer_id, event_date, event_end_date, event_start_time, event_end_time, status, total) VALUES (?,?,?,?,?,?,?,?,?)')
  .run(bid, 'R38GATE', cust.id, '2027-07-01', '2027-07-01', '09:00', '14:00', 'confirmed', 0);
db.prepare('INSERT INTO booking_items (booking_id, equipment_id, item_name, unit_price, total_price, wet_option) VALUES (?,?,?,?,?,?)')
  .run(bid, eq.id, 'R38 gate probe', 0, 0, 1);
// 2027-07-02 10:00 is 20 hours after the wet booking ends -- inside any 48h window
console.log(h.isBlockedByWetDryRule(db, eq.id, '2027-07-02', '10:00', 0) ? 'BLOCKED' : 'ALLOWED');
PJS

run_probe() {  # $1 = mode -> echoes BLOCKED|ALLOWED|NOEQUIP|NOCUST
  rm -rf "$WORK/p"; mkdir -p "$WORK/p"
  cp "$WORK/data/bounceman.db" "$WORK/p/bounceman.db"
  docker run --rm -v "$WORK/p":/app/data -v "$WORK/probe":/probe:ro \
    -e DB_PATH=/app/data/bounceman.db -e NODE_ENV=test -e TZ=America/Chicago \
    "$IMG" node /probe/probe.js "$1" 2>/dev/null | tail -1
}

# 2a. production's own configuration must be inert
case "$(run_probe live)" in
  ALLOWED) ok "production config: a dry request 20h after a wet booking is ALLOWED -- the rule is genuinely inert, not just configured off" ;;
  BLOCKED) bad "production config: that request was BLOCKED -- the rule is live and bookings are being refused" ;;
  NOEQUIP|NOCUST) bad "no equipment or customer row to test against -- the behavioural assertion did not run, so this gate proved less than it claims" ;;
  BADMODE:*) echo "BROKEN GATE: the probe did not receive its mode argument"; echo "SETTINGS_FAILED=1"; exit 1 ;;
  *) bad "the 'live' probe produced no answer -- treat as unproven, not as pass" ;;
esac

# 2b. THE R38 PROPERTY: absence must not enable a booking-refusing rule, even with a
#     48-hour window sitting right there. This is the case that used to fail.
case "$(run_probe absent)" in
  ALLOWED) ok "flag ABSENT + 48h window: still ALLOWED -- a missing setting cannot switch the rule on" ;;
  BLOCKED) bad "flag ABSENT + 48h window: BLOCKED -- a missing setting still enables the rule, which is the R38 defect" ;;
  *) bad "the 'absent' probe produced no answer -- treat as unproven, not as pass" ;;
esac

# 2c. NON-VACUITY. 2a and 2b would both pass if R38 had simply deleted the feature.
case "$(run_probe active)" in
  BLOCKED) ok "flag '1' + 48h window: BLOCKED -- the rule still works when deliberately enabled (so 2a/2b are not passing vacuously)" ;;
  ALLOWED) bad "flag '1' + 48h window: ALLOWED -- the rule no longer works AT ALL. R38 was supposed to gate it, not remove it" ;;
  *) bad "the 'active' probe produced no answer -- treat as unproven, not as pass" ;;
esac

# ---- 3. a FRESH database must ship with the rule off --------------------------
# This is the half of the R38 root cause that no row-reading check could see: the seed
# itself used to turn the rule on.
docker run --rm -v "$WORK/fresh":/app/data -e DB_PATH=/app/data/bounceman.db \
  -e NODE_ENV=production -e TZ=America/Chicago "$IMG" \
  node -e 'require("/app/db").initialize();' >/dev/null 2>&1
if [ ! -f "$WORK/fresh/bounceman.db" ]; then
  bad "could not build a fresh database from db.js -- the shipped-default assertion did not run"
else
  FFLAG=$(read_setting "$WORK/fresh" wetdry_rule_active)
  case "$FFLAG" in
    VALUE:0) ok "a database built fresh from db.js has wetdry_rule_active '0' -- the rule ships OFF" ;;
    ABSENT)  bad "a fresh database has NO wetdry_rule_active row -- db.js must seed it, or the shipped default is implicit again" ;;
    *)       bad "a fresh database ships wetdry_rule_active=${FFLAG#VALUE:} -- a new database would start refusing bookings" ;;
  esac
fi

# ---- 4. R40: the rule is reachable from the admin, and round-trips BOTH ways ----
# Before R40 the only way to switch this rule on was to hand-edit data/bounceman.db, which
# the standing rules forbid. The round-trip is tested in both directions on purpose: the
# obvious implementation is a checkbox, and an unchecked checkbox posts NOTHING, so the
# generic key/value loop in POST /settings would skip the key and the stored '1' would
# persist -- the rule could be turned on through the UI and never off again. A <select>
# always posts a value. "Off works" is the assertion that proves it.
SPORT=3289
SNAME=bm-settings-ui-gate
docker rm -f "$SNAME" >/dev/null 2>&1
rm -rf "$WORK/ui"; mkdir -p "$WORK/ui/data" "$WORK/ui/uploads"
cp "$WORK/data/bounceman.db" "$WORK/ui/data/bounceman.db"
docker run -d --name "$SNAME" -p 127.0.0.1:$SPORT:3200 \
  -v "$WORK/ui/data":/app/data -v "$WORK/ui/uploads":/app/uploads \
  -e NODE_ENV=production -e TZ=America/Chicago -e DB_PATH=/app/data/bounceman.db \
  -e JWT_SECRET="throwaway-$(date +%s)" \
  -e SARAH_API_KEY=gate-not-a-real-key -e BANK_SYNC_API_KEY=gate-not-a-real-key \
  "$IMG" >/dev/null 2>&1
for _ in $(seq 1 40); do curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$SPORT/" && break; sleep 1; done
if [ "$(docker inspect -f '{{.State.Running}}' "$SNAME" 2>/dev/null)" != "true" ]; then
  bad "the settings-UI container would not start, so the R40 assertions did not run"
else
  STOK=$(docker exec "$SNAME" node -e '
  const jwt = require("/app/node_modules/jsonwebtoken");
  process.stdout.write(jwt.sign({id:1,email:"gate@local",role:"admin"}, process.env.JWT_SECRET, {expiresIn:"10m"}));
  ')
  uiget() { docker exec "$SNAME" node -e '
    const db = require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db", {readonly:true});
    const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(process.argv[2]);
    process.stdout.write(r === undefined ? "ABSENT" : String(r.value));' x "$1"; }
  # the booking-rules fields plus one unrelated field, so all-or-nothing can be checked
  uipost() { curl -s -o /dev/null -w '%{redirect_url}' --max-time 25 -H "Cookie: token=$STOK" \
    -d "wetdry_rule_active=$1" -d "wetdry_hours=$2" -d "company_name=$3" \
    "http://127.0.0.1:$SPORT/admin/settings"; }

  # 4a. both controls are actually on the page
  curl -s --max-time 25 -H "Cookie: token=$STOK" "http://127.0.0.1:$SPORT/admin/settings" -o "$WORK/settings.html"
  if grep -qE '<select name="wetdry_rule_active"' "$WORK/settings.html"; then
    ok "the settings page offers a wetdry_rule_active control"
  else bad "no wetdry_rule_active control on /admin/settings -- the rule is still DB-only"; fi
  if grep -qE 'name="wetdry_hours"' "$WORK/settings.html"; then
    ok "the settings page offers a wetdry_hours control"
  else bad "no wetdry_hours control on /admin/settings"; fi
  # a checkbox would reintroduce the one-way trap this section exists to catch
  if grep -qE 'type="checkbox"[^>]*name="wetdry_rule_active"|name="wetdry_rule_active"[^>]*type="checkbox"' "$WORK/settings.html"; then
    bad "wetdry_rule_active is a CHECKBOX -- an unchecked box posts nothing, so the rule could never be turned back off through the UI"
  else ok "wetdry_rule_active is not a checkbox (so 'off' can actually be posted)"; fi

  ORIG_NAME=$(uiget company_name)

  # 4b. turn it ON through the form
  uipost 1 48 "$ORIG_NAME" >/dev/null
  A=$(uiget wetdry_rule_active); H=$(uiget wetdry_hours)
  [ "$A" = "1" ] && [ "$H" = "48" ] \
    && ok "saving the form turned the rule ON (active=$A, hours=$H)" \
    || bad "saving the form did not store the rule as on (active=$A, hours=$H)"

  # 4c. and it really ARMS the rule -- not just stores a row
  case "$(docker run --rm -v "$WORK/ui/data":/app/data -v "$WORK/probe":/probe:ro \
          -e DB_PATH=/app/data/bounceman.db -e NODE_ENV=test -e TZ=America/Chicago \
          "$IMG" node /probe/probe.js live 2>/dev/null | tail -1)" in
    BLOCKED) ok "with the rule on via the UI, a dry request inside the gap is BLOCKED -- the control works end to end" ;;
    ALLOWED) bad "the rule was stored as on but a dry request inside the gap was still ALLOWED -- the control does not arm the rule" ;;
    *) bad "the arm-the-rule probe gave no answer -- unproven" ;;
  esac

  # 4d. THE DIRECTION THAT MATTERS: turn it back OFF
  uipost 0 0 "$ORIG_NAME" >/dev/null
  A=$(uiget wetdry_rule_active)
  [ "$A" = "0" ] && ok "saving the form turned the rule back OFF (active=$A) -- not a one-way switch" \
    || bad "the rule could not be turned OFF through the form (active=$A) -- this is the checkbox trap"

  # 4e. a bad window is REJECTED and NOTHING is saved
  RED=$(uipost 1 banana "GATE-SHOULD-NOT-PERSIST")
  A=$(uiget wetdry_rule_active); H=$(uiget wetdry_hours); N=$(uiget company_name)
  case "$RED" in
    *error=*) ok "a non-numeric gap redirects with ?error= instead of storing it" ;;
    *) bad "a non-numeric gap did not produce an error redirect (got [$RED])" ;;
  esac
  [ "$A" = "0" ] && [ "$H" = "0" ] \
    && ok "the rejected save left both wet-to-dry settings untouched (active=$A, hours=$H)" \
    || bad "the rejected save still changed the settings (active=$A, hours=$H)"
  [ "$N" = "$ORIG_NAME" ] \
    && ok "the rejected save wrote NO other field either (company_name unchanged) -- all or nothing" \
    || bad "the rejected save wrote company_name anyway ('$N') -- a partial save drops the field being edited"

  # 4f. and an out-of-range window is rejected too
  RED=$(uipost 1 9999 "$ORIG_NAME")
  case "$RED" in
    *error=*) ok "a gap of 9999 hours is rejected (ceiling is 336 = two weeks)" ;;
    *) bad "a gap of 9999 hours was accepted (got [$RED])" ;;
  esac

  docker rm -f "$SNAME" >/dev/null 2>&1
fi

echo "SETTINGS_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
