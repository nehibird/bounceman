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

# --- R75: ONE outlet distance, site-wide ---------------------------------------
# The site published 50 feet on /faq and every unit page while /delivery, /terms and the
# AI answer said 100 -- same outlet, two numbers. The rubric scores consistency, and a
# customer reading both pages just sees the business contradict itself. Decided
# 2026-12-30: standardise on 50, because of the two published figures only the shorter
# cannot strand a crew on a driveway. Source of truth is OUTLET_FEET in lib/helpers.js.
# The WATER hookup is a DIFFERENT requirement and legitimately stays at 100 feet, so it
# is excluded by name rather than by hoping no line mentions both.
OUTLET_SRC=$(cd /opt/bounceman && node -e 'process.stdout.write(String(require("./lib/helpers").OUTLET_FEET))' 2>/dev/null)
if [ "$OUTLET_SRC" = "50" ]; then
  ok "lib/helpers.js OUTLET_FEET is the decided 50"
else
  bad "OUTLET_FEET is '$OUTLET_SRC', not the decided 50 -- the single source moved"
fi
OUTLET_ODD=$(cd /opt/bounceman && python3 -c '
import re, sys
pat = re.compile(r"within (?:about )?([0-9]+) ?(?:feet|ft)", re.I)
files = ["views/public/faq.ejs","views/public/equipment-detail.ejs","views/public/delivery.ejs",
         "views/public/terms.ejs","lib/helpers.js","routes/public.js"]
bad = []
for f in files:
    try: txt = open(f, encoding="utf-8").read()
    except OSError: continue
    for n, line in enumerate(txt.split("\n"), 1):
        if "water" in line.lower():
            continue
        for m in pat.finditer(line):
            if m.group(1) != "50":
                bad.append("%s:%d says %s feet" % (f, n, m.group(1)))
print("; ".join(bad))
' 2>/dev/null)
if [ -z "$OUTLET_ODD" ]; then
  ok "every power-outlet distance in views/lib/routes states 50 feet"
else
  bad "conflicting outlet distance -- $OUTLET_ODD"
fi
# the water requirement must NOT have been swept up by the standardisation
if grep -qF 'water hookup within 100 feet' /opt/bounceman/views/public/booking/step3-details.ejs; then
  ok "the water-hookup distance is untouched at 100 feet"
else
  bad "the water-hookup distance changed -- it is a different requirement from the outlet"
fi

# --- R86: the trust strip and breadcrumb on EVERY public page --------------------
# Site-wide scored 78.01 against #3 Sunshine's 91.29, and every item from R55 on had aimed
# at the 85% key pages. Measured 2026-12-30: NOT ONE of the eight non-key public pages
# carried the trust strip or a BreadcrumbList, while the key-shaped page carried both.
#
# EXACTLY ONE is the assertion, not "at least one", and that is the whole point. The layout
# emits both unless the page sets trustStripInBody / breadcrumbInBody, and a flag is
# something a future page can forget. Asserting exactly one catches a forgotten flag (zero)
# and a stale flag or a second emitter (two) with the same check. Counted with grep -o, not
# grep -c: grep -c counts LINES, and two strips on one line would read as one.
for p in /about /contact /faq /packages /booking /delivery /privacy /reviews / "$BM_KEY_BOUNCE" "$BM_KEY_SLIDE"; do
  SWF="$WORK/sw$(printf '%s' "$p" | tr -c 'a-zA-Z0-9' '_').html"
  code=$(curl -s -o "$SWF" -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT$p")
  if [ "$code" != "200" ]; then bad "$p returned $code -- cannot audit a page that does not serve"; continue; fi
  nt=$(grep -o 'id="trust"' "$SWF" | wc -l)
  [ "$nt" -eq 1 ] && ok "$p carries exactly one trust strip" \
    || bad "$p has $nt trust strips -- want exactly 1 (0 = a page the layout missed, 2 = a stale trustStripInBody)"
  # The homepage is the breadcrumb root, so it correctly has none: a crumb of Home > Home
  # would be noise. Every other page must carry exactly one.
  nb=$(grep -o 'BreadcrumbList' "$SWF" | wc -l)
  if [ "$p" = "/" ]; then
    [ "$nb" -eq 0 ] && ok "/ has no breadcrumb, which is right for the root" \
      || bad "/ emits $nb BreadcrumbList -- the root is its own crumb"
  else
    [ "$nb" -eq 1 ] && ok "$p carries exactly one BreadcrumbList" \
      || bad "$p has $nb BreadcrumbList -- want exactly 1"
  fi
done

# The breadcrumb leaf is taken from the page's own <title>, so it can never drift from what
# the page calls itself. Assert that linkage directly rather than trusting the helper.
for p in /about /privacy /reviews; do
  SWF="$WORK/sw$(printf '%s' "$p" | tr -c 'a-zA-Z0-9' '_').html"
  [ -s "$SWF" ] || continue
  LEAF=$(python3 - "$SWF" <<'R86_LEAF_PY'
import sys, re, json, html
h = open(sys.argv[1], encoding="utf-8", errors="replace").read()
leaf = ""
for m in re.finditer(r'<script[^>]*application/ld\+json[^>]*>(.*?)</script>', h, re.S | re.I):
    try:
        b = json.loads(m.group(1))
    except Exception:
        continue
    if isinstance(b, dict) and b.get("@type") == "BreadcrumbList":
        els = b.get("itemListElement") or []
        if len(els) == 2:
            leaf = els[1].get("name", "")
ti = re.search(r"<title>(.*?)</title>", h, re.S | re.I)
title = html.unescape(ti.group(1)).strip() if ti else ""
head = re.split(r"\s+[|\u2013\u2014-]\s+", title)[0].strip()
print("1" if leaf and leaf == head else "0", leaf.replace(" ", "_") or "NONE")
R86_LEAF_PY
)
  set -- $LEAF
  if [ "${1:-0}" = "1" ]; then ok "$p breadcrumb leaf matches its own title: ${2:-}"
  else bad "$p breadcrumb leaf ${2:-NONE} does not match the start of its <title>"; fi
done

echo "SITEWIDE_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
