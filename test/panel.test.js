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

// --- your own hand: #player-card-inventory --------------------------------

const {
  readHandInventory, tallyHandCards, imgBase: panelImgBase,
  HAND_CARD_ENUM, HAND_CARD_IMG,
} = require('../src/panel.js');
const { imgBase: ingestImgBase } = require('../src/ingest.js');

const HAND_HTML = fs.readFileSync(
  path.resolve(__dirname, 'fixtures/hand-inventory.html'), 'utf8'
);

// Pull (enum, src) pairs out of the captured markup the same way the DOM read
// does, so the tally tests run against real bytes rather than a hand-written
// idea of what colonist emits.
function cardsFromFixture(html) {
  const cards = [];
  const re = /data-card-enum="(\d+)"[\s\S]*?<img[^>]*src="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) cards.push({ enum: m[1], src: m[2] });
  return cards;
}

test('selector contract: the captured hand inventory has every anchor we rely on', () => {
  assert.match(HAND_HTML, /id="player-card-inventory"/, 'unhashed inventory id');
  assert.match(HAND_HTML, /data-card-enum="\d+"/, 'per-card enum');
  assert.match(HAND_HTML, /src="[^"]*card_[a-z]+\.[0-9a-f]+\.svg"/, 'per-card art');
});

test('hand inventory: the capture reads as 3 Knights and 2 Road Building', () => {
  // Ground truth from the capture: the sidebar showed this player holding 5
  // development cards, and the hand rendered exactly those 5.
  const cards = cardsFromFixture(HAND_HTML);
  assert.strictEqual(cards.length, 5, 'one element per physical card');
  const t = tallyHandCards(cards);
  assert.deepStrictEqual(t.dev, { knight: 3, roadbuilding: 2 });
  assert.strictEqual(t.devTotal, 5);
  assert.strictEqual(t.resTotal, 0);
  assert.strictEqual(t.unidentified, 0);
});

test('hand inventory: resources and dev cards land in separate buckets', () => {
  const t = tallyHandCards([
    { enum: '1', src: 'https://cdn/assets/card_lumber.aaaaaa.svg' },
    { enum: '1', src: 'https://cdn/assets/card_lumber.aaaaaa.svg' },
    { enum: '5', src: 'https://cdn/assets/card_ore.bbbbbb.svg' },
    { enum: '12', src: 'https://cdn/assets/card_vp.cccccc.svg' },
    { enum: '13', src: 'https://cdn/assets/card_monopoly.dddddd.svg' },
    { enum: '15', src: 'https://cdn/assets/card_yearofplenty.eeeeee.svg' },
  ]);
  assert.deepStrictEqual(t.resources, { lumber: 2, ore: 1 });
  assert.deepStrictEqual(t.dev, { vp: 1, monopoly: 1, yop: 1 });
  assert.strictEqual(t.devTotal, 3);
  assert.strictEqual(t.resTotal, 3);
  assert.strictEqual(t.unidentified, 0);
});

test('hand inventory: the two identification channels must agree', () => {
  // A deploy that renumbers an enum, or swaps art, must fail loudly rather
  // than quietly relabel someone's Victory Point as a Knight.
  const t = tallyHandCards([
    { enum: '11', src: 'https://cdn/assets/card_vp.cccccc.svg' }, // enum says Knight, art says VP
    { enum: '99', src: 'https://cdn/assets/card_knight.aaaaaa.svg' }, // unknown enum
    { enum: '11', src: 'https://cdn/assets/card_somethingnew.ffffff.svg' }, // unknown art
    { enum: '11', src: '' }, // image missing entirely (torn render)
  ]);
  assert.strictEqual(t.unidentified, 4);
  assert.strictEqual(t.devTotal, 0);
  assert.deepStrictEqual(t.dev, {});
});

test('hand inventory: every dev type in the deck is identifiable', () => {
  // If a type were missing from either table it could never be conditioned
  // on, which is exactly the bug that would make hidden VP unreadable.
  for (const type of ['knight', 'vp', 'monopoly', 'roadbuilding', 'yop']) {
    assert.ok(
      Object.values(HAND_CARD_ENUM).includes(type),
      type + ' missing from the enum table'
    );
    assert.ok(
      Object.values(HAND_CARD_IMG).includes(type),
      type + ' missing from the art table'
    );
  }
  // and the two tables must describe the same universe of cards
  assert.deepStrictEqual(
    Object.values(HAND_CARD_ENUM).sort(),
    Object.values(HAND_CARD_IMG).sort()
  );
});

test('panel and ingest agree on how an image basename is derived', () => {
  // The rule is duplicated so panel.js stays dependency-free; pin it so the
  // two copies cannot drift apart.
  for (const src of [
    'https://cdn.colonist.io/dist/assets/card_knight.a58573f2154fa93a6319.svg',
    '/dist/assets/card_vp.672597308e3a8f1100ae.svg',
    'card_wool.17a6dea8d559949f0ccc.svg?v=2',
    '',
  ]) {
    assert.strictEqual(panelImgBase(src), ingestImgBase(src), 'differs for ' + src);
  }
});

test('readHandInventory returns null when there is no inventory on the page', () => {
  assert.strictEqual(readHandInventory({ querySelector: () => null }), null);
});

test('hand inventory: a live hand holding Victory Points reads correctly', () => {
  // The case the first capture could not cover. VP had been pinned from
  // colonist's bundle alone; this is the same claim confirmed against bytes
  // taken off a real game, and it is the card the whole feature exists for.
  const cap = require('./fixtures/hand-vp.json');
  const t = tallyHandCards(cap.cards);
  assert.deepStrictEqual(t.dev, cap.expected.dev, 'VP must read as card_vp / enum 12');
  assert.strictEqual(t.devTotal, cap.expected.devTotal);
  assert.strictEqual(t.unidentified, 0, 'nothing in a real hand should be unrecognisable');

  // Resource cards share the inventory with dev cards and must not leak into
  // the dev tally — a leak here would corrupt the belief, not just the UI.
  assert.deepStrictEqual(t.resources, cap.expected.resources);
  assert.strictEqual(t.resTotal, cap.expected.resTotal);

  // Both sidebar badges agreed with the element counts in the live capture.
  // That equality is exactly the gate the reader uses before conditioning,
  // so it has to hold on real data or the feature silently never fires.
  assert.strictEqual(t.devTotal, cap.expected.sidebarDev, 'dev cross-check');
  assert.strictEqual(t.resTotal, cap.expected.sidebarRes, 'resource cross-check');
});

test('hand inventory: one element per card, even for repeats', () => {
  // The bank collapses a stack to three elements plus a count badge. The hand
  // does not -- 3 grain came through as 3 elements, and 2 VP as 2. If the
  // hand ever starts collapsing, this is where it shows up.
  const cap = require('./fixtures/hand-vp.json');
  assert.strictEqual(cap.cards.length, cap.expected.devTotal + cap.expected.resTotal);
  assert.strictEqual(tallyHandCards(cap.cards).resources.grain, 3);
  assert.strictEqual(tallyHandCards(cap.cards).dev.vp, 2, 'duplicates of a hidden type');
});
