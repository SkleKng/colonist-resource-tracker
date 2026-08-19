// analysis/run.js — generates docs/analysis.md and its figures.
//
//   node analysis/run.js
//
// Everything here is a loop around the production inference code plus the
// test simulator. Nothing is hand-tuned; re-running regenerates every number
// and figure from scratch (seeded, so results are reproducible).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Parser, RESOURCES } = require('../src/parse.js');
const { Belief } = require('../src/belief.js');
const { Sim, COLORS } = require('../test/simulator.js');
const { loadFixture } = require('../test/adapter.js');

const DOCS = path.resolve(__dirname, '../docs');
fs.mkdirSync(DOCS, { recursive: true });

// ---------- helpers ----------

function quantile(sorted, q) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
}

function truthTotals(sim, order) {
  const out = {};
  for (const color of order) {
    const i = COLORS.indexOf(color);
    out[color] = RESOURCES.reduce((s, r) => s + sim.hands[i][r], 0);
  }
  return out;
}

// fraction of (player, resource) cells whose count is provably exact
function determinedFraction(belief) {
  const stats = belief.stats();
  let det = 0;
  let n = 0;
  for (const color of belief.order) {
    for (const r of RESOURCES) {
      n++;
      if (stats[color][r].min === stats[color][r].max) det++;
    }
  }
  return n ? det / n : 1;
}

function exactHandFraction(belief) {
  const stats = belief.stats();
  let exact = 0;
  for (const color of belief.order) {
    if (RESOURCES.every((r) => stats[color][r].min === stats[color][r].max)) exact++;
  }
  return belief.order.length ? exact / belief.order.length : 1;
}

// ---------- 1. constraint ablation ----------
//
// Play the same seeded games under each configuration and measure how much
// each constraint contributes. "sidebar" = pruning on the exact hand totals
// the game UI displays, applied once per turn (as the live extension does).
// Affordability/non-negativity is NOT ablatable: it is the state transition
// itself (a spend cannot be applied in a world that cannot pay), not an
// optional filter.

const ABLATIONS = [
  { key: 'full', label: 'all constraints', opts: {}, sidebar: true, offers: true },
  { key: 'no-monopoly', label: 'without Monopoly counts', opts: { disableMonopolyCount: true }, sidebar: true, offers: true },
  { key: 'no-sidebar', label: 'without sidebar hand totals', opts: {}, sidebar: false, offers: true },
  { key: 'no-discard', label: 'without discard arithmetic', opts: { disableDiscardArith: true }, sidebar: true, offers: true },
  { key: 'no-offers', label: 'without trade-offer bounds', opts: {}, sidebar: true, offers: false },
  { key: 'log-only', label: 'log only (no sidebar, no offers, no Monopoly counts, no discard arithmetic)', opts: { disableMonopolyCount: true, disableDiscardArith: true }, sidebar: false, offers: false },
];

