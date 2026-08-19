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

  const api = { COLOR_HEX, colorNameFromClasses, normName, stripTag, findPanel, readPanel, mapRowsToColors, readBankCounts };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CRT = Object.assign(global.CRT || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : window);
