// content.js — glue: scroller -> Ingestor -> Parser -> Belief -> Overlay.
// On any contradiction the tracker FREEZES and says so; wrong-but-confident
// is the one failure mode a tracker must never have.
(function () {
  'use strict';
  if (window.__crtLoaded) return;
  window.__crtLoaded = true;

  const { Parser, Belief, Ingestor, findScroller, Overlay, findPanel, readPanel, mapRowsToColors, readBankCounts, DevBelief, VPTracker, COSTS } = window.CRT;
  const TAG = '[colonist-tracker]';

  let parser, belief, ingestor, overlay;
  let devBelief, vpTracker, devDisabled;
  let roster; // color -> name
  let status; // { stalledAt, stallKind, recovering, error, diverged }
  let panelState; // { lastSig, stable, strikes, lastBankWarn, lastBankRead, bankStable }
  let seenRoll; // first roll marks the end of setup (for the placed-verb probe)
  let lastRoadBuilding; // {player, index} of the last Road Building play
  let resync; // { count, last } — automatic rebuild attempts

  function resetState() {
    if (ingestor) ingestor.stop();
    parser = new Parser();
    belief = new Belief();
    devBelief = new DevBelief();
    vpTracker = new VPTracker();
    devDisabled = false;
    seenRoll = false;
    lastRoadBuilding = null;
    ingestor = null;
    roster = new Map();
    status = { stalledAt: null, stallKind: null, recovering: false, error: null, diverged: false };
    panelState = { lastSig: null, stable: 0, strikes: 0, lastBankWarn: null };
    resync = { count: 0, last: 0 };
    attachWhenReady();
    render();
  }

  // The state contradicted itself (bad panel read, torn log entry, missed
  // recycling). Don't freeze and don't make the user reset: keep identity
  // (self color, roster), rebuild the belief, and re-read the entire log —
  // the ingestor's catch-up sweep re-collects history in a second or two.
  // Only repeated failures in a short window mean a real parser bug; then we
  // stop and say so.
  function softResync(reason) {
    const now = Date.now();
    resync.count = now - resync.last < 120000 ? resync.count + 1 : 1;
    resync.last = now;
    if (resync.count > 2) {
      status.error = 'log and game state keep disagreeing — likely a tracker bug';
      console.error(TAG, 'giving up after repeated resyncs:', reason);
      render();
      return;
    }
    console.warn(TAG, 'resyncing from scratch:', reason);
    const selfColor = parser.selfColor;
    parser = new Parser({ selfColor });
    belief = new Belief();
    devBelief = new DevBelief();
    vpTracker = new VPTracker();
    devDisabled = false;
    seenRoll = false;
    lastRoadBuilding = null;
    status = { stalledAt: null, stallKind: null, recovering: false, error: null, diverged: false };
    panelState = { lastSig: null, stable: 0, strikes: 0, lastBankWarn: null };
    if (ingestor) ingestor.stop();
    ingestor = null;
    attachWhenReady();
    render();
  }

  // Harvest the game's own card art for the HUD column headers — asset URLs
  // are hash-stamped per deploy, so steal them from imgs already on the page
  // (the bank display always shows all five).
  const cardIcons = {};
  function harvestIcons() {
    for (const res of ['lumber', 'brick', 'wool', 'grain', 'ore']) {
      if (cardIcons[res]) continue;
      const img = document.querySelector(`img[src*="card_${res}."]`);
      if (img) cardIcons[res] = img.src;
    }
  }

  // Derived predicates per player — each is one mass-sum over the exact
  // world set, so this is cheap even at the measured p99 world counts.
  function computeInsights() {
    const out = {};
    for (const color of belief.order) {
      const dev = devDisabled ? null : devBelief.handStats(color);
      out[color] = {
        vpPub: vpTracker.publicVP(color),
        vpHiddenE: dev ? dev.vpMean : null,
        devUnknown: dev ? dev.unknown : 0,
        pKnight: dev ? dev.pKnight : null,
        afford: {
          road: belief.pAfford(color, COSTS.road),
          settlement: belief.pAfford(color, COSTS.settlement),
          city: belief.pAfford(color, COSTS.city),
          devcard: belief.pAfford(color, COSTS.devcard),
        },
        p41: belief.pAnySingleAtLeast(color, 4),
        pDiscard: belief.pTotalAtLeast(color, 8),
      };
    }
    return out;
  }

  function snapshot() {
    harvestIcons();
    let stats = {};
    try {
      if (belief.order.length) stats = belief.stats();
    } catch (e) { /* pre-game */ }
    return {
      players: belief.order.map((color) => ({
        color,
        name: roster.get(color) || color,
        isSelf: color === parser.selfColor,
      })),
      stats,
      worlds: belief.worldCount(),
      stalledAt: status.stalledAt,
      unparsed: parser.unparsed.length,
      needSelf: !parser.selfColor && belief.order.length > 0,
      error: status.error,
      diverged: status.diverged,
      stallKind: status.stallKind,
      recovering: status.recovering,
      icons: cardIcons,
      insights: belief.order.length ? computeInsights() : null,
    };
  }

  function render() {
    overlay.render(snapshot());
  }

  function onBatch(entries) {
    if (status.error) return; // frozen
    for (const entry of entries) {
      // Learn names for the roster from any colored span we see.
      for (const t of entry.tokens) {
        if (t.t === 'player' && t.name) {
          roster.set(window.CRT.normColor(t.color), t.name.slice(0, 40));
        }
      }
      let ev;
      try {
        ev = parser.parse(entry);
        belief.apply(ev);
      } catch (e) {
        console.error(TAG, 'contradiction while applying log', e, entry);
        softResync('log contradiction at index ' + entry.index + ': ' + e.message);
        return;
      }
      // Hypothesis probe (bot-on-behalf builds): a "placed a X" line after
      // the game's first roll would be a paid build logged with the free
      // verb — the exact signature of the bank drift seen while tabbed out.
      // Warn loudly so a live session can confirm; costs are NOT changed on
      // a guess (the freeRoads lesson).
      if (ev.type === 'roll') seenRoll = true;
      if (ev.type === 'devUsed' && ev.card === 'Road Building') {
        lastRoadBuilding = { player: ev.player, index: ev.index };
      }
      const isRBPlacement =
        ev.type === 'place' && ev.what === 'road' && lastRoadBuilding &&
        lastRoadBuilding.player === ev.player && ev.index - lastRoadBuilding.index <= 3;
      if (ev.type === 'place' && seenRoll && !isRBPlacement) {
        console.warn(TAG, 'POST-SETUP "placed a ' + ev.what + '" at index ' + ev.index,
          '— if the bank drifts by its cost, bot-on-behalf builds use the free verb; dump this game');
      }
      vpTracker.apply(ev);
      if (!devDisabled) {
        // The dev-card belief assumes the base 25-card deck; a contradiction
        // (custom mode, unknown card name) disables dev insights only —
        // resource tracking must never depend on it.
        try {
          devBelief.apply(ev);
        } catch (e) {
          devDisabled = true;
          console.warn(TAG, 'dev-card insights disabled:', e.message);
        }
      }
      if (ev.type === 'unparsed') {
        // include the raw tokens: distinguishes new grammar (report it) from
        // a torn read that somehow survived the stability gate (a bug)
        console.warn(TAG, 'unparsed entry', entry.index, ev.text, 'tokens=' + JSON.stringify(entry.tokens));
      }
    }
    render();
  }

  function onStatus(s) {
    if ('stalled' in s) {
      status.stalledAt = s.stalled;
      status.stallKind = s.stalled == null ? null : s.kind || null;
    }
    if ('recovering' in s) status.recovering = s.recovering;
    if (s.diverged != null) {
      // entry 0 changed content under an applied watermark: new game in the
      // same scroller — rebuild rather than track garbage
      console.warn(TAG, 'log content changed at index', s.diverged, '— new game? resyncing');
      softResync('log restarted');
      return;
    }
    if (s.detached) {
      // scroller was replaced (SPA navigation / new game) — reattach fresh
      console.warn(TAG, 'scroller detached; resetting');
      resetState();
      return;
    }
    render();
  }

  // --- player-panel integration: self detection + hand-total cross-check ---
  //
  // The sidebar shows each player's exact resource-card total. Every world
  // must match those totals, so they prune (this is what collapses the total
  // divergence a Monopoly introduces). The panel and the log update at
  // slightly different moments, so we only prune when the counts have been
  // stable for two consecutive reads AND every rendered log entry is applied.
  // A mismatch under those conditions gets three strikes before freezing, in
  // case of a skew we didn't anticipate.
  function panelTick() {
    if (status.error) return;
    const panel = findPanel();
    if (!panel) return;
    const rows = readPanel(panel);
    if (!rows.length) return;

    // Resolve self from the currentUser-marked row. The color-class -> hex
    // table alone is enough — no need to wait for our color to appear in the
    // log first (the log only says "You" on steal lines; everything else is
    // third person, so early resolution matters).
    if (!parser.selfColor) {
      const selfRow = rows.find((r) => r.isSelf);
      if (selfRow) {
        let hex = selfRow.hex;
        if (!hex) {
          const mapped = mapRowsToColors([selfRow], belief.order, roster);
          hex = Object.keys(mapped)[0] || null;
        }
        if (hex) {
          parser.setSelfColor(hex);
          console.log(TAG, 'self resolved from panel:', selfRow.name, hex);
          render();
        }
      }
    }

    // Bank cross-check — bot games only (real games show no bank badges).
    // Our bank is fully deterministic, so a STABLE mismatch means a parse
    // bug. The badges animate, so require the same reading on two
    // consecutive ticks before comparing (a transient can even show drift in
    // impossible directions). Passive: console warning only.
    if (belief.order.length > 0 && !status.stalledAt && ingestor && ingestor.isDrained()) {
      const bankCounts = readBankCounts();
      if (bankCounts) {
        const readSig = JSON.stringify(bankCounts);
        if (readSig !== panelState.lastBankRead) {
          panelState.lastBankRead = readSig;
          panelState.bankStable = 0;
        } else if (++panelState.bankStable >= 2) {
          const diffs = ['lumber', 'brick', 'wool', 'grain', 'ore']
            .filter((r) => r in bankCounts && bankCounts[r] !== belief.bank[r])
            .map((r) => `${r}: ui=${bankCounts[r]} tracker=${belief.bank[r]}`);
          const sig = diffs.join(',');
          if (sig && sig !== panelState.lastBankWarn) {
            panelState.lastBankWarn = sig;
            console.warn(TAG, 'bank mismatch (possible parse bug):', diffs.join('; '),
              '@ log index ' + ingestor.watermark);
          } else if (!sig) {
            panelState.lastBankWarn = null;
          }
        }
      }
    }

    // Hand-total cross-check.
    if (belief.order.length === 0) return;
    const counts = mapRowsToColors(rows, belief.order, roster);
    if (Object.keys(counts).length === 0) return;
    const sig = JSON.stringify(counts);
    if (sig !== panelState.lastSig) {
      panelState.lastSig = sig;
      panelState.stable = 0;
      return;
    }
    if (++panelState.stable < 2) return;
    if (status.stalledAt != null || !ingestor || !ingestor.isDrained()) return;
    try {
      const before = belief.worldCount();
      belief.pruneObservedTotals(counts);
      panelState.strikes = 0;
      if (belief.worldCount() < before) {
        console.log(TAG, 'panel totals pruned worlds', before, '->', belief.worldCount());
        render();
      }
    } catch (e) {
      // _transform throws before committing, so belief is unchanged here.
      panelState.strikes++;
      console.warn(TAG, 'panel totals contradict belief (strike ' + panelState.strikes + ')',
        JSON.stringify(counts), '@ log index ' + (ingestor ? ingestor.watermark : -1), e.message);
      if (panelState.strikes >= 3) {
        softResync('panel card counts contradict the log-derived state');
      }
    }
  }
  setInterval(panelTick, 600);

  function attachWhenReady() {
    const poll = setInterval(() => {
      const scroller = findScroller();
      if (!scroller) return;
      clearInterval(poll);
      console.log(TAG, 'attached to scroller');
      ingestor = new Ingestor({ scroller, onBatch, onStatus });
      ingestor.start();
    }, 500);
  }

  overlay = new Overlay({
    onSelectSelf: (color) => {
      parser.setSelfColor(color);
      render();
    },
    onReset: () => {
      console.log(TAG, 'manual reset');
      resetState();
    },
  });
  overlay.mount();
  resetState();
})();