function runAblation(seeds, turns) {
  // Per config, per seed: peak worlds, mean per-turn entropy (the area under
  // the uncertainty curve — sensitive to HOW FAST information is recovered,
  // not just where the game ends), final entropy, final determinism. Also
  // record per seed whether Monopoly / a discard actually fired, so each
  // constraint can be judged on the games where it had anything to say.
  const perSeed = new Map(); // key -> array of per-seed records
  const fired = []; // per seed: {monopoly, discard}
  for (const cfg of ABLATIONS) {
    const recs = [];
    for (let seed = 1; seed <= seeds; seed++) {
      const sim = new Sim(seed);
      const parser = new Parser({ selfColor: COLORS[0] });
      const belief = new Belief(cfg.opts);
      let cursor = 0;
      let peak = 1;
      let sawMonopoly = false;
      let sawDiscard = false;
      const drain = () => {
        while (cursor < sim.entries.length) {
          const ev = parser.parse(sim.entries[cursor++]);
          if (ev.type === 'monopoly') sawMonopoly = true;
          if (ev.type === 'discard') sawDiscard = true;
          if (!cfg.offers && ev.type === 'offer') continue;
          belief.apply(ev);
          if (belief.worldCount() > peak) peak = belief.worldCount();
        }
      };
      sim.run(0);
      drain();
      const turnBits = [];
      for (let t = 0; t < turns; t++) {
        sim.turn(t % COLORS.length);
        drain();
        if (cfg.sidebar && belief.order.length === COLORS.length) {
          belief.pruneObservedTotals(truthTotals(sim, belief.order));
        }
        turnBits.push(belief.jointEntropyBits());
      }
      recs.push({
        peak,
        auc: turnBits.reduce((s, x) => s + x, 0) / turnBits.length,
        finalBits: belief.jointEntropyBits(),
        finalDet: determinedFraction(belief),
      });
      if (cfg.key === 'full') fired.push({ monopoly: sawMonopoly, discard: sawDiscard });
    }
    perSeed.set(cfg.key, recs);
  }

  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const rows = ABLATIONS.map((cfg) => {
    const recs = perSeed.get(cfg.key);
    const peaks = recs.map((r) => r.peak).sort((a, b) => a - b);
    return {
      key: cfg.key,
      label: cfg.label,
      meanPeak: mean(recs.map((r) => r.peak)),
      p99Peak: quantile(peaks, 0.99),
      maxPeak: peaks[peaks.length - 1],
      meanAuc: mean(recs.map((r) => r.auc)),
      meanFinalBits: mean(recs.map((r) => r.finalBits)),
      meanFinalDet: mean(recs.map((r) => r.finalDet)),
    };
  });

  // conditional comparison: full vs ablated, restricted to seeds where the
  // ablated constraint actually fired
  const conditional = [];
  const condSpec = [
    { key: 'no-monopoly', firedKey: 'monopoly', label: 'Monopoly counts (games with ≥1 Monopoly)' },
    { key: 'no-discard', firedKey: 'discard', label: 'discard arithmetic (games with ≥1 discard)' },
  ];
  for (const spec of condSpec) {
    const idx = fired.map((f, i) => (f[spec.firedKey] ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) continue;
    const f = perSeed.get('full');
    const a = perSeed.get(spec.key);
    conditional.push({
      label: spec.label,
      n: idx.length,
      fullAuc: mean(idx.map((i) => f[i].auc)),
      ablAuc: mean(idx.map((i) => a[i].auc)),
      fullFinalBits: mean(idx.map((i) => f[i].finalBits)),
      ablFinalBits: mean(idx.map((i) => a[i].finalBits)),
    });
  }
  return { rows, conditional };
}

// ---------- 2. entropy timeline on the captured real game ----------

function game2Timeline() {
  const { entries } = loadFixture(path.resolve(__dirname, '../test/fixtures/game2-real.json'));
  const parser = new Parser({ selfColor: '#cf6b2e' });
  const belief = new Belief();
  const series = []; // {i, bits}
  const stealIdx = [];
  const monoIdx = [];
  let det = [];
  const monoDrops = [];
  for (const e of entries) {
    const ev = parser.parse(e);
    if (ev.type === 'steal' && ev.card == null) stealIdx.push(e.index);
    const bitsBefore = belief.jointEntropyBits();
    belief.apply(ev);
    const bits = belief.jointEntropyBits();
    if (ev.type === 'monopoly') {
      monoIdx.push(e.index);
      monoDrops.push({ i: e.index, before: bitsBefore, after: bits, count: ev.count, resource: ev.resource });
    }
    series.push({ i: e.index, bits });
    if (belief.order.length === 4) det.push(determinedFraction(belief));
  }
  return {
    series,
    stealIdx,
    monoIdx,
    monoDrops,
    finalWorlds: belief.worldCount(),
    meanDet: det.reduce((s, x) => s + x, 0) / det.length,
  };
}

// ---------- 3. calibration / reliability ----------

function reliability(seeds) {
  const bucket = () => Array.from({ length: 10 }, () => ({ n: 0, hits: 0, pSum: 0 }));
  const stealB = bucket();
  const holdB = bucket();
  for (let seed = 1; seed <= seeds; seed++) {
    const sim = new Sim(seed, { calibrationMode: true });
    const parser = new Parser({ selfColor: COLORS[0] });
    const belief = new Belief();
    let cursor = 0;
    sim.run(0);
    const drain = (score) => {
      while (cursor < sim.entries.length) {
        const entry = sim.entries[cursor++];
        const ev = parser.parse(entry);
        const truthCard = sim.stealTruth.get(entry.index);
        if (truthCard && ev.type === 'steal' && !ev.card && belief.pos.has(ev.victim)) {
          const stats = belief.stats();
          let tot = 0;
          for (const r of RESOURCES) tot += stats[ev.victim][r].mean;
          for (const r of RESOURCES) {
            const p = stats[ev.victim][r].mean / tot;
            if (p <= 0.001 || p >= 0.999) continue;
            const b = stealB[Math.min(9, Math.floor(p * 10))];
            b.n++; b.pSum += p;
            if (r === truthCard) b.hits++;
          }
        }
        belief.apply(ev);
      }
      if (!score || belief.order.length !== COLORS.length) return;
      const stats = belief.stats();
      for (const color of belief.order) {
        const ti = COLORS.indexOf(color);
        for (const r of RESOURCES) {
          const p = stats[color][r].p1;
          if (p <= 0.001 || p >= 0.999) continue;
          const b = holdB[Math.min(9, Math.floor(p * 10))];
          b.n++; b.pSum += p;
          if (sim.hands[ti][r] >= 1) b.hits++;
        }
      }
    };
    drain(false);
    for (let t = 0; t < 30; t++) {
      sim.turn(t % COLORS.length);
      drain(t % 10 === 9);
    }
  }
  return { stealB, holdB };
}

// ---------- 4. recoverability ----------

function recoverability(seeds, turns) {
  const cellDet = [];
  const handExact = [];
  const bits = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const sim = new Sim(seed);
    const parser = new Parser({ selfColor: COLORS[0] });
    const belief = new Belief();
    let cursor = 0;
    const drain = () => {
      while (cursor < sim.entries.length) belief.apply(parser.parse(sim.entries[cursor++]));
    };
    sim.run(0);
    drain();
    for (let t = 0; t < turns; t++) {
      sim.turn(t % COLORS.length);
      drain();
      if (belief.order.length === COLORS.length) {
        belief.pruneObservedTotals(truthTotals(sim, belief.order));
        cellDet.push(determinedFraction(belief));
        handExact.push(exactHandFraction(belief));
        bits.push(belief.jointEntropyBits());
      }
    }
  }
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const sorted = cellDet.slice().sort((a, b) => a - b);
  return {
    meanCellDet: mean(cellDet),
    medianCellDet: quantile(sorted, 0.5),
    meanHandExact: mean(handExact),
    meanBits: mean(bits),
    snapshots: cellDet.length,
  };
}

