// panel.js — read the player sidebar: per-player resource/dev-card counts,
// color, and which row is the current user.
//
// Anchors verified against a captured sidebar snapshot (test/fixtures/
// panel-sidebar.html):
//   panel root   [data-player-information-container="true"]
//   player row   [data-player-color]  (numeric enum; 1=red 2=blue 3=orange 4=green)
//   res count    [data-resource-card="true"]  -> [class*="count-"] text
//   dev count    [data-development-card="true"] -> [class*="count-"] text
//   username     [class*="username"]   ("Hashum#2630"; self row uses usernameLarge-)
//   self row     contains [class*="currentUser"]
//   color        class prefix on the avatar container ('red-mDDVK4ZW', ...)
//
// NOT usable: the count badge background-color — it renders rgb(40,95,189)
// on every row regardless of player color.
(function (global) {
  'use strict';

  // Log-span hex per color name. Verified identical across both captured
  // games; cross-checked against fixtures in panel.test.js. Unknown color
  // names simply don't map — the caller falls back to name matching.
  const COLOR_HEX = {
    red: '#cf4449',
    green: '#228103',
    orange: '#cf6b2e',
    blue: '#285fbd',
    black: '#3d3d3d',
  };

  const COLOR_NAMES = /^(red|green|orange|blue|black|purple|white|brown|bronze|pink|yellow|mysticblue)-/;

  function colorNameFromClasses(classList) {
    for (const c of classList) {
      const m = String(c).match(COLOR_NAMES);
      if (m) return m[1];
    }
    return null;
  }

  // Panel shows "Hashum#2630"; the log shows "Hashum" (or possibly the tag
  // fused, "BabbyMac7456"). Normalize both sides by dropping '#'.
  function normName(name) {
    return String(name || '').replace(/#/g, '').trim();
  }
  function stripTag(name) {
    return String(name || '').replace(/#\d+$/, '').trim();
  }

  function findPanel(root) {
    return (root || document).querySelector('[data-player-information-container="true"]');
  }

  function readPanel(panel) {
    const rows = [];
    for (const rowEl of panel.querySelectorAll('[data-player-color]')) {
      const nameEl = rowEl.querySelector('[class*="username"]');
      const resEl = rowEl.querySelector('[data-resource-card="true"] [class*="count-"]');
      const devEl = rowEl.querySelector('[data-development-card="true"] [class*="count-"]');
      if (!nameEl || !resEl) continue;
      let colorName = null;
      for (const el of rowEl.querySelectorAll('[class]')) {
        colorName = colorNameFromClasses(el.classList);
        if (colorName) break;
      }
      const resources = parseInt(resEl.textContent, 10);
      const dev = devEl ? parseInt(devEl.textContent, 10) : null;
      if (Number.isNaN(resources)) continue; // torn read; next tick
      rows.push({
        enum: rowEl.getAttribute('data-player-color'),
        name: nameEl.textContent.trim(),
        colorName,
        hex: colorName ? COLOR_HEX[colorName] || null : null,
        resources,
        dev: Number.isNaN(dev) ? null : dev,
        isSelf: !!rowEl.querySelector('[class*="currentUser"]'),
      });
    }
    return rows;
  }

  // Map panel rows to log colors (the belief's player ids).
  // Primary key: the color-name -> hex table, accepted only if that hex is a
  // known player. Fallback: unique username match against the log roster.
  // Returns { hex: resourceCount } containing only confident matches.
  function mapRowsToColors(rows, order, roster) {
    const byName = new Map(); // normalized log name -> hex (null if ambiguous)
    for (const [hex, name] of roster) {
      const n = normName(name);
      byName.set(n, byName.has(n) ? null : hex);
      const s = normName(stripTag(name));
      if (s !== n) byName.set(s, byName.has(s) ? null : hex);
    }
    const mapped = {};
    for (const row of rows) {
      let hex = row.hex && order.includes(row.hex) ? row.hex : null;
      if (!hex) {
        const cand =
          byName.get(normName(row.name)) || byName.get(normName(stripTag(row.name)));
        if (cand && order.includes(cand)) hex = cand;
      }
      if (hex && !(hex in mapped)) mapped[hex] = row.resources;
    }
    return mapped;
  }

  // Bank card counts (#bank-container). In BOT games each stack's last card
  // carries a count badge; in real games there are no badges and this returns
  // null. Used only as a passive testing cross-check against the tracker's
  // deterministic bank — never as an input to the belief state, since real
  // games don't show it.
  const CARD_ENUM = { 1: 'lumber', 2: 'brick', 3: 'wool', 4: 'grain', 5: 'ore', 10: 'dev' };

  function readBankCounts(root) {
    const bank = (root || document).querySelector('#bank-container');
    if (!bank) return null;
    const counts = {};
    for (const cardEl of bank.querySelectorAll('[data-card-enum]')) {
      const res = CARD_ENUM[cardEl.getAttribute('data-card-enum')];
      if (!res) continue;
      const badge = cardEl.querySelector('[class*="count-"]');
      if (!badge) continue;
      const n = parseInt(badge.textContent, 10);
      if (!Number.isNaN(n)) counts[res] = n;
    }
    return Object.keys(counts).length ? counts : null;
  }

  // --- your own hand (#player-card-inventory) -----------------------------
  //
  // The log never names a drawn development card to anyone, yours included
  // ("P bought" is the whole line). But the game renders YOUR hand face up to
  // you, which makes your dev cards an observation the belief can condition
  // on. This is the reader for that.
  //
  // Anchors verified against test/fixtures/hand-inventory.html, captured live:
  //   inventory root  #player-card-inventory   (unhashed id, like #bank-container)
  //   one card        [data-card-enum] + a card_*.svg image
  //   count           one element per physical card
  //
  // Two independent channels identify a card: the img basename (the repo's
  // rule — never alt text, which is localized) and data-card-enum. They must
  // AGREE or the card is counted as unidentified and the caller distrusts the
  // whole read. A colonist deploy that changes either one fails loudly here
  // instead of silently mislabelling somebody's Victory Point.
  //
  // Enum values cross-checked against colonist's own bundle (ui-game.js):
  //   e[e.Lumber=1] e[e.Brick=2] e[e.Wool=3] e[e.Grain=4] e[e.Ore=5]
  //   e[e.Knight=11] e[e.VictoryPoint=12] e[e.Monopoly=13]
  //   e[e.RoadBuilding=14] e[e.YearOfPlenty=15]
  // (the bundle also has an unrelated Knight=6 in a different enum — this map
  // is scoped to card enums, and the image has to agree anyway)
  //
  // Confirmed against live captures: lumber(1), wool(3), grain(4), knight(11),
  // vp(12), roadbuilding(14). Monopoly(13) and yearofplenty(15) are still
  // bundle-only — never yet seen rendered — which costs nothing if wrong,
  // because a disagreeing card is refused rather than relabelled.
  const HAND_CARD_ENUM = {
    1: 'lumber', 2: 'brick', 3: 'wool', 4: 'grain', 5: 'ore',
    11: 'knight', 12: 'vp', 13: 'monopoly', 14: 'roadbuilding', 15: 'yop',
  };
  const HAND_CARD_IMG = {
    card_lumber: 'lumber', card_brick: 'brick', card_wool: 'wool',
    card_grain: 'grain', card_ore: 'ore',
    card_knight: 'knight', card_vp: 'vp', card_monopoly: 'monopoly',
    card_roadbuilding: 'roadbuilding', card_yearofplenty: 'yop',
  };
  const DEV_KINDS = { knight: 1, vp: 1, monopoly: 1, roadbuilding: 1, yop: 1 };

  // '.../card_wool.a1b2c3.svg' -> 'card_wool'. Mirrors ingest.js's imgBase;
  // kept local so panel.js stays dependency-free, and pinned to agree by test.
  function imgBase(src) {
    return (src || '').split('/').pop().split('?')[0].split('.')[0];
  }

  // Pure half of the reader, so the identification rules can be tested
  // against the captured markup without a DOM.
  // cards: [{ enum: string|number, src: string }]
  // -> { dev, devTotal, resources, resTotal, unidentified }
  function tallyHandCards(cards) {
    const dev = {};
    const resources = {};
    let unidentified = 0;
    let devTotal = 0;
    let resTotal = 0;
    for (const c of cards) {
      const byImg = HAND_CARD_IMG[imgBase(c.src)];
      const byEnum = HAND_CARD_ENUM[c.enum];
      if (!byImg || byImg !== byEnum) {
        unidentified++;
        continue;
      }
      if (DEV_KINDS[byImg]) {
        dev[byImg] = (dev[byImg] || 0) + 1;
        devTotal++;
      } else {
        resources[byImg] = (resources[byImg] || 0) + 1;
        resTotal++;
      }
    }
    return { dev, devTotal, resources, resTotal, unidentified };
  }

  // -> tallyHandCards(...) for your own hand, or null if the inventory isn't
  // on the page (not in a game, or the anchor moved).
  function readHandInventory(root) {
    const inv = (root || document).querySelector('#player-card-inventory');
    if (!inv) return null;
    const cards = [];
    for (const el of inv.querySelectorAll('[data-card-enum]')) {
      const img = el.querySelector('img[src*="card_"]');
      cards.push({
        enum: el.getAttribute('data-card-enum'),
        src: img ? img.getAttribute('src') : '',
      });
    }
    return tallyHandCards(cards);
  }

  const api = { COLOR_HEX, colorNameFromClasses, normName, stripTag, findPanel, readPanel, mapRowsToColors, readBankCounts, readHandInventory, tallyHandCards, imgBase, HAND_CARD_ENUM, HAND_CARD_IMG };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CRT = Object.assign(global.CRT || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : window);
