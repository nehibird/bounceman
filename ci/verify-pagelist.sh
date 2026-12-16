#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# R53 gate: the site, the sitemap and llms.txt must agree about what pages exist.
#
# WHY. On 2026-12-15 there were 46 public pages and three separate hardcoded lists claiming
# to describe them, none agreeing. sitemap.xml declared 43, omitting /privacy, /terms and
# /data-deletion -- all 200, all linked in the footer of every page. llms.txt declared 9,
# omitting /about (the FIRST item on bestbouncebiz's own site-wide read list and a page its
# crawler fetches), the three policy pages, and all sixteen landing pages. Nothing noticed,
# because no gate compared the lists to each other or to the site.
#
# The fix was lib/public-pages.js as the single source. THIS gate is what keeps it single:
# it fails if a page is served but undeclared, or declared in one file and not the other.
#
# NO pipefail: grep -q plus pipefail turns a match into a failed pipeline (verify-trust).
set -u

PORT=3293
NAME=bm-pagelist-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-pagelist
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
  -e JWT_SECRET="gate-$(date +%s)" \
  -e SARAH_API_KEY=gate-not-a-real-key -e BANK_SYNC_API_KEY=gate-not-a-real-key \
  "$IMG" >/dev/null || { echo "BROKEN GATE: container would not start"; exit 1; }
curl -s -o /dev/null --max-time 30 --retry 40 --retry-delay 1 --retry-all-errors \
  "http://127.0.0.1:$PORT/" || { echo "BROKEN GATE: app never came up"; docker logs "$NAME" 2>&1|tail -10; exit 1; }

# the declared list, read from the single source
mapfile -t PAGES < <(node -e 'require("/opt/bounceman/lib/public-pages").PUBLIC_PAGES.forEach(p=>console.log(p.loc))')
[ "${#PAGES[@]}" -ge 20 ] && ok "lib/public-pages.js declares ${#PAGES[@]} pages" \
  || { bad "lib/public-pages.js declares only ${#PAGES[@]} pages -- refusing to gate against a thin list"; echo "PAGELIST_FAILED=$FAILED"; exit 1; }

curl -s --max-time 30 "http://127.0.0.1:$PORT/sitemap.xml" -o "$WORK/sm.xml"
curl -s --max-time 30 "http://127.0.0.1:$PORT/llms.txt"    -o "$WORK/llms.txt"
sed -n '/^## Pages/,/^Last generated/p' "$WORK/llms.txt" | grep -oE '^- https?://[^ ]+' | sed 's|^- ||' > "$WORK/llms-pages.txt"

# ---- 1. every declared page is served, and is in BOTH machine-readable files ----
miss_srv=0; miss_sm=0; miss_ll=0
for p in "${PAGES[@]}"; do
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "http://127.0.0.1:$PORT$p")
  [ "$c" = "200" ] || { bad "declared page $p returns $c"; miss_srv=$((miss_srv+1)); }
  grep -qF "<loc>$BASE$p</loc>" "$WORK/sm.xml" || { bad "declared page $p is NOT in sitemap.xml"; miss_sm=$((miss_sm+1)); }
  grep -qxF "$BASE$p" "$WORK/llms-pages.txt" || { bad "declared page $p is NOT in llms.txt ## Pages"; miss_ll=$((miss_ll+1)); }
done
[ "$miss_srv" = 0 ] && ok "all ${#PAGES[@]} declared pages return 200"
[ "$miss_sm"  = 0 ] && ok "all ${#PAGES[@]} declared pages are in sitemap.xml"
[ "$miss_ll"  = 0 ] && ok "all ${#PAGES[@]} declared pages are in llms.txt"

# ---- 2. the two files agree: llms.txt lists exactly the declared pages ----
extra=$(grep -vxF -f <(printf '%s\n' "${PAGES[@]/#/$BASE}") "$WORK/llms-pages.txt" | head -5)
[ -z "$extra" ] && ok "llms.txt lists nothing outside the declared list" \
  || bad "llms.txt lists pages that are not declared: $(echo $extra)"

