// Unit tests for the pruning rules and invariants of the belief tracker,
// plus injection-guard checks on the parser.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { Belief, ContradictionError } = require('../src/belief.js');
const { Parser, looksTornEntry } = require('../src/parse.js');

const A = '#aa0000';
const B = '#00aa00';
const C = '#0000aa';

function gain(player, cards) {
  return { type: 'gain', player, cards };
}

test('unknown steal branches and a later build retro-prunes it', () => {
  const b = new Belief();
  b.apply(gain(A, { ore: 2, grain: 2 }));
  b.apply(gain(B, { ore: 1, wool: 1 }));
  b.apply({ type: 'steal', thief: A, victim: B, card: null });
  assert.strictEqual(b.worldCount(), 2); // A took ore or wool

  // A builds a City (3 ore, 2 grain) — only possible if the stolen card was ore.
  b.apply({ type: 'build', player: A, what: 'city' });
  assert.strictEqual(b.worldCount(), 1);
  const s = b.stats();
  assert.strictEqual(s[B].wool.min, 1); // wool provably still with B
  assert.strictEqual(s[B].ore.max, 0);
});

test('monopoly announcement pins the global count', () => {
  const b = new Belief();
  b.apply(gain(A, { grain: 1 }));
  b.apply(gain(B, { grain: 2, wool: 1 }));
  b.apply(gain(C, { lumber: 3 }));
  b.apply({ type: 'steal', thief: C, victim: B, card: null }); // grain or wool
  assert.strictEqual(b.worldCount(), 2);
  // A monopolizes grain, announcing 3: only the world where C stole wool
  // leaves 2 (B) + 1 (C)? No — announce must equal others' grain total.
  // World 1: C stole grain -> others hold 1 (B) + 1 (C) = 2. World 2: C stole
  // wool -> others hold 2 (B) + 0 (C) = 2. Announce 2 keeps both; try 2.
  b.apply({ type: 'monopoly', player: A, resource: 'grain', count: 2 });
  assert.strictEqual(b.worldCount(), 2); // both consistent, both survive
  const s = b.stats();
  assert.strictEqual(s[A].grain.min, 3); // 1 + 2 in every world
  assert.strictEqual(s[B].grain.max, 0);
  assert.strictEqual(s[C].grain.max, 0);
});

test('trade offer prunes on the give side only', () => {
  const b = new Belief();
  b.apply(gain(A, { brick: 1, lumber: 1 }));
  b.apply(gain(B, { grain: 1, wool: 1 }));
  b.apply({ type: 'steal', thief: A, victim: B, card: null });
  assert.strictEqual(b.worldCount(), 2);
  b.apply({ type: 'offer', player: A, cards: { grain: 1 } });
  assert.strictEqual(b.worldCount(), 1); // A provably stole the grain
  assert.strictEqual(b.stats()[B].wool.min, 1);
});

test('steal from a one-card victim is fully determined', () => {
  const b = new Belief();
  b.apply(gain(A, {}));
  b.apply(gain(B, { ore: 1 }));
  b.apply({ type: 'steal', thief: A, victim: B, card: null });
  assert.strictEqual(b.worldCount(), 1);
  assert.strictEqual(b.stats()[A].ore.min, 1);
  assert.strictEqual(b.stats()[B].total.max, 0);
});

test('empty support throws loudly', () => {
  const b = new Belief();
  b.apply(gain(A, { wool: 1 }));
  assert.throws(
    () => b.apply({ type: 'discard', player: A, cards: { ore: 2 } }),
    ContradictionError
  );
});

test('observed hand totals prune worlds (UI cross-check)', () => {
  const b = new Belief();
  b.apply(gain(A, { grain: 1 }));
  b.apply(gain(B, { grain: 2, wool: 1 }));
  b.apply({ type: 'monopoly', player: A, resource: 'grain', count: 2 });
  // After monopoly, totals diverge across worlds only if composition was
  // ambiguous — here it's exact; just verify the pruner accepts the truth...
  b.pruneObservedTotals({ [A]: 3, [B]: 1 });
  assert.strictEqual(b.worldCount(), 1);
  // ...and rejects a contradiction.
  assert.throws(() => b.pruneObservedTotals({ [A]: 5 }), ContradictionError);
});

test('steal with unknown victim keeps the truth in support', () => {
  // "P stole <brick> from you" before self identity is known.
  const b = new Belief();
  b.apply(gain(A, {}));
  b.apply(gain(B, { brick: 1 }));
  b.apply(gain(C, { brick: 1, wool: 1 }));
  b.apply({ type: 'steal', thief: A, victim: null, card: 'brick' });
  assert.strictEqual(b.worldCount(), 2); // victim was B or C
  const s = b.stats();
  assert.strictEqual(s[A].brick.min, 1);
  assert.strictEqual(s[C].wool.min, 1);
});

