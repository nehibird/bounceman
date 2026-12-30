#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# S4 gate: Technical health, on the three pages that carry 85% of the score.
#
#   "Does the page load correctly, resolve to one canonical address, work on phones and
#    stay fast and indexable?"
#
# Four separate claims, so four groups of assertions. The canonical group is the one that
# earns its keep: S2 added JSON-LD `url` fields and "consistent structured data" is scored
# right next door, so a canonical that disagrees with the schema is a defect S2 could have
# introduced. It had: the homepage canonical is https://bouncemanrentals.com/ WITH the
# trailing slash and LocalBusiness said it WITHOUT -- the same page under two strings.
#
# WHAT THIS DELIBERATELY DOES NOT CLAIM. "No horizontal scroll at 390px" needs a real
# browser and is logged as S7, not asserted here. The three render-blocking third-party
# stylesheets (Google Fonts, Bootstrap, flatpickr) are a real performance question but
# changing CDN loading on a live payment site is its own project, logged as S8 -- and note
# lawtoninflatables.com is 336KB and brazosbounce.com 37KB and both outscore us, so raw
# weight is not the lever.
#
# NO pipefail: grep -q plus pipefail turns a match into a failed pipeline (verify-trust).
set -u

. "$(dirname "$0")/key-pages.sh" || { echo "BROKEN GATE: ci/key-pages.sh is missing"; exit 1; }
PORT=3286
NAME=bm-tech-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-tech-work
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

get()  { curl -s --max-time 25 "http://127.0.0.1:$PORT$1" -o "$2"; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT$1"; }
canon() { grep -oE '<link rel="canonical" href="[^"]*"' "$1" | sed 's/.*href="//;s/"//'; }
has()  { grep -qF -- "$2" "$1"; }

KEYS="$BM_KEY_PAGES"
i=0
for p in $KEYS; do i=$((i+1)); get "$p" "$WORK/k$i.html"; done

# ---- 1. LOADS CORRECTLY ------------------------------------------------------
i=0
for p in $KEYS; do
  i=$((i+1)); f="$WORK/k$i.html"
  c=$(code "$p")
  [ "$c" = "200" ] && ok "$p -> 200" || bad "$p -> $c"
  if grep -qiE '<title>[^<]*error|Internal Server Error|while compiling' "$f"; then
    bad "$p rendered an error page"
  else ok "$p rendered without an error"; fi
done

# ---- 2. ONE CANONICAL ADDRESS, AGREEING WITH THE SCHEMA ---------------------
i=0
for p in $KEYS; do
  i=$((i+1)); f="$WORK/k$i.html"
  n=$(grep -c 'rel="canonical"' "$f")
  [ "$n" = "1" ] && ok "$p has exactly one canonical" || bad "$p has $n canonical tags"
  cu=$(canon "$f")
  want="$BASE$p"
  [ "$p" = "/" ] && want="$BASE/"
  [ "$cu" = "$want" ] && ok "$p canonical is self-referential ($cu)" \
    || bad "$p canonical is [$cu], expected [$want]"
  # the schema must describe the page by the SAME string
  if grep -qF "\"url\": \"$cu\"" "$f" || grep -qF "\"url\":\"$cu\"" "$f"; then
    ok "$p has a JSON-LD url identical to its canonical"
  else
    bad "$p JSON-LD url does not match the canonical [$cu] -- inconsistent structured data"
  fi
done

# ---- 2b. the duplicate-serving variants must still canonicalise to the clean form
for v in "$BM_KEY_BOUNCE/" "$(echo "$BM_KEY_BOUNCE" | sed "s|/equipment/|/Equipment/|")" "/?utm_source=gate"; do
  get "$v" "$WORK/var.html"
  cu=$(canon "$WORK/var.html")
  case "$v" in
    "/?"*) want="$BASE/" ;;
    *)     want="$BASE$BM_KEY_BOUNCE" ;;
  esac
  [ "$cu" = "$want" ] && ok "variant $v canonicalises to $want" \
    || bad "variant $v declares canonical [$cu], expected [$want] -- duplicate content"
done

# ---- 3. WORKS ON PHONES (what is checkable without a browser) ---------------
i=0
for p in $KEYS; do
  i=$((i+1)); f="$WORK/k$i.html"
  if grep -qE 'name="viewport"[^>]*width=device-width' "$f"; then ok "$p sets a device-width viewport"
  else bad "$p has no width=device-width viewport"; fi
done

