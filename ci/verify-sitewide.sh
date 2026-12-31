#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# S5 gate: the 15% site-wide bucket.
#
# This is the one scored area with NO guesswork about scope. The methodology names what it
# reads -- "about, FAQ, pricing, booking and policy pages, contact details, reviews,
# service area and machine-readable files such as robots.txt and the sitemap" -- and that
# maps exactly onto the ten non-key URLs BestBounceBizBot/2.2 actually requested, which are
# in /var/log/nginx/access.log for 30/Nov/2026:08:56.
#
# The NAP assertions matter because S1 made BM_NAP the single source of truth for name,
# address and phone, and these ten pages had never been checked against it. llms.txt was
# the gap: it carried the phone but no business name and no street address, and its Website
# line lacked the trailing slash the canonical has -- the same inconsistency S4 fixed in
# the LocalBusiness schema.
#
# NO pipefail: grep -q plus pipefail turns a match into a failed pipeline (verify-trust).
set -u

PORT=3283
NAME=bm-sitewide-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-sitewide-work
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
  -e JWT_SECRET="throwaway-$(date +%s)" \
  -e SARAH_API_KEY=gate-not-a-real-key -e BANK_SYNC_API_KEY=gate-not-a-real-key \
  "$IMG" >/dev/null || { echo "BROKEN GATE: container would not start"; exit 1; }
for _ in $(seq 1 40); do curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/" && break; sleep 1; done
if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
  echo "BROKEN GATE: container not running"; docker logs "$NAME" 2>&1 | tail -10; exit 1
fi

