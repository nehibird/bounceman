#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# P0-6 content gate. The point of this item is that "unsigned contracts" stops counting
# things nobody can act on, and that an unsigned one has a button rather than just a
# number. Both are asserted against the real database.
set -uo pipefail

PORT=3297
NAME=bm-contract-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-contract-work

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
cleanup

mkdir -p "$WORK/data" "$WORK/uploads"
bash /opt/bounceman/ci/snapshot-db.sh "$WORK/data/bounceman.db" || {
  echo "BROKEN GATE: could not snapshot the production database"; exit 1; }
SECRET="throwaway-$(date +%s)"

docker run -d --name "$NAME" -p 127.0.0.1:$PORT:3200 \
  -v "$WORK/data":/app/data -v "$WORK/uploads":/app/uploads \
  -e NODE_ENV=production -e TZ=America/Chicago -e DB_PATH=/app/data/bounceman.db \
  -e JWT_SECRET="$SECRET" \
  -e SARAH_API_KEY=gate-not-a-real-key -e BANK_SYNC_API_KEY=gate-not-a-real-key \
  "$IMG" >/dev/null || { echo "BROKEN GATE: container would not start"; exit 1; }

for _ in $(seq 1 40); do curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/" && break; sleep 1; done
if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
  echo "BROKEN GATE: candidate container is not running -- harness, not the item."
  docker logs "$NAME" 2>&1 | tail -15; exit 1
fi

