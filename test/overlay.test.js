// Overlay smoke tests. The HUD has no DOM to speak of in node, but the risky
// part is the markup it builds from a state snapshot — a missing field or a
// stale property name is a blank panel in a live game. A minimal element stub
// is enough to run render() end to end and inspect the HTML it produced.
'use strict';

const test = require('node:test');
const assert = require('node:assert');

function stubElement() {
  return {
    style: {},
    className: '',
    id: '',
    textContent: '',
    _html: '',
    appendChild(c) { return c; },
    attachShadow() { return stubElement(); },
    addEventListener() {},
    getBoundingClientRect() { return { left: 0, top: 0 }; },
    querySelector() { return { addEventListener() {} }; },
    querySelectorAll() { return []; },
    set innerHTML(v) { this._html = v; },
    get innerHTML() { return this._html; },
  };
}

global.document = { createElement: stubElement, documentElement: stubElement() };
global.window = { addEventListener() {} };

const { Overlay } = require('../src/overlay.js');

const RED = '#cf4449';
const BLUE = '#285fbd';

function baseState(over) {
  return Object.assign({
    players: [
      { color: RED, name: 'You', isSelf: true },
      { color: BLUE, name: 'Rival', isSelf: false },
    ],
    stats: {
      [RED]: {
        total: { min: 3, max: 3, mean: 3 },
        lumber: { min: 1, max: 1, mean: 1, p1: 1 },
        brick: { min: 0, max: 2, mean: 0.5, p1: 0.4 },
        wool: { min: 0, max: 0, mean: 0, p1: 0 },
        grain: { min: 1, max: 1, mean: 1, p1: 1 },
        ore: { min: 0, max: 0, mean: 0, p1: 0 },
      },
    },
    worlds: 4,
    stalledAt: null,
    unparsed: 0,
    needSelf: false,
    error: null,
    diverged: false,
    stallKind: null,
    recovering: false,
    icons: {},
    insights: {
      [RED]: {
        vpPub: 3, vpHiddenE: 0.4, devUnknown: 2, pKnight: 0.3,
        afford: { road: 1, settlement: 0.2, city: 0, devcard: 0.5 },
        p41: 0.1, pDiscard: 0,
      },
      [BLUE]: {
        vpPub: 5, vpHiddenE: 0, devUnknown: 0, pKnight: 0,
        afford: { road: 0.5, settlement: 0, city: 0.9, devcard: 0.1 },
        p41: 0.8, pDiscard: 0.6,
      },
    },
    deck: {
      remaining: 20,
      byType: { knight: 0.6, vp: 0.2, monopoly: 0.1, yop: 0.05, roadbuilding: 0.05 },
      pVp2: 0.36,
      pVp3: 0.49,
    },
    selfDev: { unknown: 2, declared: { vp: { n: 1, exact: true } }, note: null },
  }, over);
}

function renderHtml(state, view) {
  const o = new Overlay({ onSelectSelf() {}, onReset() {}, onCycleSelfDev() {} });
  o.mount();
  if (view) o.view = view;
  o.render(state);
  return o.hud.innerHTML;
}

test('overlay: insights view renders deck odds and your declared cards', () => {
  const html = renderHtml(baseState(), 'insights');
  assert.match(html, /Next dev card/);
  assert.match(html, /20 left/);
  assert.match(html, /Knight/);
  assert.match(html, /60<span class="pu">%<\/span>/, 'deck odds carry a unit');
  assert.match(html, /a VP in your next 2 buys/);
  assert.match(html, /Your dev cards/);
  assert.match(html, /data-dev="vp"/, 'every dev type needs a clickable cell');
  assert.match(html, /data-dev="roadbuilding"/);
});

test('overlay: a declared count shows exact, a weakened one shows a bound', () => {
  const exact = renderHtml(baseState(), 'insights');
  assert.match(exact, /class="dn ex">1</, 'an exact claim renders as a plain count');

  const bound = renderHtml(baseState({
    selfDev: { unknown: 3, declared: { vp: { n: 1, exact: false } }, note: null },
  }), 'insights');
  assert.match(bound, /class="dn lb">≥1</, 'a post-draw claim renders as a lower bound');
});