get() { curl -s --max-time 25 "http://127.0.0.1:$PORT$1" -o "$2"; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT$1"; }
has() { grep -qF -- "$2" "$1"; }

# The single source of truth, as BM_NAP spells it.
PHONE='(580) 308-9288'
STREET='113 North Barrick Way'
CITYZIP='Tonkawa, OK 74653'
BNAME='Bounce Man Rentals'

. "$(dirname "$0")/key-pages.sh" || { echo "BROKEN GATE: ci/key-pages.sh is missing"; exit 1; }
PAGES="/about /faq /packages /privacy /contact /reviews /delivery /booking $BM_FORMER_KEY"

# ---- the eight HTML pages the rubric names -----------------------------------
for p in $PAGES; do
  f="$WORK/$(echo "$p" | tr / _).html"
  c=$(code "$p"); get "$p" "$f"
  [ "$c" = "200" ] && ok "$p -> 200" || { bad "$p -> $c"; continue; }
  if grep -qiE '<title>[^<]*error|Internal Server Error|while compiling' "$f"; then
    bad "$p rendered an error page"; continue
  fi
  n=$(grep -c 'rel="canonical"' "$f")
  [ "$n" = "1" ] && ok "$p has exactly one canonical" || bad "$p has $n canonical tags"
  miss=''
  has "$f" "$PHONE"   || miss="$miss phone"
  has "$f" "$STREET"  || miss="$miss street"
  has "$f" "$CITYZIP" || miss="$miss city/zip"
  has "$f" "$BNAME"   || miss="$miss name"
  if [ -z "$miss" ]; then ok "$p carries the full NAP as BM_NAP spells it"
  else bad "$p is missing from its NAP:$miss"; fi
done

# ---- service area, on the pages that should carry it -------------------------
for p in /delivery /about /contact; do
  f="$WORK/$(echo "$p" | tr / _).html"
  if grep -qi 'kay county' "$f"; then ok "$p states the service area"
  else bad "$p does not state the service area"; fi
done

# ---- robots.txt --------------------------------------------------------------
get /robots.txt "$WORK/robots.txt"
[ "$(code /robots.txt)" = "200" ] && ok "/robots.txt -> 200" || bad "/robots.txt is not 200"
grep -qE '^Sitemap: ' "$WORK/robots.txt" && ok "robots.txt points at the sitemap" \
  || bad "robots.txt has no Sitemap line"
grep -qE '^Allow: /' "$WORK/robots.txt" && ok "robots.txt allows crawling" \
  || bad "robots.txt has no Allow: /"

# ---- sitemap.xml -------------------------------------------------------------
get /sitemap.xml "$WORK/sitemap.xml"
LOCS=$(grep -c '<loc>' "$WORK/sitemap.xml")
MODS=$(grep -c '<lastmod>' "$WORK/sitemap.xml")
[ "$LOCS" -gt 0 ] && ok "sitemap lists $LOCS urls" || bad "sitemap lists nothing"
[ "$LOCS" = "$MODS" ] && ok "every sitemap url carries a lastmod ($MODS/$LOCS)" \
  || bad "only $MODS of $LOCS sitemap urls carry a lastmod"
has "$WORK/sitemap.xml" "<loc>$BASE/</loc>" \
  && ok "sitemap lists the canonical homepage form" \
  || bad "sitemap does not list $BASE/ -- it disagrees with the canonical"
# a redirecting url has no business in a sitemap (the /service-areas -> /delivery 301)
if has "$WORK/sitemap.xml" "<loc>$BASE/service-areas</loc>"; then
  bad "sitemap lists /service-areas, which 301s to /delivery"
else ok "sitemap lists no redirecting url"; fi

# ---- llms.txt: the file that was missing the NAP ----------------------------
get /llms.txt "$WORK/llms.txt"
[ "$(code /llms.txt)" = "200" ] && ok "/llms.txt -> 200" || bad "/llms.txt is not 200"
for pair in "$PHONE:phone" "$STREET:street" "$CITYZIP:city/zip" "$BNAME:business name"; do
  v="${pair%:*}"; lbl="${pair##*:}"
  has "$WORK/llms.txt" "$v" && ok "llms.txt carries the $lbl" \
    || bad "llms.txt is missing the $lbl -- an answer engine reads this file"
done
has "$WORK/llms.txt" "Website: $BASE/" \
  && ok "llms.txt Website line matches the canonical (trailing slash)" \
  || bad "llms.txt Website line does not match the canonical form"
has "$WORK/llms.txt" "Oklahoma Department of Labor" \
  && ok "llms.txt carries the ODOL registration" \
  || bad "llms.txt does not mention the ODOL registration"

# --- R75: ONE outlet distance, site-wide ---------------------------------------
# The site published 50 feet on /faq and every unit page while /delivery, /terms and the
# AI answer said 100 -- same outlet, two numbers. The rubric scores consistency, and a
# customer reading both pages just sees the business contradict itself. Decided
# 2026-12-30: standardise on 50, because of the two published figures only the shorter
# cannot strand a crew on a driveway. Source of truth is OUTLET_FEET in lib/helpers.js.
# The WATER hookup is a DIFFERENT requirement and legitimately stays at 100 feet, so it
# is excluded by name rather than by hoping no line mentions both.
OUTLET_SRC=$(cd /opt/bounceman && node -e 'process.stdout.write(String(require("./lib/helpers").OUTLET_FEET))' 2>/dev/null)
if [ "$OUTLET_SRC" = "50" ]; then
  ok "lib/helpers.js OUTLET_FEET is the decided 50"
else
  bad "OUTLET_FEET is '$OUTLET_SRC', not the decided 50 -- the single source moved"
fi
OUTLET_ODD=$(cd /opt/bounceman && python3 -c '
import re, sys
pat = re.compile(r"within (?:about )?([0-9]+) ?(?:feet|ft)", re.I)
files = ["views/public/faq.ejs","views/public/equipment-detail.ejs","views/public/delivery.ejs",
         "views/public/terms.ejs","lib/helpers.js","routes/public.js"]
bad = []
for f in files:
    try: txt = open(f, encoding="utf-8").read()
    except OSError: continue
    for n, line in enumerate(txt.split("\n"), 1):
        if "water" in line.lower():
            continue
        for m in pat.finditer(line):
            if m.group(1) != "50":
                bad.append("%s:%d says %s feet" % (f, n, m.group(1)))
print("; ".join(bad))
' 2>/dev/null)
if [ -z "$OUTLET_ODD" ]; then
  ok "every power-outlet distance in views/lib/routes states 50 feet"
else
  bad "conflicting outlet distance -- $OUTLET_ODD"
fi
# the water requirement must NOT have been swept up by the standardisation
if grep -qF 'water hookup within 100 feet' /opt/bounceman/views/public/booking/step3-details.ejs; then
  ok "the water-hookup distance is untouched at 100 feet"
else
  bad "the water-hookup distance changed -- it is a different requirement from the outlet"
fi

# --- R86: the trust strip and breadcrumb on EVERY public page --------------------
# Site-wide scored 78.01 against #3 Sunshine's 91.29, and every item from R55 on had aimed
# at the 85% key pages. Measured 2026-12-30: NOT ONE of the eight non-key public pages
# carried the trust strip or a BreadcrumbList, while the key-shaped page carried both.
#
# EXACTLY ONE is the assertion, not "at least one", and that is the whole point. The layout
# emits both unless the page sets trustStripInBody / breadcrumbInBody, and a flag is
# something a future page can forget. Asserting exactly one catches a forgotten flag (zero)
# and a stale flag or a second emitter (two) with the same check. Counted with grep -o, not
# grep -c: grep -c counts LINES, and two strips on one line would read as one.
for p in /about /contact /faq /packages /booking /delivery /privacy /reviews / "$BM_KEY_BOUNCE" "$BM_KEY_SLIDE"; do
  SWF="$WORK/sw$(printf '%s' "$p" | tr -c 'a-zA-Z0-9' '_').html"
  code=$(curl -s -o "$SWF" -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT$p")
  if [ "$code" != "200" ]; then bad "$p returned $code -- cannot audit a page that does not serve"; continue; fi
  nt=$(grep -o 'id="trust"' "$SWF" | wc -l)
  [ "$nt" -eq 1 ] && ok "$p carries exactly one trust strip" \
    || bad "$p has $nt trust strips -- want exactly 1 (0 = a page the layout missed, 2 = a stale trustStripInBody)"
  # The homepage is the breadcrumb root, so it correctly has none: a crumb of Home > Home
  # would be noise. Every other page must carry exactly one.
  nb=$(grep -o 'BreadcrumbList' "$SWF" | wc -l)
  if [ "$p" = "/" ]; then
    [ "$nb" -eq 0 ] && ok "/ has no breadcrumb, which is right for the root" \
      || bad "/ emits $nb BreadcrumbList -- the root is its own crumb"
  else
    [ "$nb" -eq 1 ] && ok "$p carries exactly one BreadcrumbList" \
      || bad "$p has $nb BreadcrumbList -- want exactly 1"
  fi
done

# The breadcrumb leaf is taken from the page's own <title>, so it can never drift from what
# the page calls itself. Assert that linkage directly rather than trusting the helper.
for p in /about /privacy /reviews; do
  SWF="$WORK/sw$(printf '%s' "$p" | tr -c 'a-zA-Z0-9' '_').html"
  [ -s "$SWF" ] || continue
  LEAF=$(python3 - "$SWF" <<'R86_LEAF_PY'
import sys, re, json, html
h = open(sys.argv[1], encoding="utf-8", errors="replace").read()
leaf = ""
for m in re.finditer(r'<script[^>]*application/ld\+json[^>]*>(.*?)</script>', h, re.S | re.I):
    try:
        b = json.loads(m.group(1))
    except Exception:
        continue
    if isinstance(b, dict) and b.get("@type") == "BreadcrumbList":
        els = b.get("itemListElement") or []
        if len(els) == 2:
            leaf = els[1].get("name", "")
ti = re.search(r"<title>(.*?)</title>", h, re.S | re.I)
title = html.unescape(ti.group(1)).strip() if ti else ""
head = re.split(r"\s+[|\u2013\u2014-]\s+", title)[0].strip()
print("1" if leaf and leaf == head else "0", leaf.replace(" ", "_") or "NONE")
R86_LEAF_PY
)
  set -- $LEAF
  if [ "${1:-0}" = "1" ]; then ok "$p breadcrumb leaf matches its own title: ${2:-}"
  else bad "$p breadcrumb leaf ${2:-NONE} does not match the start of its <title>"; fi
done

# --- R95: /contact must carry real depth, and its delivery figures must match the data ------
# /contact was 689 words against a key page's 2,203 and said nothing about where we deliver.
# The depth added is the service area and the five questions asked before a call -- every
# figure derived from DELIVERY_TOWNS, the object /delivery and its map already render from, so
# a town moving tier updates this page too rather than leaving a stale number behind.
#
# THIS ASSERTS THE FIGURES, NOT A WORD COUNT. A word floor is the one thing the item forbids
# chasing: "a page that reaches 1,950 words by repeating itself scores worse", and R86 refused
# to pad this same page from 409 words to a 1,950 floor. So it recomputes each tier's UNIQUE
# town count and farthest mile from the data and requires the page to state those, requires
# every free-tier town to be named, requires the visible Q&A count to equal the FAQPage
# mainEntity count, and requires no skipped heading level.
cat > "$WORK/r95probe.py" <<'R95_PROBE_PY'
"""R95: /contact must carry real depth whose delivery figures match DELIVERY_TOWNS.

Asserts the CLAIM against the data, not a word count. A word floor is the one thing the item
forbids chasing ("a page that reaches 1,950 words by repeating itself scores worse"), so this
checks instead that:
  1. every town-count and farthest-mile figure the page states equals the UNIQUE count and max
     distance in the delivery data that /delivery renders from,
  2. every free-tier town is actually named on the page,
  3. the visible Q&A count equals the FAQPage mainEntity count (schema without matching visible
     copy is against Google's own structured-data guidelines), and
  4. the page skips no heading level.
"""
import html
import json
import os
import re
import subprocess
import sys

PORT = sys.argv[1]
CONTAINER = os.environ.get("BM_GATE_NAME") or "bounceman-web-1"

page = subprocess.run(["curl", "-s", "-m", "25", "http://127.0.0.1:%s/contact" % PORT],
                      capture_output=True, text=True).stdout

NODE = ('const p=require("/app/routes/public.js");'
        'console.log("x")')
raw = subprocess.run(
    ["docker", "exec", CONTAINER, "node", "-e",
     'const s=require("fs").readFileSync("/app/routes/public.js","utf8");'
     'const m=s.match(/const DELIVERY_TOWNS\\s*=\\s*(\\{[\\s\\S]*?\\n\\});/);'
     'if(!m){console.log("NOFIND");process.exit(0)}'
     'console.log(JSON.stringify(eval("("+m[1]+")")))'],
    capture_output=True, text=True).stdout.strip()

bad = 0
problems = []


def fail(msg):
    global bad
    bad += 1
    problems.append(msg)


if not page or len(page) < 2000:
    fail("could not fetch /contact from the gate container (%d bytes)" % len(page))
    print("  R95 " + problems[0])
    print("R95_BAD=%d R95_QA=0 R95_WORDS=0" % bad)
    sys.exit(0)

try:
    towns = json.loads(raw)
except Exception:
    towns = None

if not towns:
    fail("could not read DELIVERY_TOWNS from the container -- a gate that cannot see the data "
         "cannot check a figure derived from it")
else:
    # UNIQUE by town name: DELIVERY_TOWNS is keyed by ZIP, so Ponca City appears three times in
    # the free tier and Enid twice in the $95 one. The tier notes on /delivery say Twelve /
    # Seven / Sixteen, which are the unique counts, and this page must agree with those.
    def uniq(fee):
        seen, out = set(), []
        for t in towns.get(fee, []):
            n = (t or {}).get("n")
            if n and n not in seen:
                seen.add(n)
                out.append(t)
        return out

    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", page, flags=re.S | re.I)
    text = re.sub(r"</?(p|div|li|ul|ol|h[1-6]|section|br|tr|td)\b[^>]*>", ". ", text, flags=re.I)
    text = html.unescape(re.sub(r"<[^>]+>", " ", text))
    text = re.sub(r"\s*\.(?:\s*\.)+", ". ", text)
    text = re.sub(r"\s+", " ", text)

    NUMWORD = {0: "zero", 1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six",
               7: "seven", 8: "eight", 9: "nine", 10: "ten", 11: "eleven", 12: "twelve",
               13: "thirteen", 14: "fourteen", 15: "fifteen", 16: "sixteen", 17: "seventeen"}

    for fee, label in (("0", "free"), ("60", "$60"), ("95", "$95")):
        lst = uniq(fee)
        if not lst:
            fail("the %s tier is empty in DELIVERY_TOWNS -- nothing to check" % label)
            continue
        n = len(lst)
        far = max(int(float(t.get("mi") or 0)) for t in lst)
        # the page must state this tier's own count, as a numeral or a word
        if not re.search(r"\b%d\b\s+towns?" % n, text) and NUMWORD.get(n, "~") not in text.lower():
            fail("/contact does not state the %s tier's town count of %d; DELIVERY_TOWNS has %d "
                 "unique towns there" % (label, n, n))
        if not re.search(r"\b%d\b\s*miles" % far, text):
            fail("/contact does not state %d miles, the farthest town in the %s tier"
                 % (far, label))

    # NO CONTRADICTORY FIGURE ANYWHERE ON THE PAGE. The must-state check above is satisfied by
    # the right number appearing ANYWHERE, so when the mutation run hardcoded "11 towns" into
    # the service-area card the gate reported zero findings -- the Q&A answer below it still
    # said 12, which satisfied the check while the page contradicted itself in two places. A
    # figure that is merely present is not a figure that is right. So: every "<N> towns" and
    # every "<N> miles" the page states must be a real figure from the data.
    valid_counts = {len(uniq(f)) for f in ("0", "60", "95") if uniq(f)}
    for m in re.finditer(r"\b(\d+)\s+towns?\b", text):
        if int(m.group(1)) not in valid_counts:
            fail("/contact states %s towns, which matches no tier in the data (%s)"
                 % (m.group(1), ", ".join(str(c) for c in sorted(valid_counts))))
    valid_miles = {int(float(t.get("mi") or 0)) for f in ("0", "60", "95") for t in uniq(f)}
    for m in re.finditer(r"\b(\d+)\s*miles\b", text):
        if int(m.group(1)) not in valid_miles:
            fail("/contact states %s miles, which is no town's distance in the data"
                 % m.group(1))

    # EVERY TIER'S TOWNS, NOT ONLY THE FREE ONE. Checking just the free tier passed the
    # mutation that stripped the town list out of all three service-area cards, because the
    # Q&A answer below still names the twelve free towns -- while the $60 and $95 cards were
    # left claiming "7 towns" and "16 towns" and naming none of them. A page that states a
    # count owes the reader the names behind it.
    for fee, label in (("0", "free"), ("60", "$60"), ("95", "$95")):
        missing = [t["n"] for t in uniq(fee) if t["n"].lower() not in text.lower()]
        if missing:
            fail("/contact states the %s tier's town count but omits %d of its towns: %s"
                 % (label, len(missing), ", ".join(missing)))

# visible Q&A vs FAQPage parity.
# SCOPED TO THE Q&A SECTION. Counting every <h3> on the page that ends in "?" also counted the
# "Need a Quick Quote?" CTA card label, reporting 6 visible against 5 declared and reading like
# a schema defect when the markup was correct -- the same instrument bug as R91's probe, which
# split on every <h3> in the homepage and called ten unrelated cards "band cards". The section
# is located by its own heading, and its absence FAILS LOUDLY rather than passing on zero.
QA_HEADING = "Questions people ask before they call"
if QA_HEADING not in page:
    fail("/contact no longer carries the %r section -- the Q&A parity check has nothing to "
         "audit, which is a failure and not a pass" % QA_HEADING)
    qa_html = ""
else:
    qa_html = page.split(QA_HEADING, 1)[1].split("</section>", 1)[0]
visible = len(re.findall(r"<h3[^>]*>[^<]*\?</h3>", qa_html, re.I))
schema_n = 0
for m in re.finditer(r'<script type="application/ld\+json">(.*?)</script>', page, re.S):
    try:
        obj = json.loads(m.group(1))
    except Exception:
        continue
    if isinstance(obj, dict) and obj.get("@type") == "FAQPage":
        schema_n += len(obj.get("mainEntity") or [])
if schema_n == 0:
    fail("/contact emits no FAQPage schema")
elif visible != schema_n:
    fail("/contact renders %d visible question headings but declares %d in FAQPage -- schema "
         "with no matching visible copy is against Google's structured-data guidelines"
         % (visible, schema_n))

# heading order: no skipped level
levels = [int(m.group(1)) for m in re.finditer(r"<h([1-6])\b", page, re.I)]
prev = 0
for lv in levels:
    if prev and lv > prev + 1:
        fail("/contact skips a heading level: h%d follows h%d" % (lv, prev))
        break
    prev = lv

words = len(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", re.sub(
    r"<(script|style)[^>]*>.*?</\1>", " ", page, flags=re.S | re.I))).split())