# ---- 4. FAST AND INDEXABLE --------------------------------------------------
i=0
for p in $KEYS; do
  i=$((i+1)); f="$WORK/k$i.html"
  if grep -qiE '<meta[^>]*name="robots"[^>]*noindex' "$f"; then bad "$p is noindex"
  else ok "$p is indexable"; fi
done
# analytics must not block render
if grep -qE '<script[^>]*googletagmanager[^>]*>' "$WORK/k1.html"; then
  if grep -qE '<script[^>]*async[^>]*googletagmanager|<script[^>]*googletagmanager[^>]*async' "$WORK/k1.html"; then
    ok "the analytics tag is async"
  else bad "the analytics tag is render-blocking"; fi
fi
# the LCP element is the hero poster, so it must be preloaded (see index.ejs line 5)
if grep -qE '<link rel="preload"[^>]*hero-poster' "$WORK/k1.html"; then
  ok "the homepage LCP poster is preloaded"
else bad "the homepage hero poster is no longer preloaded -- LCP regresses"; fi

# R82: NO VIDEO ABOVE THE FOLD, at any width. The hero used to inject a <video> on
# desktop, which cost 875,965 bytes of hero-setup-wide.webm during initial load --
# measured 2026-12-30 at 1280px, 34% of that page's 2,590,429 bytes, while 412px
# already pulled zero thanks to R50's inert <template>. The footage now lives in
# #bm-setup-footage below the fold behind a scroll-armed IntersectionObserver. This
# asserts the structure that makes that true, because a byte count needs a browser and
# this gate has curl: no <video> tag may appear before the below-fold section begins.
hero_head=$(sed -n '1,/id="bm-setup-footage"/p' "$WORK/k1.html")
if printf '%s' "$hero_head" | grep -qE '<video'; then
  bad "a <video> appears above #bm-setup-footage -- the hero is pulling video bytes again"
else
  ok "no <video> above the fold on the homepage"
fi
if grep -q 'id="bm-setup-footage"' "$WORK/k1.html"; then
  ok "the below-fold footage section is present"
else
  bad "#bm-setup-footage is gone -- the hero video has nowhere deferred to live"
fi
if grep -qE '<video[^>]*preload="none"' "$WORK/k1.html"; then
  ok "the deferred footage declares preload=none"
else
  bad "the footage <video> lost preload=none -- it will fetch on parse"
fi
# robots.txt must not block a scored page, and the sitemap must list the canonical homepage
get /robots.txt "$WORK/robots.txt"
for d in "Disallow: /$" "Disallow: /equipment"; do
  if grep -qE "^$d" "$WORK/robots.txt"; then bad "robots.txt blocks a scored page: $d"
  else ok "robots.txt does not block: $d"; fi
done
get /sitemap.xml "$WORK/sitemap.xml"
if has "$WORK/sitemap.xml" "<loc>$BASE/</loc>"; then ok "the sitemap lists the canonical homepage form"
else bad "the sitemap does not list $BASE/ -- it disagrees with the canonical"; fi

# ---- 5. THE GATED KEY PAGES ARE STILL THE ONES THE HOMEPAGE LINKS FIRST ------
# bestbouncebiz scores "the bounce-house page and the water-slide page", and reads
# whichever of each the HOME PAGE LINKS FIRST. On 2026-12-01 a homepage reorder moved
# the scored bounce-house page from pixel-quest to castle-clash; five gates each
# hardcoded pixel-quest and kept reporting green for two weeks while auditing a page
# that had dropped into the 15% site-wide bucket. This is the assertion that would
# have caught it -- it compares the homepage's first two distinct equipment links
# against ci/key-pages.sh, so the next reorder fails a gate instead of moving the
# goalposts silently.
first2=$(grep -oE 'href="/equipment/[a-z0-9-]+"' "$WORK/k1.html" \
         | sed 's|.*/equipment/||; s|"||' | awk '!seen[$0]++' | head -2 | sort | tr '\n' ' ')
want2=$(printf '%s\n%s\n' "${BM_KEY_BOUNCE##*/}" "${BM_KEY_SLIDE##*/}" | sort | tr '\n' ' ')
if [ -z "$first2" ]; then
  bad "found no /equipment/ links on the homepage -- cannot verify the key pages (gate would pass vacuously)"
elif [ "$first2" = "$want2" ]; then
  ok "the homepage links the two gated key pages first ($first2)"
else
  bad "the homepage's first two equipment links are [$first2] but the gates target [$want2] -- THE SCORED KEY PAGE HAS MOVED; update ci/key-pages.sh"
fi

