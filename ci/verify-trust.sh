#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# S1 gate.
#
# The trust block has to be on the three pages that actually carry 85% of the
# bestbouncebiz.com website score -- the homepage plus the two unit pages their crawler
# reads (confirmed from BestBounceBizBot/2.2 in /var/log/nginx/access.log on 2026-11-30:
# /, /equipment/pixel-quest, /equipment/blue-crush-water-slide). Putting the same words
# on /about or /faq instead lands them in the 15% bucket, which is how this content came
# to be scattered across five low-weight pages in the first place.
#
# The assertions that matter most are the NEGATIVE ones. "$1M liability" reads as per
# occurrence, and policy SC26042694 is $1,000,000 AGGREGATE -- the Archdiocese of
# Oklahoma City required $1M per occurrence for the St. Joseph booking in October and
# that gap cost the job. If anyone ever rounds those limits up in copy, this fails.
# Likewise no tenure claim: the LLC is from March 2026 with one season behind it, and
# the published rubric says years in business is never an input anyway.
# NO pipefail here, deliberately. The first version of this gate had it, and with
# `printf '%s' "$BODY" | grep -q` every successful match closed the pipe early, the
# upstream printf took EPIPE, and pipefail turned the match into a failed pipeline --
# racy above the 64KB pipe buffer, so the same code reported 9 failures in the sweep
# and 11 standalone. Pages are fetched to files and grepped as files; no pipes to race.
set -u

PORT=3287
NAME=bm-trust-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-trust-work
FAILED=0