for p in problems:
    print("  R95 " + p)
print("R95_BAD=%d R95_QA=%d R95_WORDS=%d" % (bad, schema_n, words))
R95_PROBE_PY
R95OUT=$(BM_GATE_NAME="$NAME" python3 "$WORK/r95probe.py" "$PORT")
printf '%s\n' "$R95OUT" | grep '  R95 ' || true
R95BAD=$(printf '%s\n' "$R95OUT" | sed -n 's/.*R95_BAD=\([0-9]*\).*/\1/p')
R95QA=$(printf '%s\n' "$R95OUT" | sed -n 's/.*R95_QA=\([0-9]*\).*/\1/p')
R95W=$(printf '%s\n' "$R95OUT" | sed -n 's/.*R95_WORDS=\([0-9]*\).*/\1/p')
if [ -z "$R95BAD" ]; then
  bad "the /contact depth probe produced no verdict -- treat as broken, not as a pass"
elif [ "${R95W:-0}" -lt 1000 ]; then
  bad "/contact rendered ${R95W:-0} words -- the R95 depth blocks are missing or empty"
elif [ "${R95QA:-0}" -lt 5 ]; then
  bad "/contact declares ${R95QA:-0} FAQPage entries, expected the 5 contact answers"
elif [ "$R95BAD" = "0" ]; then
  ok "/contact carries $R95W words, $R95QA answers, and delivery figures matching the data"
