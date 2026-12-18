#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# R73: content-depth floors on the three pages that carry 85% of the bestbouncebiz score.
#
# WHY IT EXISTS. Sixty-six gates reported green while those three pages sat at 731, 733 and
# 1,279 visible words against a field running 1,834-2,550. Nothing here asserted that a key page
# had any content at all: every gate checked a 200, a canonical, a colour, a heading order or a
# price -- never whether there was anything to read. R66-R72 took them to 2,070 / 2,046 / 2,066,
# and this is what stops them sliding back.
#
# WHAT IT MEASURES, AND WHY THE STRIPPING MATTERS. Visible text only, counted by
# ci/depth-count.py: HTML comments removed FIRST, then script/style/noscript. Both exclusions are
# load-bearing, not convenience:
#   - The homepage ships ~101 words of developer notes in <!-- -->. Counting them inflated every
#     homepage figure during R66 and R67, so the floor would have been measuring our own
#     comments. (Publishing those notes at all is R76.)
#   - The JSON-LD on these pages runs to hundreds of words and would swamp the count, and the
#     LocalBusiness block legitimately carries ISO-8601 24-hour opening times that a naive scan
#     reports as a violation of the am/pm rule.
#
# THE SLUGS COME FROM ci/key-pages.sh AND ARE NEVER WRITTEN HERE. Which equipment pages are
# scored is not fixed -- the scorer reads whichever bounce house and water slide the HOMEPAGE
# LINKS FIRST. Five gates once hardcoded pixel-quest and spent two weeks auditing a page that
# had dropped into the site-wide bucket, all reporting green.
#
# FLOORS ARE SET FROM MEASUREMENT MINUS A MARGIN, never from the aspiration. A floor above the
# live value blocks every future tick for work nobody has done yet. Measured 2026-12-18 on
# 3e2565d: words 2070/2046/2066, h1 1 each, h2 11 each, h3 34/35/33.
#
# NO pipefail: grep -q plus pipefail turns a match into a failed pipeline (verify-trust).
set -u

. "$(dirname "$0")/key-pages.sh" || { echo "BROKEN GATE: ci/key-pages.sh is missing"; exit 1; }

PORT=${DEPTH_PORT:-3288}
NAME=bm-depth-gate
IMG=${DEPTH_IMG:-bounceman-web:candidate}
WORK=/tmp/bm-depth-work
COUNT="$(dirname "$0")/depth-count.py"

MIN_WORDS=${DEPTH_MIN_WORDS:-1950}
MIN_H2=${DEPTH_MIN_H2:-10}
MIN_H3=${DEPTH_MIN_H3:-30}

FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
cleanup

[ -f "$COUNT" ] || { echo "BROKEN GATE: $COUNT is missing"; exit 1; }
command -v python3 >/dev/null || { echo "BROKEN GATE: python3 is required"; exit 1; }

# An orphaned container on a gate port serves a DIFFERENT build and every number read from it is
# a lie. bm-r61 sat on 127.0.0.1:3308 for 47 hours and did exactly that to an R72 probe, and
# verify-edge-selftest.sh records the same class of incident. Refuse rather than measure.
if ss -lnt 2>/dev/null | grep -q "127.0.0.1:$PORT "; then
  echo "BROKEN GATE: port $PORT is already in use -- refusing to measure someone else's build"
  echo "DEPTH_FAILED=1"; exit 1
fi

mkdir -p "$WORK/data" "$WORK/uploads"
bash "$(dirname "$0")/snapshot-db.sh" "$WORK/data/bounceman.db" >/dev/null || {
  echo "BROKEN GATE: could not snapshot the production database"; exit 1; }

docker run -d --name "$NAME" -p 127.0.0.1:$PORT:3200 \
  -v "$WORK/data":/app/data -v "$WORK/uploads":/app/uploads \
  -e NODE_ENV=production -e TZ=America/Chicago -e DB_PATH=/app/data/bounceman.db \
  -e JWT_SECRET="throwaway-$(date +%s)" \
  -e SARAH_API_KEY=gate-not-a-real-key -e BANK_SYNC_API_KEY=gate-not-a-real-key \
  "$IMG" >/dev/null || { echo "BROKEN GATE: container would not start from $IMG"; exit 1; }
for _ in $(seq 1 45); do curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/" && break; sleep 1; done
if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
  echo "BROKEN GATE: container not running"; docker logs "$NAME" 2>&1 | tail -10; exit 1
fi

echo "measuring $IMG on 127.0.0.1:$PORT  (floors: ${MIN_WORDS}w / ${MIN_H2} h2 / ${MIN_H3} h3)"

i=0
for p in $BM_KEY_PAGES; do
  i=$((i+1))
  f="$WORK/page$i.html"
  c=$(curl -s -o "$f" -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT$p")
  if [ "$c" != "200" ]; then bad "$p -> $c (cannot measure a page that will not load)"; continue; fi

  read -r W H1 H2 H3 SKIPS <<EOF
$(python3 "$COUNT" "$f")
EOF
  if [ -z "${W:-}" ]; then bad "$p -- the counter returned nothing"; continue; fi

  [ "$W" -ge "$MIN_WORDS" ] && ok "$p has $W visible words" \
    || bad "$p has only $W visible words, floor $MIN_WORDS -- short by $((MIN_WORDS - W))"
  [ "$H1" = "1" ] && ok "$p has exactly one h1" || bad "$p has $H1 h1 tags"
  [ "$H2" -ge "$MIN_H2" ] && ok "$p has $H2 h2 headings" \
    || bad "$p has only $H2 h2 headings, floor $MIN_H2"
  [ "$H3" -ge "$MIN_H3" ] && ok "$p has $H3 h3 headings" \
    || bad "$p has only $H3 h3 headings, floor $MIN_H3"
  [ "$SKIPS" = "0" ] && ok "$p skips no heading level" \
    || bad "$p skips a heading level $SKIPS time(s) -- R52 and R57 were both this regression"

  # Facts the score is built on, each one a thing an earlier item put there on purpose and that
  # a careless edit would silently drop. Not keyword checks: every one of these is a claim.
  #
  # CHECKED AGAINST VISIBLE TEXT, via ci/depth-phrases.py. The first version of this block
  # grepped RAW HTML and an adversarial audit proved FOUR OF THE FIVE COULD NOT FAIL: "5.0"
  # matched `"price":"125.00"` in the JSON-LD and a CSS comment, and "insured", "From $" and
  # "collected at delivery" were satisfied by the <title> and FAQPage schema alone. Deleting the
  # visible "5.0 average" left the old grep passing with zero occurrences in visible text. A
  # gate that passes when the thing it checks has been removed is exactly what this gate exists
  # to prevent.
  if python3 "$(dirname "$0")/depth-phrases.py" "$f" \
      'started in 2026' 'insured' '5.0' 'From $' 'collected at delivery'; then
    ok "$p states all 5 required claims in visible text"
  else
    bad "$p is missing a required claim from its VISIBLE text (named above)"
  fi
done

[ "$i" -eq 3 ] && ok "all 3 key pages measured" || bad "measured $i key pages, expected 3"

echo "DEPTH_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
