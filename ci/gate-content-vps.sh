#!/usr/bin/env bash
# Run every content gate that declares RUNS-ON: vps, from ON the VPS.
#
# WHY THIS EXISTS. ci/gate-content.sh is a MAC-SIDE runner: it SSHes into the VPS to
# list and execute gates. Run it on the VPS and it tries to SSH to itself and dies
# ("Host key verification failed"). So the CI pipeline, which runs on the VPS, had no
# way to invoke the 61 content gates at all -- it ran lint and the node suites and
# nothing else. The automated pipeline was weaker than the manual loop it replaced,
# which is the exact failure mode the pipeline exists to prevent.
#
# NON-VACUITY. A sweep that finds no gates must FAIL, not pass quietly. The count is
# floored, so deleting gates breaks the build instead of silently shrinking the suite.
set -uo pipefail
CI_DIR=/root/bounceman-ci
MIN_GATES=${MIN_GATES:-50}

mapfile -t ALL < <(ls "$CI_DIR"/verify-*.sh 2>/dev/null | sort)
if [ "${#ALL[@]}" -eq 0 ]; then
  echo "BROKEN SWEEP: no verify-*.sh found in $CI_DIR" >&2; exit 1
fi

VPS=(); MAC=()
for g in "${ALL[@]}"; do
  where=$(grep -m1 -oE 'RUNS-ON:[[:space:]]*[a-z]+' "$g" 2>/dev/null | awk '{print $NF}')
  case "$where" in
    vps) VPS+=("$g");;
    "")  echo "BROKEN SWEEP: $(basename "$g") has no RUNS-ON header" >&2; exit 1;;
    *)   MAC+=("$g");;
  esac
done

if [ "${#VPS[@]}" -lt "$MIN_GATES" ]; then
  echo "BROKEN SWEEP: only ${#VPS[@]} vps gates found, expected >= $MIN_GATES" >&2; exit 1
fi

cd /opt/bounceman || { echo "BROKEN SWEEP: /opt/bounceman missing" >&2; exit 1; }
FAILED=0; NOCOUNT=0; RUN=0
for g in "${VPS[@]}"; do
  n=$(basename "$g" .sh)
  out=$(bash "$g" 2>&1); rc=$?
  cnt=$(printf '%s' "$out" | grep -oE '[A-Z_]+_FAILED=[0-9]+' | tail -1)
  RUN=$((RUN+1))
  if [ -z "$cnt" ]; then
    printf '  %-34s rc=%-3s <NO COUNT>\n' "$n" "$rc"; NOCOUNT=$((NOCOUNT+1))
    printf '%s\n' "$out" | tail -4 | sed 's/^/      /'
    continue
  fi
  v=${cnt##*=}
  if [ "$v" != "0" ] || [ "$rc" != "0" ]; then
    printf '  %-34s rc=%-3s %s   <-- FAIL\n' "$n" "$rc" "$cnt"
    printf '%s\n' "$out" | tail -6 | sed 's/^/      /'
    FAILED=$((FAILED+1))
  fi
done

echo
echo "gates run on vps: $RUN   failing: $FAILED   no-count: $NOCOUNT"
if [ "${#MAC[@]}" -gt 0 ]; then
  echo "NOT RUN HERE (RUNS-ON: mac, ${#MAC[@]}): $(for m in "${MAC[@]}"; do basename "$m" .sh; done | tr '\n' ' ')"
  echo "  ^ these still need a human or a mac-side runner. The pipeline does NOT cover them."
fi
echo "CONTENT_FAILED=$((FAILED+NOCOUNT))"
[ "$((FAILED+NOCOUNT))" -eq 0 ]