else
  bad "$R95BAD /contact depth problem(s) (each named above)"
fi

# --- R95 /packages: the bundle contents must match the equipment rows behind them ----------
# /packages was 694 words and listed only the NAMES of the units in each bundle, while every
# fact a reader needs sits in the equipment table. It now states each unit's capacity, rated
# ages, measured size, setup time and power needs, plus the totals across the bundle.
#
# DELIBERATELY NOT ASSERTED: a package price. The page advertises $249 and $595 with savings
# badges, and routes/booking.js contains NO package code -- its ?preselect= takes a single uuid
# while this page sends a comma-joined pair, so "Book This Package" preselects nothing (verified
# live: one id preselects Monkey Jumper, the pair preselects nothing). Those figures are filed
# as R98 for Nehemiah, since whether packages are genuinely discounted is a pricing decision.
# What this gate DOES assert about money is that no saving appears which the day-rate
# arithmetic does not support -- the R95 /contact lesson, that a figure merely present is not a
# figure that is right.
cat > "$WORK/r95pprobe.py" <<'R95P_PROBE_PY'
"""R95 /packages: the bundle contents must match the equipment rows behind them.

Asserts the CLAIM against the database, not a word count. For every active package it recomputes,
from that package's own equipment rows, the combined capacity and the number of units needing a
standard outlet, and requires the page to state them; requires every included unit to be named;
requires each unit's rated ages and stored dimensions to appear; requires the visible Q&A count
to equal the FAQPage mainEntity count; and requires no skipped heading level.

It also asserts the page states NO package saving or price that the data does not support, which
is how the R95 /contact lesson carries over: a figure that is merely present is not a figure that
is right.
"""
import html
import json
import os
import re
import subprocess
import sys

PORT = sys.argv[1]
CONTAINER = os.environ.get("BM_GATE_NAME") or "bounceman-web-1"

page = subprocess.run(["curl", "-s", "-m", "25", "http://127.0.0.1:%s/packages" % PORT],
                      capture_output=True, text=True).stdout

NODE = (
    'const db=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});'
    'const ps=db.prepare("SELECT * FROM packages WHERE active=1 ORDER BY price").all();'
    'const q=db.prepare("SELECT e.* FROM package_items pi JOIN equipment e ON e.id=pi.equipment_id'
    ' WHERE pi.package_id=?");'
    'console.log(JSON.stringify(ps.map(function(p){p.units=q.all(p.id);return p})))'
)
raw = subprocess.run(["docker", "exec", CONTAINER, "node", "-e", NODE],
                     capture_output=True, text=True).stdout.strip()

bad = 0
problems = []


def fail(msg):
    global bad
    bad += 1
    problems.append(msg)


text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", page, flags=re.S | re.I)
text = re.sub(r"</?(p|div|li|ul|ol|h[1-6]|section|br|tr|td)\b[^>]*>", ". ", text, flags=re.I)
text = html.unescape(re.sub(r"<[^>]+>", " ", text))
text = re.sub(r"\s*\.(?:\s*\.)+", ". ", text)
text = re.sub(r"\s+", " ", text)

try:
    pkgs = json.loads(raw)
except Exception as exc:
    pkgs = []
    fail("could not read the packages from the container (%s) -- a gate that cannot see the "
         "data cannot check a figure derived from it" % exc)

if not page or len(page) < 2000:
    fail("could not fetch /packages from the gate container (%d bytes)" % len(page))
elif not pkgs:
    if not problems:
        fail("no active packages in the database -- nothing to audit, which is a failure here "
             "and not a pass")