# --- R83: image and preload discipline ----------------------------------------
# Missing width/height causes layout shift, a Technical-health deduction on every page
# carrying one -- our weakest category (15.2 against the field's 18.8). Measured on
# production 2026-12-30: home 12/14, castle 12/14, slide 9/11, and EVERY miss was the same
# element, the navbar wordmark rendered twice per page. Its dimensions come from the asset's
# own viewBox (1600x1100), never from the CSS height.
#
# The preload check is what stops this item over-correcting. The item warns that a preload
# for something not needed in the first screen is itself a deduction, so this asserts a
# ceiling of 3 AND that every hint resolves to a real 200 -- a hint pointing at a renamed or
# deleted asset downloads nothing and spends a connection.
#
# <template> contents are stripped first: they are not rendered images. R82 put the setup
# video in a template, so counting them would grade markup the browser never paints.
cat > "$WORK/imgaudit.py" <<'R83_PY_A'
import re, sys
h = open(sys.argv[1], encoding="utf-8", errors="replace").read()
body = re.sub(r"<template\b.*?</template>", " ", h, flags=re.S | re.I)
imgs = re.findall(r"<img\b[^>]*>", body, re.I)
miss = [x for x in imgs if not (re.search(r'\bwidth\s*=', x, re.I) and re.search(r'\bheight\s*=', x, re.I))]
lazy1 = 1 if imgs and re.search(r'loading\s*=\s*["\']?lazy', imgs[0], re.I) else 0
npre = len(re.findall(r'<link\b[^>]*rel\s*=\s*["\']?preload', body, re.I))
print(len(imgs), len(miss), lazy1, npre)
R83_PY_A
cat > "$WORK/prelist.py" <<'R83_PY_B'
import re, sys
h = open(sys.argv[1], encoding="utf-8", errors="replace").read()
for m in re.finditer(r'<link\b[^>]*rel\s*=\s*["\']?preload[^>]*>', h, re.I):
    u = re.search(r'href\s*=\s*["\']([^"\']+)', m.group(0), re.I)
    if u and u.group(1).startswith('/'):
        print(u.group(1))
R83_PY_B
i=0
for p in $KEYS; do
  i=$((i+1)); f="$WORK/k$i.html"
  [ -s "$f" ] || { bad "$p returned nothing for the image audit"; continue; }
  set -- $(python3 "$WORK/imgaudit.py" "$f")
  TOT="$1"; MISS="$2"; LAZY1="$3"; NPRE="$4"
  if [ "${MISS:-9}" = "0" ] && [ "${TOT:-0}" -gt 0 ]; then
    ok "$p: all $TOT images carry width+height"
  else
    bad "$p: ${MISS:-?} of ${TOT:-?} images lack width or height -- that is layout shift"
  fi
  if [ "${LAZY1:-1}" = "0" ]; then
    ok "$p: the first image is not lazy-loaded"
  else
    bad "$p: the FIRST image is loading=lazy -- an above-the-fold image must not be deferred"
  fi
  if [ "${NPRE:-9}" -le 3 ]; then
    ok "$p: ${NPRE} preload hint(s), within the ceiling of 3"
  else
    bad "$p: ${NPRE} preload hints -- over the ceiling of 3, each unused one is a deduction"
  fi
  # /uploads/* CANNOT be checked over HTTP here, and this is not a bug to work around.
  # Every gate mounts an EMPTY $WORK/uploads on purpose so a throwaway container never
  # touches real customer uploads, so an /uploads path 404s inside any gate BY DESIGN.
  # Verified 2026-12-30: /uploads/equipment/castle-clash-hero.webp returns 200 in production
  # and the file is on disk; only the gate saw a 404. Checking it over HTTP here would be a
  # gate that fails on correct code. DO NOT "fix" this by mounting the real uploads into a
  # gate container. Baked assets go over HTTP; uploads are checked on the host filesystem,
  # which is the actual question either way: does the preloaded file exist?
  for href in $(python3 "$WORK/prelist.py" "$f"); do
    case "$href" in
      /uploads/*)
        if [ -f "/opt/bounceman$href" ]; then ok "$p: preloaded upload exists on disk -> $href"
        else bad "$p: preload points at $href which is NOT on disk -- a hint for a file that is gone"; fi
        ;;
      *)
        pc=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "http://127.0.0.1:$PORT$href")
        if [ "$pc" = "200" ]; then ok "$p: preload resolves -> $href"
        else bad "$p: preload points at $href which returns $pc -- a hint for a resource that is not there"; fi
        ;;
    esac
  done
done

echo "TECHHEALTH_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
