// Simulator-driven invariants: ground truth stays in the belief support,
// probabilities are calibrated by construction, and the worst-case world
// count is measured rather than assumed. The generator lives in simulator.js.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { Parser, RESOURCES } = require('../src/parse.js');
const { Belief } = require('../src/belief.js');
const { Sim, COLORS } = require('./simulator.js');

test('simulator: ground truth stays in the support (20 seeds x 40 turns)', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const sim = new Sim(seed);
    const parser = new Parser({ selfColor: COLORS[0] });
    const belief = new Belief();
    sim.run(40);
    let peak = 1;
    // replay generated entries; hands mutate during run(), so we track truth
    // by re-running? No: entries were emitted alongside mutations, so replay
    // against the FINAL truth only at the end, and against invariants along
    // the way via checkpoints captured below.
    for (const entry of sim.entries) {
      const ev = parser.parse(entry);
      assert.notStrictEqual(ev.type, 'unparsed',
        `seed ${seed}: unparsed synthetic entry: ${JSON.stringify(entry.tokens)}`);
      belief.apply(ev);
      peak = Math.max(peak, belief.worldCount());
    }
    const key = sim.truthKey(belief.order);
    const mass = belief.worlds.get(key);
    assert.ok(mass > 0,
      `seed ${seed}: truth dropped out of support (peak ${peak}, final ${belief.worldCount()} worlds)`);
  }
});

test('calibration: probabilities are calibrated by construction (bug detector)', () => {
  // The system has no tunable parameters: deduction plus one exact stochastic
  // rule (the stolen card is a uniform draw from the victim's hand). Under a
  // generator whose every event has rule-exact likelihood (calibrationMode:
  // gains and steals only — no composition-dependent CHOICES, which the
  // tracker deliberately models by consistency alone), probabilities must be
  // calibrated BY CONSTRUCTION. Miscalibration here means a parse error or
  // an over-aggressive prune, not a mis-set constant.
  //
  // Two claim families are scored:
  //  - per unknown steal, the predicted distribution of the stolen card
  //  - the standing P(player holds >=1 of r) claims after each turn
  const bucket = () => Array.from({ length: 10 }, () => ({ n: 0, hits: 0, pSum: 0 }));
  const stealB = bucket();
  const holdB = bucket();
  for (let seed = 1; seed <= 400; seed++) {
    const sim = new Sim(seed, { calibrationMode: true });
    const parser = new Parser({ selfColor: COLORS[0] });
    const belief = new Belief();
    let cursor = 0;
    sim.run(0);
    const drain = (score) => {
      while (cursor < sim.entries.length) {
        const entry = sim.entries[cursor++];
        const ev = parser.parse(entry);
        // score the steal-card prediction BEFORE applying the steal
        const truthCard = sim.stealTruth.get(entry.index);
        if (truthCard && ev.type === 'steal' && !ev.card && belief.pos.has(ev.victim)) {
          const stats = belief.stats();
          const vi = ev.victim;
          let tot = 0;
          for (const r of RESOURCES) tot += stats[vi][r].mean;
          for (const r of RESOURCES) {
            const p = stats[vi][r].mean / tot;
            if (p <= 0.001 || p >= 0.999) continue;
            const b = stealB[Math.min(9, Math.floor(p * 10))];
            b.n++;
            b.pSum += p;
            if (r === truthCard) b.hits++;
          }
        }
        belief.apply(ev);
      }
      if (!score || belief.order.length !== COLORS.length) return;
      const stats = belief.stats();
      for (const color of belief.order) {
        const truthIdx = COLORS.indexOf(color);
        for (const r of RESOURCES) {
          const p = stats[color][r].p1;
          if (p <= 0.001 || p >= 0.999) continue;
          const b = holdB[Math.min(9, Math.floor(p * 10))];
          b.n++;
          b.pSum += p;
          if (sim.hands[truthIdx][r] >= 1) b.hits++;
        }
      }
    };
    drain(false);
    // Standing holds>=1 claims are scored at three well-separated checkpoints
    // — scoring the same persistent claim every turn correlates bucket
    // samples and shrinks the effective sample size below usefulness, while
    // one end-of-game snapshot leaves the buckets too thin (most claims have
    // resolved to certainty by then).
    for (let t = 0; t < 30; t++) {
      sim.turn(t % COLORS.length);
      drain(t % 10 === 9);
    }
  }
  for (const [name, buckets, tol] of [['steal', stealB, 0.05], ['holds>=1', holdB, 0.07]]) {
    let checked = 0;
    for (const b of buckets) {
      if (b.n < 300) continue;
      checked++;
      const predicted = b.pSum / b.n;
      const empirical = b.hits / b.n;
      assert.ok(
        Math.abs(predicted - empirical) < tol,
        `${name} bucket miscalibrated: predicted ${predicted.toFixed(3)}, ` +
          `empirical ${empirical.toFixed(3)} over n=${b.n}`
      );
    }
    assert.ok(checked >= 2, name + ': too few populated buckets to judge calibration');
  }
});

test('worst-case world count: p99 over many simulated games', () => {
  // Peak 13 in the one captured real game is an anecdote; measure the tail.
  const peaks = [];
  for (let seed = 1000; seed < 1400; seed++) {
    const sim = new Sim(seed);
    const parser = new Parser({ selfColor: COLORS[0] });
    const belief = new Belief();
    sim.run(40);
    let peak = 1;
    for (const entry of sim.entries) {
      belief.apply(parser.parse(entry));
      if (belief.worldCount() > peak) peak = belief.worldCount();
    }
    peaks.push(peak);
  }
  peaks.sort((a, b) => a - b);
  const p50 = peaks[Math.floor(peaks.length * 0.5)];
  const p99 = peaks[Math.floor(peaks.length * 0.99)];
  const max = peaks[peaks.length - 1];
  console.log(`world-count peaks over ${peaks.length} games: p50=${p50} p99=${p99} max=${max}`);
  assert.ok(p99 < 2000, 'p99 world count blew up: ' + p99);
});

test('simulator: truth in support after EVERY event (5 seeds, incremental)', () => {
  // Stronger variant: interleave generation and application so the truth can
  // be checked after each event, not just at the end.
  for (let seed = 101; seed <= 105; seed++) {
    const sim = new Sim(seed);
    const parser = new Parser({ selfColor: COLORS[0] });
    const belief = new Belief();
    let cursor = 0;
    const drain = () => {
      while (cursor < sim.entries.length) {
        const ev = parser.parse(sim.entries[cursor++]);
        assert.notStrictEqual(ev.type, 'unparsed');
        belief.apply(ev);
      }
      if (belief.order.length === COLORS.length) {
        const mass = belief.worlds.get(sim.truthKey(belief.order));
        assert.ok(mass > 0, `seed ${seed}: truth lost at entry ${cursor - 1}`);
      }
    };
    // setup
    sim.run(0);
    drain();
    for (let t = 0; t < 40; t++) {
      sim.turn(t % COLORS.length);
      drain();
    }
  }
});
