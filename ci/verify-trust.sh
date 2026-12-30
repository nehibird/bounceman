#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# S1 gate.
#
# The trust block has to be on the three pages that actually carry 85% of the
# bestbouncebiz.com website score -- the homepage plus the two unit pages their crawler
# reads (confirmed from BestBounceBizBot/2.2 in /var/log/nginx/access.log on 2026-11-30:
# /, /equipment/pixel-quest, /equipment/blue-crush-water-slide). Putting the same words
# on /about or /faq instead lands them in the 15% bucket, which is how this content came
# to be scattered across five low-weight pages in the first place.
#
# The assertions that matter most are the NEGATIVE ones. "$1M liability" reads as per
# occurrence, and policy SC26042694 is $1,000,000 AGGREGATE -- the Archdiocese of
# Oklahoma City required $1M per occurrence for the St. Joseph booking in October and
# that gap cost the job. If anyone ever rounds those limits up in copy, this fails.
# Likewise no tenure claim: the LLC is from March 2026 with one season behind it, and
# the published rubric says years in business is never an input anyway.
# NO pipefail here, deliberately. The first version of this gate had it, and with
# `printf '%s' "$BODY" | grep -q` every successful match closed the pipe early, the
# upstream printf took EPIPE, and pipefail turned the match into a failed pipeline --
# racy above the 64KB pipe buffer, so the same code reported 9 failures in the sweep
# and 11 standalone. Pages are fetched to files and grepped as files; no pipes to race.
set -u

PORT=3287
NAME=bm-trust-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-trust-work
FAILED=0

