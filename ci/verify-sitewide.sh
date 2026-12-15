#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# S5 gate: the 15% site-wide bucket.
#
# This is the one scored area with NO guesswork about scope. The methodology names what it
# reads -- "about, FAQ, pricing, booking and policy pages, contact details, reviews,
# service area and machine-readable files such as robots.txt and the sitemap" -- and that
# maps exactly onto the ten non-key URLs BestBounceBizBot/2.2 actually requested, which are
# in /var/log/nginx/access.log for 30/Nov/2026:08:56.
#
# The NAP assertions matter because S1 made BM_NAP the single source of truth for name,
# address and phone, and these ten pages had never been checked against it. llms.txt was
# the gap: it carried the phone but no business name and no street address, and its Website
# line lacked the trailing slash the canonical has -- the same inconsistency S4 fixed in
# the LocalBusiness schema.
#
# NO pipefail: grep -q plus pipefail turns a match into a failed pipeline (verify-trust).
set -u

PORT=3283
NAME=bm-sitewide-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-sitewide-work
BASE=https://bouncemanrentals.com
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
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT$1"; }
has() { grep -qF -- "$2" "$1"; }

# The single source of truth, as BM_NAP spells it.
PHONE='(580) 308-9288'
STREET='113 North Barrick Way'
CITYZIP='Tonkawa, OK 74653'
BNAME='Bounce Man Rentals'

. "$(dirname "$0")/key-pages.sh" || { echo "BROKEN GATE: ci/key-pages.sh is missing"; exit 1; }
PAGES="/about /faq /packages /privacy /contact /reviews /delivery /booking $BM_FORMER_KEY"

# ---- the eight HTML pages the rubric names -----------------------------------
for p in $PAGES; do
  f="$WORK/$(echo "$p" | tr / _).html"
  c=$(code "$p"); get "$p" "$f"
  [ "$c" = "200" ] && ok "$p -> 200" || { bad "$p -> $c"; continue; }
  if grep -qiE '<title>[^<]*error|Internal Server Error|while compiling' "$f"; then
    bad "$p rendered an error page"; continue
  fi
  n=$(grep -c 'rel="canonical"' "$f")
  [ "$n" = "1" ] && ok "$p has exactly one canonical" || bad "$p has $n canonical tags"
  miss=''
  has "$f" "$PHONE"   || miss="$miss phone"
  has "$f" "$STREET"  || miss="$miss street"
  has "$f" "$CITYZIP" || miss="$miss city/zip"
  has "$f" "$BNAME"   || miss="$miss name"
  if [ -z "$miss" ]; then ok "$p carries the full NAP as BM_NAP spells it"
  else bad "$p is missing from its NAP:$miss"; fi
done

# ---- service area, on the pages that should carry it -------------------------
for p in /delivery /about /contact; do
  f="$WORK/$(echo "$p" | tr / _).html"
  if grep -qi 'kay county' "$f"; then ok "$p states the service area"
  else bad "$p does not state the service area"; fi
done

# ---- robots.txt --------------------------------------------------------------
get /robots.txt "$WORK/robots.txt"
[ "$(code /robots.txt)" = "200" ] && ok "/robots.txt -> 200" || bad "/robots.txt is not 200"
grep -qE '^Sitemap: ' "$WORK/robots.txt" && ok "robots.txt points at the sitemap" \
  || bad "robots.txt has no Sitemap line"
grep -qE '^Allow: /' "$WORK/robots.txt" && ok "robots.txt allows crawling" \
  || bad "robots.txt has no Allow: /"

# ---- sitemap.xml -------------------------------------------------------------
get /sitemap.xml "$WORK/sitemap.xml"
LOCS=$(grep -c '<loc>' "$WORK/sitemap.xml")
MODS=$(grep -c '<lastmod>' "$WORK/sitemap.xml")
[ "$LOCS" -gt 0 ] && ok "sitemap lists $LOCS urls" || bad "sitemap lists nothing"
[ "$LOCS" = "$MODS" ] && ok "every sitemap url carries a lastmod ($MODS/$LOCS)" \
  || bad "only $MODS of $LOCS sitemap urls carry a lastmod"
has "$WORK/sitemap.xml" "<loc>$BASE/</loc>" \
  && ok "sitemap lists the canonical homepage form" \
  || bad "sitemap does not list $BASE/ -- it disagrees with the canonical"
# a redirecting url has no business in a sitemap (the /service-areas -> /delivery 301)
if has "$WORK/sitemap.xml" "<loc>$BASE/service-areas</loc>"; then
  bad "sitemap lists /service-areas, which 301s to /delivery"
else ok "sitemap lists no redirecting url"; fi

# ---- llms.txt: the file that was missing the NAP ----------------------------
get /llms.txt "$WORK/llms.txt"
[ "$(code /llms.txt)" = "200" ] && ok "/llms.txt -> 200" || bad "/llms.txt is not 200"
for pair in "$PHONE:phone" "$STREET:street" "$CITYZIP:city/zip" "$BNAME:business name"; do
  v="${pair%:*}"; lbl="${pair##*:}"
  has "$WORK/llms.txt" "$v" && ok "llms.txt carries the $lbl" \
    || bad "llms.txt is missing the $lbl -- an answer engine reads this file"
done
has "$WORK/llms.txt" "Website: $BASE/" \
  && ok "llms.txt Website line matches the canonical (trailing slash)" \
  || bad "llms.txt Website line does not match the canonical form"
has "$WORK/llms.txt" "Oklahoma Department of Labor" \
  && ok "llms.txt carries the ODOL registration" \
  || bad "llms.txt does not mention the ODOL registration"

echo "SITEWIDE_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
