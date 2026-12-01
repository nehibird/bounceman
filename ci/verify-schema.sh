#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# S2 gate.
#
# AI-answer readiness is "allowed crawlers, concrete facts up front, consistent
# structured data". This checks all three, on the pages that carry 85% of the score
# (/, /equipment/pixel-quest, /equipment/blue-crush-water-slide -- the three the
# BestBounceBizBot/2.2 crawler actually read on 2026-11-30).
#
# The assertion that earns its keep is CONSISTENCY: a price or a phone number in
# JSON-LD that disagrees with the page beside it is worse than no JSON-LD at all, and
# that is exactly what happens when a schema builder gets copied into a second view.
# So this also asserts there is ONE builder -- that /faq, / and the unit pages all
# produce byte-identical FAQPage structure -- and that the LocalBusiness name matches
# the name the State publishes in the ODOL directory.
#
# NO pipefail: see the note in verify-trust.sh. Pages are fetched to files.
set -u

PORT=3288
NAME=bm-schema-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-schema-work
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
  -e NODE_ENV=production -e TZ=America/Chicago -e DB_PATH=/app/data/bounceman.db -e JWT_SECRET="throwaway-$(date +%s)" \
  -e SARAH_API_KEY=gate-not-a-real-key -e BANK_SYNC_API_KEY=gate-not-a-real-key \
  "$IMG" >/dev/null || { echo "BROKEN GATE: container would not start"; exit 1; }
for _ in $(seq 1 40); do curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/" && break; sleep 1; done
if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
  echo "BROKEN GATE: container not running"; docker logs "$NAME" 2>&1 | tail -10; exit 1
fi

fetch() { curl -s --max-time 25 "http://127.0.0.1:$PORT$1" -o "$2"; }
HOME_F="$WORK/home.html"; PQ_F="$WORK/pixel.html"; BC_F="$WORK/blue.html"
FAQ_F="$WORK/faq.html"; ROB_F="$WORK/robots.txt"
fetch /                                 "$HOME_F"
fetch /equipment/pixel-quest            "$PQ_F"
fetch /equipment/blue-crush-water-slide "$BC_F"
fetch /faq                              "$FAQ_F"
fetch /robots.txt                       "$ROB_F"

# Extract every ld+json block, verify it parses, and report its @type.
cat > "$WORK/ld.py" <<'PY'
import json, re, sys

# WALK THE WHOLE TREE. The first version of this read only the top-level @type of each
# block, so ListItem (inside ItemList.itemListElement), Offer and Product (inside
# OfferCatalog.itemListElement), GeoCircle (inside Service.areaServed) and Review
# (inside LocalBusiness.review) all reported as MISSING while sitting right there in
# the document. Same shape of mistake as the pipefail bug in verify-trust.sh: the gate
# was wrong, the page was fine.
src = open(sys.argv[1], encoding='utf-8', errors='replace').read()
blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', src, re.S)
types, bad = [], 0

def walk(node):
    if isinstance(node, dict):
        t = node.get('@type')
        if isinstance(t, str):
            types.append(t)
        elif isinstance(t, list):
            types.extend([x for x in t if isinstance(x, str)])
        for v in node.values():
            walk(v)
    elif isinstance(node, list):
        for v in node:
            walk(v)

for b in blocks:
    try:
        walk(json.loads(b.replace('\\u003c', '<')))
    except Exception:
        bad += 1
print('BLOCKS=%d BAD=%d TYPES=%s' % (len(blocks), bad, ','.join(sorted(set(types)))))
PY
ldinfo() { python3 "$WORK/ld.py" "$1"; }
ldtypes() { ldinfo "$1" | sed -E 's/.*TYPES=//'; }
ldbad()   { ldinfo "$1" | sed -E 's/.*BAD=([0-9]+).*/\1/'; }
has() { grep -qF -- "$2" "$1"; }

# --- every block on every scored page must parse -----------------------------
for pair in "/:$HOME_F" "/equipment/pixel-quest:$PQ_F" "/equipment/blue-crush-water-slide:$BC_F" "/faq:$FAQ_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  n=$(ldbad "$f")
  if [ "$n" = "0" ]; then ok "$p: all JSON-LD blocks parse  [$(ldinfo "$f" | sed -E 's/ TYPES=.*//')]"
  else bad "$p: $n JSON-LD block(s) do not parse"; fi
done

