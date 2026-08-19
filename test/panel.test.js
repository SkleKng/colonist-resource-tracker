// Panel-reader tests: pure logic, the colorName->hex table cross-validated
// against both captured games, and a selector contract against the saved
// sidebar snapshot (test/fixtures/panel-sidebar.html).
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  COLOR_HEX, colorNameFromClasses, normName, stripTag, mapRowsToColors,
} = require('../src/panel.js');
const { normColor } = require('../src/parse.js');
const { loadFixture } = require('./adapter.js');

test('COLOR_HEX table matches the colors observed in both captured games', () => {
  // game 1: Silva red, Pettit green, Skle orange, Hump blue
  // game 2: dyseus black, SamuelAlito1 red, BabbyMac7456 blue, fybgambit orange
  assert.strictEqual(COLOR_HEX.red, normColor('rgb(207, 68, 73)'));
  assert.strictEqual(COLOR_HEX.green, normColor('rgb(34, 129, 3)'));
  assert.strictEqual(COLOR_HEX.orange, normColor('rgb(207, 107, 46)'));
  assert.strictEqual(COLOR_HEX.blue, normColor('rgb(40, 95, 189)'));
  assert.strictEqual(COLOR_HEX.black, normColor('rgb(61, 61, 61)'));

  // every color that appears in the fixtures is covered by the table
  const hexes = new Set(Object.values(COLOR_HEX));
  for (const f of ['./fixtures/game1-bots.json', './fixtures/game2-real.json']) {
    const { roster } = loadFixture(path.resolve(__dirname, f));
    for (const hex of roster.keys()) {
      assert.ok(hexes.has(hex), `fixture color ${hex} missing from COLOR_HEX`);
    }
  }
});

test('colorNameFromClasses reads the avatar color prefix', () => {
  assert.strictEqual(
    colorNameFromClasses(['container-k26ZLqas', 'red-mDDVK4ZW', 'avatar-wo8dAsb3']),
    'red'
  );
  assert.strictEqual(
    colorNameFromClasses(['container-k26ZLqas', 'hasBackground-eQdsNEZD']),
    null
  );
  // 'ribbon-' etc. must not false-positive
  assert.strictEqual(colorNameFromClasses(['ribbon-lTUSyke_']), null);
});

test('name normalization joins panel tags with log names', () => {
  assert.strictEqual(normName('Hashum#2630'), 'Hashum2630');
  assert.strictEqual(stripTag('Hashum#2630'), 'Hashum');
  // fused form seen in logs
  assert.strictEqual(normName('BabbyMac7456'), 'BabbyMac7456');
});

test('mapRowsToColors: hex primary, unique-name fallback, ambiguity dropped', () => {
  const order = ['#cf4449', '#285fbd', '#cf6b2e'];
  const roster = new Map([
    ['#cf4449', 'Alice'],
    ['#285fbd', 'BabbyMac7456'],
    ['#cf6b2e', 'Alice'], // duplicate display name — ambiguous
  ]);
  const rows = [
    { name: 'Alice#1111', colorName: 'red', hex: '#cf4449', resources: 3, isSelf: false },
    // unknown color name -> hex null -> resolved by unique name match
    { name: 'BabbyMac#7456', colorName: 'mysticblue', hex: null, resources: 5, isSelf: false },
    // duplicate name, no usable hex -> must be dropped, not guessed
    { name: 'Alice#2222', colorName: null, hex: null, resources: 9, isSelf: false },
  ];
  const mapped = mapRowsToColors(rows, order, roster);
  assert.deepStrictEqual(mapped, { '#cf4449': 3, '#285fbd': 5 });
});

test('selector contract: the saved sidebar snapshot contains every anchor we rely on', () => {
  const html = fs.readFileSync(path.resolve(__dirname, 'fixtures/panel-sidebar.html'), 'utf8');
  const anchors = [
    'data-player-information-container="true"',
    'data-player-color=',
    'data-resource-card="true"',
    'data-development-card="true"',
    'class="count-', // count badge text element
    'username', // username-* / usernameLarge-* class prefix
    'currentUser', // marks self's row
  ];
  for (const a of anchors) {
    assert.ok(html.includes(a), `anchor missing from snapshot: ${a}`);
  }
  // color class prefixes present on avatar containers
  for (const prefix of ['red-', 'blue-', 'orange-', 'green-']) {
    assert.ok(new RegExp('class="[^"]*\\b' + prefix).test(html), `color class ${prefix} missing`);
  }
  // the trap: badge background-color is the same blue on every row — make
  // sure nobody "fixes" the reader to use it (4 rows, 8 badges, one color)
  const badges = html.match(/countBadge[^>]*background-color: rgb\(40, 95, 189\)/g) || [];
  assert.strictEqual(badges.length, 8);
});

test('bank container (bot games) cannot collide with the player-row selectors', () => {
  // In bot games the bank shows per-resource count badges (fixture:
  // bank-container-badges.html); in real games it does not. The player-row
  // reader anchors on [data-player-color] rows and [data-resource-card],
  // neither of which the bank container has — so bank badges can never be
  // mistaken for a player's hand count in either mode.
  for (const f of ['fixtures/bank-container.html', 'fixtures/bank-container-badges.html']) {
    const html = fs.readFileSync(path.resolve(__dirname, f), 'utf8');
    assert.ok(!html.includes('data-player-color'), f + ' has a player-row anchor');
    assert.ok(!html.includes('data-resource-card'), f + ' has a hand-count anchor');
    assert.ok(!html.includes('data-player-information-container'), f + ' is inside the panel root');
    assert.ok(html.includes('data-card-enum='), f + ' lost the bank card anchor');
  }
  // the bot-game variant carries the badges the passive bank cross-check reads
  const badged = fs.readFileSync(path.resolve(__dirname, 'fixtures/bank-container-badges.html'), 'utf8');
  const counts = badged.match(/class="count-[^"]*">(\d+)</g) || [];
  assert.strictEqual(counts.length, 6); // 5 resources + dev deck
});
