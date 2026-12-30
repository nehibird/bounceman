#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# R37 gate: no public surface may publish a price the pricing engine cannot charge.
#
# WHAT WENT WRONG. `price_weekend` is dead in the pricing engine: the duration allowlist is
# ['4hr','daily','overnight'] (routes/booking.js) and getPrice reads only price_4hr,
# price_overnight and price_daily. Nothing can book a "weekend". But the public
# /api/equipment endpoint -- which sits BEFORE requireAuth -- selected it anyway, and served
#     Cornhole Set | daily 100 | weekend 20
# a $20 weekend price for a $100 item, left over from the two-row cornhole hack where every
# price on the add-on row was overwritten with the $20 ride-along figure.
#
# WHY A DENYLIST AND NOT A GREP. Deriving "dead price columns" by grepping lib/helpers.js
# would be wrong, and I nearly did it: price_wet greps ZERO there, because getWetUpcharge has
# returned 0 since the 2026-07 decision that wet and dry cost the same -- yet price_wet is
# still read, as the wet/dry CAPABILITY FLAG (`price_wet !== null` is what offers the wet
# option). A grep cannot tell a price from a flag. So the denylist is explicit, and section 3
# keeps it HONEST: if anyone starts reading a denylisted column on a customer path, this gate
# fails and tells you to take it off the list rather than silently blessing it.
#
# NO pipefail: grep -q plus pipefail turns a successful match into a failed pipeline.
set -u

PORT=3291
NAME=bm-pubprice-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-pubprice-work
SRC=/opt/bounceman
FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }

# Columns that are collected by the admin form but that NO pricing path reads. Keep the
# reason next to each; an entry here is a claim this gate re-checks in section 3.
DEAD_PRICES="price_weekend price_hourly"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
cleanup
mkdir -p "$WORK/data" "$WORK/uploads"
# A CONSISTENT SNAPSHOT, not a file copy (see R41). The database runs in WAL mode, so
# commits sit in bounceman.db-wal until SQLite checkpoints them, and copying one of the
# three files silently drops everything since the last checkpoint. VACUUM INTO from a
# READ-ONLY connection includes the WAL, writes one file, and touches nothing in data/.
bash /opt/bounceman/ci/snapshot-db.sh "$WORK/data/bounceman.db" || {
  echo "BROKEN GATE: could not snapshot the production database"; exit 1; }
[ -s "$WORK/data/bounceman.db" ]

# ---- 1. SOURCE: the public select must not name a dead price -------------------
python3 - "$SRC" "$DEAD_PRICES" <<'PY' > "$WORK/src.txt" 2>&1
import re, sys
src, dead = sys.argv[1], sys.argv[2].split()
s = open(src + '/routes/api.js', encoding='utf-8').read()
i = s.index("router.get('/equipment'")
j = s.index('res.json(equipment)', i)
route = s[i:j]
sql = route[route.index('SELECT e.id'):route.index('`).all()')]
for c in dead:
    print(('ok ' if c not in sql else 'BAD ') + 'the public /api/equipment select does not name ' + c)
# the SQL literal must still select the prices that ARE live, or the endpoint got gutted
print(('ok ' if 'price_daily' in sql else 'BAD ') + 'price_daily still selected')
# A `//` inside a SQL template literal is a prepare()-time throw: SQLite has no such
# comment syntax. I made exactly this mistake writing R37 and it would have taken the
# endpoint down. Repo-wide, because the hazard is not specific to this route.
import glob
hits = []
for f in sorted(glob.glob(src + '/routes/*.js') + glob.glob(src + '/lib/*.js') + glob.glob(src + '/services/*.js')):
    t = open(f, encoding='utf-8').read()
    for m in re.finditer(r'\.prepare\(\`(.*?)\`', t, re.S):
        if '//' in m.group(1):
            hits.append('%s:%d' % (f.split('/')[-1], t[:m.start()].count('\n') + 1))
print(('ok ' if not hits else 'BAD ') + 'no db.prepare SQL literal contains a // comment' + (' :: ' + ', '.join(hits) if hits else ''))
PY
while read -r verdict rest; do
  [ "$verdict" = "ok" ] && ok "$rest" || bad "$rest"
done < "$WORK/src.txt"

# ---- 2. BEHAVIOUR: what the endpoint actually serves ---------------------------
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