TOKEN=$(docker exec "$NAME" node -e '
const jwt = require("/app/node_modules/jsonwebtoken");
process.stdout.write(jwt.sign({id:1,email:"gate@local",role:"admin"}, process.env.JWT_SECRET, {expiresIn:"10m"}));
')
fetch() { curl -s --max-time 25 -H "Cookie: token=$TOKEN" "http://127.0.0.1:$PORT$1"; }

# Truth straight from the database, so the gate cannot drift from the data.
cat > "$WORK/truth.js" <<'TRUTHJS'
const Database = require('/app/node_modules/better-sqlite3');
const db = new Database('/app/data/bounceman.db', { readonly: true });
const all = db.prepare('SELECT COUNT(*) c FROM contracts WHERE signed = 0').get().c;
const live = db.prepare(
  "SELECT COUNT(*) c FROM contracts ct JOIN bookings b ON b.id = ct.booking_id " +
  "WHERE ct.signed = 0 AND b.event_date >= date('now') " +
  "AND b.status NOT IN ('cancelled','declined')"
).get().c;
const one = db.prepare(
  "SELECT b.id, b.booking_number FROM contracts ct JOIN bookings b ON b.id = ct.booking_id " +
  "WHERE ct.signed = 0 AND b.event_date >= date('now') " +
  "AND b.status NOT IN ('cancelled','declined') ORDER BY b.event_date LIMIT 1"
// `.get()` returns UNDEFINED when there is no row, and JSON.stringify DROPS a key whose
// value is undefined -- so the moment the business had zero actionable unsigned
// contracts the `one` key vanished from the truth object entirely and every reader of
// it died with KeyError: 'one'. This gate had been crashing instead of gating, silently,
// because the 5b sweep only greps for a *_FAILED= line and a crash prints none.
// Coerce to null so the key always exists.
).get() || null;
const signed = db.prepare(
  "SELECT b.id FROM contracts ct JOIN bookings b ON b.id = ct.booking_id WHERE ct.signed = 1 LIMIT 1"
).get();
console.log(JSON.stringify({ all, live, one, signedBookingId: signed && signed.id }));
TRUTHJS
docker cp "$WORK/truth.js" "$NAME":/tmp/truth.js >/dev/null
docker exec "$NAME" node /tmp/truth.js > "$WORK/truth.json" || { echo "BROKEN GATE: truth query failed"; exit 1; }
TRUTH=$(cat "$WORK/truth.json")
echo "truth: $TRUTH"
echo

UNSIGNED_ID=$(python3 -c "import json,sys;d=json.loads(sys.argv[1]);print((d.get('one') or {}).get('id',''))" "$TRUTH")
SIGNED_ID=$(python3 -c "import json,sys;print(json.loads(sys.argv[1])['signedBookingId'] or '')" "$TRUTH")

fetch "/admin" > "$WORK/dash.html"
[ -n "$UNSIGNED_ID" ] && fetch "/admin/bookings/$UNSIGNED_ID" > "$WORK/unsigned.html"
[ -n "$SIGNED_ID" ]   && fetch "/admin/bookings/$SIGNED_ID"   > "$WORK/signed.html"

python3 - "$WORK" "$TRUTH" <<'PY'
import json, os, re, sys, html
work, truth = sys.argv[1], json.loads(sys.argv[2])
fails = 0
def check(label, ok, detail=''):
    global fails
    print(('ok    ' if ok else 'FAIL  ') + label + ('  [' + str(detail)[:140] + ']' if detail else ''))
    if not ok: fails += 1

def text(p):
    s = open(os.path.join(work, p)).read()
    s2 = re.sub(r'(?s)<(script|style).*?</\1>', ' ', s)
    return s, html.unescape(re.sub(r'(?s)<[^>]+>', ' ', s2))

dash, dtext = text('dash.html')
allc, live = truth['all'], truth['live']

check('the data really is mostly noise (sanity for this gate)', allc > live,
      'all=%d actionable=%d' % (allc, live))
# R15, 2026-11-18, updated deliberately -- not to make a failure go away.
#
# P0-6's point was that the dashboard surfaces the ACTIONABLE unsigned contracts rather
# than an all-time count nobody can act on. It proved that through a "Contracts to chase
# N" row in an Inventory card. R15 deleted that row, because the alert banner at the top
# of the same page already lists those bookings by name with a link each -- the count was
# a second, weaker surface for a fact the banner states better, sitting two cards below
# it.
#
# So the intent is asserted against the surface that survived. The all-time count must
# still appear nowhere; the actionable set is checked by the banner assertions below,
# which were always the stronger half of this gate.
check('the dashboard shows the all-time count nowhere',
      not re.search(r'(?i)contracts?\s+to\s+chase\s*' + str(allc) + r'\b', dtext)
      and not re.search(r'(?i)unsigned\s+contracts?\s*' + str(allc) + r'\b', dtext),
      'would be %d' % allc)
check('the count row is not back as a second surface',
      'Contracts to chase' not in dtext)
check('the row is relabelled away from "Unsigned Contracts"', 'Unsigned Contracts' not in dtext)

# These assertions are about the CONTRACTS alert, and they used to match on 'bm-alert'
# and count every 'bm-alert-row' on the page -- which was fine only while contracts was
# the dashboard's one alert. R61 added a second (the OkTAP jurisdiction review queue), so
# the old form failed on sight for the no-contracts case and would have mis-counted rows
# the moment a contract went unsigned. Each panel now carries data-alert="<name>" and this
# gate reads only its own; a third alert must not be able to break it either.
def alert_block(html, name):
    m = re.search(r'<div class="bm-alert[^"]*" data-alert="' + name + r'"[\s\S]*?\n</div>', html)
    return m.group(0) if m else ''

contracts_alert = alert_block(dash, 'contracts')
if live > 0:
    check('an alert is raised at the top of the dashboard', contracts_alert != '')
    rows = contracts_alert.count('class="bm-alert-row"')
    check('the alert lists every actionable one', rows == live, '%d rows, expected %d' % (rows, live))
    check('each row links to its booking', 'bm-alert-row" href="/admin/bookings/' in contracts_alert)
    check('the alert names the customer, not just a number',
          re.search(r'bm-alert-who">[^<]+<', contracts_alert) is not None)
else:
    check('no contracts alert when nothing is actionable', contracts_alert == '')

if truth.get('one'):
    uns, _ = text('unsigned.html')
    check('unsigned booking offers Send for signature', 'Send for signature' in uns)
    check('...posting to the send route',
          '/contract/send' in uns and 'method="POST"' in uns)
    check('...and still offers View Contract', 'View Contract' in uns)

if truth['signedBookingId']:
    sig, _ = text('signed.html')
    check('a SIGNED contract does not offer to send it again', 'Send for signature' not in sig)

check('the outcome is reported back to the operator',
      'sent=' not in dash and "searchParams.delete('sent')" in open(os.path.join(work, 'unsigned.html')).read()
      if truth.get('one') else True)

print()
print('CONTRACTS_FAILED=%d' % fails)
# This gate printed its failure count and then exited 0 -- for however long it has been here.
# gate-content-vps.sh counts the printed number, so a failure was still surfaced, but every
# other caller gates on the exit code and would have read this gate as green while it was
# saying FAIL out loud. Found during R61.
sys.exit(1 if fails else 0)
PY
