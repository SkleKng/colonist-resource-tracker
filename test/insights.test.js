// Dev-card belief and public VP tracking.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { DevBelief, VPTracker, SelfDevDeclaration, DevContradiction } = require('../src/insights.js');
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

// --- known-hand conditioning (your own cards) and deck draw odds -----------

test('deck odds: with nothing known, every future draw sits at the opening ratios', () => {
  // Exchangeability: the deck is shuffled once and nobody sees it, so buying
  // cards you learn nothing about cannot move the marginal for the next card.
  // If this drifts, the buy branch is mis-weighting the world set.
  const d = new DevBelief();
  const fresh = d.deckStats();
  assert.strictEqual(fresh.remaining, 25);
  assert.ok(Math.abs(fresh.byType.knight - 14 / 25) < 1e-12);

  for (let i = 0; i < 3; i++) d.apply({ type: 'buyDev', player: A });
  const after = d.deckStats();
  assert.strictEqual(after.remaining, 22);
  for (const t of ['knight', 'vp', 'monopoly', 'yop', 'roadbuilding']) {
    assert.ok(
      Math.abs(after.byType[t] - fresh.byType[t]) < 1e-12,
      `${t} drifted to ${after.byType[t]} from ${fresh.byType[t]}`
    );
  }
  const sum = Object.values(after.byType).reduce((s, p) => s + p, 0);
  assert.ok(Math.abs(sum - 1) < 1e-12, 'distribution must sum to 1, got ' + sum);
});

test('deck odds: a revealed play does move the marginal', () => {
  // The complement of the test above — playing a Knight is public, so the
  // remaining deck really is one Knight lighter.
  const d = new DevBelief();
  d.apply({ type: 'buyDev', player: A });
  d.apply({ type: 'devUsed', player: A, card: 'Knight' });
  const s = d.deckStats();
  assert.strictEqual(s.remaining, 24);
  assert.ok(Math.abs(s.byType.knight - 13 / 24) < 1e-12);
  assert.ok(Math.abs(s.byType.vp - 5 / 24) < 1e-12);
});

test('constrainHolding: seeing your own card sharpens the deck and your rivals', () => {
  // A (you) and B each hold one unknown card. You look at yours: it's a VP.
  // That must (a) pin your own row, (b) take a VP out of the pool everyone
  // else is drawing from, and (c) sharpen B's hidden-VP estimate — B's card
  // is now uniform over the 24 cards that are not yours.
  const d = new DevBelief();
  d.apply({ type: 'buyDev', player: A });
  d.apply({ type: 'buyDev', player: B });
  assert.ok(Math.abs(d.handStats(B).vpMean - 5 / 25) < 1e-12, 'prior for B');

  assert.strictEqual(d.constrainHolding(A, { vp: { eq: 1 } }), true);

  const sA = d.handStats(A);
  assert.strictEqual(sA.unknown, 1);
  assert.ok(Math.abs(sA.vpMean - 1) < 1e-12, 'your own VP is now certain');
  assert.ok(Math.abs(sA.pKnight - 0) < 1e-12, 'and it is provably not a Knight');

  const sB = d.handStats(B);
  assert.ok(Math.abs(sB.vpMean - 4 / 24) < 1e-12, 'B sharpened to ' + sB.vpMean);

  const deck = d.deckStats();
  assert.ok(Math.abs(deck.byType.vp - 4 / 24) < 1e-12);
  assert.ok(Math.abs(deck.byType.knight - 14 / 24) < 1e-12);
});

test('constrainHolding: partial claims leave unlisted types alone', () => {
  // "I hold no VP" says nothing about how many Knights you have.
  const d = new DevBelief();
  d.apply({ type: 'buyDev', player: A });
  d.apply({ type: 'buyDev', player: A });
  d.constrainHolding(A, { vp: { eq: 0 } });
  const s = d.handStats(A);
  assert.strictEqual(s.unknown, 2);
  assert.strictEqual(s.vpMean, 0);
  assert.ok(s.pKnight > 0 && s.pKnight < 1, 'Knight count still uncertain: ' + s.pKnight);
});

