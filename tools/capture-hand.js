// capture-hand.js — one-shot DOM probe for the parts of colonist.io the
// tracker does not yet have a capture of: YOUR OWN hand (resource cards and,
// crucially, individual development cards) and anything that displays your
// true victory point total.
//
// Everything the tracker reads has to be pinned by a selector-contract test
// against real captured HTML — all the meaningful class names are webpack
// hashes that change per deploy, so guessing anchors is how you get a HUD
// that silently goes blank after a site push. This script produces the
// capture that lets those anchors be written and pinned.
//
// HOW TO RUN
//   1. Be in a colonist.io game holding at least one development card.
//      Ideally a Victory Point AND something else (a Knight), so the two
//      render side by side and their art can be told apart.
//   2. F12 -> Console tab -> paste this whole file -> Enter.
//   3. The result is copied to your clipboard. Paste it back into Claude, or
//      save it to test/fixtures/.
//
// It only reads the page — no clicks, no network, nothing sent anywhere.
// Player names may appear in the dump; strip them if you care.
(() => {
  // Class names are per-deploy hashes ('username-mDDVK4ZW'); collapse the
  // hash so the shape is readable and diffable across deploys.
  const dehash = (c) => String(c).replace(/-[A-Za-z0-9_-]{6,}$/, '-*');

  const sig = (el) => {
    const o = { tag: el.tagName.toLowerCase() };
    const data = {};
    for (const a of el.attributes) if (a.name.startsWith('data-')) data[a.name] = a.value;
    if (Object.keys(data).length) o.data = data;
    if (el.classList.length) o.cls = [...el.classList].map(dehash);
    if (el.id) o.id = el.id;
    if (el.tagName === 'IMG') o.img = (el.getAttribute('src') || '').split('/').pop();
    const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (t && t.length <= 40) o.txt = t;
    return o;
  };

  // Walk up from an element so we can see which container owns it.
  const chain = (el, n = 5) => {
    const out = [];
    for (let i = 0, cur = el; i < n && cur; i++, cur = cur.parentElement) out.push(sig(cur));
    return out;
  };

  const cards = [...document.querySelectorAll('img[src*="card_"]')];

  // The bank and the player sidebar are already captured and understood.
  // Whatever is left over is the interesting part: your own hand.
  const known = (el) =>
    el.closest('#bank-container') ||
    el.closest('[data-player-information-container="true"]');
  const mine = cards.filter((el) => !known(el));

  // Lowest common ancestor of the un-accounted-for cards ~ your hand container.
  let lca = mine[0] || null;
  for (const el of mine) while (lca && !lca.contains(el)) lca = lca.parentElement;

  // Anything that looks like it could be showing a victory point total. If
  // colonist shows YOU your true score (public + your hidden VP cards), that
  // is a fully automatic read and beats reading the cards themselves.
  const vpish = [...document.querySelectorAll('*')]
    .filter((el) => {
      if (el.children.length > 2) return false;
      const t = (el.textContent || '').trim();
      if (!/^\d{1,2}$/.test(t) && !/victory|point|\bvp\b/i.test(t)) return false;
      const attrs = [...el.attributes].map((a) => a.name + '=' + a.value).join(' ');
      return /victory|point|vp|score/i.test(attrs + ' ' + [...el.classList].join(' '));
    })
    .slice(0, 40)
    .map((el) => chain(el, 3));

  const allData = new Set();
  for (const el of document.querySelectorAll('*')) {
    for (const a of el.attributes) if (a.name.startsWith('data-')) allData.add(a.name);
  }

  const out = {
    capturedAt: new Date().toISOString(),
    url: location.href,
    // every distinct card image on the page — this is what names the dev
    // card art (card_knight? card_victorypoint? something else entirely)
    cardImages: [...new Set(cards.map((c) => (c.getAttribute('src') || '').split('/').pop()))],
    unaccountedCardCount: mine.length,
    handChains: mine.slice(0, 30).map((el) => chain(el)),
    handContainer: lca ? sig(lca) : null,
    handHtml: lca ? lca.outerHTML.slice(0, 40000) : null,
    cardEnums: [...document.querySelectorAll('[data-card-enum]')].map(sig),
    victoryPointish: vpish,
    allDataAttributes: [...allData].sort(),
  };

  const json = JSON.stringify(out, null, 1);
  try {
    copy(json); // DevTools console helper
    console.log('%ccaptured ' + json.length + ' bytes — copied to clipboard', 'color:#7fb069');
  } catch (e) {
    console.log('clipboard copy unavailable; the object is below');
  }
  console.log(out);
  return out;
})();
