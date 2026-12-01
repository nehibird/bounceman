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

# S7 2026-12-01: SHIP PRODUCTION'S DATABASE, do not trust titan's copy of that path.
#
# This read `BM_SEED_DB=/opt/bounceman/data/bounceman.db`, which looks like production's
# database and is not. titan has its OWN stale /opt/bounceman deployment, and that file is
# 3,207,168 bytes with 12 equipment rows where production's is 9,359,360 bytes with 19. The
# path existed, so the seed step printed a cheerful "[seed] seeded from
# /opt/bounceman/data/bounceman.db" and nothing looked wrong for weeks.
#
# What it cost, measured:
#   - `pixel-quest` DOES NOT EXIST in the stale database, so /equipment/pixel-quest -- ONE OF
#     THE THREE PAGES CARRYING 85% OF THE BESTBOUNCEBIZ SCORE -- 302'd to /equipment. The
#     audit's `public-equipment-detail` entry has been auditing the catalogue twice over and
#     never the unit page. It reported 200 and passed, so nothing surfaced.
#   - The thin data hid SIX admin violations outright: Bootstrap's .table-warning rows only
#     render when there are enough report rows to warn about, and an empty table has no text
#     to fail on. Re-seeding from production took admin violations from 0 to 10.
#
# A gate seeded from stale data reports on a site that does not exist. So the real database
# is copied over on every run, and the test database is removed first because
# tests/global-setup.js only seeds when it is ABSENT -- without the delete, the fresh copy
# sits there unused and this whole comment buys nothing.
# R41: ship a SNAPSHOT, not the bare file. The database is in WAL mode, so
# bounceman.db alone is missing every commit since the last checkpoint -- measured
# 2026-12-01 as 125 settings rows against production's 126, with 650 KB sitting in the
# -wal. This gate was re-pointed at production data precisely so it would see real rows;
# shipping a file that can be hours stale defeats that.
ssh -n "$VPS" 'bash /opt/bounceman/ci/snapshot-db.sh /tmp/bm-prod-snapshot.db' >/dev/null 2>&1 || {
  echo "BROKEN GATE: could not snapshot the production database on the VPS."
  echo "CONTRAST_FAILED=1"; exit 1; }
scp -q "$VPS":/tmp/bm-prod-snapshot.db "$REMOTE":/tmp/bm-prod-seed.db 2>/dev/null \
  || ssh -n "$VPS" 'cat /tmp/bm-prod-snapshot.db' > /tmp/bm-seed-relay.db 2>/dev/null \
  && { [ -s /tmp/bm-seed-relay.db ] && scp -q /tmp/bm-seed-relay.db "$REMOTE":/tmp/bm-prod-seed.db; rm -f /tmp/bm-seed-relay.db; }
ssh -n "$VPS" 'rm -f /tmp/bm-prod-snapshot.db' >/dev/null 2>&1 || true
SEED_BYTES=$(ssh -n "$REMOTE" 'stat -c%s /tmp/bm-prod-seed.db 2>/dev/null || echo 0' | tr -d ' \n')
if [ "${SEED_BYTES:-0}" -lt 4000000 ]; then
  echo "BROKEN GATE: the production seed did not reach titan (got ${SEED_BYTES} bytes)."
  echo "  A stale seed silently redirects /equipment/pixel-quest and hides admin violations,"
  echo "  so this refuses to audit rather than audit the wrong site."
  echo "CONTRAST_FAILED=1"; exit 1
fi

OUT=$(ssh "$REMOTE" 'cd ~/bounceman-e2e && tar xf /tmp/bm-a11y-sync.tar && rm -f /tmp/bm-a11y-sync.tar && \
  rm -f data/bounceman-test.db data/bounceman-test.db-wal data/bounceman-test.db-shm && \
  BM_SEED_DB=/tmp/bm-prod-seed.db bash tests/run-a11y.sh 2>&1')

# The full axe report is kept on disk: R23 has to burn 43 violations down pair by pair,
# and re-running a five-minute browser gate to re-read a list it already produced is
# waste. Overwritten each run; nothing reads it but a person.
printf '%s\n' "$OUT" > /tmp/bm-contrast-last.txt

TOTAL=$(printf '%s' "$OUT" | grep -oE '^total violations: [0-9]+' | tail -1 | grep -oE '[0-9]+')
RAN=$(printf '%s' "$OUT" | grep -oE '[0-9]+ passed' | tail -1 | grep -oE '[0-9]+')

echo "pages x themes run: ${RAN:-0}"
echo "violations:         ${TOTAL:-unknown}"

fails=0

# R31: the floor was EXPECTED=23 and the reasoning behind it was right -- an exact number
# gets edited DOWN to match a broken run. But a floor let 42 of 44 through, and the two
# that did not run were `contrast: bookings (light)` and `(dark)`: the EJS template threw,
# the page fell through to the public 404, the R12 .admin-sidebar guard correctly failed
# the test, the test aborted BEFORE axe ran, and its findings were therefore absent. The
# summary then read "admin violations: 0 ... ok". A page that was never audited scored as
# a clean one -- the same shape as every other gate defect this series has found.
#
# Compare against what PLAYWRIGHT ITSELF COLLECTED instead. That keeps the original
# intent (it adapts automatically when pages are added, with nothing to edit down) and
# closes the hole: every collected test must also have passed.
COLLECTED=$(printf '%s' "$OUT" | grep -oE 'Running [0-9]+ tests?' | tail -1 | grep -oE '[0-9]+')
FAILED_TESTS=$(printf '%s' "$OUT" | grep -oE '^ *[0-9]+ failed' | tail -1 | grep -oE '[0-9]+')
EXPECTED_FLOOR=23

