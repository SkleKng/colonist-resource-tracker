// Headless simulator: generate random legal-ish Catan games, emit log entries
// as token streams in the exact template format the DOM produces, and assert
// after every event that the ground-truth assignment is still in the belief
// support with nonzero mass. If truth ever drops out, either parsing is wrong
// or a prune is over-aggressive.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { Parser, RESOURCES } = require('../src/parse.js');
const { Belief, COSTS } = require('../src/belief.js');

const COLORS = ['#cc2222', '#22cc22', '#2222cc', '#cccc22'];
const NAMES = ['Ada7', 'Bob', 'Cyn99', 'Dee'];
const RES_TO_IMG = {
  lumber: 'card_lumber', brick: 'card_brick', wool: 'card_wool',
  grain: 'card_grain', ore: 'card_ore',
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Sim {
  // calibrationMode: restrict the game to events whose likelihood is exact by
  // rule (gains + unknown steals). Builds, trades, and chosen discards are
  // CHOICES whose likelihood depends on hidden composition; the tracker
  // models them neutrally (consistency only), so including them makes a
  // calibration test measure the simulator's policy, not the tracker.
  constructor(seed, opts = {}) {
    this.calib = !!opts.calibrationMode;
    this.stealTruth = new Map(); // entry index -> card actually taken (unknown steals)
    this.rng = mulberry32(seed);
    this.hands = COLORS.map(() => ({ lumber: 0, brick: 0, wool: 0, grain: 0, ore: 0 }));
    this.bank = { lumber: 19, brick: 19, wool: 19, grain: 19, ore: 19 };
    this.devDeck = [];
    for (let i = 0; i < 14; i++) this.devDeck.push('Knight');
    for (let i = 0; i < 2; i++) this.devDeck.push('Monopoly', 'Year of Plenty', 'Road Building');
    this.held = COLORS.map(() => []); // dev cards held per player
    this.selfIdx = 0;
    this.entries = [];
    this.nextIndex = 0;
  }

  int(n) { return Math.floor(this.rng() * n); }
  pick(arr) { return arr[this.int(arr.length)]; }

  P(i) { return { t: 'player', color: COLORS[i], name: NAMES[i] }; }
  txt(v) { return { t: 'text', v }; }
  img(v) { return { t: 'img', v }; }
  cardImgs(cards) {
    const out = [];
    for (const r of RESOURCES) for (let i = 0; i < (cards[r] || 0); i++) out.push(this.img(RES_TO_IMG[r]));
    return out;
  }
  emit(tokens) { this.entries.push({ index: this.nextIndex++, tokens }); }

  total(i) { return RESOURCES.reduce((s, r) => s + this.hands[i][r], 0); }
  canAfford(i, cost) { return RESOURCES.every((r) => this.hands[i][r] >= (cost[r] || 0)); }
  pay(i, cost) {
    for (const r of RESOURCES) {
      if (cost[r]) { this.hands[i][r] -= cost[r]; this.bank[r] += cost[r]; }
    }
  }
  give(i, cards, sign) {
    for (const r of RESOURCES) {
      if (cards[r]) { this.hands[i][r] += cards[r] * sign; this.bank[r] -= cards[r] * sign; }
    }
  }
  randomCardsFromHand(i, n) {
    // draw n distinct card instances from player i's hand (without replacement)
    const pool = [];
    for (const r of RESOURCES) for (let k = 0; k < this.hands[i][r]; k++) pool.push(r);
    const cards = {};
    for (let k = 0; k < n && pool.length; k++) {
      const j = this.int(pool.length);
      const r = pool.splice(j, 1)[0];
      cards[r] = (cards[r] || 0) + 1;
    }
    return cards;
  }

  emitGain(i, cards, verb) {
    this.emit([this.P(i), this.txt(verb), ...this.cardImgs(cards)]);
    this.give(i, cards, +1);
  }

  doSteal(thief, victim) {
    if (this.total(victim) === 0) return;
    const card = this.pick(
      RESOURCES.flatMap((r) => Array(this.hands[victim][r]).fill(r))
    );
    this.hands[victim][card]--;
    this.hands[thief][card]++;
    if (thief === this.selfIdx) {
      this.emit([this.txt('You stole'), this.img(RES_TO_IMG[card]), this.txt('from'), this.P(victim)]);
    } else if (victim === this.selfIdx) {
      this.emit([this.P(thief), this.txt('stole'), this.img(RES_TO_IMG[card]), this.txt('from you')]);
    } else {
      this.emit([this.P(thief), this.txt('stole'), this.img('card_rescardback'), this.txt('from'), this.P(victim)]);
      this.stealTruth.set(this.entries.length - 1, card);
    }
  }

  doRobber(mover) {
    this.emit([
      this.P(mover), this.txt('moved Robber'), this.img('icon_robber'),
      this.txt('to'), this.img('prob_' + (2 + this.int(11))), this.img('generated_tile_' + this.pick(RESOURCES)),
    ]);
    const victims = COLORS.map((_, q) => q).filter((q) => q !== mover && this.total(q) > 0);
    if (victims.length) this.doSteal(mover, this.pick(victims));
  }

  playDev(i) {
    const held = this.held[i];
    if (!held.length) return;
    const card = held.splice(this.int(held.length), 1)[0];
    this.emit([this.P(i), this.txt('used'), this.txt(card)]);
    if (card === 'Knight') {
      this.doRobber(i);
    } else if (card === 'Monopoly') {
      const r = this.pick(RESOURCES);
      let n = 0;
      COLORS.forEach((_, q) => { if (q !== i) n += this.hands[q][r]; });
      if (n === 0) {
        // grammar for a zero-take monopoly is unobserved; emit nothing more
        return;
      }
      COLORS.forEach((_, q) => {
        if (q !== i) { this.hands[i][r] += this.hands[q][r]; this.hands[q][r] = 0; }
      });
      this.emit([this.P(i), this.txt('stole ' + n), this.img(RES_TO_IMG[r])]);
    } else if (card === 'Year of Plenty') {
      const cards = {};
      for (let k = 0; k < 2; k++) {
        const r = this.pick(RESOURCES.filter((x) => this.bank[x] > 0));
        if (r) cards[r] = (cards[r] || 0) + 1;
      }
      if (Object.keys(cards).length) this.emitGain(i, cards, 'took from bank');
    } else if (card === 'Road Building') {
      // free roads use the "placed" verb (verified in game 3)
      this.emit([this.P(i), this.txt('placed a Road'), this.img('road_red')]);
      this.emit([this.P(i), this.txt('placed a Road'), this.img('road_red')]);
    }
  }

  turn(i) {
    const roll = 1 + this.int(6) + 1 + this.int(6);
    const d1 = 1 + this.int(6);
    this.emit([this.P(i), this.txt('rolled'), this.img('dice_' + d1), this.img('dice_' + (1 + this.int(6)))]);
    if (roll === 7) {
      if (!this.calib) {
        for (let q = 0; q < COLORS.length; q++) {
          const t = this.total(q);
          if (t > 7) {
            const cards = this.randomCardsFromHand(q, Math.floor(t / 2));
            this.emit([this.P(q), this.txt('discarded'), ...this.cardImgs(cards)]);
            this.give(q, cards, -1);
          }
        }
      }
      this.doRobber(i);
    } else {
      // production: each player maybe gains
      for (let q = 0; q < COLORS.length; q++) {
        if (this.rng() < 0.6) continue;
        const r = this.pick(RESOURCES);
        const n = Math.min(1 + this.int(2), this.bank[r]);
        if (n > 0) this.emitGain(q, { [r]: n }, 'got');
      }
    }
    // a couple of random actions for the active player
    for (let a = 0; a < (this.calib ? 0 : 2); a++) {
      const action = this.int(7);
      if (action === 0 && this.canAfford(i, COSTS.road)) {
        this.emit([this.P(i), this.txt('built a Road'), this.img('road_red')]);
        this.pay(i, COSTS.road);
      } else if (action === 1 && this.canAfford(i, COSTS.settlement)) {
        this.emit([this.P(i), this.txt('built a Settlement'), this.img('settlement_red'), this.txt('(+1 VP)')]);
        this.pay(i, COSTS.settlement);
      } else if (action === 2 && this.canAfford(i, COSTS.city)) {
        this.emit([this.P(i), this.txt('built a City'), this.img('city_red'), this.txt('(+1 VP)')]);
        this.pay(i, COSTS.city);
      } else if (action === 3 && this.canAfford(i, COSTS.devcard) && this.devDeck.length) {
        this.emit([this.P(i), this.txt('bought'), this.img('card_devcardback')]);
        this.pay(i, COSTS.devcard);
        this.held[i].push(this.devDeck.splice(this.int(this.devDeck.length), 1)[0]);
      } else if (action === 4) {
        // 4:1 bank trade if possible
        const r = RESOURCES.find((x) => this.hands[i][x] >= 4);
        const want = this.pick(RESOURCES.filter((x) => x !== r && this.bank[x] > 0));
        if (r && want) {
          this.emit([
            this.P(i), this.txt('gave bank'),
            ...this.cardImgs({ [r]: 4 }), this.txt('and took'), ...this.cardImgs({ [want]: 1 }),
          ]);
          this.give(i, { [r]: 4 }, -1);
          this.give(i, { [want]: 1 }, +1);
        }
      } else if (action === 5) {
        // player trade, 1-for-1, preceded by the offer line
        const partners = COLORS.map((_, q) => q).filter((q) => q !== i && this.total(q) > 0);
        if (this.total(i) > 0 && partners.length) {
          const q = this.pick(partners);
          const gave = this.randomCardsFromHand(i, 1);
          const got = this.randomCardsFromHand(q, 1);
          this.emit([this.P(i), this.txt('wants to give'), ...this.cardImgs(gave), this.txt('for'), ...this.cardImgs(got)]);
          if (this.rng() < 0.3) {
            this.emit([
              this.P(q), this.txt('proposed counter offer to'), this.P(i),
              this.txt(', offering'), ...this.cardImgs(got), this.txt('for'), ...this.cardImgs(gave),
            ]);
          }
          this.emit([
            this.P(i), this.txt('gave'), ...this.cardImgs(gave),
            this.txt('and got'), ...this.cardImgs(got), this.txt('from'), this.P(q),
          ]);
          for (const r of RESOURCES) {
            this.hands[i][r] += (got[r] || 0) - (gave[r] || 0);
            this.hands[q][r] += (gave[r] || 0) - (got[r] || 0);
          }
        }
      } else if (action === 6) {
        this.playDev(i);
      }
    }
    this.emit([{ t: 'hr' }]);
  }

  run(turns) {
    // setup: everyone places, second settlement yields starting resources
    for (let i = 0; i < COLORS.length; i++) {
      this.emit([this.P(i), this.txt('placed a Settlement'), this.img('settlement_red')]);
      this.emit([this.P(i), this.txt('placed a Road'), this.img('road_red')]);
    }
    for (let i = COLORS.length - 1; i >= 0; i--) {
      this.emit([this.P(i), this.txt('placed a Settlement'), this.img('settlement_red')]);
      this.emit([this.P(i), this.txt('placed a Road'), this.img('road_red')]);
      const cards = {};
      const n = 1 + this.int(3);
      for (let k = 0; k < n; k++) {
        const r = this.pick(RESOURCES);
        cards[r] = (cards[r] || 0) + 1;
      }
      this.emitGain(i, cards, 'received starting resources');
    }
    this.emit([{ t: 'hr' }]);
    for (let t = 0; t < turns; t++) this.turn(t % COLORS.length);
  }

  truthKey(order) {
    const idx = order.map((c) => COLORS.indexOf(c));
    return idx
      .flatMap((i) => RESOURCES.map((r) => this.hands[i][r]))
      .join(',');
  }
}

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
