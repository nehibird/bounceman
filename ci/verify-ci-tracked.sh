#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# R22: the gates themselves must be in version control.
#
# Until 2026-11-18 the entire suite lived as loose files in /root/bounceman-ci on the VPS
# and as UNTRACKED working-tree files on titan -- `git status` in the e2e worktree showed
# a bare `?? a11y/`. Roughly a day of work, and the only record of why each assertion
# exists, one `rm -rf` or one worktree re-cut from gone.
#
# /root/bounceman-ci is now a symlink to /opt/bounceman/ci, so a gate edited in place IS
# the tracked file. There is no "copy" to drift.
#
# The gate also guards the two ways this could go wrong quietly: customer data following
# the scripts into the repository, and the scripts following themselves into the image.
set -uo pipefail
cd /opt/bounceman || exit 1

fails=0
ok()  { echo "ok    $1${2:+  [$2]}"; }
bad() { echo "FAIL  $1${2:+  [$2]}"; fails=$((fails+1)); }

# --- the path the loop uses really is the repository -------------------------
real=$(readlink -f /root/bounceman-ci 2>/dev/null)
if [ "$real" = "/opt/bounceman/ci" ]; then ok "/root/bounceman-ci resolves into the repo" "$real"
else bad "/root/bounceman-ci is not the repo's ci directory" "${real:-missing}"; fi

# --- every gate is tracked ---------------------------------------------------
untracked=0; total=0
for f in ci/verify-*.sh ci/gate-*.sh ci/smoke.sh ci/postdeploy.sh; do
  [ -e "$f" ] || continue
  total=$((total+1))
  git ls-files --error-unmatch "$f" >/dev/null 2>&1 || { untracked=$((untracked+1)); echo "        untracked: $f"; }
done
if [ "$total" -lt 35 ]; then bad "the ci directory holds the suite" "only $total scripts found"
else ok "the ci directory holds the suite" "$total scripts"; fi
if [ "$untracked" -eq 0 ]; then ok "every gate script is tracked by git"
else bad "$untracked gate scripts are not tracked by git"; fi

# --- the a11y spec too, which was the worst of it ----------------------------
for f in a11y/contrast.spec.js a11y/playwright.a11y.config.js \
         layout/voids.spec.js layout/playwright.layout.config.js; do
  if git ls-files --error-unmatch "$f" >/dev/null 2>&1; then ok "$f is tracked"
  else bad "$f is not tracked"; fi
done

# --- no customer data followed the scripts in -------------------------------
# db-backups held 18MB of full production SQLite copies in the same directory.
leaked=$(find ci a11y layout -type f \( -name '*.db' -o -name '*.db-*' -o -name '*.sqlite*' -o -name '*.bak*' \) 2>/dev/null | head -5)
if [ -z "$leaked" ]; then ok "no database or backup file is inside ci/ or a11y/"
else bad "a database or backup file is inside the tracked ci tree" "$(echo "$leaked" | tr '\n' ' ')"; fi
if [ -d ci/db-backups ]; then bad "db-backups is inside the repo -- it is production customer data"
else ok "db-backups is not in the repo"; fi

# --- and the scripts did not follow themselves into the image ---------------
IMG=${IMG:-bounceman-web:candidate}
if docker image inspect "$IMG" >/dev/null 2>&1; then
  inside=$(docker run --rm --entrypoint sh "$IMG" -c 'ls -d /app/ci /app/a11y /app/layout 2>/dev/null | tr "\n" " "' 2>/dev/null)
  if [ -z "$inside" ]; then ok "the image contains no test tooling"
  else bad "the image now carries the test tooling" "$inside"; fi
else
  bad "no candidate image to check (build before running this gate)" "$IMG"
fi
for d in ci a11y layout; do
  grep -qxF "$d" .dockerignore && ok "$d is in .dockerignore" || bad "$d is not in .dockerignore"
done

