#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# R61 gate.
#
# Three things, and the second and third are the ones with teeth:
#
#   1. The dashboard panel that points at the OkTAP review queue agrees with the worksheet
#      it points at. Two places now count "bookings whose jurisdiction was never resolved".
#      R53 was three page lists disagreeing; this is the same shape, so the count is
#      asserted equal rather than hoped equal.
#   2. The worksheet footer names the quarter the rate table ACTUALLY carries. It used to
#      hardcode "Jul-Sep 2026" in the HTML, so the claim could not go wrong -- it simply
#      stopped being true. The footer must echo lib/ok-tax-data.js's RATE_CHART.label.
#   3. The stale-chart warning fires when the chart ended before the period being filed and
#      STAYS QUIET when it did not. Only having both halves makes it a check: a banner that
#      always shows is wallpaper, and one that never shows is nothing.
set -uo pipefail

PORT=3296
NAME=bm-taxreview-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-taxreview-work
FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED + 1)); }

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
cleanup
mkdir -p "$WORK/data" "$WORK/uploads"
bash /opt/bounceman/ci/snapshot-db.sh "$WORK/data/bounceman.db" || {
  echo "BROKEN GATE: could not snapshot the production database"; exit 1; }
SECRET="throwaway-$(date +%s)"

docker run -d --name "$NAME" -p 127.0.0.1:$PORT:3200 \
  -v "$WORK/data":/app/data -v "$WORK/uploads":/app/uploads \
  -e NODE_ENV=production -e TZ=America/Chicago -e DB_PATH=/app/data/bounceman.db -e JWT_SECRET="$SECRET" \
  -e SARAH_API_KEY=gate-not-a-real-key -e BANK_SYNC_API_KEY=gate-not-a-real-key \
  "$IMG" >/dev/null || { echo "BROKEN GATE: container would not start"; exit 1; }
for _ in $(seq 1 40); do curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/" && break; sleep 1; done
if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
  echo "BROKEN GATE: container not running"; docker logs "$NAME" 2>&1 | tail -10; exit 1
fi

