#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# S3 gate: the three clauses of the Booking & conversion rubric, on the three pages that
# carry 85% of the bestbouncebiz score.
#
#   "Can a renter see prices, check a date and book or request a quote without friction?"
#
# THE BEHAVIOUR ASSERTIONS ARE THE POINT, AND THEY EXIST BECAUSE I SHIPPED A BUG.
# The first version of the date check rendered correctly on all three pages and WORKED on
# only two. POST /booking/check-date guards on `!equipment_ids?.length`; the unit pages
# pass a real unit id, the homepage has none, so the homepage got "Date and equipment
# required" while every render-level check passed. A gate that only proves the widget is
# PRESENT would have shipped that again. So this one drives the endpoint the way the page
# does, on both paths.
#
# NO pipefail: see the note in verify-trust.sh -- grep -q plus pipefail turns a successful
# match into a failed pipeline. Pages are fetched to files.
set -u

PORT=3289
NAME=bm-convert-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-convert-work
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

get()  { curl -s --max-time 25 "http://127.0.0.1:$PORT$1" -o "$2"; }
post() { curl -s --max-time 25 -X POST -H 'Content-Type: application/json' -d "$1" \
           "http://127.0.0.1:$PORT/booking/check-date"; }
has()  { grep -qF -- "$2" "$1"; }

HOME_F="$WORK/home.html"; PQ_F="$WORK/pixel.html"; BC_F="$WORK/blue.html"
get /                                 "$HOME_F"
get /equipment/pixel-quest            "$PQ_F"
get /equipment/blue-crush-water-slide "$BC_F"

# A far-future Saturday and the Sunday after it, so the answers do not drift with the date.
SAT=2027-06-12
SUN=2027-06-13

# ---- clause 1: SEE PRICES, in the first quarter of the document --------------
for pair in "/:$HOME_F" "/equipment/pixel-quest:$PQ_F" "/equipment/blue-crush-water-slide:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  if [ ! -s "$f" ]; then bad "$p returned nothing"; continue; fi
  q=$(( $(wc -c < "$f") / 4 ))
  n=$(head -c "$q" "$f" | grep -oE '\$[0-9]{2,4}' | wc -l | tr -d ' ')
  if [ "$n" -ge 1 ]; then ok "$p shows a price in its first quarter ($n figures)"
  else bad "$p shows NO price in its first quarter (rubric: see prices)"; fi
done

# ---- clause 2: CHECK A DATE, present AND wired ------------------------------
# THE HOMEPAGE NO LONGER CARRIES AN INLINE DATE INPUT, by Nehemiah's decision of
# 2026-12-01: it sat directly below a hero that already has Book Now, and step 1 of
# /booking is itself a date picker, so it was a second worse copy of the primary CTA
# competing for the same click. S3 added it reaching for this rubric clause, but that was
# an inference from a published category name -- the 248 questions are private and no gain
# was ever measured. A guess at a rubric does not outrank the owner's read of his funnel.
#
# SAY PLAINLY WHAT THIS MIGHT COST: if the rubric does credit an inline check on a key
# page, the homepage may lose that clause. The two unit pages still carry it, and the
# homepage still routes a renter to a date picker in one click. That is the trade he chose.
for pair in "/equipment/pixel-quest:$PQ_F" "/equipment/blue-crush-water-slide:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  if has "$f" 'id="date-check"' && has "$f" 'type="date"' && has "$f" '/booking/check-date'; then
    ok "$p carries a date input wired to /booking/check-date"
  else
    bad "$p is missing the date check (rubric: check a date)"
  fi
done
# The homepage must still get a renter to a date in one click, or the clause is lost
# outright rather than traded.
if has "$HOME_F" 'href="/booking"'; then
  ok "/ routes to the booking date step in one click (no inline input by design)"
else
  bad "/ has no link to /booking -- the date check was removed AND nothing replaced the path to it"
fi