ok()   { printf 'ok    %s\n' "$1"; }
bad()  { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
cleanup
mkdir -p "$WORK/data" "$WORK/uploads"
bash /opt/bounceman/ci/snapshot-db.sh "$WORK/data/bounceman.db" || {
  echo "BROKEN GATE: could not snapshot the production database"; exit 1; }

docker run -d --name "$NAME" -p 127.0.0.1:$PORT:3200 \
  -v "$WORK/data":/app/data -v "$WORK/uploads":/app/uploads \
  -e NODE_ENV=production -e TZ=America/Chicago -e DB_PATH=/app/data/bounceman.db -e JWT_SECRET="throwaway-$(date +%s)" \
  -e SARAH_API_KEY=gate-not-a-real-key -e BANK_SYNC_API_KEY=gate-not-a-real-key \
  "$IMG" >/dev/null || { echo "BROKEN GATE: container would not start"; exit 1; }
for _ in $(seq 1 40); do curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/" && break; sleep 1; done
if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
  echo "BROKEN GATE: container not running"; docker logs "$NAME" 2>&1 | tail -10; exit 1
fi

# fetch once per page, to a file
fetch() { curl -s --max-time 25 "http://127.0.0.1:$PORT$1" -o "$2"; }
. "$(dirname "$0")/key-pages.sh" || { echo "BROKEN GATE: ci/key-pages.sh is missing"; exit 1; }
HOME_F="$WORK/home.html"
BH_F="$WORK/pixel.html"
BC_F="$WORK/blue.html"
fetch /                                  "$HOME_F"
fetch "$BM_KEY_BOUNCE"                   "$BH_F"
fetch "$BM_KEY_SLIDE"                    "$BC_F"
has()  { grep -qF -- "$2" "$1"; }

KEY_PAGES="$BM_KEY_PAGES"

# --- the block reaches all three scored pages ---------------------------------
for pair in "/:$HOME_F" "$BM_KEY_BOUNCE:$BH_F" "$BM_KEY_SLIDE:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  if [ ! -s "$f" ]; then bad "$p returned nothing"; continue; fi
  if has "$f" 'id="trust"'; then ok "trust block renders on $p"
  else bad "trust block MISSING on $p (a scored key page)"; fi
done

# --- R84: the terms must be STATED on the page, not merely named and linked ---
# Trust signals is our weakest category (12.8 against a field of 14.8-15.6). A
# 2026-12-30 sweep found the content already written and published on /faq but not
# stated on the scored pages. Measured that day across all three key pages:
# "non-refundable" appeared 0 times, while the COI line, the weather policy and
# "balance collected at delivery" were already present -- so the deposit clause was
# the one real gap. Every sentence asserted here is VERBATIM from /faq; this gate
# exists to stop them being quietly reduced back to a link.
for pair in "/:$HOME_F" "$BM_KEY_BOUNCE:$BH_F" "$BM_KEY_SLIDE:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  [ -s "$f" ] || continue
  if has "$f" 'Your deposit is non-refundable, but can be applied to a future date'; then
    ok "cancellation terms stated on $p"
  else
    bad "$p only NAMES the cancellation policy -- the deposit clause is not stated"
  fi
  if has "$f" 'A Certificate of Insurance (COI) is available upon request.'; then
    ok "COI availability stated on $p"
  else
    bad "$p does not state that a COI is available on request"
  fi
done

# --- density: the two leaders say each of these 4-5x on their homepage --------
ins=$(grep -oi 'insur' "$HOME_F" | wc -l | tr -d ' ')
isp=$(grep -oi 'inspect' "$HOME_F" | wc -l | tr -d ' ')
[ "$ins" -ge 4 ] && ok "homepage says insur* ${ins}x (>=4)" || bad "homepage says insur* only ${ins}x, want >=4"
[ "$isp" -ge 4 ] && ok "homepage says inspect* ${isp}x (>=4)" || bad "homepage says inspect* only ${isp}x, want >=4"

# --- NAP, character for character as the State publishes it ------------------
for s in '113 North Barrick Way' 'Tonkawa, OK 74653' '(580) 308-9288' 'Bounce Man Rentals'; do
  if has "$HOME_F" "$s"; then ok "homepage carries NAP string: $s"
  else bad "homepage missing NAP string: $s"; fi
done

# --- the verified claims ------------------------------------------------------
if has "$HOME_F" 'Amusement%20Show%20Directory'; then ok "ODOL directory link present"; else bad "ODOL directory link missing"; fi
if has "$HOME_F" 'Oklahoma Department of Labor'; then ok "Department of Labor named"; else bad "Department of Labor not named"; fi
if has "$HOME_F" 'SC26042694'; then ok "insurance policy number present"; else bad "insurance policy number missing"; fi
if has "$HOME_F" '#3513925869'; then ok "LLC filing number present"; else bad "LLC filing number missing"; fi
if has "$HOME_F" 'Nehemiah Reese'; then ok "owner named"; else bad "owner not named (rubric: who runs the business)"; fi
for s in '$100,000 per person' '$250,000 per accident' '$1,000,000 aggregate'; do
  if has "$HOME_F" "$s"; then ok "limit stated exactly: $s"
  else bad "limit missing or reworded: $s"; fi
done

# --- policies and visible reviews (rubric items 3 and 4) ---------------------
for s in 'href="/terms"' 'href="/faq"' 'href="/reviews"'; do
  if has "$HOME_F" "$s"; then ok "policy/review link present: $s"
  else bad "link missing: $s"; fi
done

# --- the negative assertions, the ones that protect someone ------------------
for pair in "/:$HOME_F" "$BM_KEY_BOUNCE:$BH_F" "$BM_KEY_SLIDE:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  if grep -qi 'per occurrence' "$f"; then
    bad "$p says 'per occurrence' -- policy SC26042694 is \$1,000,000 AGGREGATE, not per occurrence"
  else
    ok "$p makes no per-occurrence claim"
  fi
done
if grep -qiE 'years (in business|of experience)|serving [A-Za-z ]+ since (19|20)[0-9]{2}' "$HOME_F"; then
  bad "homepage makes a tenure claim -- LLC is from March 2026, one season on the books"
else
  ok "homepage makes no tenure claim"
fi

# --- the pages still render -----------------------------------------------
for pair in "/:$HOME_F" "$BM_KEY_BOUNCE:$BH_F" "$BM_KEY_SLIDE:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT$p")
  if [ "$code" = "200" ]; then ok "$p -> 200"; else bad "$p -> $code"; fi
  if grep -qiE '<title>[^<]*error|Internal Server Error' "$f"; then
    bad "$p rendered an error page"
  else ok "$p rendered without an error page"; fi
done