else:
    for p in pkgs:
        units = p.get("units") or []
        name = p.get("name") or "(unnamed)"
        if not units:
            fail("package %r has no equipment rows -- the page would show a bundle with no "
                 "contents" % name)
            continue
        if name.lower() not in text.lower():
            fail("active package %r is not named on /packages" % name)
        for u in units:
            if (u.get("name") or "").lower() not in text.lower():
                fail("%s includes %r and the page does not name it" % (name, u.get("name")))
            ages = str(u.get("age_range") or "").strip()
            if ages and ages.lower() not in text.lower() and ages not in html.unescape(page):
                fail("%s: %s is rated %r and the page does not state it"
                     % (name, u.get("name"), ages))
            dims = str(u.get("dimensions") or "").strip()
            if dims and dims.lower() != "portable":
                if dims.lower() not in html.unescape(page).lower():
                    fail("%s: %s measures %r and the page does not state it"
                         % (name, u.get("name"), dims))
        kids = sum(int(u.get("capacity_kids") or 0) for u in units)
        if kids > 0 and not re.search(r"\b%d\b\s+children" % kids, text):
            fail("%s holds %d children across its units and the page does not state it"
                 % (name, kids))
        outlets = sum(1 for u in units if re.search(r"outlet", str(u.get("power_required") or ""),
                                                    re.I))
        if outlets == 1 and "one standard outlet" not in text.lower():
            fail("%s needs one standard outlet and the page does not say so" % name)
        if outlets > 1 and not re.search(r"\b%d\b\s+standard outlets" % outlets, text.lower()):
            fail("%s needs %d standard outlets and the page does not say so" % (name, outlets))

    # NO UNSUPPORTED SAVING. The saving the page may state is the sum of the units' day rates
    # minus the package price, which is what routes/public.js computes. Any other figure beside
    # the word "save" is a claim the data does not make.
    ok_savings = set()
    for p in pkgs:
        regular = sum(float(u.get("price_daily") or 0) for u in (p.get("units") or []))
        if regular > float(p.get("price") or 0):
            ok_savings.add(int(round(regular - float(p.get("price") or 0))))
    for m in re.finditer(r"[Ss]ave\s*\$\s*([0-9,]+)", text):
        val = int(m.group(1).replace(",", ""))
        if val not in ok_savings:
            fail("/packages claims a saving of $%d, which no active package supports (%s)"
                 % (val, ", ".join("$%d" % s for s in sorted(ok_savings)) or "none"))

# visible Q&A vs FAQPage parity, SCOPED to the Q&A section so an unrelated card heading ending
# in "?" cannot be counted -- the R91/R95 instrument bug. Its absence fails loudly.
QA_HEADING = "About the packages"
if QA_HEADING not in page:
    fail("/packages no longer carries the %r section -- the parity check has nothing to audit, "
         "which is a failure and not a pass" % QA_HEADING)
    qa_html = ""
else:
    qa_html = page.split(QA_HEADING, 1)[1].split("</section>", 1)[0]
visible = len(re.findall(r"<h3[^>]*>[^<]*\?</h3>", qa_html, re.I))
schema_n = 0
for m in re.finditer(r'<script type="application/ld\+json">(.*?)</script>', page, re.S):
    try:
        obj = json.loads(m.group(1))
    except Exception:
        continue
    if isinstance(obj, dict) and obj.get("@type") == "FAQPage":
        schema_n += len(obj.get("mainEntity") or [])
if schema_n == 0:
    fail("/packages emits no FAQPage schema")
elif visible != schema_n:
    fail("/packages renders %d visible question headings but declares %d in FAQPage"
         % (visible, schema_n))

levels = [int(m.group(1)) for m in re.finditer(r"<h([1-6])\b", page, re.I)]
prev = 0
for lv in levels:
    if prev and lv > prev + 1:
        fail("/packages skips a heading level: h%d follows h%d" % (lv, prev))
        break
    prev = lv

words = len(text.split())
for p in problems:
    print("  R95P " + p)
print("R95P_BAD=%d R95P_QA=%d R95P_WORDS=%d" % (bad, schema_n, words))
R95P_PROBE_PY
R95POUT=$(BM_GATE_NAME="$NAME" python3 "$WORK/r95pprobe.py" "$PORT")
printf '%s\n' "$R95POUT" | grep '  R95P ' || true
R95PBAD=$(printf '%s\n' "$R95POUT" | sed -n 's/.*R95P_BAD=\([0-9]*\).*/\1/p')
R95PQA=$(printf '%s\n' "$R95POUT" | sed -n 's/.*R95P_QA=\([0-9]*\).*/\1/p')
R95PW=$(printf '%s\n' "$R95POUT" | sed -n 's/.*R95P_WORDS=\([0-9]*\).*/\1/p')
if [ -z "$R95PBAD" ]; then
  bad "the /packages depth probe produced no verdict -- treat as broken, not as a pass"
elif [ "${R95PW:-0}" -lt 900 ]; then
  bad "/packages rendered ${R95PW:-0} words -- the R95 detail blocks are missing or empty"
elif [ "${R95PQA:-0}" -lt 3 ]; then
  bad "/packages declares ${R95PQA:-0} FAQPage entries, expected one per package plus two"
elif [ "$R95PBAD" = "0" ]; then
  ok "/packages carries $R95PW words, $R95PQA answers, and contents matching the equipment rows"
else
  bad "$R95PBAD /packages depth problem(s) (each named above)"
fi

# --- R95 /booking: the answers below the funnel must match the rows behind them ------
# /booking was 755 words and is the page the whole site funnels into, yet it carried ZERO
# FAQPage entries. Five answers now sit BELOW the form -- a funnel page must not grow above its
# form -- and this gate recomputes the half-day and full-day price spans from the equipment rows
# (excluding add_ons) and the deposit from settings.deposit_flat, then rejects any dollar figure
# in those answers that is neither a band end nor the deposit.
#
# IT ALSO ASSERTS THE ABSENCE OF TWO FIGURES. settings carries booking_lead_hours=24 and
# deposit_percent=50 and NOTHING READS EITHER -- grepped across routes/, lib/ and services/.
# Every charge path uses Math.min(deposit_flat, total), and the calendar's only limit is
# today's date in Chicago time. Quoting either setting back at a customer would be R98 all over
# again, so the gate fails if the page starts doing it.
cat > "$WORK/r95bprobe.py" <<'R95B_PROBE_PY'
"""R95 /booking: every figure the answers state must come back out of the data.

Recomputes the half-day and full-day price spans from the equipment rows (excluding the add_ons
category) and the deposit from settings.deposit_flat, then requires the page to state exactly
those and nothing that contradicts them. Also requires visible Q&A to equal FAQPage mainEntity,
requires no skipped heading level, and -- because this is a funnel page -- requires the form's
submit button to still appear BEFORE the Q&A heading in the document, so depth can never be
added above the form.

It asserts the CLAIM, not a word count, and it fails loudly when the section it audits is gone.
"""
import html
import json
import os
import re
import subprocess
import sys

PORT = sys.argv[1]
CONTAINER = os.environ.get("BM_GATE_NAME") or "bounceman-web-1"

page = subprocess.run(["curl", "-s", "-m", "25", "http://127.0.0.1:%s/booking" % PORT],
                      capture_output=True, text=True).stdout

