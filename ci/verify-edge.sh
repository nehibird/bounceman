#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# R48: the only gate that checks WHAT THE WORLD IS SERVED, not what the app serves.
#
# WHY IT EXISTS. ci/verify-schema.sh has had the right assertion since S2 -- "robots.txt must
# not single out GPTBot/ClaudeBot/Google-Extended/PerplexityBot/CCBot" -- and it passed every
# run while production singled out FIVE of those six with "Disallow: /". It passed because it
# fetches robots.txt from the candidate container on 127.0.0.1, where the file is the 11 clean
# lines the app actually serves. Cloudflare injects ~130 more at the edge. Right assertion,
# wrong artifact: every container-based gate on this project is blind to anything the CDN does.
#
# TWO COUNTERS, AND BOTH NOW FAIL (R55, 2026-12-17).
#   EDGE_FAILED       things the app and this pipeline CONTROL.
#   EDGE_CONFIG_WARN  things only the Cloudflare DASHBOARD controls.
# Until R47 the config half printed loudly and exited 0, because a pipeline gate must fail only
# on what the pipeline can fix and the AI-crawler block was a permanent red light no tick could
# clear -- step 5b requires 0 from every verify-*.sh, so it would have blocked every unrelated
# backlog item behind it. R47 cleared it on 2026-12-17 (Bot Preference Sync off; 141 lines -> 11,
# verified on both hostnames), so the warn half is now a REGRESSION DETECTOR and exits 1 like
# everything else. A warning here no longer means "known, unfixable" -- it means someone turned
# Bot Preference Sync back on and the three scored pages are being served a robots.txt the app
# never wrote.
#
# WHY THE COUNTER SURVIVES INSTEAD OF COLLAPSING INTO EDGE_FAILED. R55's own text said "fold
# EDGE_CONFIG_WARN into EDGE_FAILED". Taken literally -- warn() incrementing FAILED -- that makes
# EDGE_CONFIG_WARN print 0 on every run, including against a deliberately dirty fixture, and
# ci/verify-edge-selftest.sh asserts `DIRTY >= 3` by parsing exactly that line. The literal fix
# would therefore have broken the one gate whose whole purpose is proving this half detects
# anything. So both counters are kept and reported, and the EXIT is gated on both. The split
# still carries real information: EDGE_FAILED says "fix the code", EDGE_CONFIG_WARN says "fix
# the Cloudflare dashboard, there is no API route for it".
#
# EDGE_CONFIG_WARN COUNTS DISTINCT DEFECTS, NOT OUTPUT LINES. warn() counts; note() prints the
# same way and counts nothing. This mattered the moment the counter started gating the exit:
# the remediation prose under the AI-crawler finding was written with warn(), so ONE dashboard
# setting reported 6 (and 9 once R55 lengthened the FIX text). The three real defects a dirty
# edge robots.txt shows are the AI-crawler block, the Content-Signal directive and the duplicate
# 'User-agent: *' group -- so the dirty fixture now reports exactly 3, and
# verify-edge-selftest.sh's `DIRTY >= 3` is satisfied by defects rather than by verbosity.
#
# The warn half is NOT exempt from proof. ci/verify-edge-selftest.sh feeds it a clean and a
# dirty robots.txt and asserts it counts 0 and >0 -- an unprovable warning is the same hole as
# a check that cannot fail, just quieter. It reads only the EDGE_CONFIG_WARN line and never the
# exit code, which is why this change does not disturb it.
#
# NO pipefail: grep -q plus pipefail turns a match into a failed pipeline (verify-trust).
set -u

BASE=${EDGE_BASE:-https://bouncemanrentals.com}
WORK=$(mktemp -d /tmp/bm-edge.XXXXXX)
FAILED=0
WARN=0
ok()   { printf 'ok    %s\n' "$1"; }
bad()  { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }
warn() { printf 'WARN  CONFIG NOT CODE: %s\n' "$1"; WARN=$((WARN+1)); }
# Prints like a warning, counts nothing. EDGE_CONFIG_WARN gates the exit as of R55, so it
# must count DISTINCT DEFECTS -- remediation prose must not inflate it.
note() { printf 'WARN  CONFIG NOT CODE: %s\n' "$1"; }
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

. "$(dirname "$0")/key-pages.sh" || { echo "BROKEN GATE: ci/key-pages.sh is missing"; exit 1; }

get()  { curl -s --max-time 25 --retry 2 --retry-delay 1 --retry-all-errors "$BASE$1" -o "$2"; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 25 --retry 2 --retry-delay 1 --retry-all-errors "$BASE$1"; }

# Refuse to report on an unreachable origin rather than pass quietly.
if [ "$(code /)" != "200" ]; then
  echo "BROKEN GATE: $BASE/ is not reachable (got $(code /)) -- not reporting a pass on an unverified site"
  exit 1
fi

# ================= APP / PIPELINE CONTROLLED -> EDGE_FAILED =========================
for p in $BM_KEY_PAGES /sitemap.xml /llms.txt /robots.txt; do
  c=$(code "$p")
  [ "$c" = "200" ] && ok "$p -> 200 at the edge" || bad "$p -> $c at the edge"
done

# canonical, as the world sees it
for p in $BM_KEY_PAGES; do
  f="$WORK/$(echo "$p" | tr '/' '_').html"; get "$p" "$f"
  n=$(grep -c 'rel="canonical"' "$f")
  [ "$n" = "1" ] && ok "$p has exactly one canonical at the edge" || bad "$p has $n canonical tags at the edge"
  want="$BASE$p"; [ "$p" = "/" ] && want="$BASE/"
  cu=$(grep -oE '<link rel="canonical" href="[^"]*"' "$f" | sed 's/.*href="//;s/"//' | head -1)
  [ "$cu" = "$want" ] && ok "$p canonical is $cu" || bad "$p canonical is [$cu], expected [$want]"
done

# the security headers helmet sets must survive the CDN
H="$WORK/headers.txt"
curl -sS -D "$H" -o /dev/null --max-time 25 "$BASE/" >/dev/null 2>&1
for h in strict-transport-security x-content-type-options x-frame-options content-security-policy referrer-policy; do
  grep -qi "^$h:" "$H" && ok "edge still sends $h" || bad "edge is NOT sending $h -- helmet set it, something stripped it"
done

# one address, as the world resolves it
r=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 20 "http://bouncemanrentals.com/")
case "$r" in "301 https://bouncemanrentals.com/"*) ok "http -> https is a 301 to the canonical host";; *) bad "http:// gives [$r]";; esac
r=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 20 "https://www.bouncemanrentals.com/")
case "$r" in "301 https://bouncemanrentals.com/"*) ok "www -> apex is a 301";; *) bad "www gives [$r]";; esac