# --- R91: no age band may claim an age a unit is not rated for ------------------
# homeChooser's third band read minAgeOf(u) >= 5 and was titled "Big kids, teens and adults".
# Measured 2026-12-30: that band held six units and THREE carried an upper age on their own
# label -- buccaneer-bay "5-13", the-gauntlet "5-15", pixel-quest "5-15 (150 lb max per
# rider)". A unit rated to 13 is not rated for adults. (The backlog item named two of the
# three; measuring found the third.)
#
# This asserts the CLAIM, not the roster: no card whose heading says "adult" may link a unit
# whose age_range sets an upper bound, and every linked unit must show its rated range beside
# it. Hardcoding "buccaneer-bay is capped" would pass forever after someone edits that row.
# The page and the fleet are read from the SAME container, so they cannot describe different
# fleets -- that was the R90 mistake.
cat > "$WORK/r91probe.py" <<'R91_PROBE_PY'
"""R91: no age band may claim an age a unit is not rated for.

Reads the rendered homepage, splits it into the chooser's band cards, and checks each card's
heading against the age_range of every unit it links -- both read from the SAME container, so
the page and the evidence can never describe different fleets (the R90 mistake).

Deliberately asserts no unit names and no ages. Hardcoding "buccaneer-bay is capped" would
pass forever after someone edits that row. The invariant is the claim, not the roster.
"""
import html
import json
import os
import re
import subprocess
import sys

PORT = sys.argv[1]
CONTAINER = os.environ.get("BM_GATE_NAME") or "bounceman-web-1"

page = subprocess.run(["curl", "-s", "-m", "25", "http://127.0.0.1:%s/" % PORT],
                      capture_output=True, text=True).stdout

NODE = (
    'const db=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});'
    'console.log(JSON.stringify(db.prepare("SELECT slug, age_range, category, status FROM equipment").all()))'
)
raw = subprocess.run(["docker", "exec", CONTAINER, "node", "-e", NODE],
                     capture_output=True, text=True).stdout.strip()
try:
    rows = {r["slug"]: r for r in json.loads(raw)}
except Exception as exc:
    print("R91 BROKEN PROBE: could not read the fleet (%s)" % exc)
    print("R91_BAD=1 R91_CARDS=0")
    sys.exit(0)


def is_all(r):
    return re.match(r"^\s*all\s*ages", str(r.get("age_range") or ""), re.I) is not None


def max_age(r):
    if is_all(r):
        return None
    m = re.match(r"^\s*(\d+)\s*-\s*(\d+)", str(r.get("age_range") or "").strip())
    return int(m.group(2)) if m else None


# SCOPE TO THE CHOOSER FIRST. The first version of this probe split on every <h3> in the
# page and reported ten "band cards" -- the featured-unit cards, the price-table headings and
# the add-ons table, none of which are bands and none of which show an age range. Ten FAIL
# lines about correct markup. The chooser is one section, so cut to it before looking at all.
MARK = "Which rental is right for your party?"
if MARK not in page:
    print("  R91 the age chooser is not on the homepage at all -- nothing to audit")
    print("R91_BAD=1 R91_CARDS=0")
    sys.exit(0)
chooser = page.split(MARK, 1)[1].split("</section>", 1)[0]

# Each band card is an <h3> heading followed by that card's own markup, up to the next card.
cards = []
parts = re.split(r'<h3[^>]*>(.*?)</h3>', chooser, flags=re.S)
for i in range(1, len(parts) - 1, 2):
    heading = re.sub(r"<[^>]+>", "", parts[i]).strip()
    body = parts[i + 1].split("<h3")[0]
    slugs = re.findall(r'href="/equipment/([a-z0-9\-]+)"', body)
    ranges = [html.unescape(x) for x in re.findall(r'\((all ages|ages [^)<]+)\)', body)]
    if slugs:
        cards.append({"heading": heading, "slugs": slugs, "ranges": ranges})

bad = 0
problems = []

if len(cards) < 4:
    bad += 1
    problems.append("found %d band cards on the homepage -- expected the chooser's bands; a "
                    "probe that sees no cards cannot catch an overclaim" % len(cards))

for c in cards:
    claims_adults = re.search(r"adult", c["heading"], re.I) is not None
    for s in c["slugs"]:
        r = rows.get(s)
        if r is None:
            bad += 1
            problems.append('card "%s" links /equipment/%s, which is not in the fleet'
                            % (c["heading"], s))
            continue
        if claims_adults and max_age(r) is not None:
            bad += 1
            problems.append('card "%s" claims adults but links %s, rated %r -- capped at %d'
                            % (c["heading"], s, r.get("age_range"), max_age(r)))
    # every linked unit must show its own rated range beside it
    shown = len(c["ranges"])
    if shown < len(c["slugs"]):
        bad += 1
        problems.append('card "%s" links %d units but shows only %d rated ranges -- a heading '
                        "without the evidence beside it can drift from the data"
                        % (c["heading"], len(c["slugs"]), shown))