if [ -z "${COLLECTED:-}" ]; then
  echo "BROKEN GATE: playwright did not report how many tests it collected"
  printf '%s\n' "$OUT" | tail -15
  fails=$((fails + 1))
elif [ -z "${RAN:-}" ] || [ "${RAN:-0}" -ne "$COLLECTED" ]; then
  echo "FAIL  ${RAN:-0} of ${COLLECTED} page/theme audits passed -- $((COLLECTED - ${RAN:-0})) did NOT run to completion,"
  echo "      so their colour findings are ABSENT, not zero. The pages that did not finish:"
  printf '%s\n' "$OUT" | grep -E '✘|✗' | sed 's/^/        /' | head -10
  fails=$((fails + 1))
elif [ "${FAILED_TESTS:-0}" -ne 0 ]; then
  echo "FAIL  ${FAILED_TESTS} audit(s) failed; a failed audit contributes no findings"
  printf '%s\n' "$OUT" | grep -E '✘|✗' | sed 's/^/        /' | head -10
  fails=$((fails + 1))
elif [ "${RAN:-0}" -lt "$EXPECTED_FLOOR" ]; then
  echo "FAIL  only ${RAN} audits collected, below the floor of $EXPECTED_FLOOR -- pages went missing"
  fails=$((fails + 1))
else
  echo "ok    all ${RAN} of ${COLLECTED} collected page/theme combinations were audited"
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
  # S0, 2026-11-30: 0 -> 145. THIS IS A MEASUREMENT, NOT A LICENCE.
  #
  # The 0 was never a measurement of the customer site. It was an audit of THREE pages --
  # /, /booking/select and /equipment -- reported as though it covered the site, and it
  # had read "clean" since R23. R27 widened it to all 22 auditable customer templates and
  # found 145 violations in nine colour pairs, 116 of them on /reviews alone.
  #
  # I briefly blocked R27 claiming this number described a stale titan worktree rather
  # than production. THAT WAS WRONG AND IS RETRACTED: a checksum comparison of the 138
  # tracked app files shows 136 byte-identical between titan and production, differing only
  # in playwright.config.js (the harness, deliberately) and scripts/cron-bank-sync.js.
  # titan's git HEAD is stale, which made 76 current files look modified; the CONTENT is
  # production. So 145 is real, and so were S1's and S2's browser-spec results.
  #
  # The ratchet below is unchanged and still bites both ways: any GAIN fails, and any
  # genuine improvement also fails until this number is lowered to match, so the gain
  # cannot be given back. The burn-down is R27 and the pairs are known -- 53 instances of
  # orange used as TEXT on a light background go to --bm-orange-text (#b84a12, 5.22:1 on
  # white), 91 of #888/#999/#aaa go to --bm-muted (#5c636a), one white-on-#d77c42 10px
  # bold badge needs a deeper fill.
  #
  # LANDMINE: do NOT blanket-replace color:var(--bm-orange). 63 occurrences, only some
  # flagged; every flagged background is light, and orange on the navy #1a212d PASSES at
  # about 5.6:1 -- deepening it there would drop it to about 3.4:1 and CREATE a violation.
  # R23 hit the same trap and checked each by hand.
  #
  # ADMIN STAYS STRICTLY 0, with no baseline of its own, on purpose. The admin reads
  # 14-39 and the count is UNSTABLE between identical runs, so any number written here
  # would be both a licence and a coin toss. The cause is real and removable --
  # .bk-dim td { opacity: 0.55 } on cancelled rows in views/admin/bookings/list.ejs -- so
  # it gets fixed in R31 rather than tolerated here. This gate therefore stays red on the
  # admin side until R31 lands, which is the correct state.
  # R27 burned the public baseline from 145 to ZERO on 2026-11-30, so this is no longer a
  # ratchet forbidding growth -- it requires none at all. The 145 came from EIGHT root causes,
  # not 145 problems: /reviews alone was 116, because one template string on reviews.ejs:95
  # renders once per review and there are 49 reviews.
  #
  # Greys (#888/#999/#aaa, 91 of them) -> var(--bm-muted) #5c636a. Orange-as-text (53) ->
  # var(--bm-orange-text) #b84a12. The single white-on-orange FILL -- the POPULAR badge, the
  # case R23's 'deepen words, leave fills' rule never met -- had its fill deepened, per
  # Nehemiah's decision of 2026-11-30.
  #
  # BEFORE REACHING FOR THE ORANGE IF THIS EVER FAILS AGAIN: deepening var(--bm-orange)
  # globally BREAKS the navy surfaces. Measured, not guessed:
  #     #d77c42 on the navy #1a212d = 5.27:1  PASS
  #     #b84a12 on the navy #1a212d = 3.10:1  FAIL
  # Orange may only be deepened where the background is light. And `color:var(--bm-orange)` is
  # a SUBSTRING of `border-color:var(--bm-orange)`, so a careless replace recolours borders --
  # an <hr> on statement-of-faith and a hover border in equipment-detail's <style> block.
  PUBLIC_BASELINE=0
  ADMIN=$(printf '%s' "$OUT" | sed -n '/each finding/,/END AXE/p' | grep -cE '^\[(light|dark)\]' || true)
  PUBLIC=$(printf '%s' "$OUT" | sed -n '/each finding/,/END AXE/p' | grep -cE '^\[public\]' || true)
  echo "admin violations:   ${ADMIN:-0}  (must be 0)"
  echo "public violations:  ${PUBLIC:-0}  (baseline ${PUBLIC_BASELINE} -- R27 burned these down; must stay there)"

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
    echo "ok    the customer site has no colour-contrast violations"
  fi
fi

echo "CONTRAST_FAILED=$fails"
[ "$fails" -eq 0 ] || exit 1