# ---- 3. every available equipment row is in the sitemap ----
mapfile -t SLUGS < <(docker exec "$NAME" node -e 'const d=require("/app/node_modules/better-sqlite3")(process.env.DB_PATH,{readonly:true});d.prepare("SELECT slug FROM equipment WHERE status = ?").all("available").forEach(r=>console.log(r.slug))')
missing_eq=0
for s in "${SLUGS[@]}"; do
  grep -qF "<loc>$BASE/equipment/$s</loc>" "$WORK/sm.xml" || { bad "available unit /equipment/$s is NOT in the sitemap"; missing_eq=$((missing_eq+1)); }
done
[ "$missing_eq" = 0 ] && ok "all ${#SLUGS[@]} available units are in the sitemap"

# ---- 4. ANY public page linked from the homepage must be declared ---------------
# This is the assertion that would have caught the original bug: /privacy, /terms and
# /data-deletion were linked in the footer of every page and declared in neither file.
curl -s --max-time 30 "http://127.0.0.1:$PORT/" -o "$WORK/home.html"
undeclared=""
for href in $(grep -oE 'href="/[a-z0-9-]*"' "$WORK/home.html" | sed 's|href="||;s|"||' | sort -u); do
  [ "$href" = "/" ] && continue
  printf '%s\n' "${PAGES[@]}" | grep -qxF "$href" && continue
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "http://127.0.0.1:$PORT$href")
  [ "$c" = "200" ] && undeclared="$undeclared $href"
done
[ -z "$undeclared" ] && ok "every 200 page linked from the homepage is declared" \
  || bad "linked from the homepage, serves 200, declared NOWHERE:$undeclared"

# ---- 5. the indoor paths still match INDOOR_PAGES ------------------------------
# R58 moved INDOOR_PAGES out of routes/public.js into lib/landing/indoor/*.js. This check
# used to grep routes/public.js, which after that move matched NOTHING -- the for loop ran
# zero times and the check passed while asserting absolutely nothing. Caught during R58 by
# counting the matches rather than trusting the exit code. A check that cannot fail is not
# a check.
INDOOR_SRC=$(ls /opt/bounceman/lib/landing/indoor/*.js 2>/dev/null)
[ -n "$INDOOR_SRC" ] || bad "no indoor data modules found -- check 5 would assert nothing"
INDOOR_PATHS=$(grep -hoE "path: '/[a-z0-9-]+'" $INDOOR_SRC | sed "s|path: '||;s|'||" | sort -u)
[ -n "$INDOOR_PATHS" ] || bad "no indoor paths parsed out of the data modules -- check 5 is vacuous"
for ip in $INDOOR_PATHS; do
  printf '%s\n' "${PAGES[@]}" | grep -qxF "$ip" \
    && ok "INDOOR_PAGES path $ip is declared" \
    || bad "INDOOR_PAGES path $ip is NOT in lib/public-pages.js -- the lists have drifted"
done

# ---- 6. every landing page declares a data source that exists (R58) -----------
# The 15 landing pages keep their COPY in lib/landing/<family>/<page>.js, and the sitemap
# dates each one from max(view, data). A landing page added without a `data` entry would
# silently fall back to dating from the shared view -- stale the moment its copy changed,
# which is the very gap R58 closed.
node -e '
var P = require("/opt/bounceman/lib/public-pages").PUBLIC_PAGES, fs = require("fs"), bad = 0;
var LANDING = /(city|event|indoor)-landing/;
P.forEach(function (p) {
  var isLanding = LANDING.test(p.view || "");
  if (isLanding && !p.data) { console.log("MISSING " + p.loc); bad++; return; }
  if (!isLanding && p.data) { console.log("UNEXPECTED " + p.loc); bad++; return; }
  if (p.data && !fs.existsSync("/opt/bounceman/" + p.data)) { console.log("ABSENT " + p.loc + " -> " + p.data); bad++; }
});
process.exit(bad === 0 ? 0 : 1);
' > /tmp/pagelist-data.$$ 2>&1
if [ $? -eq 0 ]; then ok "all 15 landing pages declare an existing data source"
else bad "landing pages with a broken data source: $(tr '\n' ' ' < /tmp/pagelist-data.$$)"; fi
rm -f /tmp/pagelist-data.$$

echo "PAGELIST_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
