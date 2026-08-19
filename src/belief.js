// belief.js — exact belief state over every player's hand.
//
// A world is a concrete assignment of resource counts to every player,
// encoded as a flat comma-joined string of order.length * 5 counts
// (player-major, resource order: lumber, brick, wool, grain, ore).
// The belief is Map<worldKey, probabilityMass>. Colliding successors merge
// by summing mass, so steal-order permutations collapse automatically.
//
// The bank is deterministic (every bank-touching event is fully observed),
// so it lives outside the world set.
(function (global) {
  'use strict';

  const RESOURCES = ['lumber', 'brick', 'wool', 'grain', 'ore'];
  const R = 5;

  const COSTS = {
    road: { lumber: 1, brick: 1 },
    settlement: { lumber: 1, brick: 1, wool: 1, grain: 1 },
    city: { grain: 2, ore: 3 },
    devcard: { wool: 1, grain: 1, ore: 1 },
  };

  class ContradictionError extends Error {
    constructor(message, event) {
      super(message + (event ? ' at event ' + JSON.stringify(event) : ''));
      this.name = 'ContradictionError';
      this.event = event;
    }
  }

  function cardsToVec(cards) {
    return RESOURCES.map((r) => cards[r] || 0);
  }

  class Belief {
    // opts (analysis/ablation only — production uses every constraint):
    //   disableMonopolyCount: apply Monopoly transfers without the announced-
    //     count constraint (branch over consistent compositions instead)
    //   disableDiscardArith: skip the 2k/2k+1 pre-total check and the
    //     discardPending >=8 prune
    constructor(opts = {}) {
      this.opts = opts;
      this.order = []; // player colors in first-seen order
      this.pos = new Map(); // color -> index into order
      this.worlds = new Map([['', 1]]);
      this.bank = { lumber: 19, brick: 19, wool: 19, grain: 19, ore: 19 };
      this.devBought = new Map(); // color -> unknown dev cards held (count)
      this.warnings = [];
    }

    ensurePlayer(color) {
      if (color == null || this.pos.has(color)) return;
      this.pos.set(color, this.order.length);
      this.order.push(color);
      const next = new Map();
      for (const [k, m] of this.worlds) {
        next.set(k === '' ? '0,0,0,0,0' : k + ',0,0,0,0,0', m);
      }
      this.worlds = next;
    }

    _decode(k) {
      return k === '' ? [] : k.split(',').map(Number);
    }

    _pi(color) {
      const i = this.pos.get(color);
      if (i === undefined) throw new ContradictionError('unknown player ' + color);
      return i;
    }

    // fn(arr, mass) -> array of [arr, mass] successors ([] = pruned).
    _transform(fn, event) {
      const next = new Map();
      for (const [k, mass] of this.worlds) {
        for (const [arr, m] of fn(this._decode(k), mass)) {
          if (m <= 0) continue;
          const key = arr.join(',');
          next.set(key, (next.get(key) || 0) + m);
        }
      }
      if (next.size === 0) {
        throw new ContradictionError('belief support emptied — parser or rules bug', event);
      }
      let total = 0;
      for (const m of next.values()) total += m;
      for (const [k, m] of next) next.set(k, m / total);
      this.worlds = next;
    }

    _totalsOf(arr) {
      const t = [];
      for (let p = 0; p < this.order.length; p++) {
        let s = 0;
        for (let r = 0; r < R; r++) s += arr[p * R + r];
        t.push(s);
      }
      return t;
    }

    _bankAdd(cards, sign) {
      for (const r of RESOURCES) {
        const d = (cards[r] || 0) * sign;
        if (!d) continue;
        this.bank[r] += d;
        if (this.bank[r] < 0 || this.bank[r] > 19) {
          throw new ContradictionError('bank out of range for ' + r + ': ' + this.bank[r]);
        }
      }
    }

    _delta(pi, vec, sign) {
      // returns fn applying a known delta to one player, pruning negatives
      return (arr) => {
        const a = arr.slice();
        for (let r = 0; r < R; r++) {
          a[pi * R + r] += vec[r] * sign;
          if (a[pi * R + r] < 0) return [];
        }
        return [[a, 1]];
      };
    }

    apply(event) {
      switch (event.type) {
        case 'gain': {
          this.ensurePlayer(event.player);
          const pi = this._pi(event.player);
          const vec = cardsToVec(event.cards);
          const d = this._delta(pi, vec, +1);
          this._transform((arr, m) => d(arr).map(([a]) => [a, m]), event);
          this._bankAdd(event.cards, -1);
          break;
        }
        case 'discard': {
          // Discarding k cards pins the pre-discard total: colonist discards
          // floor(T/2) when T >= 8, so T must be 2k or 2k+1.
          this.ensurePlayer(event.player);
          const pi = this._pi(event.player);
          const vec = cardsToVec(event.cards);
          const k = vec.reduce((s, n) => s + n, 0);
          this._transform((arr, m) => {
            if (!this.opts.disableDiscardArith) {
              let total = 0;
              for (let r = 0; r < R; r++) total += arr[pi * R + r];
              if (total !== 2 * k && total !== 2 * k + 1) return [];
            }
            const a = arr.slice();
            for (let r = 0; r < R; r++) {
              a[pi * R + r] -= vec[r];
              if (a[pi * R + r] < 0) return [];
            }
            return [[a, m]];
          }, event);
          this._bankAdd(event.cards, +1);
          break;
        }
        case 'discardPending': {
          // "Bot is selecting cards to discard for P" — P holds 8+ cards.
          if (this.opts.disableDiscardArith) break;
          this.ensurePlayer(event.player);
          const pi = this._pi(event.player);
          this._transform((arr, m) => {
            let total = 0;
            for (let r = 0; r < R; r++) total += arr[pi * R + r];
            return total >= 8 ? [[arr, m]] : [];
          }, event);
          break;
        }
        case 'build': {
          // Free roads (setup and Road Building) are logged with the
          // "placed a Road" verb, never "built" — a 'build' always costs.
          this.ensurePlayer(event.player);
          const cost = COSTS[event.what];
          const pi = this._pi(event.player);
          const d = this._delta(pi, cardsToVec(cost), -1);
          this._transform((arr, m) => d(arr).map(([a]) => [a, m]), event);
          this._bankAdd(cost, +1);
          break;
        }
        case 'buyDev': {
          this.ensurePlayer(event.player);
          const pi = this._pi(event.player);
          const d = this._delta(pi, cardsToVec(COSTS.devcard), -1);
          this._transform((arr, m) => d(arr).map(([a]) => [a, m]), event);
          this._bankAdd(COSTS.devcard, +1);
          this.devBought.set(event.player, (this.devBought.get(event.player) || 0) + 1);
          break;
        }
        case 'bankTrade': {
          this.ensurePlayer(event.player);
          const pi = this._pi(event.player);
          const gave = cardsToVec(event.gave);
          const took = cardsToVec(event.took);
          this._transform((arr, m) => {
            const a = arr.slice();
            for (let r = 0; r < R; r++) {
              a[pi * R + r] += took[r] - gave[r];
              if (a[pi * R + r] < 0) return [];
            }
            return [[a, m]];
          }, event);
          this._bankAdd(event.gave, +1);
          this._bankAdd(event.took, -1);
          break;
        }
        case 'trade': {
          this.ensurePlayer(event.player);
          this.ensurePlayer(event.partner);
          const pi = this._pi(event.player);
          const qi = this._pi(event.partner);
          const gave = cardsToVec(event.gave);
          const got = cardsToVec(event.got);
          this._transform((arr, m) => {
            const a = arr.slice();
            for (let r = 0; r < R; r++) {
              a[pi * R + r] += got[r] - gave[r];
              a[qi * R + r] += gave[r] - got[r];
              if (a[pi * R + r] < 0 || a[qi * R + r] < 0) return [];
            }
            return [[a, m]];
          }, event);
          break;
        }
        case 'steal':
          this._applySteal(event);
          break;
        case 'monopoly': {
          this.ensurePlayer(event.player);
          const pi = this._pi(event.player);
          const ri = RESOURCES.indexOf(event.resource);
          const n = event.count;
          this._transform((arr, m) => {
            let total = 0;
            for (let p = 0; p < this.order.length; p++) {
              if (p !== pi) total += arr[p * R + ri];
            }
            // announced count pins the global total (ablatable for analysis)
            if (!this.opts.disableMonopolyCount && total !== n) return [];
            const a = arr.slice();
            for (let p = 0; p < this.order.length; p++) {
              if (p !== pi) a[p * R + ri] = 0;
            }
            a[pi * R + ri] += total; // === n when the constraint is active
            return [[a, m]];
          }, event);
          break;
        }
        case 'offer': {
          // A player can only offer cards they hold — lower bound, give side only.
          this.ensurePlayer(event.player);
          const pi = this._pi(event.player);
          const vec = cardsToVec(event.cards);
          this._transform((arr, m) => {
            for (let r = 0; r < R; r++) {
              if (arr[pi * R + r] < vec[r]) return [];
            }
            return [[arr, m]];
          }, event);
          break;
        }
        case 'devUsed': {
          this.ensurePlayer(event.player);
          const held = this.devBought.get(event.player) || 0;
          if (held > 0) this.devBought.set(event.player, held - 1);
          break;
        }
        case 'unparsed':
          this.warnings.push('unparsed entry ' + event.index + ': ' + event.text);
          break;
        default:
          // roll, robber, place, turn, info, win, empty — no hand effect
          if (event.player) this.ensurePlayer(event.player);
          break;
      }
    }

    _applySteal(event) {
      const { thief, victim, card } = event;
      if (thief) this.ensurePlayer(thief);
      if (victim) this.ensurePlayer(victim);
      const nP = this.order.length;

      const transfer = (arr, vi, ti, ri) => {
        if (arr[vi * R + ri] <= 0) return null;
        const a = arr.slice();
        a[vi * R + ri] -= 1;
        a[ti * R + ri] += 1;
        return a;
      };

      if (thief != null && victim != null && card != null) {
        // Fully observed (self involved, or victim-had-one-card style reveals).
        const ti = this._pi(thief);
        const vi = this._pi(victim);
        const ri = RESOURCES.indexOf(card);
        this._transform((arr, m) => {
          const a = transfer(arr, vi, ti, ri);
          return a ? [[a, m]] : [];
        }, event);
        return;
      }

      if (thief != null && victim != null && card == null) {
        // The one true unknown: branch per world, weighted by victim's hand.
        const ti = this._pi(thief);
        const vi = this._pi(victim);
        this._transform((arr, m) => {
          let total = 0;
          for (let r = 0; r < R; r++) total += arr[vi * R + r];
          if (total === 0) return []; // log said a card moved; empty hand is contradiction
          const succ = [];
          for (let r = 0; r < R; r++) {
            const c = arr[vi * R + r];
            if (c === 0) continue;
            const a = transfer(arr, vi, ti, r);
            succ.push([a, (m * c) / total]);
          }
          return succ;
        }, event);
        return;
      }

      // Self identity not yet known: one side is null. Branch over candidate
      // players so the truth stays in the support; weights are heuristic.
      const ri = card != null ? RESOURCES.indexOf(card) : -1;
      this._transform((arr, m) => {
        const succ = [];
        for (let p = 0; p < nP; p++) {
          const ti = thief != null ? this._pi(thief) : p;
          const vi = victim != null ? this._pi(victim) : p;
          if (ti === vi) continue;
          if (thief == null && this.order[p] === victim) continue;
          if (victim == null && this.order[p] === thief) continue;
          if (ri >= 0) {
            const a = transfer(arr, vi, ti, ri);
            if (a) succ.push([a, m / nP]);
          } else {
            let total = 0;
            for (let r = 0; r < R; r++) total += arr[vi * R + r];
            if (total === 0) continue;
            for (let r = 0; r < R; r++) {
              const c = arr[vi * R + r];
              if (c === 0) continue;
              succ.push([transfer(arr, vi, ti, r), (m * c) / (total * nP)]);
            }
          }
        }
        return succ;
      }, event);
    }

    // --- queries ---

    worldCount() {
      return this.worlds.size;
    }

    // Shannon entropy of the world distribution, in bits: how much is still
    // unknown about the complete assignment of hidden cards.
    jointEntropyBits() {
      let h = 0;
      for (const m of this.worlds.values()) {
        if (m > 0) h -= m * Math.log2(m);
      }
      return h;
    }

    // The game UI shows exact per-player card totals. Feed them in here to
    // prune every world that disagrees — this is the hand-size cross-check
    // and it also collapses the total-divergence a Monopoly introduces.
    // observed: Map or object of color -> total.
    pruneObservedTotals(observed, event) {
      const idx = [];
      for (const color of this.order) {
        const v = observed instanceof Map ? observed.get(color) : observed[color];
        idx.push(typeof v === 'number' ? v : null);
      }
      this._transform((arr, m) => {
        const t = this._totalsOf(arr);
        for (let p = 0; p < idx.length; p++) {
          if (idx[p] != null && t[p] !== idx[p]) return [];
        }
        return [[arr, m]];
      }, event || { type: 'observedTotals', observed: idx });
    }

    // --- derived predicates: one mass-sum over the exact world set ---

    _massWhere(color, pred) {
      const pi = this._pi(color);
      let mass = 0;
      for (const [k, m] of this.worlds) {
        const arr = this._decode(k);
        if (pred(arr, pi)) mass += m;
      }
      return mass;
    }

    // P(player can pay this cost right now), cost as a cards object
    pAfford(color, cost) {
      const vec = cardsToVec(cost);
      return this._massWhere(color, (arr, pi) => {
        for (let r = 0; r < R; r++) {
          if (arr[pi * R + r] < vec[r]) return false;
        }
        return true;
      });
    }

    // P(player holds >= n of some single resource) — e.g. n=4: 4:1 capable
    pAnySingleAtLeast(color, n) {
      return this._massWhere(color, (arr, pi) => {
        for (let r = 0; r < R; r++) {
          if (arr[pi * R + r] >= n) return true;
        }
        return false;
      });
    }

    // P(player total >= n) — n=8: would discard on a 7
    pTotalAtLeast(color, n) {
      return this._massWhere(color, (arr, pi) => {
        let t = 0;
        for (let r = 0; r < R; r++) t += arr[pi * R + r];
        return t >= n;
      });
    }

    // Per player color: { total: {min,max,mean}, lumber: {min,max,mean,p1}, ... }
    stats() {
      const out = {};
      const nP = this.order.length;
      const min = new Array(nP * R).fill(Infinity);
      const max = new Array(nP * R).fill(-Infinity);
      const mean = new Array(nP * R).fill(0);
      const p1 = new Array(nP * R).fill(0);
      const tMin = new Array(nP).fill(Infinity);
      const tMax = new Array(nP).fill(-Infinity);
      const tMean = new Array(nP).fill(0);
      for (const [k, m] of this.worlds) {
        const arr = this._decode(k);
        for (let i = 0; i < nP * R; i++) {
          const c = arr[i];
          if (c < min[i]) min[i] = c;
          if (c > max[i]) max[i] = c;
          mean[i] += m * c;
          if (c >= 1) p1[i] += m;
        }
        const t = this._totalsOf(arr);
        for (let p = 0; p < nP; p++) {
          if (t[p] < tMin[p]) tMin[p] = t[p];
          if (t[p] > tMax[p]) tMax[p] = t[p];
          tMean[p] += m * t[p];
        }
      }
      this.order.forEach((color, p) => {
        const row = { total: { min: tMin[p], max: tMax[p], mean: tMean[p] } };
        RESOURCES.forEach((r, ri) => {
          const i = p * R + ri;
          row[r] = { min: min[i], max: max[i], mean: mean[i], p1: p1[i] };
        });
        out[color] = row;
      });
      return out;
    }
  }

  const api = { Belief, ContradictionError, RESOURCES, COSTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CRT = Object.assign(global.CRT || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : window);