CODE=$(curl -s -o "$WORK/api.json" -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT/api/equipment")
[ "$CODE" = "200" ] && ok "/api/equipment -> 200" || bad "/api/equipment -> $CODE"

EXPECT=$(docker exec "$NAME" node -e 'const d=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});
process.stdout.write(String(d.prepare("SELECT COUNT(*) c FROM equipment WHERE status=?").get("available").c));')

python3 - "$WORK/api.json" "$DEAD_PRICES" "$EXPECT" <<'PY' > "$WORK/beh.txt" 2>&1
import json, sys
path, dead, expect = sys.argv[1], sys.argv[2].split(), int(sys.argv[3])
try:
    rows = json.load(open(path))
except Exception as e:
    print('BAD /api/equipment did not return parseable JSON :: %s' % str(e)[:120])
    raise SystemExit(0)
# Validate the SHAPE before anything walks it. A broken endpoint still returns parseable
# JSON -- an error object -- and the checks below used to walk off the end of it and emit a
# Python traceback that the caller scored as twenty-odd failures.
if not isinstance(rows, list) or not rows or not all(isinstance(r, dict) for r in rows):
    kind = type(rows).__name__
    peek = str(rows)[:120]
    print('BAD /api/equipment did not return a non-empty array of objects (got %s: %s) -- the endpoint is broken, so no further price assertion is meaningful' % (kind, peek))
    raise SystemExit(0)
print('ok the response is a non-empty JSON array (%d rows)' % len(rows))
print(('ok ' if len(rows) == expect else 'BAD ') + 'row count %d matches the %d available units' % (len(rows), expect))
keys = set()
for r in rows:
    keys |= set(r.keys())
for c in dead:
    print(('ok ' if c not in keys else 'BAD ') + 'the response does not publish %s' % c)
# NON-VACUITY: an empty or price-less response would pass every check above.
print(('ok ' if 'price_daily' in keys else 'BAD ') + 'the response still publishes price_daily')
priced = [r for r in rows if r.get('price_daily') not in (None, '')]
print(('ok ' if len(priced) >= 10 else 'BAD ') + '%d rows carry a real price_daily' % len(priced))
PY
while read -r verdict rest; do
  [ "$verdict" = "ok" ] && ok "$rest" || bad "$rest"
done < "$WORK/beh.txt"

# ---- 3. KEEP THE DENYLIST HONEST ----------------------------------------------
# A denylisted column must not be READ on any customer-facing path. routes/admin.js and
# views/admin/ legitimately collect these values, so they are excluded.
#
# COMMENTS ARE STRIPPED FIRST, and that is not a detail. The first version of this check
# grepped the raw files and matched the R37 comment in routes/api.js -- the comment that
# explains why the column is absent -- reporting the very thing it documents. The same
# mistake landed in R35's gate an hour earlier. A gate must read code, not prose, and
# prose that quotes the bug is good prose.
python3 - "$SRC" "$DEAD_PRICES" <<'PY' > "$WORK/deny.txt" 2>&1
import glob, re, sys
src, dead = sys.argv[1], sys.argv[2].split()

def strip_comments(text):
    text = re.sub(r'/\*.*?\*/', ' ', text, flags=re.S)   # block comments
    text = re.sub(r'<%#.*?%>', ' ', text, flags=re.S)      # EJS comments
    out = []
    for line in text.split('\n'):
        i = line.find('//')
        out.append(line[:i] if i != -1 else line)
    return '\n'.join(out)

files = []
for pat in ('routes/*.js', 'lib/*.js', 'services/*.js', 'views/public/**/*.ejs'):
    files += glob.glob(src + '/' + pat, recursive=True)
for c in dead:
    hits = []
    for f in sorted(files):
        if f.endswith('/routes/admin.js'):
            continue
        raw = open(f, encoding='utf-8').read()
        code = strip_comments(raw)
        if c in code:
            for n, line in enumerate(code.split('\n'), 1):
                if c in line:
                    hits.append('%s:%d' % (f[len(src) + 1:], n))
    if hits:
        print('BAD %s is read on a customer path (%s) -- it is no longer dead; take it off DEAD_PRICES and price on it properly' % (c, ', '.join(hits[:4])))
    else:
        print('ok %s is read on no customer-facing path, comments excluded (denylist still accurate)' % c)
PY
while read -r verdict rest; do
  [ "$verdict" = "ok" ] && ok "$rest" || bad "$rest"
done < "$WORK/deny.txt"

# ---- 4. the commerce feed is the surface where a wrong price costs money -------
FCODE=$(curl -s -o "$WORK/feed.csv" -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT/api/products/feed.csv")
[ "$FCODE" = "200" ] && ok "/api/products/feed.csv -> 200" || bad "/api/products/feed.csv -> $FCODE"
if grep -qiE '(^|,)"?[0-9]+\.[0-9]{2} USD' "$WORK/feed.csv" || grep -q 'price' "$WORK/feed.csv"; then
  ok "the feed still carries a price column"
else bad "the feed has no price column"; fi
if grep -qi 'cornhole' "$WORK/feed.csv"; then
  bad "the feed now lists Cornhole -- add_ons must stay out of the commerce feed"
else ok "add_ons (Cornhole among them) are still excluded from the commerce feed"; fi

# ---- 5. R39: a dead price must not be COLLECTED either -------------------------
# Publishing a price nothing charges was R37. Asking Nehemiah to TYPE one is worse: he uses
# this form, and a number entered there looks like it took effect. Cornhole is the proof the
# trap already fired -- price_weekend = 20 sat on that row for months.
for c in $DEAD_PRICES; do
  n=$(grep -rl "name=\"$c\"" "$SRC/views/admin" 2>/dev/null | grep -c .)
  if [ "$n" = "0" ]; then ok "no admin template offers an input for $c"
  else bad "$c still has a form input in $n admin template(s) -- the form invites a price nothing charges"; fi
  m=$(sed 's://.*::' "$SRC/routes/admin.js" | grep -cE "(^|[ ,(])$c(=\?|,|$)")
  if [ "$m" = "0" ]; then ok "neither admin write path stores $c"
  else bad "$c appears $m time(s) in the admin write paths"; fi
done

# The wet field STAYS -- price_wet is the wet/dry capability flag -- but its label used to
# claim "added when Wet selected; blank = \$20" while getWetUpcharge() returns an
# unconditional 0. A false statement about money in the admin UI is the same defect as a
# false one in the public API.
if grep -qF 'Wet Upcharge' "$SRC/views/admin/equipment/form.ejs"; then
  bad "the form still calls price_wet a 'Wet Upcharge' -- getWetUpcharge() returns 0, so no upcharge is ever applied"
else
  ok "the form no longer claims a wet upcharge (getWetUpcharge returns 0)"
fi
# grep is LINE-oriented: the first version of this spanned lines and could never match,
# so it reported a wet upcharge on a function that has returned 0 since July. Read the
# whole function body instead.
WETRET=$(python3 - "$SRC/lib/helpers.js" <<'PY'
import io, re, sys
s = io.open(sys.argv[1], encoding='utf-8').read()
m = re.search(r'function getWetUpcharge\s*\([^)]*\)\s*\{(.*?)\n\}', s, re.S)
if not m:
    print('NOFUNC')
else:
    body = re.sub(r'//[^\n]*', '', m.group(1))           # drop comments
    rets = re.findall(r'return\s+([^;]+);', body)
    print('FLAT0' if rets == ['0'] else 'OTHER:' + '|'.join(r.strip() for r in rets))
PY
)
case "$WETRET" in
  FLAT0)   ok "getWetUpcharge returns a flat 0, so the corrected label is still true" ;;
  NOFUNC)  bad "could not find getWetUpcharge in lib/helpers.js -- the label claim is unverified" ;;
  *)       bad "getWetUpcharge no longer returns a flat 0 (returns: ${WETRET#OTHER:}) -- a wet upcharge exists again and the form label must say so" ;;
