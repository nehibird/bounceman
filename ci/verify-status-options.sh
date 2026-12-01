#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# R35 gate: a status the admin form cannot represent must never publish a unit.
#
# WHAT WENT WRONG. `status` is load-bearing: every public and admin booking query filters
# `status = 'available'`, so 'hidden' is the only thing keeping a unit off the website. Two
# rows carry it -- the redundant cornhole duplicate and "Guaranteed Night-Before Delivery".
# The form's <select> offered only available/maintenance/retired, so a hidden row rendered
# with NO option selected; a <select> with nothing selected submits its FIRST option; and
# `data.status || 'available'` stored whatever arrived. Opening either unit in the admin and
# saving it -- even to fix a typo -- published it. The cornhole duplicate would go live at
# $100 beside the $20 add-on (two listings, ONE physical set, conflicts keyed on
# equipment_id), and the night-before service would be offered in the funnel as a +$100 add-on.
#
# WHY THIS GATE IS SHAPED THIS WAY. Asserting "the form has a hidden option" would only fix
# today. Section 3 instead reads the DISTINCT STATUSES OUT OF THE DATABASE and requires each
# one to exist as an option, so the next status set out of band fails CI rather than the
# business. Section 4 proves the behaviour through a real multipart POST -- the form declares
# enctype="multipart/form-data", so that is what a browser actually sends -- because the
# source assertions cannot tell a working fallback from a plausible-looking one.
#
# NO pipefail: grep -q plus pipefail turns a successful match into a failed pipeline.
set -u

PORT=3293
NAME=bm-statusopt-gate
IMG=bounceman-web:candidate
WORK=/tmp/bm-statusopt-work
ADMIN=/opt/bounceman/routes/admin.js
FORM=/opt/bounceman/views/admin/equipment/form.ejs
FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
cleanup
mkdir -p "$WORK/data" "$WORK/uploads"
bash /opt/bounceman/ci/snapshot-db.sh "$WORK/data/bounceman.db" || {
  echo "BROKEN GATE: could not snapshot the production database"; exit 1; }

# ---- 1. SOURCE: the allowlist exists and knows about 'hidden' ------------------
if grep -qF 'const EQUIPMENT_STATUSES' "$ADMIN"; then ok "admin.js declares an EQUIPMENT_STATUSES allowlist"
else bad "admin.js has no EQUIPMENT_STATUSES allowlist"; fi
if grep -E 'const EQUIPMENT_STATUSES' "$ADMIN" | grep -q "'hidden'"; then ok "the allowlist includes 'hidden'"
else bad "the allowlist does not include 'hidden' -- the two hidden rows cannot round-trip"; fi

# ---- 2. SOURCE: neither write path may coerce an unknown status to 'available' --
# Count CODE, not comments. The R35 comment block in admin.js quotes the broken
# expression on purpose, and the first version of this assertion matched that quote and
# reported the bug it was documenting. Strip `//` line comments before counting.
N_RAW=$(sed 's://.*::' "$ADMIN" | grep -cF "data.status || 'available'")
[ "$N_RAW" = "0" ] && ok "no write path takes the submitted status verbatim" \
  || bad "$N_RAW write path(s) still use \`data.status || 'available'\` -- an unknown status publishes the unit"
N_SAFE=$(sed 's://.*::' "$ADMIN" | grep -cF 'statusInput(data.status')
[ "$N_SAFE" = "2" ] && ok "both write paths (create + update) route status through statusInput" \
  || bad "expected 2 statusInput call sites, found $N_SAFE"
if grep -qF 'const prevStatus' "$ADMIN"; then ok "the update path reads the stored status to fall back to"
else bad "the update path has no stored-status fallback"; fi

