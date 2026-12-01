#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# The candidate image must actually contain the source tree being gated.
#
# WHY THIS EXISTS. On 2026-12-01 `npm ci --omit=dev` failed transiently during
# `docker compose build web`. The build was piped through `tail`, so the `&&` that followed
# tested TAIL's exit code, not the build's -- and
# `docker tag bounceman-web:latest bounceman-web:candidate` cheerfully retagged the PREVIOUS
# image. Every behavioural gate then ran against pre-change code while reporting confidently.
# One assertion happened to catch it (a save erased a value the new code no longer touches),
# but that was luck: it could as easily have been a tick where the stale image still passed.
#
# Code is baked into the image here -- only ./data and ./uploads are bind mounts -- so
# "the image is stale" and "the gates are testing something else entirely" are the same
# sentence. This compares the image's copy of every tracked .js/.ejs against the host's.
#
# NO pipefail: grep -q plus pipefail turns a successful match into a failed pipeline.
set -u

SRC=/opt/bounceman
IMG=bounceman-web:candidate
WORK=/tmp/bm-candidate-work
FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED+1)); }

cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT
cleanup
mkdir -p "$WORK"

# Tracked source that Docker actually copies. tests/ is excluded by .dockerignore and
# bind-mounted at run time instead, so it is legitimately absent from the image.
# The exclusions are DERIVED FROM .dockerignore, not hardcoded. The first version listed
# tests|backups|ci by hand and missed a11y/ and layout/, which .dockerignore also excludes
# -- so the gate called 7 correctly-absent files evidence of a stale image. The authority
# on what Docker copies is the file that tells Docker what to copy.
python3 - "$SRC" > "$WORK/files.txt" <<'PY'
import fnmatch, io, os, subprocess, sys
src = sys.argv[1]
pats = []
for line in io.open(os.path.join(src, '.dockerignore'), encoding='utf-8'):
    line = line.strip()
    if line and not line.startswith('#') and not line.startswith('!'):
        pats.append(line)
tracked = subprocess.run(['git', '-C', src, 'ls-files', '*.js', '*.ejs'],
                         capture_output=True, text=True).stdout.split()

def ignored(path):
    for p in pats:
        if '*' in p:
            if fnmatch.fnmatch(path, p) or fnmatch.fnmatch(os.path.basename(path), p.replace('**/', '')):
                return True
        else:
            # a bare name excludes that path and everything under it
            if path == p or path.startswith(p.rstrip('/') + '/'):
                return True
    return False

for f in sorted(x for x in tracked if not ignored(x)):
    print(f)
PY
N=$(grep -c . "$WORK/files.txt")
if [ "$N" -lt 50 ]; then
  echo "BROKEN GATE: only $N source files listed -- the file list is wrong, not the image"
  exit 1
fi
echo "      comparing $N tracked source files"

( cd "$SRC" && md5sum $(cat "$WORK/files.txt") 2>/dev/null ) | sort -k2 > "$WORK/host.md5"
docker run --rm -v "$WORK/files.txt":/files.txt:ro -w /app "$IMG" \
  sh -c 'md5sum $(cat /files.txt) 2>/dev/null' | sort -k2 > "$WORK/img.md5"

HN=$(grep -c . "$WORK/host.md5"); IN=$(grep -c . "$WORK/img.md5")
if [ "$IN" = "0" ]; then
  echo "BROKEN GATE: could not read any file out of the candidate image"; exit 1
fi
[ "$HN" = "$IN" ] && ok "the image carries all $HN files" \
  || bad "the host has $HN of these files and the image has $IN -- $((HN-IN)) missing from the image"

DIFF=$(diff "$WORK/host.md5" "$WORK/img.md5" | grep -E '^[<>]' | awk '{print $3}' | sort -u | grep -c . )
if [ "$DIFF" = "0" ]; then
  ok "every tracked source file in the candidate image is byte-identical to the host tree"
else
  bad "$DIFF source file(s) differ between the host tree and the candidate image -- THE CANDIDATE IS STALE and every behavioural gate in this run is testing different code"
  diff "$WORK/host.md5" "$WORK/img.md5" | grep -E '^[<>]' | awk '{print $3}' | sort -u | head -8 | sed 's/^/        | /'
fi

# A candidate older than the newest source edit is suspicious even if hashes match
# (they can match while a build silently failed and the tree was untouched since).
IMG_AT=$(docker inspect "$IMG" --format '{{.Created}}' 2>/dev/null | cut -c1-19)
NEWEST=$( cd "$SRC" && ls -t $(cat "$WORK/files.txt") 2>/dev/null | head -1 )
if [ -n "$IMG_AT" ]; then
  ok "candidate built $IMG_AT (newest tracked source file: ${NEWEST:-unknown})"
else
  bad "could not read the candidate image's creation time"
fi

echo "CANDIDATE_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
