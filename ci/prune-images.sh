#!/usr/bin/env bash
# Image pruning for THIS PROJECT ONLY. This box runs six other businesses
# (truelightchristmas, billdesk, wretchedandloved, birdherd-crm, odd-fellow-coffee, three
# Qdrants), so a blanket `docker image prune` is never acceptable here.
#
# WHY THIS REPLACES THE INLINE SNIPPET IN /bounceman-admin-next. That snippet swept orphaned
# layer sets with `awk '$2=="857MB"'` -- a hardcoded image size. G3's switch to
# `npm ci --omit=dev` shrank the image to 742MB, so the sweep silently became a no-op and
# eleven dangling images accumulated. Measured 2026-12-01: ten at 742MB, one at 858MB, while
# the sweep looked for 857MB and found nothing. Disk went 83% -> 86% over the run.
#
# The fix is to stop identifying our images by how big they happen to be. Every image
# `docker compose build` produces here carries
# `com.docker.compose.project=bounceman`, on the dangling ones too -- an exact label, not a
# coincidence of size. That is the discriminator.
set -u

PROJECT=bounceman
KEEP_N=${KEEP_N:-6}
DRY=${DRY:-0}
CONTAINER=bounceman-web-1

run() { if [ "$DRY" = "1" ]; then echo "    [dry] would: $*"; else "$@" >/dev/null 2>&1; fi; }

echo "=== before ==="
df -h / | tail -1

RUNNING=$(docker inspect -f '{{.Image}}' "$CONTAINER" 2>/dev/null | sed 's/sha256://')
[ -n "$RUNNING" ] || { echo "BROKEN: cannot read the running image"; exit 1; }

# ---- 1. bare-SHA tags outside the rollback window ----------------------------
# Never a named tag: latest, candidate and pre-* are all excluded by the shape test.
# pre-* in particular is a deliberate human rollback marker and is NEVER touched here.
KEEP=$(docker images bounceman-web --format '{{.Tag}}|{{.CreatedAt}}' \
       | grep -E '^[0-9a-f]{7}\|' | sort -t'|' -k2 -r | head -"$KEEP_N" | cut -d'|' -f1 | tr '\n' ' ')
echo "=== rollback window (${KEEP_N}): $KEEP"
docker images bounceman-web --format '{{.Tag}}|{{.ID}}' | while IFS='|' read -r t id; do
  echo "$t" | grep -qE '^[0-9a-f]{7}$' || continue
  case " $KEEP " in *" $t "*) continue;; esac
  [ "$id" = "${RUNNING:0:12}" ] && continue
  echo "  dropping tag $t"
  run docker rmi "bounceman-web:$t"
done

# ---- 2. orphaned layer sets, identified by LABEL and not by size -------------
# Every build moves :latest, which leaves the previous image untagged. Those are ours only
# if the compose project label says so; another business's dangling images are not ours to
# remove, and a size match cannot tell the difference anyway.
n=0
for id in $(docker images -f dangling=true --format '{{.ID}}'); do
  proj=$(docker inspect "$id" --format '{{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null)
  [ "$proj" = "$PROJECT" ] || continue
  [ "$id" = "${RUNNING:0:12}" ] && continue
  sz=$(docker images -f dangling=true --format '{{.ID}} {{.Size}}' | awk -v i="$id" '$1==i{print $2}')
  echo "  dropping orphaned layer set $id ($sz, project=$proj)"
  run docker rmi "$id"
  n=$((n+1))
done
echo "=== orphaned layer sets matched by label: $n"

# ---- 3. build cache ----------------------------------------------------------
if [ "$DRY" != "1" ]; then docker builder prune -f >/dev/null 2>&1; fi

echo "=== after ==="
df -h / | tail -1
echo
echo "--- what is left of ours ---"
docker images bounceman-web --format '  {{.Tag}}  {{.Size}}  {{.CreatedSince}}'
echo
echo "--- dangling still on the box, by project (ours must be 0) ---"
for id in $(docker images -f dangling=true --format '{{.ID}}'); do
  docker inspect "$id" --format '  {{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null
done | sort | uniq -c | sort -rn