# The capped big-kid units must still be reachable: the fix must not have deleted them.
capped = [s for s, r in rows.items()
          if r.get("status") == "available"
          and not re.match(r"^add[-_]ons$", str(r.get("category") or ""), re.I)
          and max_age(r) is not None]
listed = {s for c in cards for s in c["slugs"]}
missing = [s for s in capped if s not in listed]
if missing:
    bad += 1
    problems.append("capped units vanished from every band instead of being re-homed: %s"
                    % ", ".join(sorted(missing)))

for p in problems:
    print("  R91 " + p)
print("R91_BAD=%d R91_CARDS=%d" % (bad, len(cards)))
R91_PROBE_PY
R91OUT=$(BM_GATE_NAME="$NAME" python3 "$WORK/r91probe.py" "$PORT")
printf '%s\n' "$R91OUT" | grep '  R91 ' || true
R91BAD=$(printf '%s\n' "$R91OUT" | sed -n 's/.*R91_BAD=\([0-9]*\).*/\1/p')
R91CARDS=$(printf '%s\n' "$R91OUT" | sed -n 's/.*R91_CARDS=\([0-9]*\).*/\1/p')
if [ -z "$R91BAD" ]; then
  bad "the age-band probe produced no verdict -- treat as broken, not as a pass"
elif [ "$R91BAD" = "0" ]; then
  ok "all $R91CARDS age bands claim only ages their units are rated for"
else
  bad "$R91BAD age-band claim problem(s) on the homepage (each named above)"
fi

# --- R92: clearance arithmetic must respect inches; no unit may fall out of every band ---
# The space answer read /(\d+(?:\.\d+)?)\s*(?:ft|')/gi, which matches the feet and walks past
# the inches. Measured 2026-12-30: TWO available units carry inches -- the-gauntlet
# "38'L x 10'2\"W x 13'6\"H" and mini-castle-bounce-slide "15'4\"L x 11'W x 7'7\"H" -- so the
# page told a customer to allow 9 feet of overhead for a unit 7 ft 7 in tall and 15 for one
# 13 ft 6 in tall. The error ran in the ONE DIRECTION THAT MATTERS: clearance advice that is
# short is the kind a branch finds. (The backlog item named one of the two; measuring found both.)
#
# Both halves are recomputed from each unit's own stored dimensions, so the assertion cannot go
# stale when a row is corrected. Hardcoding "the-gauntlet needs 16 feet" would pass forever.
cat > "$WORK/r92probe.py" <<'R92_PROBE_PY'
"""R92: the clearance arithmetic must respect inches, and no unit may fall out of every band.

Both halves are checked against the DATABASE, not against hardcoded numbers: the probe parses
each unit's own `dimensions` string with its own feet-and-inches reader and recomputes what the
page ought to say. Hardcoding "the-gauntlet needs 16 feet overhead" would pass forever after
someone corrects that row.
"""
import html
import json
import math
import os
import re
import subprocess
import sys

PORT = sys.argv[1]
CONTAINER = os.environ.get("BM_GATE_NAME") or "bounceman-web-1"

NODE = (
    'const db=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});'
    'console.log(JSON.stringify(db.prepare("SELECT slug, dimensions, age_range, category, status FROM equipment").all()))'
)
raw = subprocess.run(["docker", "exec", CONTAINER, "node", "-e", NODE],
                     capture_output=True, text=True).stdout.strip()
try:
    rows = json.loads(raw)
except Exception as exc:
    print("  R92 BROKEN PROBE: could not read the fleet (%s)" % exc)
    print("R92_BAD=1 R92_UNITS=0")
    sys.exit(0)

DIM_RE = re.compile(r'(\d+(?:\.\d+)?)\s*(?:ft\b|\')\s*(?:(\d+(?:\.\d+)?)\s*(?:in\b|"|\u201d))?', re.I)


def dim_feet(s):
    out = []
    for m in DIM_RE.finditer(str(s or "").strip()):
        out.append(float(m.group(1)) + (float(m.group(2)) / 12 if m.group(2) else 0.0))
    return out


def is_addon(c):
    return re.match(r"^add[-_]ons$", str(c or ""), re.I) is not None


bad = 0
problems = []
checked = 0