test('constrainHolding: a lower bound is the sound weakening after an unseen draw', () => {
  const d = new DevBelief();
  d.apply({ type: 'buyDev', player: A });
  d.apply({ type: 'buyDev', player: A });
  d.constrainHolding(A, { vp: { ge: 1 } });
  const s = d.handStats(A);
  assert.ok(Math.abs(s.pVpAtLeast[1] - 1) < 1e-12, 'at least one VP is now certain');
  assert.ok(s.vpMean > 1 && s.vpMean < 2, 'but the second card is still open: ' + s.vpMean);
});

test('constrainHolding: an impossible claim throws and leaves the belief untouched', () => {
  const d = new DevBelief();
  d.apply({ type: 'buyDev', player: A });
  const before = d.worlds.size;
  const snapshot = JSON.stringify([...d.worlds]);
  assert.throws(() => d.constrainHolding(A, { vp: { eq: 2 } }), DevContradiction);
  assert.strictEqual(d.worlds.size, before);
  assert.strictEqual(JSON.stringify([...d.worlds]), snapshot);
  assert.throws(() => d.constrainHolding(A, { wheat: { eq: 1 } }), DevContradiction);
});

test('pDrawContains: hypergeometric over the next k draws', () => {
  const d = new DevBelief();
  // P(no VP in 2 draws) = (20/25)(19/24)
  assert.ok(Math.abs(d.pDrawContains('vp', 2) - (1 - (20 / 25) * (19 / 24))) < 1e-12);
  assert.ok(Math.abs(d.pDrawContains('vp', 1) - 5 / 25) < 1e-12);
  assert.strictEqual(d.pDrawContains('vp', 0), 0);
  // one draw agrees with the single-draw marginal, by definition
  assert.ok(Math.abs(d.pDrawContains('knight', 1) - d.deckStats().byType.knight) < 1e-12);
  // drawing the whole deck is certain to contain every card still in it
  assert.ok(Math.abs(d.pDrawContains('vp', 25) - 1) < 1e-12);
  assert.ok(Math.abs(d.pDrawContains('vp', 99) - 1) < 1e-12);
});

test('pDrawContains: exhausting a type drives its odds to zero', () => {
  const d = new DevBelief();
  for (let i = 0; i < 2; i++) {
    d.apply({ type: 'buyDev', player: A });
    d.apply({ type: 'devUsed', player: A, card: 'Monopoly' });
  }
  assert.strictEqual(d.deckStats().byType.monopoly, 0);
  assert.strictEqual(d.pDrawContains('monopoly', 23), 0);
});

// --- keeping a declaration honest as the game (and the tracker) moves on ---

test('declaration: cycling walks undeclared -> 0..max -> undeclared', () => {
  const d = new SelfDevDeclaration();
  assert.strictEqual(d.constraints(), null);
  d.cycle('vp', 2);
  assert.deepStrictEqual(d.constraints(), { vp: { eq: 0 } });
  d.cycle('vp', 2);
  assert.deepStrictEqual(d.constraints(), { vp: { eq: 1 } });
  d.cycle('vp', 2);
  assert.deepStrictEqual(d.constraints(), { vp: { eq: 2 } });
  d.cycle('vp', 2); // past your card count -> cleared
  assert.strictEqual(d.constraints(), null);
});

test('declaration: playing keeps it exact, drawing weakens it to a bound', () => {
  const d = new SelfDevDeclaration();
  d.cycle('knight', 3);
  d.cycle('knight', 3); // knight = 1, exact
  d.anchorAt(10);

  d.track({ type: 'devUsed', player: A, card: 'Knight', index: 12 });
  assert.deepStrictEqual(d.constraints(), { knight: { eq: 0 } }, 'a play is fully observed');

  d.cycle('knight', 3); // re-declare: 1 knight again
  d.anchorAt(13);
  d.track({ type: 'buyDev', player: A, index: 14 });
  assert.deepStrictEqual(
    d.constraints(), { knight: { ge: 1 } },
    'an unseen draw can only have grown the hand'
  );
  // and clicking it confirms back to exact, because you just looked
  d.cycle('knight', 4);
  assert.deepStrictEqual(d.constraints(), { knight: { eq: 1 } });
});