test('Road Building roads are "placed" (free by grammar); "built" always costs', () => {
  // Verified in game 3 (entries 309-311): "used Road Building" is followed by
  // two "placed a Road" lines — the free verb. A "built a Road" is always
  // paid, even right after Road Building.
  const b = new Belief();
  b.apply(gain(A, { lumber: 1, brick: 1 }));
  b.apply({ type: 'devUsed', player: A, card: 'Road Building', index: 0 });
  b.apply({ type: 'place', player: A, text: 'A placed a Road' });
  b.apply({ type: 'place', player: A, text: 'A placed a Road' });
  assert.strictEqual(b.stats()[A].total.min, 2); // placements cost nothing
  b.apply({ type: 'build', player: A, what: 'road' });
  assert.strictEqual(b.stats()[A].total.max, 0); // built = paid
});

test('looksTornEntry: resource verbs without their images are held, others pass', () => {
  const P = (extra) => [{ t: 'img', v: 'icon_bot' }, { t: 'player', color: A, name: 'X' }, ...extra];
  // incomplete renders that must be held
  assert.ok(looksTornEntry(P([{ t: 'text', v: 'bought' }])));
  assert.ok(looksTornEntry(P([{ t: 'text', v: 'got' }])));
  assert.ok(looksTornEntry(P([{ t: 'text', v: 'rolled' }])));
  assert.ok(looksTornEntry([{ t: 'text', v: 'You stole' }, { t: 'text', v: 'from' }, { t: 'player', color: A, name: 'Q' }]));
  // finished renders and image-free grammar that must NOT be held
  assert.ok(!looksTornEntry(P([{ t: 'text', v: 'bought' }, { t: 'img', v: 'card_devcardback' }])));
  assert.ok(!looksTornEntry(P([{ t: 'text', v: 'rolled' }, { t: 'img', v: 'dice_3' }, { t: 'img', v: 'dice_2' }])));
  assert.ok(!looksTornEntry(P([{ t: 'text', v: 'used' }, { t: 'text', v: 'Knight' }])));
  assert.ok(!looksTornEntry(P([{ t: 'text', v: 'built a Road' }, { t: 'img', v: 'road_red' }])));
  assert.ok(!looksTornEntry([{ t: 'text', v: 'Skle has disconnected. A bot will take over next turn unless Skle reconnects.' }]));
});

test('parser injection guard: verb-shaped chat without a colored span is ignored', () => {
  const p = new Parser();
  const ev = p.parse({
    index: 0,
    tokens: [{ t: 'text', v: 'Alice stole 5 from Bob' }],
  });
  assert.strictEqual(ev.type, 'unparsed');
});

test('parser: digits in usernames never leak into Monopoly counts', () => {
  const p = new Parser();
  const ev = p.parse({
    index: 0,
    tokens: [
      { t: 'player', color: A, name: 'BabbyMac7456' },
      { t: 'text', v: 'stole 6' },
      { t: 'img', v: 'card_grain' },
    ],
  });
  assert.deepStrictEqual(
    { type: ev.type, count: ev.count, resource: ev.resource },
    { type: 'monopoly', count: 6, resource: 'grain' }
  );
});

test('parser: live entries carry a leading avatar icon before the name span', () => {
  // Observed live 2026-08-19: every feed line starts with icon_bot /
  // icon_player before the colored name span. The capture dumps lacked these.
  const p = new Parser();
  const ev = p.parse({
    index: 0,
    tokens: [
      { t: 'img', v: 'icon_bot' },
      { t: 'player', color: A, name: 'Prevot' },
      { t: 'text', v: 'placed a Settlement' },
      { t: 'img', v: 'settlement_blue' },
    ],
  });
  assert.strictEqual(ev.type, 'place');
  const ev2 = p.parse({
    index: 1,
    tokens: [
      { t: 'img', v: 'icon_player_loggedin' },
      { t: 'player', color: A, name: 'Faina#1810' },
      { t: 'text', v: 'received starting resources' },
      { t: 'img', v: 'card_wool' },
      { t: 'img', v: 'card_brick' },
    ],
  });
  assert.strictEqual(ev2.type, 'gain');
  assert.deepStrictEqual(ev2.cards, { wool: 1, brick: 1 });
});

test('parser: player-span-first line with unknown verb stays unparsed', () => {
  const p = new Parser();
  const ev = p.parse({
    index: 0,
    tokens: [
      { t: 'player', color: A, name: 'Mallory' },
      { t: 'text', v: 'definitely got' },
      { t: 'img', v: 'card_ore' },
    ],
  });
  assert.strictEqual(ev.type, 'unparsed');
});
