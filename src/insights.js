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
// Two things the log alone cannot give you, added on top of that world set:
//
//   constrainHolding() — your OWN dev cards are not hidden variables, they
//   are observations; the log just never states them ("P bought" is all it
//   says, even for you). Conditioning on what you can see is a hard prune,
//   and because the deck is a shared pool it sharpens every OPPONENT's
//   hidden-VP estimate too, not just your own row.
//
//   deckStats() / pDrawContains() — the same world set already implies the
//   composition of what's LEFT in the deck, so the odds on the next card off
//   the top are a mass-sum away. Draws are exchangeable (shuffled once, seen
//   by nobody), so that marginal answers every future draw, not just the next.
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
      // Every derived query below is a full pass over the world set, and the
      // HUD re-renders far more often than the belief actually changes (a
      // panel tick, a mouse drag, an opponent's roll). Memoize against a
      // version stamp bumped by every mutation, so repeated renders are free.
      // This matters: the world set is small in ordinary play (peak ~1k over
      // the captured games) but a deck bought out and never played reaches
      // six figures, where a single uncached pass costs hundreds of ms.
      this._version = 0;
      this._memo = new Map();
    }

    _touch() {
      this._version++;
      this._memo.clear();
    }

    _cached(key, compute) {
      if (this._memo.has(key)) return this._memo.get(key);
      const value = compute();
      this._memo.set(key, value);
      return value;
    }

    ensurePlayer(color) {
      if (color == null || this.pos.has(color)) return;
      this.pos.set(color, this.order.length);
      this.order.push(color);
      const next = new Map();
      for (const [k, m] of this.worlds) next.set(k === '' ? '0,0,0,0,0' : k + ',0,0,0,0,0', m);
      this.worlds = next;
      this._touch();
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
      this._touch();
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
        this._touch(); // _remaining() reads played, so derived stats are stale
      }
    }

    // { unknown: n, vpMean, pVpAtLeast: [P(>=0), P(>=1), ...], pKnight }
    handStats(color) {
      return this._cached('hand:' + color, () => this._handStats(color));
    }

    _handStats(color) {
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

    // How many unrevealed dev cards a player holds. This is deterministic —
    // buys minus plays, identical in every world — so read it off one world
    // instead of summing over all of them. That matters because it is the
    // cross-check gating the hand read, and the hand read is what collapses a
    // large world set: paying O(worlds) to decide whether to shrink worlds
    // would be exactly backwards.
    unknownCount(color) {
      const pi = this.pos.get(color);
      if (pi === undefined) return 0;
      const first = this.worlds.keys().next().value;
      if (!first) return 0;
      const arr = this._decode(first);
      let u = 0;
      for (let d = 0; d < D; d++) u += arr[pi * D + d];
      return u;
    }

    // --- conditioning on cards you can actually see -------------------------

    // Prune every world that disagrees with a known holding. `constraints` is
    // a partial map of devType -> { eq: n } | { ge: n }; unlisted types are
    // left alone, so "I hold exactly one VP" is expressible without claiming
    // anything about the rest of the hand.
    //
    // 'eq' is what looking at your hand gives you. 'ge' is the sound
    // weakening that survives an unseen draw: you drew something, so an exact
    // count you established earlier is now only a lower bound (see the
    // declaration bookkeeping in content.js).
    //
    // Throws DevContradiction (leaving the belief untouched) if the claim is
    // impossible — the caller decides whether that means a stale declaration
    // or a real bug. Returns true if at least one world died.
    constrainHolding(color, constraints) {
      const pins = [];
      for (const type in constraints) {
        const d = DEV_TYPES.indexOf(type);
        if (d < 0) throw new DevContradiction('unknown dev card type: ' + type);
        const c = constraints[type] || {};
        const exact = c.eq != null;
        const n = exact ? c.eq : c.ge;
        if (!Number.isInteger(n) || n < 0) {
          throw new DevContradiction('bad count for ' + type + ': ' + n);
        }
        pins.push([d, n, exact]);
      }
      if (!pins.length) return false;
      this.ensurePlayer(color);
      const pi = this.pos.get(color);
      const before = this.worlds.size;
      this._transform((arr, m) => {
        for (const [d, n, exact] of pins) {
          const held = arr[pi * D + d];
          if (exact ? held !== n : held < n) return [];
        }
        return [[arr, m]];
      });
      return this.worlds.size < before;
    }

    // --- what comes off the deck next ---------------------------------------

    // { remaining, byType: {type: P(next drawn card is type)}, expected }
    //
    //   P(next = t) = sum_w mass_w * remaining_t(w) / remaining_total(w)
    //
    // Draws are exchangeable — the deck was shuffled once and nobody has seen
    // it — so this marginal is the answer for EVERY future draw, not only the
    // immediate next one. (A useful invariant falls out: with no information
    // about who drew what, these probabilities stay at the deck's opening
    // ratios no matter how many cards have been bought. What conditioning on
    // a known hand buys you is exactly the departure from those ratios.)
    // Joint questions across several draws need pDrawContains().
    //
    // The number of cards left is world-invariant — every world has seen the
    // same buys — so `remaining` is a plain count, not a distribution.
    deckStats() {
      return this._cached('deck', () => this._deckStats());
    }

    _deckStats() {
      const byType = {};
      const expected = {};
      for (const t of DEV_TYPES) {
        byType[t] = 0;
        expected[t] = 0;
      }
      let remaining = 0;
      for (const [k, m] of this.worlds) {
        const rem = this._remaining(this._decode(k));
        let total = 0;
        for (let d = 0; d < D; d++) total += rem[d];
        remaining = total;
        if (total <= 0) continue; // deck exhausted: no next card to predict
        for (let d = 0; d < D; d++) {
          byType[DEV_TYPES[d]] += (m * rem[d]) / total;
          expected[DEV_TYPES[d]] += m * rem[d];
        }
      }
      return { remaining, byType, expected };
    }

    // P(at least one of the next k draws is `type`) — hypergeometric within
    // each world, then mass-summed. This is the "is it worth buying dev cards
    // to fish for the win?" number, and unlike byType it is genuinely a
    // multi-draw joint, so it does not reduce to the single-draw marginal.
    pDrawContains(type, k) {
      return this._cached('draw:' + type + ':' + k, () => this._pDrawContains(type, k));
    }

    _pDrawContains(type, k) {
      const di = DEV_TYPES.indexOf(type);
      if (di < 0) throw new DevContradiction('unknown dev card type: ' + type);
      if (!(k > 0)) return 0;
      let p = 0;
      for (const [key, m] of this.worlds) {
        const rem = this._remaining(this._decode(key));
        let total = 0;
        for (let d = 0; d < D; d++) total += rem[d];
        const draws = Math.min(k, total);
        if (draws <= 0) continue;
        let pNone = 1;
        const misses = total - rem[di];
        for (let i = 0; i < draws; i++) {
          const left = misses - i;
          if (left <= 0) { pNone = 0; break; }
          pNone *= left / (total - i);
        }
        p += m * (1 - pNone);
      }
      return p;
    }
  }

  // SelfDevDeclaration — bookkeeping for "here is what I am actually holding".
  //
  // Your own dev cards are visible to you and to nobody else, so they reach
  // the belief as a declaration rather than as a log event. A declaration has
  // to survive two things without quietly rotting:
  //
  //   the game moving on — you play cards (the count drops, still exact) and
  //   you draw cards (the new one is unseen, so every exact count weakens to
  //   a lower bound; a hand can only have grown)
  //
  //   the tracker resyncing — a resync replays the ENTIRE log, so any fold
  //   over log events would otherwise be applied a second time
  //
  // Both fall out of storing what you SAID plus the log index you said it at,
  // and deriving the live constraint by folding only the events after it. A
  // rewind restores the anchor; the replay then re-folds exactly once.
  class SelfDevDeclaration {
    constructor() {
      this.anchor = null; // { index, counts } — your claim, and when you made it
      this.live = {}; // { type: { n, exact } } — folded up to the present
    }

    clear() {
      this.anchor = null;
      this.live = {};
    }

    // Rewind the derived state to the anchor, before a replay re-folds it.
    rewind() {
      this.live = {};
      if (!this.anchor) return;
      for (const t in this.anchor.counts) {
        this.live[t] = { n: this.anchor.counts[t], exact: true };
      }
    }

    // Pin the current declaration at `index` (the last applied log entry).
    // Only exact claims are anchored: a rewind may lose a lower bound, but it
    // must never promote one into a certainty.
    anchorAt(index) {
      const counts = {};
      for (const t in this.live) if (this.live[t].exact) counts[t] = this.live[t].n;
      this.anchor = { index, counts };
    }

    // The declaration describes your hand from the anchor onward. During a
    // resync the whole log is replayed, so applying it to an earlier entry
    // would be asserting something about a hand you had not yet looked at.
    isLiveAt(index) {
      return !!this.anchor && index != null && index >= this.anchor.index;
    }

    // Fold one already-applied event for your own seat into the declaration.
    track(ev) {
      if (!this.anchor || ev.index == null || ev.index <= this.anchor.index) return;
      if (ev.type === 'buyDev') {
        for (const t in this.live) this.live[t].exact = false;
      } else if (ev.type === 'devUsed') {
        const t = DEV_NAME[ev.card];
        if (t && this.live[t]) this.live[t].n = Math.max(0, this.live[t].n - 1);
      }
    }

    // undeclared -> 0 -> 1 -> ... -> max -> undeclared. A lower bound confirms
    // back to exact first, since clicking it means you just looked.
    cycle(type, max) {
      const cur = this.live[type];
      if (!cur) this.live[type] = { n: 0, exact: true };
      else if (!cur.exact) cur.exact = true;
      else if (cur.n < max) cur.n += 1;
      else delete this.live[type];
    }

    snapshot() {
      const out = {};
      for (const t in this.live) out[t] = { n: this.live[t].n, exact: this.live[t].exact };
      return out;
    }

    restore(snap) {
      this.live = {};
      for (const t in snap) this.live[t] = { n: snap[t].n, exact: snap[t].exact };
    }

    // -> constraints for DevBelief.constrainHolding, or null if you've said
    // nothing yet.
    constraints() {
      const c = {};
      let any = false;
      for (const t in this.live) {
        c[t] = this.live[t].exact ? { eq: this.live[t].n } : { ge: this.live[t].n };
        any = true;
      }
      return any ? c : null;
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

  const api = {
    DevBelief, VPTracker, SelfDevDeclaration, DevContradiction,
    DEV_INITIAL, DEV_TYPES, DEV_NAME,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CRT = Object.assign(global.CRT || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : window);