test('declaration: a resync replay re-folds exactly once, never twice', () => {
  // This is the failure the anchor index exists to prevent: the tracker
  // resyncs by replaying the WHOLE log, so a naive fold would count the
  // plays you already accounted for a second time and silently understate
  // your hand.
  const log = [
    { type: 'devUsed', player: A, card: 'Knight', index: 3 }, // before you declared
    { type: 'devUsed', player: A, card: 'Knight', index: 12 }, // after
    { type: 'buyDev', player: A, index: 15 },
  ];
  const d = new SelfDevDeclaration();
  d.cycle('knight', 5);
  d.cycle('knight', 5);
  d.cycle('knight', 5); // knight = 2, exact
  d.anchorAt(10);
  for (const ev of log) if (ev.index > 10) d.track(ev);
  const live = d.constraints();
  assert.deepStrictEqual(live, { knight: { ge: 1 } });

  d.rewind();
  for (const ev of log) d.track(ev); // full replay, including the pre-anchor play
  assert.deepStrictEqual(d.constraints(), live, 'replay must land on the same state');
});

test('declaration: a rewind may lose a bound but never invents a certainty', () => {
  const d = new SelfDevDeclaration();
  d.cycle('vp', 2); // vp = 0, exact
  d.anchorAt(5);
  d.track({ type: 'buyDev', player: A, index: 6 }); // -> vp >= 0
  d.anchorAt(7); // re-anchor while it is only a bound
  d.rewind();
  assert.strictEqual(d.constraints(), null, 'an unconfirmed bound must not survive as fact');
});

test('declaration drives the belief: your VP is proof, and it moves everyone', () => {
  // End to end through the real API: declare, condition, confirm the effect
  // lands on your row, your opponent, and the deck at once.
  const dev = new DevBelief();
  dev.apply({ type: 'buyDev', player: A });
  dev.apply({ type: 'buyDev', player: B });
  const decl = new SelfDevDeclaration();
  decl.cycle('vp', 1);
  decl.cycle('vp', 1); // "I hold exactly 1 VP"
  dev.constrainHolding(A, decl.constraints());
  assert.ok(Math.abs(dev.handStats(A).vpMean - 1) < 1e-12);
  assert.ok(Math.abs(dev.handStats(B).vpMean - 4 / 24) < 1e-12);
  assert.ok(Math.abs(dev.deckStats().byType.vp - 4 / 24) < 1e-12);
});

test('replaying a real game keeps the deck odds coherent throughout', () => {
  const { entries } = loadFixture(path.resolve(__dirname, 'fixtures/game2-real.json'));
  const parser = new Parser({ selfColor: '#cf6b2e' });
  const dev = new DevBelief();
  let bought = 0;
  for (const e of entries) {
    const ev = parser.parse(e);
    dev.apply(ev);
    if (ev.type === 'buyDev') bought++;
    const s = dev.deckStats();
    assert.strictEqual(s.remaining, 25 - bought, 'cards left must track buys exactly');
    const sum = Object.values(s.byType).reduce((a, p) => a + p, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, 'odds must stay a distribution, got ' + sum);
    for (const t of Object.keys(s.byType)) {
      assert.ok(s.byType[t] >= -1e-12 && s.byType[t] <= 1 + 1e-12, t + ' out of range');
    }
    assert.ok(dev.pDrawContains('vp', 2) >= dev.pDrawContains('vp', 1) - 1e-12,
      'more draws cannot lower the chance of finding one');
  }
  assert.ok(bought > 0, 'fixture should contain dev card buys');
});

test('declaration: conditioning before a draw is strictly sharper than after', () => {
  // The ordering content.js has to get right. You look at your first card and
  // it is not a VP. Applied BEFORE your next purchase, the world where that
  // card was a VP is already dead. Applied only afterwards — by which point
  // the claim has weakened to a bound, because you have drawn since — that
  // world survives by hiding behind the new card.
  const sharp = new DevBelief();
  sharp.apply({ type: 'buyDev', player: A });
  sharp.constrainHolding(A, { vp: { eq: 0 } }); // you looked
  sharp.apply({ type: 'buyDev', player: A }); // and then drew again
  sharp.constrainHolding(A, { vp: { ge: 0 } });

  const late = new DevBelief();
  late.apply({ type: 'buyDev', player: A });
  late.apply({ type: 'buyDev', player: A });
  late.constrainHolding(A, { vp: { ge: 0 } }); // only the weakened form ever lands

  assert.ok(Math.abs(sharp.handStats(A).vpMean - 5 / 24) < 1e-12,
    'one live VP chance among the 24 cards you have not seen');
  assert.ok(Math.abs(late.handStats(A).vpMean - 2 * (5 / 25)) < 1e-12);
  assert.ok(late.handStats(A).vpMean > sharp.handStats(A).vpMean,
    'dropping the ordering must cost information');
});

