#!/usr/bin/env bash
# RUNS-ON: mac   (read by ci/gate-content.sh -- do not remove)
# P2-15 gate: contrast, measured by axe-core, on titan.
#
# This one runs on TITAN and not on the VPS, for the same reason the browser suite does:
# it needs node 20 and a chromium build, and the VPS host is node 18.
#
# It replaces a hand-rolled probe that was wrong in both directions -- it passed all
# seventeen D0 token pairs while a third of the page was unreadable, then reported ~110
# light-mode failures of which two were real. axe-core composites alpha, knows what is
# actually visible, and knows the large-text thresholds. Only the colour-contrast rule
# is enabled: a full accessibility audit is a bigger, separate piece of work, and
# half-doing it here would repeat the probe's mistake of looking thorough.
#
# Ten admin pages in both themes, plus three customer pages once each -- 23 runs.
# The customer pages joined on R20: that is where contrast costs money, and until then
# the only time any of them was measured was by accident, when a 500 on /admin/calendar
# rendered the public 404 inside an admin audit.
set -uo pipefail

REMOTE=mrnehemiahreese@titan
WORKTREE='~/bounceman-e2e'

# This script runs on the MAC, not on the VPS and not on titan. titan is on the home
# network and the VPS cannot reach it, so a VPS-side copy of this gate can only ever
# print "could not reach titan" -- which is how the first version of it failed.
#
# The gate tests what is about to ship, so the changed files go VPS -> Mac -> titan.
set -uo pipefail
VPS=root@76.13.118.165
REMOTE=mrnehemiahreese@titan
TMP=$(mktemp -t bm-a11y-XXXXXX).tar

# WHAT GETS SYNCED, and why it is more than it looks.
#
# This used to send only views/ and admin.css. On R12 a view started reading a variable
# the route had just begun passing -- and titan still had the old route, so /admin threw
# "compare is not defined", rendered the public 404 page, and this gate measured THAT.
# The layout gate caught it because it asserts the page contains cards; the contrast gate
# did not, because an error page has colours too and they happen to pass.
#
# A gate that silently measures the wrong page is the failure mode this project keeps
# finding. The whole server-rendering surface goes over now.
ssh "$VPS" 'cd /opt/bounceman && tar cf - views/ routes/ lib/ services/ middleware/ server.js db.js public/assets/css/admin.css public/assets/js/' > "$TMP" || {
  echo "BROKEN GATE: could not read the source tree from the VPS"; rm -f "$TMP"; exit 1; }
scp -q "$TMP" "$REMOTE":/tmp/bm-a11y-sync.tar || {
  echo "BROKEN GATE: could not reach titan"; rm -f "$TMP"; exit 1; }
rm -f "$TMP"

OUT=$(ssh "$REMOTE" 'cd ~/bounceman-e2e && tar xf /tmp/bm-a11y-sync.tar && rm -f /tmp/bm-a11y-sync.tar && \
  BM_SEED_DB=/opt/bounceman/data/bounceman.db bash tests/run-a11y.sh 2>&1')

# The full axe report is kept on disk: R23 has to burn 43 violations down pair by pair,
# and re-running a five-minute browser gate to re-read a list it already produced is
# waste. Overwritten each run; nothing reads it but a person.
printf '%s\n' "$OUT" > /tmp/bm-contrast-last.txt

TOTAL=$(printf '%s' "$OUT" | grep -oE '^total violations: [0-9]+' | tail -1 | grep -oE '[0-9]+')
RAN=$(printf '%s' "$OUT" | grep -oE '[0-9]+ passed' | tail -1 | grep -oE '[0-9]+')

echo "pages x themes run: ${RAN:-0}"
echo "violations:         ${TOTAL:-unknown}"

fails=0
# The floor, not the exact number: pages get added, and a gate that has to be edited
# every time one is would eventually be edited DOWN to match a broken run.
EXPECTED=23
if [ -z "${RAN:-}" ] || [ "${RAN:-0}" -lt "$EXPECTED" ]; then
  echo "FAIL  the audit ran ${RAN:-0} page/theme combinations, expected at least $EXPECTED"
  printf '%s\n' "$OUT" | tail -15
  fails=$((fails + 1))
else
  echo "ok    all ${RAN} page/theme combinations were audited"
fi

if [ -z "${TOTAL:-}" ]; then
  echo "FAIL  could not read a violation count out of the run"
  printf '%s\n' "$OUT" | tail -15
  fails=$((fails + 1))
