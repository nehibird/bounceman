#!/usr/bin/env bash
# Write a CONSISTENT snapshot of the production database to <dest>.
#
#   usage: bash /opt/bounceman/ci/snapshot-db.sh <dest-file> [image]
#
# WHY THIS EXISTS. `cp /opt/bounceman/data/bounceman.db "$WORK/data/bounceman.db"` was in 43
# gates, and it is wrong. The database runs in WAL mode (`journal_mode = wal`), so commits
# live in bounceman.db-wal until SQLite checkpoints them -- copying one of the three files
# silently drops everything since the last checkpoint. Measured 2026-12-01: the .db file was
# stamped 03:00 while the -wal was stamped 14:29 and held 650 KB; a bare copy had 125
# settings rows against production's 126. The missing row was one a deploy had seeded
# minutes earlier, which is the only reason anyone noticed -- every other value in that
# database was old enough to have been checkpointed, so the gates had looked right for weeks.
#
# This is the second time in two days a gate turned out to be auditing data that was not
# production's; the first was titan's stale 12-row seed. Same lesson: the path existing was
# never the question.
#
# VACUUM INTO from a READ-ONLY connection includes the WAL, writes a single file, and
# touches nothing in data/. It needs no checkpoint of the live database -- a checkpoint
# would be a write, and data/bounceman.db is read-only outside the documented migration
# carve-out.
set -u

DEST=${1:?snapshot-db.sh: needs a destination file path}
IMG=${2:-bounceman-web:candidate}
SRCDIR=/opt/bounceman/data
DESTDIR=$(cd "$(dirname "$DEST")" 2>/dev/null && pwd) || { mkdir -p "$(dirname "$DEST")"; DESTDIR=$(cd "$(dirname "$DEST")" && pwd); }
DESTBASE=$(basename "$DEST")

rm -f "$DEST"
docker run --rm -v "$SRCDIR":/src:ro -v "$DESTDIR":/dst -e DEST_BASE="$DESTBASE" "$IMG" node -e '
  const Database = require("/app/node_modules/better-sqlite3");
  const db = new Database("/src/bounceman.db", { readonly: true });
  // the SQL wants single quotes round the path, and a literal one would end the shell
  // string this script is wrapped in -- so build it rather than type it.
  const q = String.fromCharCode(39);
  db.exec("VACUUM INTO " + q + "/dst/" + process.env.DEST_BASE + q);
' >/dev/null 2>&1

if [ ! -s "$DEST" ]; then
  echo "BROKEN GATE: snapshot-db.sh could not write $DEST" >&2
  exit 1
fi

# The snapshot must not be SMALLER in content than the live database. Best effort: the live
# container is normally up, and when it is, this is the assertion that catches a lost WAL.
LIVE_N=$(docker exec bounceman-web-1 node -e '
  const db = require("/app/node_modules/better-sqlite3")("/app/data/bounceman.db", {readonly:true});
  process.stdout.write(String(db.prepare("SELECT COUNT(*) c FROM settings").get().c));' 2>/dev/null || true)
SNAP_N=$(docker run --rm -v "$DESTDIR":/dst:ro -e DEST_BASE="$DESTBASE" "$IMG" node -e '
  const db = require("/app/node_modules/better-sqlite3")("/dst/" + process.env.DEST_BASE, {readonly:true});
  process.stdout.write(String(db.prepare("SELECT COUNT(*) c FROM settings").get().c));' 2>/dev/null || true)

if [ -z "${SNAP_N:-}" ]; then
  echo "BROKEN GATE: snapshot at $DEST is not a readable SQLite database" >&2
  exit 1
fi
if [ -n "${LIVE_N:-}" ] && [ "$SNAP_N" -lt "$LIVE_N" ]; then
  echo "BROKEN GATE: snapshot has $SNAP_N settings rows but production has $LIVE_N -- the WAL was not captured" >&2
  exit 1
fi
exit 0
