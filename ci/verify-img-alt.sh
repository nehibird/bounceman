#!/usr/bin/env bash
# RUNS-ON: vps   (read by ci/gate-content.sh -- do not remove)
# R62 gate.
#
# Every <img> a customer can be served must carry an alt attribute.
#
# Why a source gate and not another axe rule: ci/verify-contrast.sh runs ONE axe rule,
# colour-contrast, and its pass/fail is a ratchet on a violation COUNT. Folding a second
# rule into that number would make the ratchet mean two different things at once. This
# checks the only thing that actually goes wrong -- an <img> written without an alt -- and
# it is deterministic, which an axe run over a CDN-built DOM is not.
#
# It found three on the add-ons step: the card is assembled in client-side JS and the alt
# was simply never written, while the catalogue template beside it has always had one.
# Lighthouse scored /booking/select 93 on accessibility because of them, and no gate here
# looked at images at all.
#
# An EMPTY alt="" is allowed and is not an oversight: it is the correct markup for a purely
# decorative image, and axe accepts it. A MISSING attribute is the fault.
set -uo pipefail

FAILED=0
ok()  { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILED=$((FAILED + 1)); }

ROOT=/opt/bounceman
REPORT=$(python3 - "$ROOT" <<'PY'
import os, re, sys
root = sys.argv[1]
targets = []
for base in ("views/public", "views/layouts"):
    for dirpath, _dirs, files in os.walk(os.path.join(root, base)):
        for fn in files:
            if fn.endswith(".ejs"):
                targets.append(os.path.join(dirpath, fn))

if not targets:
    print("NOTARGETS")
    sys.exit(0)

missing = []
total = 0
for path in sorted(targets):
    for i, line in enumerate(open(path, encoding="utf-8").read().split("\n"), 1):
        for m in re.finditer(r"<img\b[^>]*>", line):
            tag = m.group(0)
            # A real image names a source. The first cut of this gate flagged
            # equipment-detail.ejs:122, which is the words "<img>" inside a `//` comment
            # explaining the preload -- a finding about prose, not about markup. Requiring
            # src= drops comment text and keeps every tag that can actually render,
            # including the ones built by string concatenation in client-side JS (which is
            # where the three real misses were).
            if not re.search(r"\bsrc\s*=", tag):
                continue
            total += 1
            if not re.search(r"\balt\s*=", tag):
                missing.append("%s:%d %s" % (os.path.relpath(path, root), i, tag[:90]))
print("TOTAL %d" % total)
for x in missing:
    print("MISSING " + x)
PY
)

if printf '%s' "$REPORT" | grep -q '^NOTARGETS'; then
  echo "BROKEN GATE: found no public .ejs templates to scan"
  exit 1
fi

TOTAL=$(printf '%s' "$REPORT" | awk '/^TOTAL/ {print $2}')
if [ -z "$TOTAL" ] || [ "$TOTAL" -lt 5 ]; then
  echo "BROKEN GATE: only $TOTAL <img> tags found across the public templates -- the scan is not looking at the right files"
  exit 1
fi
ok "scanned $TOTAL <img> tags across the public templates"

MISSING=$(printf '%s' "$REPORT" | grep '^MISSING ' | sed 's/^MISSING //')
if [ -z "$MISSING" ]; then
  ok "every public <img> carries an alt attribute"
else
  N=$(printf '%s\n' "$MISSING" | wc -l)
  bad "$N public <img> tag(s) have NO alt attribute"
  printf '%s\n' "$MISSING" | sed 's/^/      /'
fi

echo "IMGALT_FAILED=$FAILED"
[ "$FAILED" -eq 0 ] || exit 1