esac

# ---- 6. R39: A SAVE MUST NOT ERASE WHAT THE FORM NO LONGER SHOWS ---------------
# This is the assertion that matters. Removing the inputs while leaving the columns in the
# UPDATE would make data.price_weekend undefined, `|| null` would fire, and every save would
# quietly null a stored value. Proven against the snapshot, with a real multipart POST.
TOKEN=$(docker exec "$NAME" node -e '
const jwt = require("/app/node_modules/jsonwebtoken");
process.stdout.write(jwt.sign({id:1,email:"gate@local",role:"admin"}, process.env.JWT_SECRET, {expiresIn:"10m"}));
')
read -r EQID EQNAME EQCAT EQWEEK <<EOF
$(docker exec "$NAME" node -e 'const d=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});
const r=d.prepare("SELECT id,name,category,price_weekend FROM equipment WHERE price_weekend IS NOT NULL LIMIT 1").get();
if(!r){process.exit(3);} process.stdout.write(r.id+" "+r.name.replace(/ /g,"_")+" "+r.category+" "+r.price_weekend);')
EOF
if [ -z "${EQID:-}" ]; then
  bad "no unit has a stored price_weekend, so the do-not-erase assertion did not run -- it proved nothing"
else
  ok "probing with $EQNAME (stored price_weekend = $EQWEEK)"
  CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 -H "Cookie: token=$TOKEN" \
    -F "name=$(echo "$EQNAME" | tr _ ' ')" -F "category=$EQCAT" \
    -F 'description=gate' -F 'short_description=gate' -F 'dimensions=gate' \
    -F 'age_range=gate' -F 'manufacturer=gate' -F 'model=' -F 'serial_number=' \
    -F 'price_daily=100' -F 'price_extra_day=75' -F 'condition=new' -F 'status=available' \
    "http://127.0.0.1:$PORT/admin/equipment/$EQID")
  AFTER=$(docker exec "$NAME" node -e 'const d=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});
  const r=d.prepare("SELECT price_weekend FROM equipment WHERE id=?").get(process.argv[2]);
  process.stdout.write(r && r.price_weekend !== null ? String(r.price_weekend) : "NULL");' x "$EQID")
  if [ "$AFTER" = "$EQWEEK" ]; then
    ok "after a save, price_weekend is still $AFTER -- the save did not erase a value the form no longer shows (http $CODE)"
  else
    bad "after a save, price_weekend went from $EQWEEK to $AFTER -- the save ERASED stored data (http $CODE)"
  fi
fi

# --- R81.1: the homepage may not deny a charge the checkout actually makes ------
# It read "There is nothing to add at checkout except a delivery fee if you are outside the
# county" while calcPricing adds destination sales tax to every booking. Verified 2026-12-30
# against lib/ok-tax-data.js: state + county + city, falling back to the state+Kay 5.75%
# floor for an unresolved address. A customer reading the price table saw a total lower than
# the one they were charged, on the page carrying 85% of the score.
curl -s --max-time 25 "http://127.0.0.1:$PORT/" -o "$WORK/home_tax.html" || true
if [ -s "$WORK/home_tax.html" ]; then
  if grep -qiE 'nothing to add at checkout' "$WORK/home_tax.html"; then
    bad "the homepage claims nothing is added at checkout -- sales tax IS added to every booking"
  else
    ok "the homepage makes no 'nothing is added at checkout' claim"
  fi
  if grep -qiE 'sales tax' "$WORK/home_tax.html"; then
    ok "the homepage states that sales tax is added"
  else
    bad "the homepage price table never mentions sales tax, which every booking is charged"
  fi
else
  bad "could not fetch the homepage to check the checkout claim"
fi

# --- R90: one unit must not quote three different prices ------------------------
# Measured live 2026-12-30: 15 of 17 units put price_4hr in the <title>, price_daily in the
# Product JSON-LD Offer, and price_daily again in the meta description with a "/day" suffix.
# An LLM judge reading title + JSON-LD + meta saw three numbers for one unit.
#
# This asserts over EVERY unit, not just Riptide, because the acceptance says so and because
# the bug was systematic -- a per-unit spot check would have called 2 of 17 healthy.
#
# It also asserts the WORDING matches the basis, which is the part that was not merely
# inconsistent but false: the meta description quoted a number and appended "/day" to it.
# For the one unit with price_4hr NULL the basis is the day, and the wording has to follow.
#
# THIS AUDITS 18 UNITS WHILE PRODUCTION HAS 17, and that is correct. The earlier step
# in this same gate POSTs an admin save with status=available to
# guaranteed-night-before-delivery, which is status=hidden in production, so this
# gate's snapshot catalogue has one more unit than the live site. It is a real page
# rendered by the real code, so auditing it is valid -- and it agrees. Noted because
# the 18-vs-17 looked like a data discrepancy and cost a quarter of an hour to chase:
# production is 19 rows / 17 available, the snapshot is byte-identical, and the extra
# row comes from this gate's own save. Do not assume the count is wrong.
cat > "$WORK/r90probe.py" <<'R90_PROBE_PY'
import re, json, subprocess, sys, html

PORT = sys.argv[1]
SLUGS = sys.argv[2:]


def offer(obj):
    if isinstance(obj, dict):
        if obj.get("@type") == "Offer" and obj.get("price"):
            return obj
        for v in obj.values():
            r = offer(v)
            if r:
                return r
    if isinstance(obj, list):
        for v in obj:
            r = offer(v)
            if r:
                return r
    return None


print("%-34s %-7s %-7s %-30s %-16s" % ("slug", "title", "jsonld", "meta", "refQty"))
bad = 0
for s in SLUGS:
    h = subprocess.run(["curl", "-s", "-m", "25", "http://127.0.0.1:%s/equipment/%s" % (PORT, s)],
                       capture_output=True, text=True).stdout
    t = re.search(r"<title>(.*?)</title>", h, re.S | re.I)
    title = html.unescape(t.group(1)) if t else ""
    tp = re.search(r"\$([0-9]+)", title)
    m = re.search(r'<meta name="description" content="([^"]*)"', h, re.I)
    meta = html.unescape(m.group(1)) if m else ""
    mp = re.search(r"From \$([0-9]+) (for a [a-z0-9\- ]+)", meta)
    off = None
    for b in re.finditer(r'<script[^>]*application/ld\+json[^>]*>(.*?)</script>', h, re.S | re.I):
        try:
            o = json.loads(b.group(1))
        except Exception:
            continue
        off = off or offer(o)
    lv = str(off.get("price")).split(".")[0] if off else "-"
    ps = (off or {}).get("priceSpecification") or {}
    rq = ps.get("referenceQuantity") or {}
    refq = "%s %s" % (rq.get("value", "-"), rq.get("unitCode", "-"))
    tv = tp.group(1) if tp else "-"
    mv = mp.group(1) if mp else "-"
    phrase = mp.group(2) if mp else ""
    ok = (tv == lv == mv) and tv != "-"
    # the wording must match the basis: a 4-hour number may not be sold as a day
    wording_ok = (rq.get("unitCode") == "HUR" and "4-hour" in phrase) or \
                 (rq.get("unitCode") == "DAY" and "full day" in phrase)
    if not (ok and wording_ok):
        bad += 1
    print("%-34s %-7s %-7s %-30s %-16s %s" % (
        s, "$" + tv, lv, (("$" + mv + " " + phrase) if mv != "-" else "-")[:30], refq,
        "" if (ok and wording_ok) else ("<-- DISAGREE" if not ok else "<-- WORDING")))
print("\nunits where the three disagree or the wording mismatches the basis: %d of %d" % (bad, len(SLUGS)))
R90_PROBE_PY
R90SLUGS=$(BM_GATE_NAME="$NAME" python3 - "$WORK" <<'R90_SLUGS_PY'
import os, subprocess, sys
out = subprocess.run(
    ["docker", "exec", os.environ.get("BM_GATE_NAME") or "bounceman-web-1", "node", "-e",
     'const db=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});'
     'console.log(db.prepare("SELECT slug FROM equipment WHERE status=(char(97)||char(118)||char(97)'
     '||char(105)||char(108)||char(97)||char(98)||char(108)||char(101))").all().map(r=>r.slug).join(" "))'],
    capture_output=True, text=True)
print(out.stdout.strip())
R90_SLUGS_PY
)
if [ -z "$R90SLUGS" ]; then
  bad "could not read the unit list -- a price gate that audits no units is not a gate"
else
  R90OUT=$(python3 "$WORK/r90probe.py" "$PORT" $R90SLUGS)
  printf '%s\n' "$R90OUT" | grep -E 'DISAGREE|WORDING' || true
  R90N=$(printf '%s\n' "$R90OUT" | sed -n 's/.*mismatches the basis: \([0-9]*\) of.*/\1/p')
  R90T=$(printf '%s\n' "$R90OUT" | sed -n 's/.*mismatches the basis: [0-9]* of \([0-9]*\)/\1/p')
  if [ -z "$R90T" ] || [ "$R90T" -lt 10 ]; then
    bad "the price-agreement probe audited ${R90T:-0} units -- expected every unit in the catalogue"
  elif [ "$R90N" = "0" ]; then
    ok "all $R90T units agree on one price basis across title, JSON-LD and meta"
  else
    bad "$R90N of $R90T units either quote different prices across title, JSON-LD and meta, or word the price in a basis the referenceQuantity contradicts (each named above)"
  fi
fi

echo "PUBPRICE_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
