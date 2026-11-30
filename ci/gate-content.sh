#!/usr/bin/env bash
# G1: the content-gate runner. RUN THIS FROM THE MAC.
#
# Step 5b of /bounceman-admin-next said to run `/root/bounceman-ci/verify-*.sh` on the
# VPS and require every count to be 0. That instruction could never be satisfied: five
# of the gates orchestrate from the Mac (they read the source tree from the VPS over ssh
# and drive a browser on titan, and the VPS cannot reach titan at all), so on the VPS
# they printed "could not read the source tree from the VPS" and, because the sweep only
# grepped for a *_FAILED= line, they were scored as SILENT rather than as broken. Five
# layout gates -- contrast among them -- therefore ran nowhere for weeks, and two ticks
# of customer-facing colour changes shipped unaudited.
#
# This runs each gate on the host it declares in its `# RUNS-ON:` line, and A GATE THAT
# PRINTS NO COUNT IS A FAILURE, not a blank.
set -u

VPS=${VPS:-root@76.13.118.165}
CI_REMOTE=/opt/bounceman/ci
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

FAILED=0
SILENT=0
RAN=0

names=$(ssh "$VPS" "ls -1 $CI_REMOTE/verify-*.sh" | xargs -n1 basename)
[ -n "$names" ] || { echo "BROKEN RUNNER: could not list gates on the VPS"; exit 1; }

for g in $names; do
  host=$(ssh "$VPS" "sed -n 's/^# RUNS-ON: *\([a-z]*\).*/\1/p' $CI_REMOTE/$g | head -1")
  host=${host:-vps}
  if [ "$host" = "mac" ]; then
    scp -q "$VPS:$CI_REMOTE/$g" "$TMP/$g" || { printf '%-24s %s\n' "$g" "COPY-FAILED"; FAILED=$((FAILED+1)); continue; }
    out=$(bash "$TMP/$g" 2>&1)
  else
    out=$(ssh "$VPS" "bash $CI_REMOTE/$g" 2>&1)
  fi
  RAN=$((RAN+1))
  line=$(printf '%s' "$out" | grep -oE '[A-Z_]+_FAILED=[0-9]+' | tail -1)
  if [ -z "$line" ]; then
    printf '%-24s %-6s %s\n' "$g" "[$host]" "NO-COUNT  <-- counted as a failure"
    SILENT=$((SILENT+1)); FAILED=$((FAILED+1))
    printf '%s\n' "$out" | tail -3 | sed 's/^/      | /'
    continue
  fi
  n=${line##*=}
  printf '%-24s %-6s %s\n' "$g" "[$host]" "$line"
  [ "$n" = "0" ] || FAILED=$((FAILED+1))
done

echo
echo "gates run: $RAN   gates with no count: $SILENT"
echo "CONTENT_GATES_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
