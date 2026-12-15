#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# Proves ci/verify-edge.sh's WARN half both ways.
#
# WHY. verify-edge.sh reports the Cloudflare AI-crawler block as EDGE_CONFIG_WARN and exits 0,
# because no tick can fix a dashboard setting and a permanent red light would block every
# unrelated backlog item. But a warning that exits 0 is exempt from the usual "did this gate
# fail?" feedback -- so it needs its own proof, or it is a check that cannot fail wearing a
# different hat. This serves two fixture robots.txt files over real HTTP and asserts the
# counter moves: DIRTY must warn about the blocked crawlers, CLEAN must warn about none.
set -u
FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }
W=$(mktemp -d /tmp/bm-edge-self.XXXXXX)
# 3777, not a 32xx: the 32xx range is where every gate's throwaway container binds, and an
# orphan there is silent. This selftest ALREADY bit me that way -- the first run left a server
# on 3285, the second could not bind, and the gate happily re-read the FIRST fixture, so clean
# and dirty both reported 6 warnings and looked like a detection bug in verify-edge.sh. The
# fixture sanity check below exists so that can never masquerade as a result again.
PORT=3777
PID=""
cleanup(){ [ -n "$PID" ] && kill "$PID" 2>/dev/null; rm -rf "$W"; }
trap cleanup EXIT

command -v python3 >/dev/null || { echo "BROKEN SELFTEST: python3 is required to serve the fixtures"; echo "EDGESELF_FAILED=1"; exit 1; }
if ss -lnt 2>/dev/null | grep -q ":$PORT "; then
  echo "BROKEN SELFTEST: port $PORT is already in use -- refusing to run against someone else's server"
  echo "EDGESELF_FAILED=1"; exit 1
fi

# --- DIRTY fixture: what Cloudflare actually serves today -----------------------------
mkdir -p "$W/dirty"
cat > "$W/dirty/robots.txt" <<'ROB'
# BEGIN Cloudflare Managed content
User-agent: *
Content-Signal: search=yes,ai-train=no,use=reference
Allow: /

User-agent: ClaudeBot
Disallow: /

User-agent: GPTBot
Disallow: /

User-agent: Google-Extended
Disallow: /
# END Cloudflare Managed Content

User-agent: *
Allow: /
Disallow: /admin
ROB
# --- CLEAN fixture: what the app serves, and what R47 should restore -------------------
mkdir -p "$W/clean"
cat > "$W/clean/robots.txt" <<'ROB'
User-agent: *
Allow: /
Disallow: /admin
Disallow: /api/

Sitemap: https://bouncemanrentals.com/sitemap.xml
ROB

run_against() {   # $1 = fixture dir ; $2 = a string that MUST appear in the served robots.txt
  # `exec` so $! is the server itself and not a short-lived subshell that leaks an orphan.
  ( cd "$1" && exec python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 ) &
  PID=$!
  local i served
  for i in 1 2 3 4 5 6 7 8 9 10; do
    served=$(curl -s --max-time 3 "http://127.0.0.1:$PORT/robots.txt" 2>/dev/null)
    case "$served" in *"$2"*) break;; esac
    sleep 0.5
  done
  # SANITY: prove we are reading THIS fixture before trusting any count from it.
  case "$served" in
    *"$2"*) : ;;
    *) kill "$PID" 2>/dev/null; PID=""
       echo "BROKEN_FIXTURE"; return 0 ;;
  esac
  local out; out=$(EDGE_BASE="http://127.0.0.1:$PORT" bash "$(dirname "$0")/verify-edge.sh" 2>&1)
  kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; PID=""
  echo "$out" | grep -oE 'EDGE_CONFIG_WARN=[0-9]+' | tail -1 | cut -d= -f2
}

DIRTY=$(run_against "$W/dirty" "User-agent: ClaudeBot")
CLEAN=$(run_against "$W/clean" "Disallow: /api/")

for v in "$DIRTY" "$CLEAN"; do
  case "$v" in
    BROKEN_FIXTURE) echo "BROKEN SELFTEST: the fixture server did not serve the expected robots.txt -- a stale server or a failed bind"; echo "EDGESELF_FAILED=1"; exit 1 ;;
    "") echo "BROKEN SELFTEST: verify-edge.sh printed no EDGE_CONFIG_WARN"; echo "EDGESELF_FAILED=1"; exit 1 ;;
  esac
done

[ "$DIRTY" -ge 3 ] && ok "a Cloudflare-style robots.txt raises warnings (EDGE_CONFIG_WARN=$DIRTY)" \
  || bad "a BLOCKED robots.txt produced only $DIRTY warnings -- the warn half is not detecting"
[ "$CLEAN" -eq 0 ] && ok "a clean robots.txt raises none (EDGE_CONFIG_WARN=0)" \
  || bad "a CLEAN robots.txt still produced $CLEAN warnings -- the warn half fires on anything"
[ "$DIRTY" -gt "$CLEAN" ] && ok "the counter distinguishes the two ($DIRTY > $CLEAN)" \
  || bad "dirty=$DIRTY clean=$CLEAN -- the counter does not distinguish them"

echo "EDGESELF_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