test('declaration: isLiveAt gates a replay to entries at or after the claim', () => {
  const d = new SelfDevDeclaration();
  assert.strictEqual(d.isLiveAt(0), false, 'nothing declared yet');
  d.cycle('vp', 2);
  d.anchorAt(10);
  assert.strictEqual(d.isLiveAt(9), false, 'a hand you had not yet looked at');
  assert.strictEqual(d.isLiveAt(10), true);
  assert.strictEqual(d.isLiveAt(11), true);
  d.clear();
  assert.strictEqual(d.isLiveAt(11), false);
});

test('derived stats are memoized but never stale', () => {
  // The cache exists because the HUD re-renders far more often than the
  // belief changes. A stale cache would be wrong-but-confident, so replay a
  // real game and check the memoized answer against a fresh computation at
  // EVERY step — buys, plays (which also move `played`, feeding _remaining),
  // and conditioning on a hand all have to invalidate.
  const { entries } = loadFixture(path.resolve(__dirname, 'fixtures/game1-bots.json'));
  const parser = new Parser({ selfColor: '#cf6b2e' });
  const d = new DevBelief();
  let checked = 0;
  for (const e of entries) {
    const ev = parser.parse(e);
    d.apply(ev);
    // read through the cache first, then recompute from scratch
    const cachedDeck = d.deckStats();
    const freshDeck = d._deckStats();
    assert.deepStrictEqual(cachedDeck, freshDeck, 'deckStats stale at entry ' + e.index);
    assert.ok(
      Math.abs(d.pDrawContains('vp', 2) - d._pDrawContains('vp', 2)) < 1e-12,
      'pDrawContains stale at entry ' + e.index
    );
    for (const color of d.order) {
      assert.deepStrictEqual(
        d.handStats(color), d._handStats(color),
        'handStats stale for ' + color + ' at entry ' + e.index
      );
    }
    checked++;
  }
  assert.ok(checked > 200, 'should have walked the whole game');
});

test('conditioning on a hand invalidates the cache', () => {
  const d = new DevBelief();
  d.apply({ type: 'buyDev', player: A });
  d.apply({ type: 'buyDev', player: B });
  const before = d.deckStats().byType.vp;
  d.handStats(B); // warm the cache for B too
  d.constrainHolding(A, { vp: { eq: 1 } });
  assert.deepStrictEqual(d.deckStats(), d._deckStats());
  assert.deepStrictEqual(d.handStats(B), d._handStats(B));
  assert.ok(d.deckStats().byType.vp !== before, 'the answer must actually move');
  assert.ok(Math.abs(d.handStats(B).vpMean - 4 / 24) < 1e-12);
});

test('a play invalidates the cache through `played`, not just the world set', () => {
  // devUsed prunes worlds AND increments played[], which _remaining() reads.
  // Missing the second half would leave deck odds a card behind reality.
  const d = new DevBelief();
  d.apply({ type: 'buyDev', player: A });
  assert.ok(Math.abs(d.deckStats().byType.knight - 14 / 25) < 1e-12);
  d.apply({ type: 'devUsed', player: A, card: 'Knight' });
  assert.deepStrictEqual(d.deckStats(), d._deckStats());
  assert.ok(Math.abs(d.deckStats().byType.knight - 13 / 24) < 1e-12,
    'a revealed Knight must leave the deck');
});

test('unknownCount is O(1) and agrees with the full pass', () => {
  // It gates the hand read, which is what collapses a large world set, so it
  // must not cost a pass over that set — and it must still be right.
  const { entries } = loadFixture(path.resolve(__dirname, 'fixtures/game1-bots.json'));
  const parser = new Parser({ selfColor: '#cf6b2e' });
  const d = new DevBelief();
  for (const e of entries) {
    d.apply(parser.parse(e));
    for (const color of d.order) {
      assert.strictEqual(
        d.unknownCount(color), d.handStats(color).unknown,
        'unknownCount disagreed for ' + color + ' at entry ' + e.index
      );
    }
  }
  assert.strictEqual(d.unknownCount('#nosuchplayer'), 0);
  assert.strictEqual(new DevBelief().unknownCount('#a'), 0, 'pre-game');
});
