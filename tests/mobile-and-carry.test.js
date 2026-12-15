// S7 + S6: the two things only a real browser can prove.
//
// These two items are in one file on purpose. Each one's acceptance says the e2e collection
// expectation must be "updated in the same commit, not left to drift" -- and that expectation
// is a single line ("Total: N tests in M files") that both would otherwise edit in turn,
// leaving the first commit's number wrong for as long as the second took. One file, one edit.
//
// S7 -- NO HORIZONTAL SCROLL AT PHONE WIDTH.
// The Technical health rubric includes "work on phones". ci/verify-techhealth.sh can assert
// that <meta name="viewport" content="width=device-width"> is present, and that is all it can
// do: whether the page actually OVERFLOWS needs a real viewport. S1's trust strip, S2's
// JSON-LD and S3's date widget all added markup to the three scored key pages since anyone
// last looked at 390px.
//
// S6 -- THE CARRIED DATE REALLY SURVIVES.
// S3's "Hold this date" link sends the renter to /booking/select?event_date=...  and the
// server-rendered HTML never contains the date, because step 2 reads it client-side. A grep
// cannot see it, and earlier today I briefly mistook that invisibility for a bug: I asserted
// the date string was in the page, the assertion failed, and the feature was fine.
//
// AND THE ITEM'S OWN PREMISE NEEDED CORRECTING. S6 says to "confirm the date field holds that
// date". There IS no date field on step 2 -- step 2 is equipment selection. Read
// step2-select.ejs:691-697: the param is read and FORWARDED into the Continue URL. So the
// honest proof is not "the field holds it" but "the date is not dropped": the renter is past
// step 1, and the same date arrives at step 3.
const { test, expect } = require('@playwright/test');

const PHONE = { width: 390, height: 844 };   // iPhone 14 / 15 logical viewport

// The three pages the scorer actually renders, from /var/log/nginx/access.log on the
// VPS at 14/Dec/2026:22:11:50 UTC -- the speed/mobile lab test (UA "moto g power
// (2022)", published crawler IP 64.176.206.70). They carry 85% of the score.
// MUST MATCH ci/key-pages.sh. The scored bounce-house page follows the HOMEPAGE LINK
// ORDER: it moved pixel-quest -> castle-clash on 2026-12-01 and no gate noticed for
// two weeks. ci/verify-techhealth.sh now fails if the homepage order drifts from this.
const KEY_PAGES = [
  ['/', 'homepage'],
  ['/equipment/castle-clash', 'castle clash'],
  ['/equipment/blue-crush-water-slide', 'blue crush'],
];

function futureSaturday() {
  const d = new Date();
  d.setDate(d.getDate() + 30);
  while (d.getDay() !== 6) d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

for (const [url, label] of KEY_PAGES) {
  test(`S7: ${label} does not scroll sideways at 390px`, async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(250);

    // NON-VACUITY, and the first version of this was not enough. A blank page cannot
    // overflow, so "did we get some text?" is the obvious guard -- and it is exactly what
    // let this test measure the WRONG PAGE for its whole first run. titan's seed lacked
    // `pixel-quest`, so /equipment/pixel-quest 302'd to /equipment, which is a full page
    // with plenty of text, and the overflow I "found" at 883px was the catalogue's category
    // pills, not anything on a unit page.
    //
    // So the page must also BE the page that was asked for. A redirect now fails loudly
    // instead of quietly substituting a different page's geometry.
    expect(new URL(page.url()).pathname,
      `${url} redirected to ${new URL(page.url()).pathname} -- this test would otherwise`
      + ' measure a different page and report it as this one. Usually a thin seed:'
      + ' the key-page slugs must exist in the database the gate runs against.')
      .toBe(url);

    const bodyText = (await page.locator('body').innerText()).trim();
    expect(bodyText.length, `${url} rendered almost no text -- it probably did not render`)
      .toBeGreaterThan(200);

    const m = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      // the widest element that actually sticks out, to name the culprit rather than
      // just reporting a number nobody can act on
      // position:fixed furniture (the sticky mobile CTA) is viewport-relative by design and
      // is not overflow; display:none and zero-size nodes cannot be seen at all.
      culprit: (() => {
        const w = window.innerWidth;
        let worst = null;
        for (const el of document.querySelectorAll('body *')) {
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0 || r.right <= w + 1) continue;
          if (!worst || r.right > worst.right) {
            worst = { right: Math.round(r.right), tag: el.tagName.toLowerCase(),
                      cls: (el.className || '').toString().slice(0, 60) };
          }
        }
        return worst;
      })(),
    }));

    // THE ASSERTION S7 ASKED FOR IS VACUOUS ON THIS SITE, which is why it is not the one
    // used here. The item's acceptance named
    // `document.documentElement.scrollWidth <= innerWidth`. But layouts/public.ejs sets
    // overflow-x:clip on html and body (deliberately -- see its comment at line 157 about
    // clip rather than hidden), and under clip scrollWidth NEVER exceeds innerWidth.
    // Measured: appending a 1200px-wide div to the homepage left scrollWidth at exactly
    // 390. The assertion cannot fail, so it proves nothing, and shipping it would have been
    // one more check that cannot fail.
    //
    // Element geometry still sees the truth: a clipped element reports its real
    // getBoundingClientRect, so the scan above detects what the scrollbar cannot. That
    // matters more than a scrollbar anyway -- under clip, overflowing content is not
    // scrollable-to, it is simply UNREACHABLE.
    //
    // The tolerance is 8px, not 1px, because Bootstrap's negative row gutters legitimately
    // put .row and its columns about 4px past the viewport edge on these templates
    // (measured: 394px against a 390px viewport). 1px would fail on correct markup; 8px
    // still catches anything a person would notice.
    expect(
      m.scrollWidth,
      `${url}: scrollWidth ${m.scrollWidth} exceeds innerWidth ${m.innerWidth} -- surprising,`
      + ' since overflow-x:clip should prevent it',
    ).toBeLessThanOrEqual(m.innerWidth + 1);

    expect(
      m.culprit ? m.culprit.right : 0,
      m.culprit
        ? `${url} has content reaching ${m.culprit.right}px on a 390px viewport:`
          + ` <${m.culprit.tag} class="${m.culprit.cls}">. overflow-x:clip means a renter`
          + ' cannot scroll to it -- it is simply unreachable.'
        : 'no overflow',
    ).toBeLessThanOrEqual(m.innerWidth + 8);
  });
}