ok()   { printf 'ok    %s\n' "$1"; }
bad()  { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
cleanup
mkdir -p "$WORK/data" "$WORK/uploads"
bash /opt/bounceman/ci/snapshot-db.sh "$WORK/data/bounceman.db" || {
  echo "BROKEN GATE: could not snapshot the production database"; exit 1; }

docker run -d --name "$NAME" -p 127.0.0.1:$PORT:3200 \
  -v "$WORK/data":/app/data -v "$WORK/uploads":/app/uploads \
  -e NODE_ENV=production -e TZ=America/Chicago -e DB_PATH=/app/data/bounceman.db -e JWT_SECRET="throwaway-$(date +%s)" \
  -e SARAH_API_KEY=gate-not-a-real-key -e BANK_SYNC_API_KEY=gate-not-a-real-key \
  "$IMG" >/dev/null || { echo "BROKEN GATE: container would not start"; exit 1; }
for _ in $(seq 1 40); do curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/" && break; sleep 1; done
if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
  echo "BROKEN GATE: container not running"; docker logs "$NAME" 2>&1 | tail -10; exit 1
fi

# fetch once per page, to a file
fetch() { curl -s --max-time 25 "http://127.0.0.1:$PORT$1" -o "$2"; }
. "$(dirname "$0")/key-pages.sh" || { echo "BROKEN GATE: ci/key-pages.sh is missing"; exit 1; }
HOME_F="$WORK/home.html"
BH_F="$WORK/pixel.html"
BC_F="$WORK/blue.html"
fetch /                                  "$HOME_F"
fetch "$BM_KEY_BOUNCE"                   "$BH_F"
fetch "$BM_KEY_SLIDE"                    "$BC_F"
has()  { grep -qF -- "$2" "$1"; }

KEY_PAGES="$BM_KEY_PAGES"

# --- the block reaches all three scored pages ---------------------------------
for pair in "/:$HOME_F" "$BM_KEY_BOUNCE:$BH_F" "$BM_KEY_SLIDE:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  if [ ! -s "$f" ]; then bad "$p returned nothing"; continue; fi
  if has "$f" 'id="trust"'; then ok "trust block renders on $p"
  else bad "trust block MISSING on $p (a scored key page)"; fi
done

# --- R84: the terms must be STATED on the page, not merely named and linked ---
# Trust signals is our weakest category (12.8 against a field of 14.8-15.6). A
# 2026-12-30 sweep found the content already written and published on /faq but not
# stated on the scored pages. Measured that day across all three key pages:
# "non-refundable" appeared 0 times, while the COI line, the weather policy and
# "balance collected at delivery" were already present -- so the deposit clause was
# the one real gap. Every sentence asserted here is VERBATIM from /faq; this gate
# exists to stop them being quietly reduced back to a link.
for pair in "/:$HOME_F" "$BM_KEY_BOUNCE:$BH_F" "$BM_KEY_SLIDE:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  [ -s "$f" ] || continue
  if has "$f" 'Your deposit is non-refundable, but can be applied to a future date'; then
    ok "cancellation terms stated on $p"
  else
    bad "$p only NAMES the cancellation policy -- the deposit clause is not stated"
  fi
  if has "$f" 'A Certificate of Insurance (COI) is available upon request.'; then
    ok "COI availability stated on $p"
  else
    bad "$p does not state that a COI is available on request"
  fi
done

# --- density: the two leaders say each of these 4-5x on their homepage --------
ins=$(grep -oi 'insur' "$HOME_F" | wc -l | tr -d ' ')
isp=$(grep -oi 'inspect' "$HOME_F" | wc -l | tr -d ' ')
[ "$ins" -ge 4 ] && ok "homepage says insur* ${ins}x (>=4)" || bad "homepage says insur* only ${ins}x, want >=4"
[ "$isp" -ge 4 ] && ok "homepage says inspect* ${isp}x (>=4)" || bad "homepage says inspect* only ${isp}x, want >=4"

# --- NAP, character for character as the State publishes it ------------------
for s in '113 North Barrick Way' 'Tonkawa, OK 74653' '(580) 308-9288' 'Bounce Man Rentals'; do
  if has "$HOME_F" "$s"; then ok "homepage carries NAP string: $s"
  else bad "homepage missing NAP string: $s"; fi
done

# --- the verified claims ------------------------------------------------------
if has "$HOME_F" 'Amusement%20Show%20Directory'; then ok "ODOL directory link present"; else bad "ODOL directory link missing"; fi
if has "$HOME_F" 'Oklahoma Department of Labor'; then ok "Department of Labor named"; else bad "Department of Labor not named"; fi
if has "$HOME_F" 'SC26042694'; then ok "insurance policy number present"; else bad "insurance policy number missing"; fi
if has "$HOME_F" '#3513925869'; then ok "LLC filing number present"; else bad "LLC filing number missing"; fi
if has "$HOME_F" 'Nehemiah Reese'; then ok "owner named"; else bad "owner not named (rubric: who runs the business)"; fi
for s in '$100,000 per person' '$250,000 per accident' '$1,000,000 aggregate'; do
  if has "$HOME_F" "$s"; then ok "limit stated exactly: $s"
  else bad "limit missing or reworded: $s"; fi
done

# --- policies and visible reviews (rubric items 3 and 4) ---------------------
for s in 'href="/terms"' 'href="/faq"' 'href="/reviews"'; do
  if has "$HOME_F" "$s"; then ok "policy/review link present: $s"
  else bad "link missing: $s"; fi
done

# --- the negative assertions, the ones that protect someone ------------------
for pair in "/:$HOME_F" "$BM_KEY_BOUNCE:$BH_F" "$BM_KEY_SLIDE:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  if grep -qi 'per occurrence' "$f"; then
    bad "$p says 'per occurrence' -- policy SC26042694 is \$1,000,000 AGGREGATE, not per occurrence"
  else
    ok "$p makes no per-occurrence claim"
  fi
done
if grep -qiE 'years (in business|of experience)|serving [A-Za-z ]+ since (19|20)[0-9]{2}' "$HOME_F"; then
  bad "homepage makes a tenure claim -- LLC is from March 2026, one season on the books"
else
  ok "homepage makes no tenure claim"
fi

# --- the pages still render -----------------------------------------------
for pair in "/:$HOME_F" "$BM_KEY_BOUNCE:$BH_F" "$BM_KEY_SLIDE:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT$p")
  if [ "$code" = "200" ]; then ok "$p -> 200"; else bad "$p -> $code"; fi
  if grep -qiE '<title>[^<]*error|Internal Server Error' "$f"; then
    bad "$p rendered an error page"
  else ok "$p rendered without an error page"; fi
done

echo "TRUST_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