# ---- R41: no gate may copy the LIVE database directly -------------------------
# 43 gates shared the line `cp /opt/bounceman/data/bounceman.db ...`. In WAL mode that
# copies one of three files and drops every commit since the last checkpoint, so each of
# them audited a database that could be hours behind production while reporting
# confidently. They all call ci/snapshot-db.sh now. Without this assertion the next gate
# written reintroduces it -- which is how 43 came to share it in the first place.
# Comments are stripped: several gates explain the bug by quoting the broken command, and
# that prose is worth keeping.
BARE=$(python3 - <<'PY'
import glob, os, re
hits = []
for p in sorted(glob.glob('/opt/bounceman/ci/*.sh')):
    if os.path.basename(p) == 'snapshot-db.sh':
        continue
    for i, line in enumerate(open(p, encoding='utf-8'), 1):
        if line.strip().startswith('#'):
            continue
        body = line.split('#')[0]
        if re.search(r'\b(cp|scp)\b[^|&]*/opt/bounceman/data/bounceman\.db', body):
            hits.append('%s:%d' % (os.path.basename(p), i))
print(' '.join(hits))
PY
)
if [ -z "$BARE" ]; then
  ok "no gate copies the live database directly (all use ci/snapshot-db.sh)"
else
  bad "gate(s) copy the live database instead of snapshotting it, so they audit data missing the WAL" "$BARE"
fi
if [ -x /opt/bounceman/ci/snapshot-db.sh ]; then
  ok "ci/snapshot-db.sh exists and is executable"
else
  bad "ci/snapshot-db.sh is missing or not executable -- every gate's database copy depends on it"
fi

# --- R79: no abandoned gate container may be left running ----------------------
# bm-r61 sat on 127.0.0.1:3308 for 47 HOURS. verify-depth.sh's own header records what
# that cost: a leftover server on a gate port made clean and dirty fixtures report the
# same count, so a real detection worked and looked broken.
#
# MEASURED 2026-12-30, and the item's stated cause was wrong twice over:
#   1. NO SCRIPT CREATES bm-r61. Every scripted container is bm-<thing>-gate,
#      bm-today-smoke or bounceman-smoke. The orphan was a container typed by hand in a
#      session during item R61 -- so hardening the scripts could not have prevented it.
#   2. The scripts ALREADY tear down with `trap cleanup EXIT`, and a bash EXIT trap does
#      fire on an interrupt. Proven on this box: kill -INT -> cleanup ran, kill -TERM ->
#      cleanup ran, kill -KILL -> did not (and no trap can catch SIGKILL). Adding
#      "INT TERM" to 50 traps would have been churn with no behavioural change.
# So the durable fix is DETECTION, which is also this item's own acceptance criterion.
#
# Age floor, not mere presence: a live gate container exists for seconds, an orphan is by
# definition abandoned for hours. 600s cannot false-fail a sweep -- sequential or even
# parallel -- and would have caught bm-r61 282 times over. This gate starts no named
# container of its own, so it cannot flag itself.
ORPHAN_MAX_AGE=600
orphans=""
for c in $(docker ps --format '{{.Names}}' 2>/dev/null); do
  case "$c" in
    bm-*|bounceman-smoke) ;;
    *) continue ;;
  esac
  started=$(docker inspect -f '{{.State.StartedAt}}' "$c" 2>/dev/null)
  [ -n "$started" ] || continue
  st=$(date -d "$started" +%s 2>/dev/null) || continue
  age=$(( $(date +%s) - st ))
  if [ "$age" -gt "$ORPHAN_MAX_AGE" ]; then
    orphans="$orphans $c(${age}s)"
  fi
done
if [ -z "$orphans" ]; then
  ok "no gate container abandoned beyond ${ORPHAN_MAX_AGE}s"
else
  bad "ORPHANED gate container still running --$orphans -- it pins an image and holds a gate port"
fi

echo "CITRACKED_FAILED=$fails"
[ "$fails" -eq 0 ] || exit 1
