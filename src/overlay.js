// overlay.js — injected HUD showing the belief state per player.
//
// Design: colonist's board is bright and toylike; the HUD reads as the quiet
// instrument on top of it — dark card-table glass, parchment text, tabular
// numerals. Column headers use the game's OWN card art, harvested from the
// live page (state.icons), so the panel matches whatever assets the current
// deploy ships. Certainty is the second channel: exact counts render solid,
// uncertain cells show mean + min–max and carry a warm tint scaled by P(>=1).
// Lives in a shadow root so the site's CSS can't touch it.
(function (global) {
  'use strict';

  const RESOURCES = ['lumber', 'brick', 'wool', 'grain', 'ore'];
  // material colors for the letter-chip fallback when no card art is found yet
  const RES_FALLBACK = {
    lumber: ['#3e7c43', 'L'], brick: ['#c25a33', 'B'], wool: ['#9cb84c', 'W'],
    grain: ['#e2b33c', 'G'], ore: ['#7c8b99', 'O'],
  };
  const POS_KEY = 'crt-hud-pos';
  // Dev-card display names. Kept here rather than imported for the same
  // reason RESOURCES is: this is the view layer's own vocabulary.
  const DEV_ORDER = ['knight', 'vp', 'monopoly', 'yop', 'roadbuilding'];
  const DEV_TEXT = {
    knight: 'Knight', vp: 'VP', monopoly: 'Mono', yop: 'YoP', roadbuilding: 'Road',
  };
  const DEV_FULL = {
    knight: 'Knight', vp: 'Victory Point', monopoly: 'Monopoly',
    yop: 'Year of Plenty', roadbuilding: 'Road Building',
  };

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .hud {
      position: fixed; top: 64px; right: 14px; z-index: 2147483647;
      min-width: 248px;
      background: rgba(21, 18, 13, 0.93);
      -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
      color: #ece1c8;
      border: 1px solid #3d362a; border-radius: 10px;
      box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255,255,255,0.04);
      font: 12px/1.4 -apple-system, "Segoe UI", system-ui, sans-serif;
      font-variant-numeric: tabular-nums;
      user-select: none;
    }
    .head {
      display: flex; align-items: center; gap: 7px;
      padding: 7px 10px; cursor: grab;
    }
    .head:active { cursor: grabbing; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: #7fb069; flex: none; }
    .dot.stalled { background: #d9a344; }
    .dot.frozen { background: #cf5f4a; }
    .title {
      font-size: 10px; font-weight: 600; letter-spacing: 0.14em;
      color: #97907e; text-transform: uppercase;
    }
    .spacer { flex: 1; }
    .btn {
      all: unset; cursor: pointer; color: #97907e; font-size: 12px;
      padding: 1px 5px; border-radius: 5px; line-height: 1;
    }
    .btn:hover { color: #ece1c8; background: rgba(236, 225, 200, 0.08); }
    .btn:focus-visible { outline: 1px solid #97907e; }
    table { border-collapse: collapse; margin: 0 8px 4px; }
    th { padding: 2px 0 5px; font-weight: 400; }
    th.res img { width: 17px; height: auto; display: block; margin: 0 auto; }
    .chipfall {
      display: block; width: 15px; height: 15px; margin: 0 auto; border-radius: 3px;
      font-size: 9px; font-weight: 700; line-height: 15px; text-align: center; color: #16130d;
    }
    td { padding: 2px 4px; text-align: center; min-width: 30px; vertical-align: middle; }
    td.name {
      text-align: left; padding-right: 8px; max-width: 96px; min-width: 0;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      font-weight: 500;
    }
    .sw {
      display: inline-block; width: 8px; height: 8px; border-radius: 2px;
      margin-right: 6px; vertical-align: 0;
    }
    .you {
      font-size: 8px; font-weight: 700; letter-spacing: 0.08em; color: #16130d;
      background: #b8ad92; border-radius: 3px; padding: 1px 3px; margin-left: 5px;
      vertical-align: 1px;
    }
    .n { font-size: 13px; font-weight: 650; }
    .z { color: #55503f; font-weight: 400; }
    .u { display: block; line-height: 1.05; padding: 1px 0; border-radius: 4px; }
    .u .n { font-weight: 550; color: #d9cfb4; }
    .rng { display: block; font-size: 8.5px; color: #97907e; }
    .pct { font-size: 11px; color: #d9cfb4; }
    /* the unit sits smaller and quieter than the number it belongs to */
    .pu { font-size: 0.72em; color: #97907e; margin-left: 0.5px; }
    th.lbl { font-size: 9px; letter-spacing: 0.05em; color: #97907e; text-transform: uppercase; }
    td.vp { font-weight: 650; font-size: 12px; }
    td.vp .hid { font-weight: 400; font-size: 10px; color: #97907e; }
    td.tot {
      border-left: 1px solid #3d362a; color: #97907e; font-size: 12px; padding-left: 8px;
    }
    td.tot .n { font-size: 12px; color: #b8ad92; }
    .foot {
      padding: 3px 11px 8px; font-size: 10px; color: #6e6753;
      display: flex; gap: 6px; align-items: baseline;
    }
    .foot .exact { color: #7fb069; }
    .foot .warn { color: #d9a344; }
    .empty { padding: 4px 11px 10px; color: #97907e; font-size: 11px; max-width: 230px; }
    .banner {
      margin: 0 8px 8px; padding: 5px 8px; border-radius: 6px;
      font-size: 11px; font-weight: 500;
    }
    .banner.stall { background: rgba(217, 163, 68, 0.14); color: #d9a344; }
    .banner.err { background: rgba(207, 95, 74, 0.16); color: #e08a78; }
    /* deck odds + your own declared cards */
    .sect { margin: 7px 8px 0; padding-top: 6px; border-top: 1px solid #3d362a; }
    .sect-h {
      display: flex; align-items: baseline; gap: 6px; margin-bottom: 4px;
      font-size: 9px; font-weight: 600; letter-spacing: 0.12em;
      color: #97907e; text-transform: uppercase;
    }
    .sect-h .sub {
      letter-spacing: 0; text-transform: none; color: #6e6753;
      font-size: 10px; font-weight: 400; margin-left: auto;
    }
    .devrow { display: flex; gap: 3px; }
    .devcell {
      flex: 1 1 0; min-width: 0; text-align: center; padding: 3px 1px;
      border-radius: 5px; background: rgba(236, 225, 200, 0.045);
    }
    .devcell .dn { display: block; font-size: 12.5px; font-weight: 650; color: #d9cfb4; }
    .devcell .dl {
      display: block; font-size: 8px; color: #8b8471; letter-spacing: 0.02em;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .devcell.gone .dn { color: #55503f; font-weight: 400; }
    button.devcell {
      all: unset; box-sizing: border-box; flex: 1 1 0; min-width: 0;
      text-align: center; padding: 3px 1px; border-radius: 5px; cursor: pointer;
      background: rgba(236, 225, 200, 0.045);
      position: relative; /* all:unset drops the [data-tip] anchor */
    }
    button.devcell:hover { background: rgba(236, 225, 200, 0.13); }
    button.devcell:focus-visible { outline: 1px solid #97907e; }
    .devcell .un { color: #55503f; font-weight: 400; }
    .devcell .ex { color: #7fb069; }
    .devcell .lb { color: #d9a344; }
    .fish { margin-top: 4px; font-size: 10px; color: #8b8471; }
    .fish b { color: #d9cfb4; font-weight: 650; }
    .note { margin-top: 4px; font-size: 10px; color: #d9a344; }
    .selfpick { padding: 0 11px 9px; font-size: 11px; color: #97907e; }
    .selfpick .pick {
      display: inline-block; width: 15px; height: 15px; cursor: pointer;
      margin: 0 3px; border-radius: 4px; border: 1px solid rgba(236,225,200,0.25);
      vertical-align: -3px;
    }
    .selfpick .pick:hover { border-color: #ece1c8; }
    @media (prefers-reduced-motion: no-preference) {
      .hud { transition: box-shadow 120ms ease; }
    }
    /* instant tooltips: full-sentence explanations on hover */
    [data-tip] { position: relative; cursor: default; }
    [data-tip]:hover::after {
      content: attr(data-tip);
      position: absolute; bottom: calc(100% + 5px); left: 50%;
      transform: translateX(-50%);
      background: #2c261b; color: #ece1c8;
      border: 1px solid #4a4232; border-radius: 6px;
      padding: 4px 8px; font-size: 10.5px; font-weight: 400;
      letter-spacing: 0; text-transform: none; white-space: nowrap;
      z-index: 50; pointer-events: none;
      box-shadow: 0 3px 10px rgba(0, 0, 0, 0.5);
    }
    td:first-child[data-tip]:hover::after,
    tr td:nth-child(2)[data-tip]:hover::after { left: 0; transform: none; }
    tr td:last-child[data-tip]:hover::after { left: auto; right: 0; transform: none; }
    /* the deck/hand explanations are full sentences — let them wrap */
    .sect [data-tip]:hover::after { white-space: normal; width: 208px; }
  `;

  function fmtMean(x) {
    const r = Math.round(x * 10) / 10;
    return Number.isInteger(r) ? String(r) : r.toFixed(1);
  }

  // probability cell: certainty renders as a distinct object from a spread
  function probCell(p, tip) {
    if (p == null) return '<td><span class="z">·</span></td>';
    if (p >= 0.995) return `<td data-tip="${esc(tip)} — certain">✓</td>`;
    if (p <= 0.005) return `<td data-tip="${esc(tip)} — no">·</td>`;
    const tint = 0.04 + 0.2 * p;
    return `<td data-tip="${esc(tip)}: ${(100 * p).toFixed(0)}%">
      <span class="u" style="background: rgba(217, 163, 68, ${tint.toFixed(3)})">
        <span class="pct">${(100 * p).toFixed(0)}<span class="pu">%</span></span>
      </span></td>`;
  }

  function cellHtml(c, who, res) {
    if (!c) return '<td><span class="z">·</span></td>';
    if (c.min === c.max) {
      return c.max === 0
        ? `<td data-tip="${esc(who)} has no ${res} — proven"><span class="n z">·</span></td>`
        : `<td data-tip="${esc(who)} has exactly ${c.max} ${res} — proven"><span class="n">${c.max}</span></td>`;
    }
    const tint = 0.05 + 0.16 * (c.p1 || 0);
    return `<td data-tip="${esc(who)} — ${res}: expected ${fmtMean(c.mean)}, range ${c.min}–${c.max}, ${(100 * (c.p1 || 0)).toFixed(0)}% chance of at least 1">
      <span class="u" style="background: rgba(217, 163, 68, ${tint.toFixed(3)})">
        <span class="n">${fmtMean(c.mean)}</span>
        <span class="rng">${c.min}–${c.max}</span>
      </span></td>`;
  }

  class Overlay {
    constructor({ onSelectSelf, onReset, onCycleSelfDev, onCopyDiagnostics }) {
      this.onSelectSelf = onSelectSelf;
      this.onReset = onReset;
      this.onCycleSelfDev = onCycleSelfDev || (() => {});
      this.onCopyDiagnostics = onCopyDiagnostics || (() => {});
      this.collapsed = false;
      this.view = 'resources'; // 'resources' | 'insights'
      this.root = null;
      this.lastState = null;
    }

    mount() {
      if (this.root) return;
      this.root = document.createElement('div');
      this.root.id = 'crt-overlay-root';
      const shadow = this.root.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = CSS;
      shadow.appendChild(style);
      this.hud = document.createElement('div');
      this.hud.className = 'hud';
      shadow.appendChild(this.hud);
      document.documentElement.appendChild(this.root);
      this._restorePos();
      this._drag();
    }

    _restorePos() {
      try {
        const pos = JSON.parse(localStorage.getItem(POS_KEY));
        if (pos && typeof pos.left === 'number') {
          this.hud.style.left = pos.left + 'px';
          this.hud.style.top = pos.top + 'px';
          this.hud.style.right = 'auto';
        }
      } catch (e) { /* fine */ }
    }

    _drag() {
      let sx, sy, ox, oy, dragging = false;
      this.hud.addEventListener('mousedown', (e) => {
        if (!e.target.closest('.head') || e.target.closest('.btn')) return;
        dragging = true;
        sx = e.clientX; sy = e.clientY;
        const r = this.hud.getBoundingClientRect();
        ox = r.left; oy = r.top;
        e.preventDefault();
      });
      window.addEventListener('mousemove', (e) => {
        if (!dragging) return;
        this.hud.style.left = ox + e.clientX - sx + 'px';
        this.hud.style.top = oy + e.clientY - sy + 'px';
        this.hud.style.right = 'auto';
      });
      window.addEventListener('mouseup', () => {
        if (!dragging) return;
        dragging = false;
        const r = this.hud.getBoundingClientRect();
        try {
          localStorage.setItem(POS_KEY, JSON.stringify({ left: r.left, top: r.top }));
        } catch (e) { /* fine */ }
      });
    }

    // state: { players: [{color, name, isSelf}], stats, worlds, stalledAt,
    //          unparsed, needSelf, error, diverged, icons? {res: url} }
    render(state) {
      if (!this.root) this.mount();
      this.lastState = state;
      const icons = state.icons || {};

      const nameCell = (pl) => `<td class="name" title="${esc(pl.name)}">
            <span class="sw" style="background:${pl.color}"></span>${esc(pl.name)}${
              pl.isSelf ? '<span class="you">YOU</span>' : ''}</td>`;

      let headRow;
      let rows;
      if (this.view === 'insights' && state.insights) {
        headRow = `<tr><th></th>
          <th class="lbl" data-tip="Victory points: public + expected hidden VP dev cards">VP</th>
          <th class="lbl" data-tip="Road — can they afford one? (1 lumber + 1 brick)">Rd</th>
          <th class="lbl" data-tip="Settlement — can they afford one? (lumber + brick + wool + grain)">St</th>
          <th class="lbl" data-tip="City — can they afford one? (2 grain + 3 ore)">Ct</th>
          <th class="lbl" data-tip="Dev card — can they afford one? (wool + grain + ore)">Dv</th>
          <th class="lbl" data-tip="Bank trade — do they hold 4+ of one resource?">4:1</th>
          <th class="lbl" data-tip="Knight — do they hold an unplayed Knight? (robber threat)">K</th>
          <th class="lbl" data-tip="Discard risk — would they lose half their cards on a 7? (8+ in hand)">7!</th></tr>`;
        rows = state.players.map((pl) => {
          const ins = state.insights[pl.color];
          const who = pl.name;
          if (!ins) return `<tr>${nameCell(pl)}<td colspan="8"><span class="z">·</span></td></tr>`;
          const vp = `<td class="vp" data-tip="${esc(who)}: ${ins.vpPub} public VP${
            ins.vpHiddenE != null && ins.devUnknown > 0
              ? ` + ${ins.vpHiddenE.toFixed(2)} expected hidden VP across ${ins.devUnknown} unknown dev card${ins.devUnknown === 1 ? '' : 's'}`
              : ''
          }">${ins.vpPub}${
            ins.vpHiddenE > 0.005 ? `<span class="hid">+${ins.vpHiddenE.toFixed(1)}</span>` : ''
          }</td>`;
          return `<tr>${nameCell(pl)}${vp}${
            probCell(ins.afford.road, `${who} can afford a Road (1 lumber + 1 brick)`)}${
            probCell(ins.afford.settlement, `${who} can afford a Settlement`)}${
            probCell(ins.afford.city, `${who} can afford a City (2 grain + 3 ore)`)}${
            probCell(ins.afford.devcard, `${who} can afford a Dev card`)}${
            probCell(ins.p41, `${who} holds 4+ of one resource (bank trade)`)}${
            probCell(ins.pKnight, `${who} holds an unplayed Knight`)}${
            probCell(ins.pDiscard, `${who} would discard on a 7 (8+ cards)`)}
          </tr>`;
        }).join('');
      } else {
        headRow = `<tr><th></th>${RESOURCES.map((r) => {
          if (icons[r]) return `<th class="res" data-tip="${esc(r)}"><img src="${icons[r]}" alt="${esc(r)}"></th>`;
          const [bg, ch] = RES_FALLBACK[r];
          return `<th data-tip="${esc(r)}"><span class="chipfall" style="background:${bg}">${ch}</span></th>`;
        }).join('')}<th class="lbl" data-tip="total cards in hand">Σ</th></tr>`;
        rows = state.players.map((pl) => {
          const s = state.stats[pl.color];
          const cells = RESOURCES.map((r) => cellHtml(s && s[r], pl.name, r)).join('');
          const tot = s
            ? s.total.min === s.total.max
              ? `<span class="n">${s.total.max}</span>`
              : `<span class="n">${fmtMean(s.total.mean)}</span>`
            : '<span class="z">·</span>';
          const totTip = s
            ? s.total.min === s.total.max
              ? `${pl.name} holds ${s.total.max} card${s.total.max === 1 ? '' : 's'} total`
              : `${pl.name} holds ${s.total.min}–${s.total.max} cards total`
            : '';
          return `<tr>${nameCell(pl)}${cells}<td class="tot" data-tip="${esc(totTip)}">${tot}</td></tr>`;
        }).join('');
      }

      // Deck odds. Shown only in the insights view, where the rest of the
      // "what can they do to me" numbers live.
      const showDev = this.view === 'insights' && state.players.length > 0;
      const deck = state.deck;
      const deckSection = showDev && deck && deck.remaining > 0
        ? `<div class="sect">
            <div class="sect-h">Next dev card
              <span class="sub">${deck.remaining} left</span></div>
            <div class="devrow">${DEV_ORDER.map((t) => {
              const p = deck.byType[t] || 0;
              const tip = `${(100 * p).toFixed(1)}% chance the next card off the deck is a ${
                DEV_FULL[t]}. Draws are exchangeable, so this is the chance for any future draw, not just the next one.`;
              return `<div class="devcell${p < 0.005 ? ' gone' : ''}" data-tip="${esc(tip)}">
                  <span class="dn">${(100 * p).toFixed(0)}<span class="pu">%</span></span>
                  <span class="dl">${DEV_TEXT[t]}</span>
                </div>`;
            }).join('')}</div>
            <div class="fish" data-tip="Chance at least one Victory Point card turns up if you buy that many dev cards in a row, starting now.">
              a VP in your next 2 buys <b>${(100 * deck.pVp2).toFixed(0)}%</b>
              · 3 buys <b>${(100 * deck.pVp3).toFixed(0)}%</b>
            </div>
          </div>`
        : showDev && deck && deck.remaining === 0
          ? '<div class="sect"><div class="sect-h">Next dev card <span class="sub">deck empty</span></div></div>'
          : '';

      // Your own hand is an observation, not a hidden variable. Normally it is
      // read straight off the page and simply shown; the clickable fallback
      // only appears if the inventory can't be read (a colonist redeploy).
      const sd = state.selfDev;
      const auto = sd && sd.auto;
      const myDevSection = showDev && sd && (auto || sd.unknown > 0 || sd.note)
        ? `<div class="sect">
            <div class="sect-h">Your dev cards
              <span class="sub">${auto ? 'read from your hand' : sd.unknown + ' unplayed'}</span></div>
            <div class="devrow">${DEV_ORDER.map((t) => {
              if (auto) {
                const n = auto.dev[t] || 0;
                const tip = n
                  ? `You are holding ${n} ${DEV_FULL[t]}${n === 1 ? '' : ' cards'}, read from your hand. The tracker treats this as proof: it pins your own row and takes those cards out of the deck everyone else is drawing from.`
                  : `You are holding no ${DEV_FULL[t]} cards. Proving a card is absent is worth as much as proving one is there — it leaves that many more in the deck.`;
                return `<div class="devcell${n ? '' : ' gone'}" data-tip="${esc(tip)}">
                    <span class="dn${n ? ' ex' : ''}">${n}</span>
                    <span class="dl">${DEV_TEXT[t]}</span>
                  </div>`;
              }
              const d = sd.declared[t];
              const cls = !d ? 'un' : d.exact ? 'ex' : 'lb';
              const txt = !d ? '?' : d.exact ? String(d.n) : '≥' + d.n;
              const tip = !d
                ? `Click to tell the tracker how many ${DEV_FULL[t]} cards you are holding. What you can see is proof, so it prunes worlds outright — and because the deck is shared, it sharpens every opponent's estimate too.`
                : d.exact
                  ? `You told the tracker you hold exactly ${d.n} ${DEV_FULL[t]}. Click to raise it; click past your card count to clear.`
                  : `You have drawn since you last checked, so this is now only a lower bound: at least ${d.n} ${DEV_FULL[t]}. Click to confirm what you actually hold.`;
              return `<button class="devcell" data-dev="${t}" data-tip="${esc(tip)}">
                  <span class="dn ${cls}">${txt}</span>
                  <span class="dl">${DEV_TEXT[t]}</span>
                </button>`;
            }).join('')}</div>
            ${sd.note ? `<div class="note">${esc(sd.note)}</div>` : ''}
          </div>`
        : '';

      const status = state.error ? 'frozen'
        : state.stalledAt != null || state.recovering ? 'stalled' : '';
      const footBits = [];
      if (state.players.length) {
        footBits.push(
          state.worlds === 1
            ? '<span class="exact">exact</span>'
            : state.worlds + ' worlds'
        );
      }
      if (state.unparsed) footBits.push(`<span class="warn">${state.unparsed} unparsed</span>`);
      if (state.diverged && !state.error) footBits.push('<span class="warn">log changed — reset?</span>');
      if (state.diagNote) footBits.push(`<span class="exact">${esc(state.diagNote)}</span>`);

      const body = this.collapsed ? '' : `
        ${state.players.length
          ? `<table>${headRow}${rows}</table>`
          : '<div class="empty">Watching for a game — hands appear here once the log starts.</div>'}
        ${deckSection}
        ${myDevSection}
        ${state.needSelf
          ? `<div class="selfpick">your seat: ${state.players
              .map((pl) => `<span class="pick" data-self="${pl.color}" style="background:${pl.color}" title="${esc(pl.name)}"></span>`)
              .join('')}</div>`
          : ''}
        ${footBits.length ? `<div class="foot">${footBits.join('<span>·</span>')}</div>` : ''}
        ${state.recovering && !state.error
          ? '<div class="banner stall">syncing with the game log…</div>'
          : state.stalledAt != null && !state.error
            ? `<div class="banner stall">${
                state.stallKind === 'manual'
                  ? 'scroll the game log up slowly — the tracker will read the history as it renders'
                  : state.stallKind === 'render'
                    ? 'paused — scroll the game log to the bottom'
                    : `waiting for log entry #${state.stalledAt}`
              }</div>` : ''}
        ${state.error
          ? `<div class="banner err">${esc(state.error)}. Reset (↺) to start over.</div>` : ''}`;

      this.hud.innerHTML = `
        <div class="head">
          <span class="dot ${status}"></span>
          <span class="title">Tracker</span>
          <span class="spacer"></span>
          <button class="btn" data-act="view" title="${this.view === 'resources' ? 'Show insights (VP, builds, threats)' : 'Show resources'}">${this.view === 'resources' ? '◈' : '▦'}</button>
          <button class="btn" data-act="diag" title="Copy diagnostics to clipboard">⎘</button>
          <button class="btn" data-act="reset" title="Reset tracker">↺</button>
          <button class="btn" data-act="collapse" title="${this.collapsed ? 'Expand' : 'Collapse'}">${this.collapsed ? '▸' : '▾'}</button>
        </div>${body}`;

      this.hud.querySelectorAll('[data-self]').forEach((el) =>
        el.addEventListener('click', () => this.onSelectSelf(el.getAttribute('data-self')))
      );
      this.hud.querySelectorAll('[data-dev]').forEach((el) =>
        el.addEventListener('click', () => this.onCycleSelfDev(el.getAttribute('data-dev')))
      );
      this.hud.querySelector('[data-act="diag"]').addEventListener('click', () => this.onCopyDiagnostics());
      this.hud.querySelector('[data-act="reset"]').addEventListener('click', () => this.onReset());
      this.hud.querySelector('[data-act="view"]').addEventListener('click', () => {
        this.view = this.view === 'resources' ? 'insights' : 'resources';
        this.render(this.lastState);
      });
      this.hud.querySelector('[data-act="collapse"]').addEventListener('click', () => {
        this.collapsed = !this.collapsed;
        this.render(this.lastState);
      });
    }
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  const api = { Overlay };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CRT = Object.assign(global.CRT || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : window);