TOKEN=$(docker exec "$NAME" node -e '
const jwt=require("/app/node_modules/jsonwebtoken");
process.stdout.write(jwt.sign({id:1,email:"g@l",role:"admin"},process.env.JWT_SECRET,{expiresIn:"10m"}));')
get() { curl -s --max-time 25 -H "Cookie: token=$TOKEN" "http://127.0.0.1:$PORT$1"; }

# ---- 1. the panel and the worksheet count the same thing ----------------------
DASH=$(get /admin)
[ -n "$DASH" ] || { echo "BROKEN GATE: empty dashboard"; exit 1; }
PANEL_MONTH=$(printf '%s' "$DASH" | grep -oE '/admin/reports\?month=[0-9]{4}-[0-9]{2}' | head -1 | grep -oE '[0-9]{4}-[0-9]{2}')
PANEL_N=$(printf '%s' "$DASH" | grep -oE '[0-9]+ bookings in [0-9]{4}-[0-9]{2} have an unverified tax jurisdiction' | head -1 | grep -oE '^[0-9]+')
if printf '%s' "$DASH" | grep -q 'One booking in .* has an unverified tax jurisdiction'; then
  PANEL_N=1
  PANEL_MONTH=$(printf '%s' "$DASH" | grep -oE 'One booking in [0-9]{4}-[0-9]{2}' | grep -oE '[0-9]{4}-[0-9]{2}')
fi

if [ -z "$PANEL_N" ]; then
  # No panel is the right answer only when the worksheet has nothing to review either.
  WM=$(get /admin/reports | grep -oE 'NOT boundary-verified' | head -1)
  [ -z "$WM" ] && ok "no review panel, and the worksheet has nothing unverified either" \
                || bad "the worksheet reports unverified bookings but the dashboard shows NO panel"
else
  ok "dashboard panel present: $PANEL_N booking(s) for $PANEL_MONTH"
  REP=$(get "/admin/reports?month=$PANEL_MONTH")
  [ -n "$REP" ] || { echo "BROKEN GATE: empty worksheet"; exit 1; }
  REP_N=$(printf '%s' "$REP" | grep -oE '\(([0-9]+) bookings?\) is NOT boundary-verified' | grep -oE '[0-9]+' | head -1)
  if [ -z "$REP_N" ]; then
    bad "dashboard says $PANEL_N need review for $PANEL_MONTH, the worksheet reports none"
  elif [ "$REP_N" = "$PANEL_N" ]; then
    ok "worksheet agrees: $REP_N unverified for $PANEL_MONTH"
  else
    bad "THE TWO DISAGREE for $PANEL_MONTH -- dashboard $PANEL_N, worksheet $REP_N"
  fi
fi

# ---- 2. the footer names the quarter the rate table carries --------------------
CHART_LABEL=$(node -e 'process.stdout.write(require("/opt/bounceman/lib/ok-tax-data").RATE_CHART.label)' 2>/dev/null)
CHART_THRU=$(node -e 'process.stdout.write(require("/opt/bounceman/lib/ok-tax-data").RATE_CHART.effectiveThrough)' 2>/dev/null)
if [ -z "$CHART_LABEL" ] || [ -z "$CHART_THRU" ]; then
  bad "lib/ok-tax-data.js exports no usable RATE_CHART -- the footer has nothing to name"
else
  ok "RATE_CHART declared: $CHART_LABEL (through $CHART_THRU)"
  # The label carries an en dash; compare on the years/months either side of it.
  L1=$(printf '%s' "$CHART_LABEL" | sed 's/[^A-Za-z0-9]/ /g' | awk '{print $1}')
  L2=$(printf '%s' "$CHART_LABEL" | sed 's/[^A-Za-z0-9]/ /g' | awk '{print $NF}')
  FOOT=$(get /admin/reports | grep -oE 'COPO chart effective [^<]{0,60}')
  if printf '%s' "$FOOT" | grep -q "$L1" && printf '%s' "$FOOT" | grep -q "$L2"; then
    ok "worksheet footer names the declared chart quarter"
  else
    bad "footer does not name RATE_CHART.label ($CHART_LABEL) -- got: $FOOT"
  fi
fi

# ---- 3. the stale warning, BOTH ways -------------------------------------------
# A month inside the chart window must NOT warn; a month after it MUST.
INSIDE=$(printf '%s' "$CHART_THRU" | cut -c1-7)                      # e.g. 2026-09
AFTER=$(date -d "$CHART_THRU +2 months" +%Y-%m 2>/dev/null)          # e.g. 2026-11
if [ -z "$INSIDE" ] || [ -z "$AFTER" ]; then
  bad "could not derive probe months from RATE_CHART.effectiveThrough"
else
  W_IN=$(get "/admin/reports?month=$INSIDE" | grep -c 'This rate chart ended')
  W_AF=$(get "/admin/reports?month=$AFTER"  | grep -c 'This rate chart ended')
  [ "$W_IN" -eq 0 ] && ok "filing $INSIDE (inside the chart window): no stale warning" \
                    || bad "filing $INSIDE is INSIDE the chart window but the stale warning fired"
  [ "$W_AF" -gt 0 ] && ok "filing $AFTER (after the chart ended): stale warning fires" \
                    || bad "filing $AFTER is AFTER the chart ended and NOTHING warned"
fi

# ---- 4. every booking INSERT path resolves the jurisdiction ---------------------
# routes/api.js is deliberately absent: /api/bookings/quick computes no tax at all and
# takes `total` from its caller, so there is no decision to record there. See R64.
#
# The first version of this check grepped the whole file for `tax_basis` and PASSED when the
# columns were deleted from the INSERT, because the bind values below still said
# `sarahTaxDec.tax_basis`. Caught by probing it. It now reads the COLUMN LIST of each
# `INSERT INTO bookings (...) VALUES`, which is the only place that decides what gets stored.
for f in booking sarah admin; do
  if node -e '
    const fs = require("fs");
    const src = fs.readFileSync("/opt/bounceman/routes/" + process.argv[1] + ".js", "utf8");
    const inserts = [...src.matchAll(/INSERT INTO bookings\s*\(([\s\S]*?)\)\s*VALUES/g)];
    if (!inserts.length) process.exit(2);               // no insert here at all
    const bad = inserts.filter(m => !/\btax_basis\b/.test(m[1]));
    process.exit(bad.length ? 1 : 0);
  ' "$f"; then
    ok "routes/$f.js names tax_basis in every bookings INSERT column list"
  elif [ $? -eq 2 ]; then
    ok "routes/$f.js has no bookings INSERT"
  else
    bad "routes/$f.js writes a booking WITHOUT tax_basis in the column list -- the OkTAP return will guess for it"
  fi
done
# taxDecision must be computed OUTSIDE db.transaction() -- that call is synchronous and
# nothing inside it may await. Getting this wrong throws only at runtime, on a real booking.
if awk '/db\.transaction\(/,/^\s*\}\);/' /opt/bounceman/routes/sarah.js | grep -q 'taxDecision('; then
  bad "sarah.js calls taxDecision() inside db.transaction() -- that transaction is synchronous"
else
  ok "sarah.js resolves the jurisdiction outside any write transaction"
fi

echo "TAXREVIEW_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