# ---- clause 2b: IT ACTUALLY ANSWERS. the assertion I did not have. ----------
# the homepage path: no unit, so day_only
R=$(post "{\"date\":\"$SAT\",\"equipment_ids\":[],\"day_only\":true,\"duration\":\"daily\"}")
case "$R" in
  *'"available":true'*) ok "homepage day-level check answers available for $SAT" ;;
  *) bad "homepage day-level check FAILED: $R" ;;
esac

# the unit path: take the real id out of the page the way the widget does
EQ=$(grep -oE 'preselect=[0-9a-f-]{36}' "$PQ_F" | head -1 | sed 's/preselect=//')
if [ -z "$EQ" ]; then
  bad "could not read a unit id out of /equipment/pixel-quest"
else
  R=$(post "{\"date\":\"$SAT\",\"equipment_ids\":[\"$EQ\"],\"duration\":\"daily\"}")
  case "$R" in
    *'"available":true'*) ok "unit-level check answers available for $SAT" ;;
    *) bad "unit-level check FAILED: $R" ;;
  esac
fi

# ---- clause 2c: the policy rules surface HERE, not at step 4 ----------------
for body in "{\"date\":\"$SUN\",\"equipment_ids\":[],\"day_only\":true,\"duration\":\"4hr\"}" \
            "{\"date\":\"$SUN\",\"equipment_ids\":[\"$EQ\"],\"duration\":\"4hr\"}"; do
  R=$(post "$body")
  case "$R" in
    *'"policy"'*'"ok":false'*) ok "a Sunday half-day is refused at the check, not at /review" ;;
    *) bad "Sunday policy did not surface at the check: $R" ;;
  esac
done

# ---- the additive guarantee: the OLD contract must still hold ---------------
R=$(post "{\"date\":\"$SAT\",\"equipment_ids\":[]}")
case "$R" in
  *'Date and equipment required'*) ok "empty ids without day_only still errors (step 1 untouched)" ;;
  *) bad "the pre-existing contract changed: $R" ;;
esac

# ---- clause 3: BOOK WITHOUT FRICTION ---------------------------------------
for pair in "/:$HOME_F" "/equipment/pixel-quest:$PQ_F" "/equipment/blue-crush-water-slide:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  has "$f" 'href="tel:' && ok "$p offers click-to-call" || bad "$p has no tel: link"
  if grep -qiE '\$50 deposit|deposit of \$50|flat \$50' "$f"; then ok "$p states the \$50 deposit"
  else bad "$p does not state the deposit at the point of decision"; fi
  if grep -qi 'at delivery' "$f"; then ok "$p states the balance is collected at delivery"
  else bad "$p does not state balance-at-delivery"; fi
done

# The carried date is what removes step 1. NOTE WHAT THIS CAN AND CANNOT PROVE: step 2
# reads the date CLIENT-SIDE, with `params.get("event_date")` out of location.search, so
# the literal value never appears in the server-rendered HTML. My first version of this
# assertion grepped for the date string and failed -- the assertion was wrong, not the
# feature. What is checkable here is that the route accepts the param without erroring and
# that the client-side reader is present. Proving the value lands in the field needs a real
# browser, which is logged as S6 for the e2e suite rather than pretended to here.
get "/booking/select?event_date=$SAT&rental_duration=daily" "$WORK/sel.html"
SEL_CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 \
  "http://127.0.0.1:$PORT/booking/select?event_date=$SAT&rental_duration=daily")
if [ "$SEL_CODE" = "200" ]; then ok "/booking/select?event_date= returns 200"
else bad "/booking/select?event_date= returned $SEL_CODE"; fi
if has "$WORK/sel.html" "params.get('event_date')" || has "$WORK/sel.html" 'params.get("event_date")'; then
  ok "step 2 reads the carried event_date from the query string"
else
  bad "step 2 no longer reads event_date -- the carried date is dropped and step 1 is not skipped"
fi

# Nehemiah's standing rule: availability is never "wide open"
for pair in "/:$HOME_F" "/equipment/pixel-quest:$PQ_F" "/equipment/blue-crush-water-slide:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  if grep -qi 'wide open' "$f"; then bad "$p says 'wide open' -- availability is phrased 'still some availability'"
  else ok "$p does not say 'wide open'"; fi
done

echo "CONVERT_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
