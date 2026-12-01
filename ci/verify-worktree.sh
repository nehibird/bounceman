#!/usr/bin/env bash
# RUNS-ON: mac   (read by ci/gate-content.sh -- do not remove)
# R30 gate: the titan e2e worktree must hold the same app code production does.
#
# WHY THIS IS CONTENT-BASED AND NOT COMMIT-BASED, which matters.
# Step 5d of /bounceman-admin-next says to re-cut the worktree "if you find it back on
# main". That check cannot work. On 2026-11-30 the worktree WAS on the right branch,
# e2e/prod-harness, and its git HEAD was 13 commits stale at b1b326c while every one of the
# 77 files git called "modified" was byte-identical to production -- the per-tick file syncs
# had kept the CONTENT current while the HEAD stood still. The branch name was right, the
# commit id was meaningless, and `git rev-parse HEAD` named a commit the VPS clone does not
# even contain. I read that as proof the gates were auditing divergent code and blocked an
# item on it. I was wrong, and a content comparison would have told me so in one call.
#
# So this compares FILE CONTENT, which is the thing that decides whether a browser result
# describes production. The browser specs in particular run against whatever is in the
# worktree -- unlike the Mac-side layout gates, which tar the rendering surface over from
# the VPS on every run -- so the worktree IS the thing under test for gate (d).
set -u

VPS=${VPS:-root@76.13.118.165}
TITAN=${TITAN:-mrnehemiahreese@titan}
WT='~/bounceman-e2e'
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }

# The delta that legitimately belongs to titan and not to production. Anything else
# differing is drift. Keep this list short and justified -- it is the only escape hatch.
ALLOW='playwright.config.js
tests/booking-flow.test.js
tests/run-e2e.sh
tests/run-a11y.sh'

# the manifest: every tracked app file production has
ssh -n "$VPS" 'cd /opt/bounceman && git ls-files | grep -E "\.(js|ejs|css|sh)$" | sort' > "$TMP/manifest.txt" || {
  echo "BROKEN GATE: could not list production files"; exit 1; }
N=$(wc -l < "$TMP/manifest.txt" | tr -d ' ')
[ "$N" -gt 50 ] && ok "production tracks $N app files" || { bad "manifest looks wrong ($N files)"; echo "WORKTREE_FAILED=$FAILED"; exit 1; }

scp -q "$TMP/manifest.txt" "$VPS":/tmp/wt-manifest.txt
scp -q "$TMP/manifest.txt" "$TITAN":/tmp/wt-manifest.txt
ssh -n "$VPS"   'cd /opt/bounceman   && xargs -a /tmp/wt-manifest.txt md5sum 2>/dev/null' | awk '{print $2" "$1}' | sort > "$TMP/prod.md5"
ssh -n "$TITAN" "cd $WT && xargs -a /tmp/wt-manifest.txt md5sum 2>/dev/null" | awk '{print $2" "$1}' | sort > "$TMP/titan.md5"

PC=$(wc -l < "$TMP/prod.md5" | tr -d ' '); TC=$(wc -l < "$TMP/titan.md5" | tr -d ' ')
ok "checksummed $PC on production, $TC on titan"

# files production has that titan does not
comm -23 <(cut -d' ' -f1 "$TMP/prod.md5") <(cut -d' ' -f1 "$TMP/titan.md5") > "$TMP/absent.txt"
if [ -s "$TMP/absent.txt" ]; then
  bad "$(wc -l < "$TMP/absent.txt" | tr -d ' ') file(s) production tracks are MISSING from the worktree:"
  sed 's/^/        /' "$TMP/absent.txt" | head -10
else
  ok "the worktree holds every app file production tracks"
fi

# files whose content differs
join "$TMP/prod.md5" "$TMP/titan.md5" | awk '$2!=$3{print $1}' > "$TMP/differ.txt"
UNEXPECTED=0
while IFS= read -r f; do
  [ -n "$f" ] || continue
  if printf '%s\n' "$ALLOW" | grep -qxF "$f"; then
    ok "known harness delta: $f"
  else
    bad "DRIFT: $f differs from production and is not a declared harness file"
    UNEXPECTED=$((UNEXPECTED+1))
  fi
done < "$TMP/differ.txt"
[ "$UNEXPECTED" = "0" ] && ok "no undeclared drift between the worktree and production" || true

# a clean tree, so git status stops being 77 lines of noise nobody reads
# wc -l, not grep -c: grep exits 1 on empty input, so `|| echo 0` fired as well and the
# variable became "0\n0", which is neither 0 nor a number. My own bug, caught by the gate
# failing on a clean tree.
DIRTY=$(ssh -n "$TITAN" "cd $WT && git status --porcelain | wc -l" 2>/dev/null | tr -d ' \n')
[ "${DIRTY:-0}" = "0" ] && ok "the worktree has no uncommitted changes" \
  || bad "the worktree has $DIRTY uncommitted change(s) -- the harness delta belongs in a commit"

echo "WORKTREE_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