fleet = [r for r in rows if r.get("status") == "available" and not is_addon(r.get("category"))]
if len(fleet) < 10:
    bad += 1
    problems.append("the fleet came back as %d units -- a clearance audit over almost nothing "
                    "is not an audit" % len(fleet))

for r in fleet:
    dims = dim_feet(r.get("dimensions"))
    if len(dims) < 2:
        continue  # the page deliberately omits the space answer; nothing to check
    checked += 1
    page = subprocess.run(["curl", "-s", "-m", "25",
                           "http://127.0.0.1:%s/equipment/%s" % (PORT, r["slug"])],
                          capture_output=True, text=True).stdout
    text = html.unescape(re.sub(r"<[^>]+>", " ", page))
    text = re.sub(r"\s+", " ", text)
    want_l, want_w = math.ceil(dims[0] + 10), math.ceil(dims[1] + 10)
    m = re.search(r"Allow about (\d+) by (\d+) feet", text)
    if not m:
        bad += 1
        problems.append("%s states its dimensions as %r but the page carries no footprint "
                        "figure at all" % (r["slug"], r.get("dimensions")))
        continue
    got_l, got_w = int(m.group(1)), int(m.group(2))
    if (got_l, got_w) != (want_l, want_w):
        bad += 1
        problems.append("%s %r -> page says allow %d by %d feet, the stored dimensions give "
                        "%d by %d" % (r["slug"], r.get("dimensions"), got_l, got_w, want_l, want_w))
    if len(dims) >= 3:
        want_h = math.ceil(dims[2] + 2)
        mh = re.search(r"roughly (\d+) feet of overhead clearance", text)
        if not mh:
            bad += 1
            problems.append("%s is %.2f ft tall but the page states no overhead clearance"
                            % (r["slug"], dims[2]))
        elif int(mh.group(1)) != want_h:
            bad += 1
            problems.append("%s %r is %.2f ft tall -> page says allow %s feet overhead, the "
                            "stored height needs %d. Clearance advice that is SHORT is the kind "
                            "a branch finds."
                            % (r["slug"], r.get("dimensions"), dims[2], mh.group(1), want_h))

# --- the other half of R92: no available unit may fall out of every age band --------
page = subprocess.run(["curl", "-s", "-m", "25", "http://127.0.0.1:%s/" % PORT],
                      capture_output=True, text=True).stdout
MARK = "Which rental is right for your party?"
if MARK not in page:
    bad += 1
    problems.append("the age chooser is not on the homepage, so band coverage cannot be checked")
else:
    chooser = page.split(MARK, 1)[1].split("</section>", 1)[0]
    cards = re.split(r"<h3[^>]*>", chooser)[1:]
    seen = {}
    for c in cards:
        for s in re.findall(r'href="/equipment/([a-z0-9\-]+)"', c):
            seen[s] = seen.get(s, 0) + 1
    for r in fleet:
        n = seen.get(r["slug"], 0)
        if n != 1:
            bad += 1
            problems.append("%s (age_range %r) appears in %d bands -- every available unit must "
                            "appear in exactly one" % (r["slug"], r.get("age_range"), n))

for p in problems:
    print("  R92 " + p)
print("R92_BAD=%d R92_UNITS=%d" % (bad, checked))
R92_PROBE_PY
R92OUT=$(BM_GATE_NAME="$NAME" python3 "$WORK/r92probe.py" "$PORT")
printf '%s\n' "$R92OUT" | grep '  R92 ' || true
R92BAD=$(printf '%s\n' "$R92OUT" | sed -n 's/.*R92_BAD=\([0-9]*\).*/\1/p')
R92N=$(printf '%s\n' "$R92OUT" | sed -n 's/.*R92_UNITS=\([0-9]*\).*/\1/p')
if [ -z "$R92BAD" ]; then
  bad "the clearance probe produced no verdict -- treat as broken, not as a pass"
elif [ "${R92N:-0}" -lt 5 ]; then
  bad "the clearance probe audited ${R92N:-0} units -- expected every unit that states dimensions"
elif [ "$R92BAD" = "0" ]; then
  ok "clearance figures on all $R92N dimensioned units match their stored dimensions, inches included"
else
  bad "$R92BAD clearance or band-coverage problem(s) (each named above)"
fi