NODE = (
    'const db=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});'
    'const rows=db.prepare("SELECT category, price_4hr, price_daily FROM equipment'
    ' WHERE status=\'available\'").all();'
    'const st={};for(const r of db.prepare("SELECT key,value FROM settings").all())st[r.key]=r.value;'
    'console.log(JSON.stringify({rows:rows,settings:st}))'
)
raw = subprocess.run(["docker", "exec", CONTAINER, "node", "-e", NODE],
                     capture_output=True, text=True).stdout.strip()

bad = 0
problems = []


def fail(msg):
    global bad
    bad += 1
    problems.append(msg)


text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", page, flags=re.S | re.I)
text = re.sub(r"</?(p|div|li|ul|ol|h[1-6]|section|br|tr|td)\b[^>]*>", ". ", text, flags=re.I)
text = html.unescape(re.sub(r"<[^>]+>", " ", text))
text = re.sub(r"\s*\.(?:\s*\.)+", ". ", text)
text = re.sub(r"\s+", " ", text)

QA_HEADING = "Before you pick a date"

try:
    data = json.loads(raw)
except Exception as exc:
    data = None
    fail("could not read equipment and settings from the container (%s) -- a gate that cannot "
         "see the data cannot check a figure derived from it" % exc)

if not page or len(page) < 2000:
    fail("could not fetch /booking from the gate container (%d bytes)" % len(page))

if QA_HEADING not in page:
    fail("/booking no longer carries the %r section -- the depth this gate audits is gone, "
         "which is a failure and not a pass" % QA_HEADING)

if data and page and QA_HEADING in page:
    fleet = [r for r in data["rows"] if str(r.get("category") or "") != "add_ons"]
    if len(fleet) < 5:
        fail("only %d non-add-on units available -- the price bands would be meaningless"
             % len(fleet))
    else:
        def span(col):
            vals = [float(r[col]) for r in fleet if r.get(col) and float(r[col]) > 0]
            return (int(round(min(vals))), int(round(max(vals)))) if vals else None

        half, day = span("price_4hr"), span("price_daily")
        # SCOPED TO THE Q&A SECTION, NOT TO EVERYTHING AFTER ITS HEADING. The first version
        # sliced from the heading to the end of the document, so the trust strip's insurance
        # figures ($100,000 / $250,000 / $1,000,000 -- all true, all published, none of them
        # mine) came back as three "figure the data does not support" findings. The page was
        # correct and the instrument was not.
        qa_text = text.split(QA_HEADING, 1)[1].split("Licensed, registered and insured", 1)[0]
        if len(qa_text.split()) < 120:
            fail("the %r section came out as %d words -- the probe is reading the wrong slice, "
                 "or the answers are gone" % (QA_HEADING, len(qa_text.split())))

        for label, pair in (("half day", half), ("full day", day)):
            if not pair:
                continue
            lo, hi = pair
            if not re.search(r"\$%d\b" % lo, qa_text) or not re.search(r"\$%d\b" % hi, qa_text):
                fail("the %s band runs $%d to $%d across the %d available units and /booking "
                     "does not state both ends" % (label, lo, hi, len(fleet)))

        if not re.search(r"\b%d\b\s+units" % len(fleet), qa_text):
            fail("%d non-add-on units are available and /booking does not state that count"
                 % len(fleet))

        # NO FIGURE THE DATA DOES NOT SUPPORT. Every dollar amount in the Q&A must be one of
        # the recomputed band ends or the real deposit -- this is what caught a hardcoded
        # count on /contact and a bogus saving on /packages.
        deposit = int(round(float(data["settings"].get("deposit_flat") or 50)))
        allowed = {deposit}
        for pair in (half, day):
            if pair:
                allowed.update(pair)
        for m in re.finditer(r"\$\s*([0-9][0-9,]*)", qa_text):
            val = int(m.group(1).replace(",", ""))
            if val not in allowed:
                fail("/booking states $%d in its answers, which is neither the deposit nor a "
                     "band end (%s)" % (val, ", ".join("$%d" % v for v in sorted(allowed))))

        if not re.search(r"\$%d\b" % deposit, qa_text):
            fail("the checkout charges a flat $%d deposit and /booking does not state it"
                 % deposit)

        # THE FIGURES THE CODE DOES NOT HONOUR MUST STAY OFF THE PAGE. settings carries
        # deposit_percent and booking_lead_hours; nothing reads either, so neither may be
        # quoted back at the customer as a rule.
        lead = str(data["settings"].get("booking_lead_hours") or "").strip()
        if lead and re.search(r"\b%s\s*hours?\b[^.]{0,40}(notice|advance|ahead)" % re.escape(lead),
                              qa_text, re.I):
            fail("/booking claims %s hours' notice, but booking_lead_hours is read by no code -- "
                 "the calendar's only limit is today's date" % lead)
        pct = str(data["settings"].get("deposit_percent") or "").strip()
        if pct and re.search(r"\b%s\s*%%" % re.escape(pct), qa_text):
            fail("/booking states a %s%% deposit, but every charge path uses the flat amount"
                 % pct)

        # A FUNNEL PAGE MUST NOT GROW ABOVE ITS FORM.
        submit = page.find("See Available Equipment")
        qa_at = page.find(QA_HEADING)
        if submit < 0:
            fail("/booking no longer renders its submit button -- the funnel is broken")
        elif qa_at < submit:
            fail("/booking renders the %r section ABOVE the submit button, pushing the form "
                 "down the page" % QA_HEADING)

# visible Q&A vs FAQPage parity, scoped to the Q&A section so no other heading ending in "?"
# can be counted.
qa_html = page.split(QA_HEADING, 1)[1].split("</section>", 1)[0] if QA_HEADING in page else ""
visible = len(re.findall(r"<h3[^>]*>[^<]*\?</h3>", qa_html, re.I))
schema_n = 0
for m in re.finditer(r'<script type="application/ld\+json">(.*?)</script>', page, re.S):
    try:
        obj = json.loads(m.group(1))
    except Exception:
        continue
    if isinstance(obj, dict) and obj.get("@type") == "FAQPage":
        schema_n += len(obj.get("mainEntity") or [])
if schema_n == 0:
    fail("/booking emits no FAQPage schema")
elif visible != schema_n:
    fail("/booking renders %d visible question headings but declares %d in FAQPage"
         % (visible, schema_n))

levels = [int(m.group(1)) for m in re.finditer(r"<h([1-6])\b", page, re.I)]
prev = 0
for lv in levels:
    if prev and lv > prev + 1:
        fail("/booking skips a heading level: h%d follows h%d" % (lv, prev))
        break
    prev = lv

words = len(text.split())
for p in problems:
    print("  R95B " + p)
