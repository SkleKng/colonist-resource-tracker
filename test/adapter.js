// adapter.js — convert captured fixture entries ({i, text, shape, colors})
// into the token-stream format the live DOM extractor produces.
//
// The shape string interleaves literal text with {img.svg} and {PLAYER}
// placeholders. Two lossy spots are reconstructed from the raw text:
//   - "{PLAYER} used"        lost the dev-card name ("Silva used Monopoly")
//   - "stole #"              lost the Monopoly count ("Silva stole 5")
'use strict';

const { normColor } = require('../src/parse.js');

// color -> display name, learned from single-color lines that start with the name
function buildRoster(entries) {
  const roster = new Map();
  for (const e of entries) {
    if (!e.shape.startsWith('{PLAYER}') || e.colors.length !== 1) continue;
    const name = e.text.split(' ')[0];
    if (name) roster.set(normColor(e.colors[0]), name);
  }
  return roster;
}

function entryToTokens(e, roster) {
  if (e.shape === '{hr}') return [{ t: 'hr' }];
  const tokens = [];
  let colorIdx = 0;
  const pieces = e.shape.split(/(\{[^}]*\})/);
  for (const piece of pieces) {
    if (!piece.trim()) continue;
    if (piece === '{PLAYER}') {
      const color = normColor(e.colors[colorIdx++]);
      tokens.push({ t: 'player', color, name: (roster && roster.get(color)) || color });
    } else if (piece.startsWith('{') && piece.endsWith('}')) {
      tokens.push({ t: 'img', v: piece.slice(1, -1).replace(/\.svg$/, '') });
    } else {
      let text = piece;
      // reconstruct the Monopoly count the shape dump collapsed to '#'
      if (/stole #/.test(text)) {
        const m = e.text.match(/ stole (\d+)$/);
        if (m) text = text.replace('stole #', 'stole ' + m[1]);
      }
      tokens.push({ t: 'text', v: text });
    }
  }
  // reconstruct the dev-card name the shape dump dropped
  if (/\{PLAYER\} used\s*$/.test(e.shape)) {
    const m = e.text.match(/ used (.+)$/);
    if (m) tokens.push({ t: 'text', v: m[1] });
  }
  return tokens;
}

function loadFixture(path) {
  const data = require(path);
  const roster = buildRoster(data.entries);
  const entries = data.entries.map((e) => ({
    index: e.i,
    tokens: entryToTokens(e, roster),
  }));
  return { entries, roster };
}

module.exports = { loadFixture, entryToTokens, buildRoster };