# ---- 3. DB <-> TEMPLATE: every status actually in use must be selectable -------
# This is the assertion that keeps working after today.
STATUSES=$(docker run --rm -v "$WORK/data":/app/data -e DB_PATH=/app/data/bounceman.db "$IMG" \
  node -e 'const d=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});
  process.stdout.write(d.prepare("SELECT DISTINCT status FROM equipment WHERE status IS NOT NULL").all().map(r=>r.status).join(" "));' 2>/dev/null)
if [ -z "$STATUSES" ]; then
  echo "BROKEN GATE: could not read statuses from the database copy"; exit 1
fi
echo "      statuses present in the database: $STATUSES"
for st in $STATUSES; do
  if grep -qF "<option value=\"$st\"" "$FORM"; then ok "status '$st' is selectable in the equipment form"
  else bad "status '$st' EXISTS IN THE DATABASE but the form has no option for it -- saving such a unit changes its status"; fi
done

# ---- 4. BEHAVIOUR: a real multipart POST must not move a hidden unit -----------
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
TOKEN=$(docker exec "$NAME" node -e '
const jwt = require("/app/node_modules/jsonwebtoken");
process.stdout.write(jwt.sign({id:1,email:"gate@local",role:"admin"}, process.env.JWT_SECRET, {expiresIn:"10m"}));
')
[ -n "$TOKEN" ] || { echo "BROKEN GATE: could not mint a token"; exit 1; }

# A unit that is hidden right now, chosen from the data rather than hardcoded.
read -r EQID EQNAME EQCAT <<EOF
$(docker exec "$NAME" node -e 'const d=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});
const r=d.prepare("SELECT id,name,category FROM equipment WHERE status=? LIMIT 1").get("hidden");
if(!r){process.exit(3);} process.stdout.write(r.id+" "+r.name.replace(/ /g,"_")+" "+r.category);')
EOF
if [ -z "${EQID:-}" ]; then
  echo "BROKEN GATE: no hidden unit in the database to test with"; exit 1
fi
echo "      probing with hidden unit $EQID ($EQNAME)"

statusOf() {
  docker exec "$NAME" node -e 'const d=require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db",{readonly:true});
  const r=d.prepare("SELECT status FROM equipment WHERE id=?").get(process.argv[1]);
  process.stdout.write(r?r.status:"MISSING");' "$1"
}

# Post the form the way the browser does: multipart, every field the handler reads
# unguarded, and price_extra_day > 0 or the handler bounces with a 422.
postForm() {  # $1 = extra curl args for the status field (may be empty)
  curl -s -o /dev/null -w '%{http_code}' --max-time 25 -H "Cookie: token=$TOKEN" \
    -F "name=$(echo "$EQNAME" | tr _ ' ')" -F "category=$EQCAT" \
    -F 'description=gate' -F 'short_description=gate' -F 'dimensions=gate' \
    -F 'age_range=gate' -F 'manufacturer=gate' -F 'model=' -F 'serial_number=' \
    -F 'price_daily=100' -F 'price_extra_day=75' -F 'condition=new' \
    ${1:+$1} \
    "http://127.0.0.1:$PORT/admin/equipment/$EQID"
}

BEFORE=$(statusOf "$EQID")
[ "$BEFORE" = "hidden" ] && ok "the probe unit starts 'hidden'" || bad "probe unit starts '$BEFORE', not hidden"

# 4a. no status field at all -- exactly what a <select> with nothing selected used to do
#     is worse than this, but this is the strictly weaker case and must also hold.
CODE=$(postForm "")
AFTER=$(statusOf "$EQID")
[ "$AFTER" = "hidden" ] && ok "a save with NO status field left it 'hidden' (http $CODE)" \
  || bad "a save with no status field changed it to '$AFTER' -- the unit was published (http $CODE)"

# 4b. the real regression: the browser submits the FIRST option, 'available'.
#     After the fix the form offers 'hidden', so a hidden row submits 'hidden'.
#     An UNRECOGNISED value must also not win.
CODE=$(postForm "-F status=not-a-real-status")
AFTER=$(statusOf "$EQID")
[ "$AFTER" = "hidden" ] && ok "a save with an unrecognised status left it 'hidden' (http $CODE)" \
  || bad "an unrecognised status changed it to '$AFTER' -- the fallback does not hold (http $CODE)"

# 4c. NON-VACUITY. The two checks above would also pass if status were simply immutable,
#     which would be a different bug. An explicit, valid change must still take effect.
CODE=$(postForm "-F status=maintenance")
AFTER=$(statusOf "$EQID")
[ "$AFTER" = "maintenance" ] && ok "an explicit valid status change still applies (not frozen)" \
  || bad "an explicit 'maintenance' did NOT apply (got '$AFTER') -- status is now uneditable (http $CODE)"

# 4d. and 'hidden' itself must be settable, or the form still cannot express it.
CODE=$(postForm "-F status=hidden")
AFTER=$(statusOf "$EQID")
[ "$AFTER" = "hidden" ] && ok "'hidden' can be set through the form" \
  || bad "'hidden' could not be set through the form (got '$AFTER') (http $CODE)"

echo "STATUSOPTIONS_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
