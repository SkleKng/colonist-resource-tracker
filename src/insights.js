// insights.js — dev-card belief and public victory points.
//
// DevBelief: the base-game dev deck is fully known (25 cards: 14 Knight,
// 5 Victory Point, 2 Monopoly, 2 Year of Plenty, 2 Road Building). Every
// purchase is logged and every play is revealed, so we keep a second exact
// world set over which unknown cards each player holds: a buy branches over
// the remaining deck composition in that world; a play prunes worlds where
// the player didn't hold the card. The payoff is hidden VP: P(a player's
// unrevealed cards contain k Victory Points) is pure deduction.
//
// Contradictions here (e.g. a non-base deck) must never take down resource
// tracking — the caller disables dev insights on failure instead.
//
// VPTracker: public VP is deterministic from the log — settlements (placed
// or built) +1, cities +1 net, trophies +/-2 on receive/pass.
(function (global) {
  'use strict';

  const DEV_TYPES = ['knight', 'vp', 'monopoly', 'yop', 'roadbuilding'];
  const DEV_INITIAL = { knight: 14, vp: 5, monopoly: 2, yop: 2, roadbuilding: 2 };
  const DEV_NAME = {
    Knight: 'knight',
    Monopoly: 'monopoly',
    'Year of Plenty': 'yop',
    'Road Building': 'roadbuilding',
    'Victory Point': 'vp',
  };
  const D = DEV_TYPES.length;

  class DevContradiction extends Error {}

  class DevBelief {
    constructor() {
      this.order = [];
      this.pos = new Map();
      this.worlds = new Map([['', 1]]);
      this.played = { knight: 0, vp: 0, monopoly: 0, yop: 0, roadbuilding: 0 };
    }

    ensurePlayer(color) {
      if (color == null || this.pos.has(color)) return;
      this.pos.set(color, this.order.length);
      this.order.push(color);
      const next = new Map();
      for (const [k, m] of this.worlds) next.set(k === '' ? '0,0,0,0,0' : k + ',0,0,0,0,0', m);
      this.worlds = next;
    }

    _decode(k) {
      return k === '' ? [] : k.split(',').map(Number);
    }

    _transform(fn) {
      const next = new Map();
      for (const [k, mass] of this.worlds) {
        for (const [arr, m] of fn(this._decode(k), mass)) {
          if (m <= 0) continue;
          const key = arr.join(',');
          next.set(key, (next.get(key) || 0) + m);
        }
      }
      if (next.size === 0) throw new DevContradiction('dev-card belief support emptied');
      let total = 0;
      for (const m of next.values()) total += m;
      for (const [k, m] of next) next.set(k, m / total);
      this.worlds = next;
    }

    // remaining deck composition in a given world
    _remaining(arr) {
      const rem = DEV_TYPES.map((t) => DEV_INITIAL[t] - this.played[t]);
      for (let p = 0; p < this.order.length; p++) {
        for (let d = 0; d < D; d++) rem[d] -= arr[p * D + d];
      }
      return rem;
    }

    apply(event) {
      if (event.type === 'buyDev') {
        this.ensurePlayer(event.player);
        const pi = this.pos.get(event.player);
        this._transform((arr, m) => {
          const rem = this._remaining(arr);
          const total = rem.reduce((s, n) => s + n, 0);
          if (total <= 0) return [];
          const succ = [];
          for (let d = 0; d < D; d++) {
            if (rem[d] <= 0) continue;
            const a = arr.slice();
            a[pi * D + d] += 1;
            succ.push([a, (m * rem[d]) / total]);
          }
          return succ;
        });
      } else if (event.type === 'devUsed') {
        const type = DEV_NAME[event.card];
        if (!type) {
          console.warn('[colonist-tracker] unknown dev card name:', event.card);
          return;
        }
        this.ensurePlayer(event.player);
        const pi = this.pos.get(event.player);
        this._transform((arr, m) => {
          if (arr[pi * D + DEV_TYPES.indexOf(type)] <= 0) return [];
          const a = arr.slice();
          a[pi * D + DEV_TYPES.indexOf(type)] -= 1;
          return [[a, m]];
        });
        this.played[type] += 1; // public, after the prune
      }
    }

    // { unknown: n, vpMean, pVpAtLeast: [P(>=0), P(>=1), ...], pKnight }
    handStats(color) {
      const pi = this.pos.get(color);
      if (pi === undefined) return { unknown: 0, vpMean: 0, pVpAtLeast: [1], pKnight: 0 };
      let unknown = 0;
      let vpMean = 0;
      let pKnight = 0;
      const vpDist = new Map();
      for (const [k, m] of this.worlds) {
        const arr = this._decode(k);
        let u = 0;
        for (let d = 0; d < D; d++) u += arr[pi * D + d];
        unknown = u; // total held is deterministic (buys - plays), same in every world
        const v = arr[pi * D + DEV_TYPES.indexOf('vp')];
        vpMean += m * v;
        vpDist.set(v, (vpDist.get(v) || 0) + m);
        if (arr[pi * D + DEV_TYPES.indexOf('knight')] >= 1) pKnight += m;
      }
      const maxV = Math.max(0, ...vpDist.keys());
      const pVpAtLeast = [];
      for (let k = 0; k <= maxV + 1; k++) {
        let mass = 0;
        for (const [v, m] of vpDist) if (v >= k) mass += m;
        pVpAtLeast.push(mass);
      }
      return { unknown, vpMean, pVpAtLeast, pKnight };
    }
  }

  class VPTracker {
    constructor() {
      this.vp = new Map(); // color -> public VP
    }

    _add(color, n) {
      if (color == null) return;
      this.vp.set(color, (this.vp.get(color) || 0) + n);
    }

    apply(event) {
      switch (event.type) {
        case 'place':
          if (event.what === 'settlement') this._add(event.player, 1);
          break;
        case 'build':
          if (event.what === 'settlement' || event.what === 'city') this._add(event.player, 1);
          break;
        case 'trophy':
          this._add(event.player, 2);
          break;
        case 'trophyPass':
          this._add(event.from, -2);
          this._add(event.to, 2);
          break;
      }
    }

    publicVP(color) {
      return this.vp.get(color) || 0;
    }
  }

  const api = { DevBelief, VPTracker, DevContradiction, DEV_INITIAL, DEV_TYPES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CRT = Object.assign(global.CRT || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : window);