# --- R93: no page may claim a period is busy that the bookings contradict ----------
# "May and June graduation weekends book early" appeared on every equipment page, and
# "Graduation weekends in May and June are our busiest dates" on the graduation landing page.
# Measured 2026-12-30 across 73 non-cancelled bookings: ZERO mention graduation in any field,
# and May and June hold 8 between them (11.0%) -- the two thinnest months with any volume at
# all, against August's 22. The claim was not unbacked, it was BACKWARDS: it told customers to
# book early for the quietest part of the season.
#
# This asserts the claim against the DATA, not a banned phrase. A phrase ban is defeated by a
# reword, and a reword is exactly what a well-meaning edit produces. Ranges are judged on the
# range total and point claims on the months they name, which is why "peak season (May through
# September)" stands at 10.8 bookings/month while "May and June are our busiest" fails at 4.0.
cat > "$WORK/r93probe.py" <<'R93_PROBE_PY'
"""R93: no page may claim a period is busy that the bookings table says is quiet.

Asserts the CLAIM AGAINST THE DATA rather than banning a phrase. A phrase ban is defeated by a
reword -- and the reword is exactly what a well-meaning edit produces. This instead finds every
sentence on every public page that pairs a named period with a scarcity word, works out which
months that period covers, and compares that period's bookings-per-month against the mean
across the months the business actually operates in.

  "peak season (May through September)"   -> 54 bookings / 5 months = 10.8  PASSES (mean 9.1)
  "May and June are our busiest dates"    ->  8 bookings / 2 months =  4.0  FAILS
  "spring and summer"                     -> 44 / 6 months          =  7.3  FAILS
  "summer"                                -> 40 / 3 months          = 13.3  PASSES

A RANGE is judged on the range's total, a point claim on the months it names: that is the whole
discrimination, and it is why "May through September" can stand while "May and June are our
busiest" cannot. Month names are matched CASE-SENSITIVELY so the modal verb "may" is not read
as the month.
"""
import html
import json
import os
import re
import subprocess
import sys

PORT = sys.argv[1]
CONTAINER = os.environ.get("BM_GATE_NAME") or "bounceman-web-1"

MONTHS = ["January", "February", "March", "April", "May", "June",
          "July", "August", "September", "October", "November", "December"]
SEASONS = {"spring": [3, 4, 5], "summer": [6, 7, 8], "fall": [9, 10, 11],
           "autumn": [9, 10, 11], "winter": [12, 1, 2]}
SCARCITY = re.compile(
    r"busiest|busy season|peak season|book(?:s|ed)?\s+(?:early|fast|out)|"
    r"fill(?:s|ing)?\s+up|fills\s+fast|sell(?:s)?\s+out|in\s+high\s+demand",
    re.I)

NODE = (
    'const db=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});'
    'const r=db.prepare("SELECT event_date, status FROM bookings").all();'
    'const e=db.prepare("SELECT slug, status FROM equipment").all();'
    'const p=require("/app/lib/public-pages.js");'
    'console.log(JSON.stringify({bookings:r, equipment:e,'
    ' pages:(p.PUBLIC_PAGES||[]).map(function(x){return x.loc})}))'
)
raw = subprocess.run(["docker", "exec", CONTAINER, "node", "-e", NODE],
                     capture_output=True, text=True).stdout.strip()
try:
    data = json.loads(raw)
except Exception as exc:
    print("  R93 BROKEN PROBE: could not read bookings or the page list (%s)" % exc)
    print("R93_BAD=1 R93_PAGES=0")
    sys.exit(0)

by_month = {}
for b in data["bookings"]:
    if str(b.get("status") or "").lower() == "cancelled":
        continue
    m = re.match(r"^(\d{4})-(\d{2})-", str(b.get("event_date") or ""))
    if m:
        k = int(m.group(2))
        by_month[k] = by_month.get(k, 0) + 1

# PUBLIC_PAGES DOES NOT LIST THE EQUIPMENT DETAIL PAGES, and the first version of this probe
# therefore could not see unitSpecProse() -- the very function the audited claim lives in. The
# mutation run proved it: restoring "May and June graduation weekends book early" to every
# equipment page produced ZERO findings, because the probe never fetched one. A gate that
# cannot see the surface a claim is on is not a gate for that claim.
pages = [p for p in data["pages"] if p]
pages += ["/equipment/" + e["slug"] for e in data.get("equipment", [])
          if e.get("status") == "available"]
bad = 0
problems = []

