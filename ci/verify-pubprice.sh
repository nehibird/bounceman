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
cp "$SRC/data/bounceman.db" "$WORK/data/bounceman.db"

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

echo "PUBPRICE_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