// ---------- SVG rendering (hand-rolled, no deps) ----------

function svgLineChart({ series, marks, width = 760, height = 280, yLabel, xLabel, title }) {
  const PADL = 48, PADR = 12, PADT = 30, PADB = 40;
  const xs = series.map((p) => p.i);
  const ys = series.map((p) => p.bits);
  const xMax = Math.max(...xs);
  const yMax = Math.max(1, Math.ceil(Math.max(...ys)));
  const X = (x) => PADL + (x / xMax) * (width - PADL - PADR);
  const Y = (y) => height - PADB - (y / yMax) * (height - PADT - PADB);
  const pts = series.map((p) => `${X(p.i).toFixed(1)},${Y(p.bits).toFixed(1)}`).join(' ');
  const gridY = [];
  for (let g = 0; g <= yMax; g++) {
    gridY.push(`<line x1="${PADL}" y1="${Y(g)}" x2="${width - PADR}" y2="${Y(g)}" stroke="#ddd" stroke-width="0.5"/>
      <text x="${PADL - 6}" y="${Y(g) + 3}" text-anchor="end" font-size="9" fill="#666">${g}</text>`);
  }
  const markLines = marks
    .map((m) => `<line x1="${X(m.i).toFixed(1)}" y1="${PADT}" x2="${X(m.i).toFixed(1)}" y2="${height - PADB}" stroke="${m.color}" stroke-width="1" opacity="0.45"/>`)
    .join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="system-ui, sans-serif">
  <rect width="${width}" height="${height}" fill="white"/>
  <text x="${PADL}" y="16" font-size="12" font-weight="600" fill="#222">${title}</text>
  ${gridY.join('\n')}
  ${markLines}
  <polyline points="${pts}" fill="none" stroke="#2b6cb0" stroke-width="1.6"/>
  <text x="${(width) / 2}" y="${height - 8}" text-anchor="middle" font-size="10" fill="#444">${xLabel}</text>
  <text x="12" y="${height / 2}" font-size="10" fill="#444" transform="rotate(-90 12 ${height / 2})" text-anchor="middle">${yLabel}</text>
  <g font-size="9" fill="#444">
    <rect x="${width - 200}" y="${PADT}" width="10" height="3" fill="#2b6cb0"/><text x="${width - 186}" y="${PADT + 4}">joint entropy</text>
    <rect x="${width - 200}" y="${PADT + 12}" width="2" height="8" fill="#c05621"/><text x="${width - 186}" y="${PADT + 19}">unknown steal</text>
    <rect x="${width - 200}" y="${PADT + 24}" width="2" height="8" fill="#38a169"/><text x="${width - 186}" y="${PADT + 31}">Monopoly</text>
  </g>
</svg>`;
}

function svgReliability(buckets, title, width = 340, height = 340) {
  const PAD = 42;
  const X = (p) => PAD + p * (width - PAD - 14);
  const Y = (p) => height - PAD - p * (height - PAD - 26);
  const pts = buckets
    .filter((b) => b.n >= 100)
    .map((b) => {
      const pred = b.pSum / b.n;
      const emp = b.hits / b.n;
      const r = 3 + Math.min(5, Math.log10(b.n));
      return `<circle cx="${X(pred).toFixed(1)}" cy="${Y(emp).toFixed(1)}" r="${r.toFixed(1)}" fill="#2b6cb0" opacity="0.75"><title>predicted ${pred.toFixed(3)}, empirical ${emp.toFixed(3)}, n=${b.n}</title></circle>`;
    })
    .join('\n');
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) =>
    `<text x="${X(t)}" y="${height - PAD + 14}" text-anchor="middle" font-size="9" fill="#666">${t}</text>
     <text x="${PAD - 8}" y="${Y(t) + 3}" text-anchor="end" font-size="9" fill="#666">${t}</text>`
  ).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="system-ui, sans-serif">
  <rect width="${width}" height="${height}" fill="white"/>
  <text x="${PAD}" y="16" font-size="12" font-weight="600" fill="#222">${title}</text>
  <line x1="${X(0)}" y1="${Y(0)}" x2="${X(1)}" y2="${Y(1)}" stroke="#bbb" stroke-dasharray="4 3"/>
  <line x1="${PAD}" y1="${Y(0)}" x2="${width - 14}" y2="${Y(0)}" stroke="#999"/>
  <line x1="${PAD}" y1="${Y(0)}" x2="${PAD}" y2="${Y(1)}" stroke="#999"/>
  ${ticks}
  ${pts}
  <text x="${(width + PAD) / 2}" y="${height - 6}" text-anchor="middle" font-size="10" fill="#444">predicted probability</text>
  <text x="12" y="${height / 2}" font-size="10" fill="#444" transform="rotate(-90 12 ${height / 2})" text-anchor="middle">empirical frequency</text>
</svg>`;
}

