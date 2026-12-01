#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# R28 gate: the two walk-up kiosk pages.
#
# WHY THESE NEED THEIR OWN GATE. views/public/event/walkin.ejs and success.ejs are NOT
# wrapped in layouts/public.ejs -- each declares its own :root -- so every token fix made
# site-wide in R23 and R27 skipped them entirely, and the contrast audit had never looked at
# either. Three surfaces carrying white text were failing unseen. Measured with #ffffff:
#     #FF6B35  gradient start   2.84:1  FAIL -- fails even the 3:1 large-text threshold
#     #FF8F65  gradient end     2.24:1  FAIL
#     #2ECC71  --bm-green       2.10:1  FAIL -- the success check icon
#     #27AE60  pay gradient end 2.87:1  FAIL -- the PAY button, on a kiosk at a venue
#     #004E89  --bm-blue        8.57:1  PASS -- deliberately untouched
#
# R28 put /event into the browser audit, which covers every colour the two templates share.
# /event/success CANNOT go in: it 302s to /event unless a real walk_up_registrations row is
# supplied as reg_id, and hardcoding a seeded row id would break the day the seed changes.
# So success.ejs is covered here instead, source-side and deterministically.
#
# This asserts the FILLS rather than recomputing contrast, because the ratios were computed
# once (above) and what can regress is a colour creeping back, not the arithmetic.
#
# NO pipefail: grep -q plus pipefail turns a successful match into a failed pipeline.
set -u

PORT=3295
NAME=bm-kiosk-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-kiosk-work
V=/opt/bounceman/views/public/event
FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
cleanup
mkdir -p "$WORK/data" "$WORK/uploads"
bash /opt/bounceman/ci/snapshot-db.sh "$WORK/data/bounceman.db" || {
  echo "BROKEN GATE: could not snapshot the production database"; exit 1; }

# ---- 1. SOURCE: no bright fill may come back, in EITHER template -------------
for f in walkin.ejs success.ejs; do
  [ -f "$V/$f" ] || { bad "$f is missing"; continue; }
  miss=''
  for hex in FF6B35 FF8F65 2ECC71 27AE60; do
    if grep -qiF "$hex" "$V/$f"; then miss="$miss $hex"; fi
  done
  if [ -z "$miss" ]; then ok "$f carries none of the four failing fills"
  else bad "$f has reintroduced:$miss -- white text on these is 2.10-2.87:1"; fi
done

# ---- 2. SOURCE: the deepened tokens are the ones actually declared -----------
for f in walkin.ejs success.ejs; do
  [ -f "$V/$f" ] || continue
  if grep -qF -- '--bm-orange: #b84a12' "$V/$f"; then ok "$f declares the deepened orange token"
  else bad "$f does not declare --bm-orange: #b84a12"; fi
  if grep -qF -- '--bm-green: #047857' "$V/$f"; then ok "$f declares the deepened green token"
  else bad "$f does not declare --bm-green: #047857"; fi
  # the blue passed at 8.57:1 and must NOT have been swept up in the change
  if grep -qF -- '--bm-blue: #004E89' "$V/$f"; then ok "$f left --bm-blue alone (it passes at 8.57:1)"
  else bad "$f changed --bm-blue, which was already passing -- an unnecessary visual change"; fi
done

# ---- 3. RENDERED: /event must still serve, and serve the deeper colours ------
docker run -d --name "$NAME" -p 127.0.0.1:$PORT:3200 \
  -v "$WORK/data":/app/data -v "$WORK/uploads":/app/uploads \
  -e NODE_ENV=production -e TZ=America/Chicago -e DB_PATH=/app/data/bounceman.db \
  -e JWT_SECRET="throwaway-$(date +%s)" \
  -e SARAH_API_KEY=gate-not-a-real-key -e BANK_SYNC_API_KEY=gate-not-a-real-key \
  "$IMG" >/dev/null || { echo "BROKEN GATE: container would not start"; exit 1; }
for _ in $(seq 1 40); do curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/" && break; sleep 1; done
if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
  echo "BROKEN GATE: container not running"; docker logs "$NAME" 2>&1 | tail -10; exit 1
fi

F="$WORK/event.html"
CODE=$(curl -s -o "$F" -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT/event")
[ "$CODE" = "200" ] && ok "/event -> 200" || bad "/event -> $CODE"
if grep -qiE '<title>[^<]*error|Internal Server Error|while compiling' "$F"; then
  bad "/event rendered an error page"
else
  ok "/event rendered without an error"
fi
if grep -qF '#b84a12' "$F"; then ok "/event serves the deepened orange"
else bad "/event does not serve #b84a12 -- the kiosk is back on the failing gradient"; fi
n=$(grep -ciE 'FF6B35|FF8F65|2ECC71|27AE60' "$F")
[ "$n" = "0" ] && ok "/event serves none of the four failing fills" \
  || bad "/event still serves $n failing fill reference(s)"

echo "KIOSK_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