print("R95B_BAD=%d R95B_QA=%d R95B_WORDS=%d" % (bad, schema_n, words))
R95B_PROBE_PY
R95BOUT=$(BM_GATE_NAME="$NAME" python3 "$WORK/r95bprobe.py" "$PORT")
printf '%s\n' "$R95BOUT" | grep '  R95B ' || true
R95BBAD=$(printf '%s\n' "$R95BOUT" | sed -n 's/.*R95B_BAD=\([0-9]*\).*/\1/p')
R95BQA=$(printf '%s\n' "$R95BOUT" | sed -n 's/.*R95B_QA=\([0-9]*\).*/\1/p')
R95BW=$(printf '%s\n' "$R95BOUT" | sed -n 's/.*R95B_WORDS=\([0-9]*\).*/\1/p')
if [ -z "$R95BBAD" ]; then
  bad "the /booking depth probe produced no verdict -- treat as broken, not as a pass"
elif [ "${R95BW:-0}" -lt 950 ]; then
  bad "/booking rendered ${R95BW:-0} words -- the R95 answers are missing or empty"
elif [ "${R95BQA:-0}" -lt 5 ]; then
  bad "/booking declares ${R95BQA:-0} FAQPage entries, expected five"
elif [ "$R95BBAD" = "0" ]; then
  ok "/booking carries $R95BW words, $R95BQA answers below the form, and bands matching the rows"
else
  bad "$R95BBAD /booking depth problem(s) (each named above)"
fi

# --- R95 /delivery: the out-of-area rule, and the site's own published hours -------
# /delivery already stated all three flat tiers, every town, its Twelve/Seven/Sixteen counts and
# what the fee covers, so repeating any of that would be padding. What it never answered is the
# question those three flat cards provoke: what happens to an address outside them. This gate
# recomputes the widest tier from the rendered cards and requires the answer to state the free
# radius, the per-mile figure and the floor that resolveDeliveryFee() actually applies, and
# rejects the $150 'Out of area (estimate)' default, which only fires when the geocode breaks.
#
# THE HOURS HALF IS THE FINDING OF THAT TICK. /contact published "8:00 AM - 8:00 PM" while the
# LocalBusiness schema on every page publishes closes 19:00 and seven other pages say 8 AM to
# 7 PM -- nine published sources against one. It sweeps the public pages, reads each one's OWN
# openingHoursSpecification, and fails on any clock time that disagrees with it, so the site can
# never again publish two closing times.
cat > "$WORK/r95dprobe.py" <<'R95D_PROBE_PY'
"""R95 /delivery: the out-of-area answer must match resolveDeliveryFee(), and every page's
published hours must match the openingHoursSpecification those same pages emit.

The delivery half recomputes the widest flat tier from DELIVERY_TOWNS as the page renders it and
requires the answer to state that tier's fee and mileage, requires the free radius, the per-mile
figure and the floor that resolveDeliveryFee() actually applies, and rejects any dollar figure in
the answers that is neither a tier fee nor one of those constants -- so the page cannot quote the
$150 geocode-failure default, which is not a rule a customer can act on.

The hours half is the finding of this tick: /contact published 8:00 PM while the LocalBusiness
schema on every page publishes closes 19:00 and seven other pages say 7 PM. It sweeps the public
pages, reads each one's own schema, and fails on any clock time that disagrees with it.
"""
import html
import json
import os
import re
import subprocess
import sys

PORT = sys.argv[1]
CONTAINER = os.environ.get("BM_GATE_NAME") or "bounceman-web-1"

QA_HEADING = "Delivery questions"
FREE_RADIUS = 20       # resolveDeliveryFee(): dist.miles <= 20 -> free
PER_MILE = "4.50"      # 2 (round trip) x 1.50/mile x 1.5 trip factor
FLOOR = 120            # Math.max(120, dist.fee)
NOT_A_RULE = 150       # the 'Out of area (estimate)' geocode-failure default


def get(path):
    return subprocess.run(["curl", "-s", "-m", "25", "http://127.0.0.1:%s%s" % (PORT, path)],
                          capture_output=True, text=True).stdout


def prose(h):
    b = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", h, flags=re.S | re.I)
    b = re.sub(r"</?(p|div|li|ul|ol|h[1-6]|section|br|tr|td)\b[^>]*>", ". ", b, flags=re.I)
    s = html.unescape(re.sub(r"<[^>]+>", " ", b))
    s = re.sub(r"\s*\.(?:\s*\.)+", ". ", s)
    return re.sub(r"\s+", " ", s)


bad = 0
problems = []


def fail(msg):
    global bad
    bad += 1
    problems.append(msg)


page = get("/delivery")
text = prose(page)

NODE = (
    'const {DELIVERY_TOWNS}=require("/app/routes/public.js").__test||{};'
    'console.log(JSON.stringify(DELIVERY_TOWNS||null))'
)
raw = subprocess.run(["docker", "exec", CONTAINER, "node", "-e", NODE],
                     capture_output=True, text=True).stdout.strip()
try:
    towns = json.loads(raw)
except Exception:
    towns = None

# DELIVERY_TOWNS is not exported, so fall back to the page's own rendered tier cards -- which is
# the surface a reader sees anyway. Either way the figures must agree with each other.
tiers = []
for m in re.finditer(r"Flat \$([0-9]+)", page):
    tiers.append(int(m.group(1)))
tiers = sorted(set(tiers))

if not page or len(page) < 2000:
    fail("could not fetch /delivery from the gate container (%d bytes)" % len(page))
if QA_HEADING not in page:
    fail("/delivery no longer carries the %r section -- the depth this gate audits is gone, "
         "which is a failure and not a pass" % QA_HEADING)
if not tiers:
    fail("/delivery renders no flat tier cards -- the page this gate audits is not the page")

