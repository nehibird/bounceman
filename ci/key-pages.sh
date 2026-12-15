#!/usr/bin/env bash
# NOT A GATE -- a definition, sourced by the gates that audit the scored key pages.
# It carries no RUNS-ON marker on purpose: ci/gate-content-vps.sh globs verify-*.sh,
# so this file is never executed as a gate.
#
# WHY THIS FILE EXISTS. bestbouncebiz scores three key pages -- the home page, the
# bounce-house page and the water-slide page -- and they carry 85% of the website
# score. Which equipment pages those ARE is not fixed: observed 2026-12-15, the
# scorer reads whichever bounce house and whichever water slide the HOME PAGE LINKS
# FIRST. On 2026-12-01 a homepage reorder moved the scored bounce-house page from
# pixel-quest to castle-clash, and because five gates each hardcoded pixel-quest,
# every one of them went on auditing a page that had dropped into the site-wide
# bucket -- for two weeks, reporting green. Hence one definition, and hence the
# assertion in verify-techhealth.sh that the homepage still links these two first.
#
# Evidence for the current values, from /var/log/nginx/access.log on the VPS:
#   14/Dec/2026:22:11:50 UTC, the speed/mobile lab test (UA "moto g power (2022)",
#   from the published crawler IP 64.176.206.70) rendered exactly:
#     /  /equipment/castle-clash  /equipment/blue-crush-water-slide
#   and 52 seconds later BestBounceBizBot/2.2 swept the site-wide set, which by then
#   included /equipment/pixel-quest.
#
# If the homepage order changes again, verify-techhealth.sh FAILS and names the new
# pages. Update these two lines then -- do not silence the gate.

BM_KEY_BOUNCE="/equipment/castle-clash"
BM_KEY_SLIDE="/equipment/blue-crush-water-slide"
BM_KEY_PAGES="/ $BM_KEY_BOUNCE $BM_KEY_SLIDE"

# Was a key page until the 2026-12-01 homepage reorder; now scored in the 15%
# site-wide bucket, where ci/verify-sitewide.sh covers it.
BM_FORMER_KEY="/equipment/pixel-quest"