// ---------- run everything ----------

console.log('ablation...');
const { rows: ablation, conditional } = runAblation(120, 40);
console.log('game 2 timeline...');
const g2 = game2Timeline();
console.log('reliability (400 calibration games)...');
const rel = reliability(400);
console.log('recoverability...');
const rec = recoverability(200, 40);

// figures
const chart = svgLineChart({
  series: g2.series,
  marks: [
    ...g2.stealIdx.map((i) => ({ i, color: '#c05621' })),
    ...g2.monoIdx.map((i) => ({ i, color: '#38a169' })),
  ],
  yLabel: 'joint entropy (bits)',
  xLabel: 'log entry index (542-entry real game vs. human players)',
  title: 'Uncertainty over a real game: steals inject entropy, constraints drain it',
});
fs.writeFileSync(path.join(DOCS, 'entropy-game2.svg'), chart);
fs.writeFileSync(path.join(DOCS, 'reliability-steal.svg'),
  svgReliability(rel.stealB, 'Steal-card predictions'));
fs.writeFileSync(path.join(DOCS, 'reliability-holds.svg'),
  svgReliability(rel.holdB, 'P(holds ≥1 of resource) claims'));

// tables
const fmt = (x, d = 2) => x.toFixed(d);
const ablationTable = [
  '| configuration | mean peak worlds | p99 peak | mean per-turn entropy (bits) | mean final entropy (bits) | cells provably exact at end |',
  '|---|---|---|---|---|---|',
  ...ablation.map((r) =>
    `| ${r.label} | ${fmt(r.meanPeak, 1)} | ${r.p99Peak} | ${fmt(r.meanAuc)} | ${fmt(r.meanFinalBits)} | ${fmt(100 * r.meanFinalDet, 1)}% |`),
].join('\n');

