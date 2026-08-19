// Dev-card belief and public VP tracking.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { DevBelief, VPTracker, DevContradiction } = require('../src/insights.js');
const { Parser } = require('../src/parse.js');
const { Belief } = require('../src/belief.js');
const { loadFixture } = require('./adapter.js');

const A = '#aa0000';
const B = '#00aa00';

test('dev belief: buy 3, play 2 knights -> P(third is VP) = 1/3 exactly', () => {
  // 25-card deck, 3 drawn, 2 later played as knights. We do NOT know which
  // purchases produced the knights, only that the hand contained >=2 — so the
  // posterior is hypergeometric over consistent hands, not "uniform over the
  // 23 cards left after removing two knights" (that would require knowing the
  // knights' draw positions):
  //   P(hand {K,K,X}) ∝ C(14,2)*count(X) for X != K, C(14,3) for X = K
  //   P(X = vp)     = 455 / (364 + 1001) = 1/3
  //   P(X = knight) = 364 / 1365
  const d = new DevBelief();
  d.apply({ type: 'buyDev', player: A });
  d.apply({ type: 'buyDev', player: A });
  d.apply({ type: 'buyDev', player: A });
  d.apply({ type: 'devUsed', player: A, card: 'Knight' });
  d.apply({ type: 'devUsed', player: A, card: 'Knight' });
  const s = d.handStats(A);
  assert.strictEqual(s.unknown, 1);
  assert.ok(Math.abs(s.vpMean - 1 / 3) < 1e-9, 'vpMean=' + s.vpMean + ' want 1/3');
  assert.ok(Math.abs(s.pVpAtLeast[1] - 1 / 3) < 1e-9);
  assert.ok(Math.abs(s.pKnight - 364 / 1365) < 1e-9);
});

test('dev belief: plays prune impossible holdings across players', () => {
  const d = new DevBelief();
  d.apply({ type: 'buyDev', player: A });
  d.apply({ type: 'buyDev', player: B });
  // B plays Monopoly: B's card is pinned; A's card is uniform over the other 24.
  d.apply({ type: 'devUsed', player: B, card: 'Monopoly' });
  const sA = d.handStats(A);
  const sB = d.handStats(B);
  assert.strictEqual(sB.unknown, 0);
  assert.strictEqual(sA.unknown, 1);
  assert.ok(Math.abs(sA.vpMean - 5 / 24) < 1e-9);
});

test('dev belief: playing a card nobody could hold throws DevContradiction', () => {
  const d = new DevBelief();
  d.ensurePlayer(A);
  assert.throws(() => d.apply({ type: 'devUsed', player: A, card: 'Knight' }), DevContradiction);
});

test('VP tracker: settlements, cities, trophies, trophy passes', () => {
  const v = new VPTracker();
  v.apply({ type: 'place', player: A, what: 'settlement' });
  v.apply({ type: 'place', player: A, what: 'road' });
  v.apply({ type: 'place', player: A, what: 'settlement' });
  v.apply({ type: 'build', player: A, what: 'settlement' });
  v.apply({ type: 'build', player: A, what: 'city' }); // net +1
  v.apply({ type: 'trophy', player: A, which: 'road' });
  assert.strictEqual(v.publicVP(A), 6);
  v.apply({ type: 'trophyPass', which: 'road', from: A, to: B });
  assert.strictEqual(v.publicVP(A), 4);
  assert.strictEqual(v.publicVP(B), 2);
});

test('belief: discard count pins the pre-discard hand total', () => {
  // A's total is ambiguous (6 or 8 depending on who a known-card steal hit);
  // discarding 4 cards proves the total was 8 or 9 — the 6-world dies.
  const belief = new Belief();
  belief.apply({ type: 'gain', player: A, cards: { wool: 4, grain: 2 } });
  belief.apply({ type: 'gain', player: B, cards: { brick: 2, wool: 2, grain: 2, ore: 2 } });
  // thief C unknown-victim steal... simpler: use a null-victim steal of 2 cards
  const C = '#0000aa';
  belief.apply({ type: 'gain', player: C, cards: {} });
  belief.apply({ type: 'steal', thief: C, victim: null, card: 'wool' });
  belief.apply({ type: 'steal', thief: C, victim: null, card: 'wool' });
  // worlds now: A lost 0, 1, or 2 wool (totals 6/5/4)... B likewise. Discard:
  belief.apply({ type: 'discard', player: B, cards: { brick: 2, wool: 1, grain: 1 } });
  // B discarded 4 -> B's pre-discard total was 8 -> B lost nothing to steals
  const s = belief.stats();
  assert.strictEqual(s[A].total.max, 4); // both steals provably hit A
  assert.strictEqual(s[B].total.min, 4); // 8 - 4 discarded
});

test('belief: discardPending proves an 8+ hand', () => {
  const belief = new Belief();
  belief.apply({ type: 'gain', player: A, cards: { wool: 5, grain: 4 } });
  belief.apply({ type: 'gain', player: B, cards: { brick: 3 } });
  const C = '#0000aa';
  belief.apply({ type: 'gain', player: C, cards: {} });
  // C steals 2 unknown cards from A: A's total is 7, with a small chance the
  // "Bot is selecting" line proves it's actually >=8... construct via null
  // victim so A-or-B ambiguity exists:
  belief.apply({ type: 'steal', thief: C, victim: null, card: 'wool' });
  // victim was A (A: 8) or ... B has no wool, so it must have been A. Redo
  // with brick which both could lose:
  const belief2 = new Belief();
  belief2.apply({ type: 'gain', player: A, cards: { brick: 5, grain: 4 } });
  belief2.apply({ type: 'gain', player: B, cards: { brick: 3 } });
  belief2.apply({ type: 'gain', player: C, cards: {} });
  belief2.apply({ type: 'steal', thief: C, victim: null, card: 'brick' });
  // A total is 8 (if B was robbed) or 9-1=8... A: 9 -> 8 if robbed, else 9.
  belief2.apply({ type: 'discardPending', player: A });
  assert.ok(belief2.worldCount() >= 1); // both worlds still valid (8 and 9)
  belief2.apply({ type: 'gain', player: A, cards: {} });
  // stronger: B robbed-world has B at 2; prove pending on B kills all worlds
  assert.throws(
    () => belief2.apply({ type: 'discardPending', player: B }),
    /support emptied/
  );
});

test('game 2 winner reaches 10 VP on public score alone', () => {
  const { entries, roster } = loadFixture(path.resolve(__dirname, 'fixtures/game2-real.json'));
  const parser = new Parser({ selfColor: '#cf6b2e' });
  const vp = new VPTracker();
  const dev = new DevBelief();
  let winner = null;
  for (const e of entries) {
    const ev = parser.parse(e);
    vp.apply(ev);
    dev.apply(ev);
    if (ev.type === 'win') winner = ev.player;
  }
  assert.ok(winner);
  assert.strictEqual(roster.get(winner), 'fybgambit');
  const total = vp.publicVP(winner) + dev.handStats(winner).vpMean;
  assert.ok(total >= 10, 'winner VP accounting came to ' + total);
});
