# Prints "<words> <h1> <h2> <h3> <skips>" for one fetched page.
#
# A FILE, not a heredoc inside the gate: every counting assertion written inline during R66-R72
# was bitten by shell quoting at least once -- an escaped $ became an end-of-string anchor, a
# single-quoted SQL literal closed the surrounding quote. This has no shell between it and the
# regex.
#
# HTML COMMENTS ARE STRIPPED FIRST, and that is not cosmetic. The homepage ships ~101 words of
# developer notes in <!-- -->; counting them inflated every homepage measurement in R66 and R67
# and made a floor that measured our own comments. Script, style and noscript go too -- the
# JSON-LD on these pages runs to hundreds of words, and the LocalBusiness block legitimately
# carries 24-hour opening times that a naive scan reports as a rule violation.
import re, sys

h = open(sys.argv[1], encoding="utf-8", errors="replace").read()
h = re.sub(r"(?s)<!--.*?-->", " ", h)
body = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", " ", h)

text = re.sub(r"(?s)<[^>]+>", " ", body)
text = text.replace("&#39;", "'").replace("&amp;", "&")
text = re.sub(r"&[a-z#0-9]+;", " ", text)
words = len([w for w in text.split() if any(c.isalnum() for c in w)])

levels = [int(m.group(1)) for m in re.finditer(r"(?i)<h([1-6])\b", body)]
skips = sum(1 for a, b in zip(levels, levels[1:]) if b > a + 1)

print("%d %d %d %d %d" % (
    words,
    len(re.findall(r"(?i)<h1\b", body)),
    len(re.findall(r"(?i)<h2\b", body)),
    len(re.findall(r"(?i)<h3\b", body)),
    skips,
))