test('overlay: undeclared types render as unknown, notes surface', () => {
  const html = renderHtml(baseState({
    selfDev: { unknown: 1, declared: {}, note: 'that would contradict the log' },
  }), 'insights');
  assert.match(html, /class="dn un">\?</);
  assert.match(html, /that would contradict the log/);
});

test('overlay: the deck sections stay out of the resources view', () => {
  const html = renderHtml(baseState()); // default view
  assert.doesNotMatch(html, /Next dev card/);
  assert.doesNotMatch(html, /Your dev cards/);
});

test('overlay: survives every way the dev state can be absent', () => {
  // dev insights disabled mid-game, no seat detected, deck exhausted, and
  // pre-game — none of these may throw or leave a half-built section.
  const noDev = renderHtml(baseState({ deck: null, selfDev: null }), 'insights');
  assert.doesNotMatch(noDev, /Next dev card/);
  assert.doesNotMatch(noDev, /undefined/);

  const empty = renderHtml(baseState({ deck: { remaining: 0, byType: {}, pVp2: 0, pVp3: 0 } }), 'insights');
  assert.match(empty, /deck empty/);
  assert.doesNotMatch(empty, /undefined/);

  const preGame = renderHtml(baseState({
    players: [], stats: {}, insights: null, deck: null, selfDev: null,
  }), 'insights');
  assert.match(preGame, /Watching for a game/);
  assert.doesNotMatch(preGame, /undefined/);
});

test('overlay: nothing to declare once you hold no dev cards', () => {
  const html = renderHtml(baseState({
    selfDev: { unknown: 0, declared: {}, note: null },
  }), 'insights');
  assert.doesNotMatch(html, /Your dev cards/);
});

test('overlay: a read hand is shown, not asked for', () => {
  // The normal case: the inventory read cleanly, so there is nothing to click.
  const html = renderHtml(baseState({
    selfDev: {
      unknown: 5,
      declared: {},
      note: null,
      auto: { dev: { knight: 3, roadbuilding: 2 }, total: 5 },
    },
  }), 'insights');
  assert.match(html, /read from your hand/);
  assert.match(html, /class="dn ex">3</, 'knight count read from the page');
  assert.match(html, /class="dn ex">2</, 'road building count read from the page');
  assert.match(html, /class="dn">0</, 'a proven zero still renders');
  assert.doesNotMatch(html, /data-dev=/, 'no manual controls when the hand is readable');
  assert.doesNotMatch(html, /undefined/);
});

test('overlay: manual controls return only when the hand cannot be read', () => {
  const html = renderHtml(baseState({
    selfDev: { unknown: 2, declared: { vp: { n: 1, exact: true } }, note: null, auto: null },
  }), 'insights');
  assert.match(html, /data-dev="vp"/);
  assert.match(html, /2 unplayed/);
  assert.doesNotMatch(html, /read from your hand/);
});

test('overlay: the diagnostics button is always present and confirms', () => {
  // It is the only way a live session can be reported back, so it must not
  // depend on any game state being present.
  const html = renderHtml(baseState({ players: [], stats: {}, insights: null, deck: null, selfDev: null }));
  assert.match(html, /data-act="diag"/, 'diagnostics button must survive the pre-game state');

  const withNote = renderHtml(baseState({ diagNote: 'diagnostics copied' }));
  assert.match(withNote, /diagnostics copied/);
});

test('overlay: percentages carry a unit, counts never do', () => {
  // Two different kinds of number share the same cell styling. Probabilities
  // and deck odds are percentages; card counts and victory points are not.
  // Putting a % on a card count would be a straightforwardly false readout.
  const html = renderHtml(baseState({
    selfDev: { unknown: 5, declared: {}, note: null, auto: { dev: { knight: 3 }, total: 3 } },
  }), 'insights');

  assert.match(html, /60<span class="pu">%<\/span>/, 'deck odds are a percentage');
  assert.match(html, /class="pct">\d+<span class="pu">%<\/span>/, 'afford cells are percentages');
  // your own hand: a count of cards, not a rate
  assert.match(html, /class="dn ex">3<\/span>/, 'a card count must not be given a unit');
  assert.doesNotMatch(html, /class="dn ex">\d+<span class="pu">/, 'no % on held cards');

  // victory points are points
  const res = renderHtml(baseState(), 'insights');
  assert.match(res, /class="vp"[^>]*>3/, 'VP is a score, not a percentage');
});