const conditionalTable = [
  '| constraint, conditioned on it firing | games | per-turn entropy with | without | final entropy with | without |',
  '|---|---|---|---|---|---|',
  ...conditional.map((c) =>
    `| ${c.label} | ${c.n} | ${fmt(c.fullAuc)} | ${fmt(c.ablAuc)} | ${fmt(c.fullFinalBits)} | ${fmt(c.ablFinalBits)} |`),
].join('\n');

const relTable = (buckets) => [
  '| predicted (bucket mean) | empirical | n |',
  '|---|---|---|',
  ...buckets.filter((b) => b.n >= 100).map((b) =>
    `| ${fmt(b.pSum / b.n, 3)} | ${fmt(b.hits / b.n, 3)} | ${b.n} |`),
].join('\n');

const md = `# Analysis

> Generated by \`node analysis/run.js\` — every number and figure below is
> reproduced from scratch by that script (seeded simulator + the production
> inference code). Do not hand-edit.

## Research question

**How much of a hidden-information game's state is recoverable from its
public log alone?** Catan (as rendered by colonist.io) is a natural testbed:
almost every event is public and itemized, and the only intentionally hidden
transfer is the robber steal. The tracker maintains the exact posterior — a
distribution over complete hand assignments — so "how much is knowable" has a
precise answer.

## Headline results

Across ${rec.snapshots.toLocaleString()} per-turn snapshots of 200 simulated
games (all constraints active, sidebar totals applied once per turn as the
live extension does):

- **${fmt(100 * rec.meanCellDet, 1)}% of player-resource counts are provably
  exact** at any given time (median snapshot: ${fmt(100 * rec.medianCellDet, 1)}%).
- **${fmt(100 * rec.meanHandExact, 1)}% of hands are fully determined** — for
  those players the tracker is not estimating, it is counting.
- Residual uncertainty about the complete assignment averages
  **${fmt(rec.meanBits)} bits** — less than two binary questions away from
  perfect information.
- In the captured 542-entry game against real humans, the mean fraction of
  provably-exact cells after setup was **${fmt(100 * g2.meanDet, 1)}%**, and
  the game ended with ${g2.finalWorlds} possible worlds.

## Uncertainty over time

Steals are the only entropy source; every other event is either fully
observed or a constraint that removes possibility mass. One real game:

![entropy over the real game](entropy-game2.svg)

Orange marks are unknown steals (entropy injections); green marks are
Monopoly resolutions — visible as cliffs, since an announced count pins the
global total of a resource across all hands.

## Constraint ablation

Each row disables one information source and replays the same 120 seeded
games (40 turns each). Affordability/non-negativity is not ablatable — it is
the state transition itself, not an optional filter.

${ablationTable}

The table is strikingly flat — and after conditioning on the games where
each constraint actually fired, it stays flat:

${conditionalTable}

That flatness *is* the finding, and it contradicts what this project's own
documentation claimed before measuring:

- **The itemized log is the dominant information channel.** Removing every
  auxiliary constraint at once (bottom row) barely moves the averages —
  the log alone still ends games with
  ${fmt(100 * ablation[ablation.length - 1].meanFinalDet, 1)}% of cells
  provably exact. Most of Catan's "hidden" state is not actually hidden.
- **Totals-based constraints carry no information in ordinary play.** A
  steal moves a card without changing either player's hand size, so hand
  totals are *derivable* from the log — the sidebar counters and the
  discard-arithmetic check (discarding k proves a hand of 2k or 2k+1) can
  only prune when totals diverge across worlds, which in the base game
  requires an unresolved Monopoly. Their real value in the live tracker is
  **error detection**: a cheap, independent cross-check that has caught
  several real parser bugs. (The README used to call Monopoly "the
  strongest prune in the game" and an early reviewer predicted sidebar
  totals "do more work than Monopoly." Measured: neither matters on
  average.)
- **Monopoly's announced count only adds information when the monopolized
  resource is itself uncertain at that moment** — otherwise the transfer it
  forces (zeroing every victim's holding) already reveals everything the
  count would. That coincidence is rare under the simulator's uniform
  policies, but it happens in real play: in the captured human game,
  ${g2.monoDrops.map((d) => `the ${d.count}-${d.resource} Monopoly at entry ${d.i} took the belief from ${fmt(d.before)} to ${fmt(d.after)} bits`).join(', and ')}.

## Calibration

The system has no tunable parameters: deduction plus one exact stochastic
rule (a stolen card is a uniform draw from the victim's hand). Its
probabilities should therefore be calibrated *by construction*, which makes
calibration a bug detector: a miscalibrated bucket means a parse error or an
over-aggressive prune. Over 400 seeded games whose every event has rule-exact
likelihood:

| | |
|---|---|
| ![steal reliability](reliability-steal.svg) | ![holds reliability](reliability-holds.svg) |

Steal-card predictions:

${relTable(rel.stealB)}

Standing P(holds ≥1) claims:

${relTable(rel.holdB)}

Point size scales with sample count; both families sit on the diagonal.

## Method notes

- The simulator emits log entries in the exact token format the DOM produces
  and tracks ground truth; the invariant test asserts truth never leaves the
  belief support (see \`test/sim.test.js\`).
- Calibration games restrict the generator to events whose likelihood is
  exact by rule. Player *choices* (what to build, what to offer) have
  composition-dependent likelihoods that the tracker deliberately models by
  consistency alone — including them would measure the simulator's policy,
  not the tracker. The same reasoning is why the live tracker never prunes on
  soft behavioral evidence.
- Entropy is Shannon entropy of the world-mass distribution, in bits.
`;

fs.writeFileSync(path.join(DOCS, 'analysis.md'), md);
console.log('wrote docs/analysis.md and figures');
console.log('\nablation summary:');
for (const r of ablation) {
  console.log(`  ${r.key.padEnd(12)} meanPeak=${fmt(r.meanPeak, 1).padStart(7)} p99=${String(r.p99Peak).padStart(6)} auc=${fmt(r.meanAuc)} finalBits=${fmt(r.meanFinalBits)} det=${fmt(100 * r.meanFinalDet, 1)}%`);
}
console.log('conditional (constraint fired):');
for (const c of conditional) {
  console.log(`  ${c.label}: n=${c.n} auc ${fmt(c.fullAuc)} -> ${fmt(c.ablAuc)} | final ${fmt(c.fullFinalBits)} -> ${fmt(c.ablFinalBits)}`);
}
console.log(`recoverability: cells exact ${fmt(100 * rec.meanCellDet, 1)}%, hands exact ${fmt(100 * rec.meanHandExact, 1)}%, mean bits ${fmt(rec.meanBits)}`);
