# Checks required phrases against VISIBLE TEXT, using the same stripping as depth-count.py.
#
# WHY THIS FILE EXISTS. verify-depth.sh originally grepped these phrases out of RAW HTML, and
# an adversarial audit proved four of the five could not fail:
#   "5.0"                  matched "price":"125.00" inside the JSON-LD, and a CSS comment
#                          ("5.0-5.7:1"). Deleting the visible "5.0 average" from the page left
#                          the grep passing with ZERO occurrences in visible text.
#   "insured"              satisfied by the <title> and the FAQPage JSON-LD alone.
#   "From $"               same.
#   "collected at delivery" same.
# Only "started in 2026" was genuinely visible-only. A gate that passes when the thing it checks
# has been deleted is not a gate -- which is the exact failure this gate was written to prevent.
#
# Usage: depth-phrases.py <file> <phrase> [<phrase> ...]
# Exit 0 if every phrase appears in visible text; 1 otherwise, naming the missing ones.
import re, sys

path, phrases = sys.argv[1], sys.argv[2:]
h = open(path, encoding="utf-8", errors="replace").read()
h = re.sub(r"(?s)<!--.*?-->", " ", h)
body = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", " ", h)
text = re.sub(r"(?s)<[^>]+>", " ", body)
text = text.replace("&#39;", "'").replace("&amp;", "&")
text = re.sub(r"&[a-z#0-9]+;", " ", text)
text = " ".join(text.split())

missing = [p for p in phrases if p not in text]
if missing:
    for p in missing:
        sys.stderr.write("    NOT in visible text: [%s]\n" % p)
    sys.exit(1)
sys.exit(0)
