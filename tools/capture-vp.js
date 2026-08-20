// capture-vp.js — confirm how a Victory Point card renders in your hand.
//
// Standalone: reads only the DOM, so it works from the ordinary page console
// with any version of the extension loaded (or none at all). It deliberately
// does NOT touch the tracker's state — content scripts run in an isolated
// world, and the live objects are closure-local — because the question here
// is only what colonist puts on the page.
//
// It re-implements the reader's identification rule (art AND enum must agree)
// so it reports, on the spot, whether the mapping the extension ships is
// right for the cards you are actually holding.
//
// Run: F12 -> Console -> paste -> Enter. Result lands on the clipboard.
(() => {
  // What src/panel.js believes. Enum values came from colonist's own bundle;
  // Knight and Road Building are additionally confirmed against a live
  // capture. VP, Monopoly and Year of Plenty are what this script is for.
  const BY_ENUM = {
    1: 'lumber', 2: 'brick', 3: 'wool', 4: 'grain', 5: 'ore',
    11: 'knight', 12: 'vp', 13: 'monopoly', 14: 'roadbuilding', 15: 'yop',
  };
  const BY_ART = {
    card_lumber: 'lumber', card_brick: 'brick', card_wool: 'wool',
    card_grain: 'grain', card_ore: 'ore',
    card_knight: 'knight', card_vp: 'vp', card_monopoly: 'monopoly',
    card_roadbuilding: 'roadbuilding', card_yearofplenty: 'yop',
  };
  const IS_DEV = { knight: 1, vp: 1, monopoly: 1, roadbuilding: 1, yop: 1 };

  const inv = document.querySelector('#player-card-inventory');
  const cards = !inv ? [] : [...inv.querySelectorAll('[data-card-enum]')].map((el) => {
    const img = el.querySelector('img[src*="card_"]');
    const art = img ? (img.getAttribute('src') || '').split('/').pop().split('.')[0] : null;
    const en = el.getAttribute('data-card-enum');
    return {
      enum: en,
      art,
      byEnum: BY_ENUM[en] || null,
      byArt: art ? BY_ART[art] || null : null,
      agree: !!(art && BY_ART[art] && BY_ART[art] === BY_ENUM[en]),
    };
  });

  const dev = {};
  const resources = {};
  let unidentified = 0;
  for (const c of cards) {
    if (!c.agree) { unidentified++; continue; }
    const bucket = IS_DEV[c.byArt] ? dev : resources;
    bucket[c.byArt] = (bucket[c.byArt] || 0) + 1;
  }
  const devTotal = Object.values(dev).reduce((a, b) => a + b, 0);
  const resTotal = Object.values(resources).reduce((a, b) => a + b, 0);

  // The sidebar's own badges for your row — the independent cross-check.
  const selfRow = [...document.querySelectorAll('[data-player-color]')]
    .find((r) => r.querySelector('[class*="currentUser"]'));
  const num = (sel) => {
    const el = selfRow && selfRow.querySelector(sel + ' [class*="count-"]');
    const n = el ? parseInt(el.textContent, 10) : NaN;
    return Number.isNaN(n) ? null : n;
  };
  const sidebarDev = num('[data-development-card="true"]');
  const sidebarRes = num('[data-resource-card="true"]');

  const out = {
    capturedAt: new Date().toISOString(),
    inventoryFound: !!inv,
    dev,
    resources,
    devTotal,
    resTotal,
    sidebarDev,
    sidebarRes,
    devCrossCheck: sidebarDev === devTotal ? 'MATCH' : 'MISMATCH',
    resCrossCheck: sidebarRes === resTotal ? 'MATCH' : 'MISMATCH',
    unidentified,
    // the payload if something is unrecognised — art name and enum, so the
    // tables can be corrected rather than guessed at
    unknownCards: [...new Set(
      cards.filter((c) => !c.agree).map((c) => `art=${c.art} enum=${c.enum}`)
    )],
    cards,
  };

  const holdingVp = (dev.vp || 0) > 0;
  console.log(
    '%c' + (unidentified
      ? '✗ ' + unidentified + ' card(s) NOT identified — this is the interesting case'
      : holdingVp
        ? '✓ VP confirmed: ' + dev.vp + ' held, art card_vp / enum 12'
        : '✓ all cards identified (no VP in hand right now)'),
    'color:' + (unidentified ? '#cf5f4a' : '#7fb069') + ';font-weight:600'
  );
  try {
    copy(JSON.stringify(out, null, 1));
    console.log('copied to clipboard');
  } catch (e) {
    console.log('clipboard unavailable — the object is below');
  }
  console.log(out);
  return out;
})();
