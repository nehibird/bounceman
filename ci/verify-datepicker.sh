#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# S8 gate: flatpickr must load on exactly the pages that use it, and stay pinned.
#
# WHY THIS EXISTS. S8 made flatpickr conditional -- it used to load on all 36 public
# templates while three call it. That is a win on the three pages carrying 85% of the
# bestbouncebiz score, and it introduces a NEW failure mode on the revenue path: if the
# condition is edited, /booking or /contact silently lose their date picker. Nothing would
# catch that. The main browser suite certainly would not -- booking-flow.test.js jumps
# straight to /booking/select?event_date=... and never touches step 1's calendar, so its 14
# passes say nothing whatever about the picker. I nearly reported them as if they did.
#
# WHY SERVER-SIDE AND NOT A BROWSER. The browser proof was done once, when the change
# landed: on /booking `window.flatpickr` is a function, `.flatpickr-calendar` renders and
# more than five selectable days exist; on /contact the library loads and #eventDatePicker
# is present; on / the library is absent while S3's native <input type="date"> still works.
# That established that TAG PRESENT => PICKER WORKS. Given that, asserting the tags is a
# sound and far cheaper proxy for the regression actually worth catching, which is the
# CONDITION breaking rather than the library breaking.
#
# NO pipefail: grep -q plus pipefail turns a successful match into a failed pipeline.
set -u

PORT=3294
NAME=bm-datepicker-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-datepicker-work
FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
cleanup
mkdir -p "$WORK/data" "$WORK/uploads"
bash /opt/bounceman/ci/snapshot-db.sh "$WORK/data/bounceman.db" || {
  echo "BROKEN GATE: could not snapshot the production database"; exit 1; }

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

get() { curl -s --max-time 25 "http://127.0.0.1:$PORT$1" -o "$2"; }

PIN='flatpickr@4.6.13'

# ---- the pages that USE it must have both the stylesheet and the script ------
for p in /booking /contact; do
  f="$WORK/need$(echo "$p" | tr / _).html"
  get "$p" "$f"
  if [ ! -s "$f" ]; then bad "$p returned nothing"; continue; fi
  if grep -qF "$PIN/dist/flatpickr.min.css" "$f"; then ok "$p loads the pinned flatpickr stylesheet"
  else bad "$p has NO flatpickr stylesheet -- its date picker is broken"; fi
  if grep -qE "<script src=\"https://cdn\.jsdelivr\.net/npm/$PIN\"" "$f"; then ok "$p loads the pinned flatpickr script"
  else bad "$p has NO flatpickr script -- its date picker is broken"; fi
done

# ---- the scored pages, and the site-wide ones, must NOT pay for it ----------
# These are the three key pages from the nginx log plus the non-key pages the rubric reads.
for p in / /equipment/pixel-quest /equipment/blue-crush-water-slide /about /faq /reviews /delivery /packages /privacy; do
  f="$WORK/no$(echo "$p" | tr / _).html"
  get "$p" "$f"
  if [ ! -s "$f" ]; then bad "$p returned nothing"; continue; fi
  n=$(grep -cE 'cdn\.jsdelivr\.net/npm/flatpickr' "$f")
  if [ "$n" = "0" ]; then ok "$p does not request flatpickr"
  else bad "$p makes $n flatpickr request(s) it does not use -- render-blocking for nothing"; fi
done

# ---- it must stay PINNED. an unversioned CDN url on the booking funnel means the
# ---- library can change under a page that takes card details, with no deploy.
if grep -qE 'cdn\.jsdelivr\.net/npm/flatpickr(/|")' /opt/bounceman/views/layouts/public.ejs; then
  bad "the layout has an UNVERSIONED flatpickr url -- pin it; WCAG fixes in step1-date.ejs depend on its class names"
else
  ok "every flatpickr url in the layout carries an explicit version"
fi

# ---- and the homepage's own date check must still be the native input S3 shipped,
# ---- not something that quietly started depending on flatpickr again.
# The homepage deliberately has NO date input since 2026-12-01 (Nehemiah's call -- it
# competed with the hero's Book Now, and /booking step 1 is a date picker). What still
# matters here is the original point of this gate: the homepage must not pull flatpickr
# for a widget it no longer has. That is asserted in the loop above.
if grep -qF 'type="date"' "$WORK/no_.html"; then
  bad "the homepage has a native date input again -- it was removed by decision; if that is intended, update this gate and verify-convert.sh together"
else
  ok "the homepage carries no date input (removed by decision 2026-12-01)"
fi

echo "DATEPICKER_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