if page and QA_HEADING in page and tiers:
    qa = text.split(QA_HEADING, 1)[1].split("Licensed, registered and insured", 1)[0]
    if len(qa.split()) < 150:
        fail("the %r section came out as %d words -- the probe is reading the wrong slice, or "
             "the answers are gone" % (QA_HEADING, len(qa.split())))
    else:
        widest = max(tiers)
        if not re.search(r"\$%d\b" % widest, qa):
            fail("the widest flat tier is $%d and the out-of-area answer does not state it, so a "
                 "reader cannot see why a listed town beats the mileage rule" % widest)
        if not re.search(r"\b%d\b\s*miles" % FREE_RADIUS, qa):
            fail("resolveDeliveryFee() makes any ZIP within %d miles free and /delivery does not "
                 "state that radius" % FREE_RADIUS)
        if PER_MILE not in qa:
            fail("the mileage rule works out to $%s per straight-line mile (2 x $1.50 x 1.5) and "
                 "/delivery does not state it" % PER_MILE)
        if not re.search(r"\$%d\b" % FLOOR, qa):
            fail("resolveDeliveryFee() applies a $%d floor and /delivery does not state it"
                 % FLOOR)
        if re.search(r"\$%d\b" % NOT_A_RULE, qa):
            fail("/delivery quotes $%d, which is the geocode-FAILURE default and not a rule a "
                 "customer can act on" % NOT_A_RULE)
        allowed = set(tiers) | {FREE_RADIUS, FLOOR}
        for m in re.finditer(r"\$\s*([0-9][0-9,]*)(?:\.([0-9]{2}))?", qa):
            whole = int(m.group(1).replace(",", ""))
            if m.group(2):
                if "%d.%s" % (whole, m.group(2)) != PER_MILE:
                    fail("/delivery states $%d.%s in its answers, which no rule produces"
                         % (whole, m.group(2)))
            elif whole not in allowed:
                fail("/delivery states $%d in its answers, which is neither a flat tier nor the "
                     "mileage floor (%s)" % (whole, ", ".join("$%d" % v for v in sorted(allowed))))

        # the space/power answer must match the rows, not a remembered number
        NODE2 = (
            'const db=require("/app/node_modules/better-sqlite3")'
            '("/app/data/bounceman.db",{readonly:true});'
            'const r=db.prepare("SELECT category,setup_time_min,power_required FROM equipment'
            ' WHERE status=\'available\'").all().filter(x=>x.category!=="add_ons");'
            'console.log(JSON.stringify(r))'
        )
        try:
            fleet = json.loads(subprocess.run(["docker", "exec", CONTAINER, "node", "-e", NODE2],
                                              capture_output=True, text=True).stdout.strip())
        except Exception as exc:
            fleet = []
            fail("could not read the equipment rows (%s)" % exc)
        if fleet:
            outlet = sum(1 for u in fleet if re.search(r"outlet", str(u.get("power_required") or ""),
                                                       re.I))
            if not re.search(r"\b%d\b of our \b%d\b" % (outlet, len(fleet)), qa):
                fail("%d of %d units need a standard outlet and /delivery does not state that "
                     "pair" % (outlet, len(fleet)))
            mins = [int(u["setup_time_min"]) for u in fleet if u.get("setup_time_min")]
            if mins and not re.search(r"\b%d\b\s*to\s*\b%d\b\s*minutes" % (min(mins), max(mins)),
                                      qa):
                fail("setup runs %d to %d minutes across the fleet and /delivery does not state "
                     "that span" % (min(mins), max(mins)))

# ---- the hours half: every page's stated clock time must match its own schema ----------------
PAGES = ["/", "/delivery", "/contact", "/about", "/faq", "/how-it-works", "/packages", "/booking",
         "/service-areas", "/reviews", "/equipment"]
checked = 0
for path in PAGES:
    body = get(path)
    if not body or len(body) < 1000:
        continue
    closes = None
    for m in re.finditer(r'<script type="application/ld\+json">(.*?)</script>', body, re.S):
        try:
            obj = json.loads(m.group(1))
        except Exception:
            continue
        if isinstance(obj, dict):
            for spec in obj.get("openingHoursSpecification") or []:
                if isinstance(spec, dict) and spec.get("closes"):
                    closes = spec["closes"]
    if not closes:
        continue
    checked += 1
    hh = int(str(closes).split(":")[0])
    want = "%d:00 PM" % (hh - 12) if hh > 12 else "%d:00 AM" % hh
    body_text = prose(body)
    for m in re.finditer(r"8[:0]*0*\s*(?:AM|am|A\.M\.)\s*(?:to|-|\u2013|until)\s*"
                         r"(\d{1,2})(?::(\d{2}))?\s*(PM|pm|P\.M\.)", body_text):
        stated = int(m.group(1))
        if stated != hh - 12:
            fail("%s publishes hours closing at %d:00 PM while its own LocalBusiness schema says "
                 "closes %s (%s) -- the site contradicts itself"
                 % (path, stated, closes, want))

if checked == 0:
    fail("no page produced an openingHoursSpecification -- the hours check audited nothing, "
         "which is a failure and not a pass")

# parity + heading order on /delivery
qa_html = page.split(QA_HEADING, 1)[1].split("</section>", 1)[0] if QA_HEADING in page else ""
visible = len(re.findall(r"<h3[^>]*>[^<]*\?</h3>", qa_html, re.I))
schema_n = 0
for m in re.finditer(r'<script type="application/ld\+json">(.*?)</script>', page, re.S):
    try:
        obj = json.loads(m.group(1))
    except Exception:
        continue
    if isinstance(obj, dict) and obj.get("@type") == "FAQPage":
        schema_n += len(obj.get("mainEntity") or [])
if schema_n == 0:
    fail("/delivery emits no FAQPage schema")
elif visible != schema_n:
    fail("/delivery renders %d visible question headings but declares %d in FAQPage"
         % (visible, schema_n))

levels = [int(m.group(1)) for m in re.finditer(r"<h([1-6])\b", page, re.I)]
prev = 0
for lv in levels:
    if prev and lv > prev + 1:
        fail("/delivery skips a heading level: h%d follows h%d" % (lv, prev))
        break
    prev = lv

for p in problems:
    print("  R95D " + p)
print("R95D_BAD=%d R95D_QA=%d R95D_WORDS=%d R95D_HOURPAGES=%d"
      % (bad, schema_n, len(text.split()), checked))
R95D_PROBE_PY
R95DOUT=$(BM_GATE_NAME="$NAME" python3 "$WORK/r95dprobe.py" "$PORT")
printf '%s\n' "$R95DOUT" | grep '  R95D ' || true
R95DBAD=$(printf '%s\n' "$R95DOUT" | sed -n 's/.*R95D_BAD=\([0-9]*\).*/\1/p')
R95DQA=$(printf '%s\n' "$R95DOUT" | sed -n 's/.*R95D_QA=\([0-9]*\).*/\1/p')
R95DW=$(printf '%s\n' "$R95DOUT" | sed -n 's/.*R95D_WORDS=\([0-9]*\).*/\1/p')
if [ -z "$R95DBAD" ]; then
  bad "the /delivery depth probe produced no verdict -- treat as broken, not as a pass"
elif [ "${R95DW:-0}" -lt 1000 ]; then
  bad "/delivery rendered ${R95DW:-0} words -- the R95 answers are missing or empty"
elif [ "${R95DQA:-0}" -lt 4 ]; then
  bad "/delivery declares ${R95DQA:-0} FAQPage entries, expected four"
elif [ "$R95DBAD" = "0" ]; then
  ok "/delivery carries $R95DW words, $R95DQA answers, the real out-of-area rule and one set of hours"
else
  bad "$R95DBAD /delivery depth problem(s) (each named above)"
fi

echo "SITEWIDE_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