else
  # R20 split this verdict in two, and the reason matters.
  #
  # The ten admin pages have been clean since P2-15 and must stay clean: any violation
  # there is a regression and fails.
  #
  # The three CUSTOMER pages joined the audit on R20 and arrived with 43 violations
  # already in them -- ten distinct colour pairs, four of which account for 36. Fixing
  # those is a separate piece of work (R23), and one of them is a brand decision that
  # is not a gate's to make: the public site uses the brand orange #d77c42 as small
  # text at 3.06:1, which is the exact problem D0 solved in the admin by introducing
  # --bm-accent-text, and the customer side never got that treatment.
  #
  # So the public count is a RATCHET. It may not grow. If it shrinks, this number comes
  # down with it -- and the gate says so rather than quietly accepting the slack, which
  # is how a baseline turns into a licence.
  # R23, 2026-11-18: 0. It was 43 when R20 first audited the customer site -- nine
  # colour pairs, 25 of them one green that failed in both directions. All nine are
  # fixed, so the ratchet is at the floor: the customer site may not gain a single
  # contrast violation. A baseline nobody lowers is a licence, which is why the gate
  # fails on an improvement too.
  # R27, 2026-11-30: LEFT AT 0 ON PURPOSE, AND THE GATE IS EXPECTED TO BE RED.
  # Widening the audit from 3 customer pages to 22 found 145 violations, but that number
  # DOES NOT DESCRIBE PRODUCTION and must not be enshrined as a baseline: this gate runs
  # against ~/bounceman-e2e on titan, which is at b1b326c (2026-11-17) with 76 uncommitted
  # modified files, while production is at cf7d473. titan's HEAD is not even an ancestor
  # of production. The per-tick workflow syncs only the item's changed files, so the rest
  # of that tree is thirteen days stale -- which is why the admin count swung 0 -> 39 -> 14
  # across identical runs and why findings name .bk-dim, a class that exists on titan and
  # in production HISTORY but not in production HEAD.
  #
  # So the honest state is: the customer site has never been measured, and neither has
  # the admin -- "admin violations: 0" described titan's tree. The gate stays red until
  # the worktree is re-cut from production. See R27 (blocked) and R30.
  PUBLIC_BASELINE=0
  ADMIN=$(printf '%s' "$OUT" | sed -n '/each finding/,/END AXE/p' | grep -cE '^\[(light|dark)\]' || true)
  PUBLIC=$(printf '%s' "$OUT" | sed -n '/each finding/,/END AXE/p' | grep -cE '^\[public\]' || true)
  echo "admin violations:   ${ADMIN:-0}  (must be 0)"
  echo "public violations:  ${PUBLIC:-0}  (baseline ${PUBLIC_BASELINE}, must not grow -- see R23)"

  if [ "${ADMIN:-0}" -ne 0 ]; then
    echo "FAIL  ${ADMIN} colour-contrast violations on the admin"
    printf '%s\n' "$OUT" | sed -n '/each finding/,/END AXE/p' | grep -A2 -E '^\[(light|dark)\]' | head -40
    fails=$((fails + 1))
  else
    echo "ok    no colour-contrast violation on any admin page in either theme"
  fi

  if [ "${PUBLIC:-0}" -gt "$PUBLIC_BASELINE" ]; then
    echo "FAIL  the customer site gained contrast violations: ${PUBLIC} > ${PUBLIC_BASELINE}"
    # R27: this printed `head -30`, which is ten findings. When the audit widened from
    # three customer pages to twenty-two it found 145, so 135 of them could not be seen,
    # let alone acted on -- a gate that hides its own evidence cannot be burned down.
    # The census comes FIRST because R23 proved these cluster into a handful of colour
    # PAIRS, and the pair is the unit of work: the fix is nearly always swapping a
    # hardcoded hex for a token the layout already defines.
    echo "      --- colour pairs, by count (fix the pairs, not the instances) ---"
    printf '%s\n' "$OUT" | sed -n '/each finding/,/END AXE/p' | grep -A2 -E '^\[public\]' \
      | grep -oE 'foreground color: #[0-9a-f]{6}, background color: #[0-9a-f]{6}' \
      | sort | uniq -c | sort -rn | sed 's/^/      /'
    echo "      --- by page ---"
    printf '%s\n' "$OUT" | sed -n '/each finding/,/END AXE/p' \
      | grep -oE '^\[public\] [a-z-]+' | sort | uniq -c | sort -rn | sed 's/^/      /'
    echo "      --- every finding ---"
    printf '%s\n' "$OUT" | sed -n '/each finding/,/END AXE/p' | grep -A2 -E '^\[public\]' | head -900
    fails=$((fails + 1))
  elif [ "${PUBLIC:-0}" -lt "$PUBLIC_BASELINE" ]; then
    echo "FAIL  the customer site is better than the baseline (${PUBLIC} < ${PUBLIC_BASELINE})."
    echo "      Lower PUBLIC_BASELINE in this file to ${PUBLIC} so the gain cannot be given back."
    fails=$((fails + 1))
  else
    echo "ok    the customer site is at its baseline, ${PUBLIC} violations (R23 burns these down)"
  fi
fi

echo "CONTRAST_FAILED=$fails"
[ "$fails" -eq 0 ] || exit 1
