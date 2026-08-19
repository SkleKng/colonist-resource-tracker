// Replay both captured games end to end. Zero contradictions, zero unparsed
// entries, and the belief invariants hold after every single event.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { Parser } = require('../src/parse.js');
const { Belief } = require('../src/belief.js');
const { loadFixture } = require('./adapter.js');

const ORANGE = '#cf6b2e'; // self in both captured games, coincidentally

function replay(fixturePath, opts = {}) {
  const { entries, roster } = loadFixture(fixturePath);
  const parser = new Parser({ selfColor: opts.selfColor });
  const belief = new Belief();
  let peak = 1;
  const events = [];
  for (const entry of entries) {
    const ev = parser.parse(entry);
    events.push(ev);
    belief.apply(ev); // throws ContradictionError on any inconsistency
    if (belief.worldCount() > peak) peak = belief.worldCount();
  }
  return { parser, belief, events, roster, peak };
}

test('game 1 (bots, mid-game capture) replays with zero contradictions', () => {
  const { parser, belief, events } = replay('./fixtures/game1-bots.json', {
    selfColor: ORANGE, // Skle
  });
  assert.strictEqual(parser.unparsed.length, 0,
    'unparsed entries: ' + JSON.stringify(parser.unparsed));
  assert.strictEqual(events.length, 297);
  assert.ok(belief.worldCount() >= 1);
  assert.strictEqual(belief.order.length, 4);
});

test('game 2 (real players, full game) replays with zero contradictions', () => {
  const { parser, belief, events, roster, peak } = replay('./fixtures/game2-real.json', {
    selfColor: ORANGE, // fybgambit
  });
  assert.strictEqual(parser.unparsed.length, 0,
    'unparsed entries: ' + JSON.stringify(parser.unparsed));
  assert.strictEqual(events.length, 542);
  assert.strictEqual(belief.order.length, 4);

  // Measured on the Python reference replay: peak 13 live worlds, ending at 3.
  assert.strictEqual(peak, 13, 'peak world count drifted from reference (13), got ' + peak);
  assert.strictEqual(belief.worldCount(), 3, 'final world count drifted from reference (3)');

  // Self's hand is fully observed, so it must be exact in every world.
  const stats = belief.stats();
  const self = stats[ORANGE];
  for (const r of ['lumber', 'brick', 'wool', 'grain', 'ore']) {
    assert.strictEqual(self[r].min, self[r].max, 'self hand not exact for ' + r);
  }

  // The winner line parsed.
  const win = events.find((e) => e.type === 'win');
  assert.ok(win, 'no win event');
  assert.strictEqual(roster.get(win.player), 'fybgambit');
});

test('game 3 (bots, Road Building + disconnect) matches the observed panel state', () => {
  // This game exposed the Road Building grammar live: free roads are logged
  // as "placed a Road" (entries 310-311 after "used Road Building" at 309),
  // while "built a Road" always costs — a freeRoads workaround wrongly
  // comped the paid road at 353. It also contains "No player to steal from",
  // "moved Robber to Desert" (no tile imgs), and a disconnect/reconnect.
  const { parser, belief, roster } = replay('./fixtures/game3-roadbuilding.json', {
    selfColor: ORANGE, // Skle again
  });
  assert.strictEqual(parser.unparsed.length, 0,
    'unparsed entries: ' + JSON.stringify(parser.unparsed));
  assert.strictEqual(belief.order.length, 4);

  // At capture time the game UI showed these exact hand totals and bank
  // counts (bot games display the bank) — the tracker must agree.
  const byName = new Map([...roster].map(([hex, name]) => [name, hex]));
  belief.pruneObservedTotals({
    [byName.get('Harts')]: 5,
    [byName.get('Nike')]: 9,
    [byName.get('Cogen')]: 3,
    [byName.get('Skle')]: 7,
  });
  assert.strictEqual(belief.bank.lumber, 12);
  assert.strictEqual(belief.bank.brick, 12);
  // Harts' road at 353 must have been charged (the old bug left them at 7).
  assert.strictEqual(belief.stats()[byName.get('Harts')].total.max, 5);
});

test('game 2 self-color auto-inference from robber context', () => {
  // Without selfColor configured, the first "You stole" after our own robber
  // move should teach the parser who we are.
  const { parser } = replay('./fixtures/game2-real.json');
  assert.strictEqual(parser.selfColor, ORANGE);
  assert.ok(parser.selfInferred);
});