# sitemap: reachable, well-formed, and agreeing with the canonical homepage
SM="$WORK/sitemap.xml"; get /sitemap.xml "$SM"
grep -q '<urlset' "$SM" && ok "sitemap.xml is a urlset" || bad "sitemap.xml is not a urlset at the edge"
LOCS=$(grep -c '<loc>' "$SM"); MODS=$(grep -c '<lastmod>' "$SM")
[ "$LOCS" -ge 20 ] && ok "sitemap lists $LOCS urls at the edge" || bad "sitemap lists only $LOCS urls at the edge"
[ "$LOCS" = "$MODS" ] && ok "every sitemap url carries a lastmod ($MODS/$LOCS)" || bad "lastmod count $MODS != loc count $LOCS"
grep -qF "<loc>$BASE/</loc>" "$SM" && ok "sitemap lists the canonical homepage form" || bad "sitemap does not list $BASE/"

# ================= CLOUDFLARE DASHBOARD CONTROLLED -> EDGE_CONFIG_WARN ==============
ROB="$WORK/robots.txt"; get /robots.txt "$ROB"
APP_LINES=11   # what routes/public.js actually serves
EDGE_LINES=$(wc -l < "$ROB" | tr -d ' ')

blocked=""
for ua in GPTBot ClaudeBot Google-Extended CCBot anthropic-ai Claude-Web cohere-ai PerplexityBot OAI-SearchBot ChatGPT-User; do
  # a "Disallow: /" inside this UA's group
  if awk -v ua="$ua" 'BEGIN{IGNORECASE=1} /^User-agent:/{inblk = ($0 ~ "User-agent:[[:space:]]*"ua"[[:space:]]*$")} inblk && /^Disallow:[[:space:]]*\/[[:space:]]*$/{found=1} END{exit !found}' "$ROB"; then
    blocked="$blocked $ua"
  fi
done
if [ -n "$blocked" ]; then
  warn "robots.txt blocks AI crawlers at the edge:$blocked"
  note "  the app serves $APP_LINES lines; the edge serves $EDGE_LINES. Cloudflare is injecting the difference."
  note "  FIX IS NOT IN THIS REPO: Cloudflare dashboard -> zone bouncemanrentals.com -> AI Crawl"
  note "  Control -> Preferences -> turn OFF 'Enable Bot Preference Sync'. There is no API route"
  note "  (zones/<id>/ai_crawl_control/robots_txt -> 10404 No route for that URI; /bot_management"
  note "  on the same zone succeeds, so the token is not the problem). R47 cleared this on"
  note "  2026-12-17 -- if it is back, the setting was re-enabled."
else
  ok "robots.txt does not block any AI crawler at the edge"
fi

grep -qi '^Content-Signal:' "$ROB" \
  && warn "robots.txt carries a Content-Signal: directive, which makes it invalid to Lighthouse (unknown directive)" \
  || ok "robots.txt has no unknown Content-Signal directive"

UAS=$(grep -ciE '^User-agent:[[:space:]]*\*[[:space:]]*$' "$ROB")
if [ "$UAS" -gt 1 ]; then
  warn "robots.txt has $UAS separate 'User-agent: *' groups -- ambiguous to parsers, and our own /admin and /api/ Disallows may be ignored"
else
  ok "robots.txt has exactly one 'User-agent: *' group"
fi

echo "EDGE_CONFIG_WARN=$WARN"
echo "EDGE_FAILED=$FAILED"
# R55: both halves gate the exit. See the header for why the counters stay separate.
[ "$FAILED" -eq 0 ] && [ "$WARN" -eq 0 ] || exit 1