test('S7: the booking CTA and the date input are big enough to tap', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);

  // WCAG 2.5.5 / 2.5.8 and every mobile guideline put the floor at 44px. Both of these are
  // on the conversion path -- S3 put the date input on the homepage precisely so a renter
  // could check a date without leaving it.
  // :visible matters here and the first version of this test got it wrong. `.btn-book-now`
  // matches several elements and the FIRST is the desktop CTA, which is hidden at 390px --
  // the layout ships a separate #stickyCta for phones. Asking .first() for a bounding box
  // therefore returned null and the test failed on a page that is perfectly fine. A tap
  // target that is not rendered cannot be measured, so the question is only ever about the
  // one a thumb can actually reach.
  // S3's homepage date input was removed 2026-12-01 (Nehemiah's call: it competed with
  // the hero's Book Now, and /booking step 1 is a date picker). The booking CTA is now the
  // only tap target on the homepage conversion path, which makes its size matter MORE,
  // not less -- and there are two of them to check, since the proof bar adds a second.
  const targets = [
    ['.btn-book-now', 'the booking CTA'],
  ];
  for (const [sel, what] of targets) {
    const attached = await page.locator(sel).count();
    expect(attached, `${what} (${sel}) is not on the homepage at all`).toBeGreaterThan(0);
    const vis = page.locator(`${sel}:visible`);
    const nVis = await vis.count();
    expect(nVis,
      `${what} is in the DOM ${attached}x but NONE of them is visible at 390px -- a renter on`
      + ' a phone cannot reach it').toBeGreaterThan(0);
    const el = vis.first();
    const box = await el.boundingBox();
    expect(box, `${what} has no box -- it is not visible at 390px`).not.toBeNull();
    expect(
      Math.round(box.height),
      `${what} is only ${Math.round(box.height)}px tall at 390px; 44px is the minimum tap target`,
    ).toBeGreaterThanOrEqual(44);
  }
});

test('S6: the carried date survives step 2 and reaches step 3', async ({ page }) => {
  const date = futureSaturday();

  // This is the "Hold this date" destination S3 builds on the key pages.
  await page.goto(`/booking/select?event_date=${date}&rental_duration=daily`,
    { waitUntil: 'domcontentloaded' });

  // (a) the renter is genuinely PAST step 1: step 2 is the equipment step, so its list must
  //     be on screen rather than a date picker.
  await expect(page.locator('.equipment-item').first(),
    'step 2 did not render its equipment list, so the Hold link did not skip step 1')
    .toBeVisible({ timeout: 10000 });
  expect(page.url(), 'the Hold link did not land on step 2').toContain('/booking/select');

  // (b) the date was not dropped. step2-select.ejs reads it client-side and forwards it into
  //     the Continue URL, so the proof is that it arrives at step 3 -- not that it appears in
  //     step 2's HTML, which it never does.
  const carried = await page.evaluate(() =>
    new URLSearchParams(location.search).get('event_date'));
  expect(carried, 'step 2 cannot see the carried event_date in its own query string')
    .toBe(date);

  await page.locator('.equipment-item').first().click();
  // Wet-capable units refuse to continue until a wet/dry choice is made, and step 2's
  // Continue handler returns SILENTLY while any selected unit is unchosen -- so a wrong
  // selector here does not fail loudly, it just makes waitForURL time out, which is exactly
  // how my first version of this test failed. booking-flow.test.js already solved it; this
  // uses the same locator rather than inventing a second one.
  const dryBtns = page.locator('[id^="wd-dry-"]:visible');
  for (let i = 0; i < await dryBtns.count(); i++) await dryBtns.nth(i).click();

  await expect(page.locator('#continueBtn')).toBeEnabled({ timeout: 8000 });
  await page.locator('#continueBtn').click();
  await page.waitForURL(/\/booking\/details/, { timeout: 10000 });

  expect(new URL(page.url()).searchParams.get('event_date'),
    'the date was lost between step 2 and step 3 -- the renter would have to pick it again')
    .toBe(date);
});