if not by_month or len(pages) < 10:
    bad += 1
    problems.append("read %d booked months and %d pages -- a seasonality audit over nothing is "
                    "not an audit" % (len(by_month), len(pages)))
    print("  R93 " + problems[-1])
    print("R93_BAD=%d R93_PAGES=%d" % (bad, len(pages)))
    sys.exit(0)

# The baseline is the mean across the months the business actually operates in, not across all
# twelve: judging an 8-month season against a 12-month mean would pass almost anything.
mean = sum(by_month.values()) / float(len(by_month))


def months_named(sentence):
    """The set of month numbers a sentence names, ranges expanded."""
    found = set()
    idx = [(m.start(), MONTHS.index(m.group(1)) + 1)
           for m in re.finditer(r"\b(" + "|".join(MONTHS) + r")\b", sentence)]
    for pos, num in idx:
        found.add(num)
    # "A through B" / "A to B" / "A-B"
    for m in re.finditer(r"\b(" + "|".join(MONTHS) + r")\b\s*(?:through|to|\-|\u2013)\s*\b("
                         + "|".join(MONTHS) + r")\b", sentence):
        a, b = MONTHS.index(m.group(1)) + 1, MONTHS.index(m.group(2)) + 1
        k = a
        while True:
            found.add(k)
            if k == b:
                break
            k = 1 if k == 12 else k + 1
    for name, ms in SEASONS.items():
        if re.search(r"\b" + name + r"\b", sentence, re.I):
            found.update(ms)
    return found


for loc in pages:
    page = subprocess.run(["curl", "-s", "-m", "25", "http://127.0.0.1:%s%s" % (PORT, loc)],
                          capture_output=True, text=True).stdout
    body = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", page, flags=re.S | re.I)
    # INSERT SENTENCE BOUNDARIES AT BLOCK TAGS BEFORE STRIPPING. Without this, a heading, the
    # list under it and the paragraph after it merge into one "sentence", so a scarcity word in
    # the heading is tested against months three paragraphs away -- which is how the first run
    # quoted "Great for Stillwater's Busy Event Season OSU campus and Greek chapter events..."
    # as if it were a sentence. The verdict happened to be right and the quote was nonsense;
    # next time it would be a false positive. Same class of bug as the /delivery "freeout".
    body = re.sub(r"</?(p|div|li|ul|ol|h[1-6]|section|br|tr|td)\b[^>]*>", ". ", body, flags=re.I)
    text = html.unescape(re.sub(r"<[^>]+>", " ", body))
    text = re.sub(r"\s*\.(?:\s*\.)+", ". ", text)
    text = re.sub(r"\s+", " ", text)
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        if not SCARCITY.search(sentence):
            continue
        ms = months_named(sentence)
        if not ms:
            continue  # a scarcity claim naming no period -- nothing to check it against
        total = sum(by_month.get(k, 0) for k in ms)
        per = total / float(len(ms))
        if per < mean:
            bad += 1
            problems.append('%s claims a busy period the bookings contradict: %.1f bookings per '
                            'month across the months it names, against a %.1f mean -- "%s"'
                            % (loc, per, mean, sentence.strip()[:150]))

for p in problems:
    print("  R93 " + p)
print("R93_BAD=%d R93_PAGES=%d" % (bad, len(pages)))
R93_PROBE_PY
R93OUT=$(BM_GATE_NAME="$NAME" python3 "$WORK/r93probe.py" "$PORT")
printf '%s\n' "$R93OUT" | grep '  R93 ' || true
R93BAD=$(printf '%s\n' "$R93OUT" | sed -n 's/.*R93_BAD=\([0-9]*\).*/\1/p')
R93P=$(printf '%s\n' "$R93OUT" | sed -n 's/.*R93_PAGES=\([0-9]*\).*/\1/p')
if [ -z "$R93BAD" ]; then
  bad "the seasonality probe produced no verdict -- treat as broken, not as a pass"
elif [ "${R93P:-0}" -lt 30 ]; then
  bad "the seasonality probe swept ${R93P:-0} pages -- expected the 29 public pages PLUS every available equipment page. The first version omitted the equipment pages and so could not see the very claim this item is about."
elif [ "$R93BAD" = "0" ]; then
  ok "no busy-period claim across $R93P public pages is contradicted by the bookings table"
else
  bad "$R93BAD busy-period claim(s) the bookings contradict (each named above)"
fi

echo "TRUST_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