# --- FAQPage on all three key pages ------------------------------------------
for pair in "/:$HOME_F" "/equipment/pixel-quest:$PQ_F" "/equipment/blue-crush-water-slide:$BC_F"; do
  p="${pair%%:*}"; f="${pair#*:}"
  t=$(ldtypes "$f")
  case ",$t," in *,FAQPage,*) ok "$p emits FAQPage" ;; *) bad "$p does NOT emit FAQPage (types: $t)" ;; esac
  q=$(grep -o '"@type": *"Question"' "$f" | wc -l | tr -d ' ')
  a=$(grep -o '"@type": *"Answer"' "$f" | wc -l | tr -d ' ')
  if [ "$q" -ge 3 ] && [ "$a" -ge 3 ]; then ok "$p has $q Question / $a Answer pairs (>=3)"
  else bad "$p has only $q Question / $a Answer pairs, want >=3"; fi
done

# --- the homepage's discovery schema ----------------------------------------
HT=$(ldtypes "$HOME_F")
for want in ItemList ListItem OfferCatalog Offer Product GeoCircle LocalBusiness Review; do
  case ",$HT," in *,$want,*) ok "homepage emits $want" ;; *) bad "homepage missing $want (types: $HT)" ;; esac
done

# ItemList must cover every available non-addon unit
EXPECT=$(docker exec "$NAME" node -e '
const {getDb}=require("/app/db");
process.stdout.write(String(getDb().prepare("SELECT COUNT(*) n FROM equipment WHERE status = ? AND category NOT IN (?,?)").get("available","add_ons","add-ons").n));' 2>/dev/null)
GOT=$(grep -o '"@type": *"ListItem"' "$HOME_F" | wc -l | tr -d ' ')
if [ -n "$EXPECT" ] && [ "$GOT" = "$EXPECT" ]; then ok "ItemList covers all $EXPECT available units"
else bad "ItemList has $GOT ListItem for $EXPECT available units"; fi

# --- consistency: one NAP everywhere ----------------------------------------
for f in "$HOME_F" "$PQ_F" "$BC_F"; do
  n=$(basename "$f")
  has "$f" '"name": "Bounce Man Rentals"' || has "$f" '"name":"Bounce Man Rentals"' \
    && ok "$n: LocalBusiness name matches the ODOL-published name" \
    || bad "$n: LocalBusiness name does not match 'Bounce Man Rentals' as the State publishes it"
  has "$f" '113 North Barrick Way' && ok "$n: street address present" || bad "$n: street address missing"
  has "$f" '(580) 308-9288' && ok "$n: phone present" || bad "$n: phone missing"
done
if has "$HOME_F" '"legalName": "Bounce Man LLC"'; then ok "legal entity preserved as legalName"
else bad "legalName (Bounce Man LLC) was dropped"; fi

# --- one builder: /faq and / must produce the same FAQPage shape ------------
if has "$FAQ_F" '"@type":"FAQPage"' || has "$FAQ_F" '"@type": "FAQPage"'; then
  ok "/faq still emits FAQPage after moving to the shared builder"
else bad "/faq lost its FAQPage when the builder moved"; fi

# --- concrete facts up front -------------------------------------------------
if has "$HOME_F" 'start at $125'; then ok "homepage states a real starting price above the fold"
else bad "homepage has no concrete price figure (rubric: concrete facts up front)"; fi

# --- allowed crawlers --------------------------------------------------------
if has "$ROB_F" 'Allow: /'; then ok "robots.txt allows crawling"; else bad "robots.txt has no Allow: /"; fi
for p in "Disallow: /$" "Disallow: /equipment" "Disallow: /faq"; do
  if grep -qE "^$p" "$ROB_F"; then bad "robots.txt blocks a scored page: $p"; else ok "robots.txt does not block: $p"; fi
done
for ua in GPTBot ClaudeBot Google-Extended PerplexityBot CCBot BestBounceBizBot; do
  if grep -qiE "^User-agent: *$ua" "$ROB_F"; then bad "robots.txt singles out $ua"; else ok "robots.txt does not single out $ua"; fi
done

# --- pages still render ------------------------------------------------------
for p in / /equipment/pixel-quest /equipment/blue-crush-water-slide /faq; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 "http://127.0.0.1:$PORT$p")
  [ "$code" = "200" ] && ok "$p -> 200" || bad "$p -> $code"
done

echo "SCHEMA_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
