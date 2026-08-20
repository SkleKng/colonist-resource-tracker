// content.js — glue: scroller -> Ingestor -> Parser -> Belief -> Overlay.
// On any contradiction the tracker FREEZES and says so; wrong-but-confident
// is the one failure mode a tracker must never have.
(function () {
  'use strict';
  if (window.__crtLoaded) return;
  window.__crtLoaded = true;

  const { Parser, Belief, Ingestor, findScroller, Overlay, findPanel, readPanel, mapRowsToColors, readBankCounts, readHandInventory, DevBelief, VPTracker, SelfDevDeclaration, DEV_TYPES, COSTS } = window.CRT;
  const TAG = '[colonist-tracker]';

  let parser, belief, ingestor, overlay;
  let devBelief, vpTracker, devDisabled;
  let selfDev; // SelfDevDeclaration — manual fallback, if the hand can't be read
  let selfDevNote; // one-line UI complaint when a declaration was rejected
  let selfHand; // { dev, total } last accepted read of your own hand, or null
  let selfHandState; // { lastSig, stable, warned }
  let diagNote; // transient confirmation after a diagnostics copy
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
    selfDev = new SelfDevDeclaration();
    selfDevNote = null;
    selfHand = null;
    selfHandState = { lastSig: null, stable: 0, warned: null };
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
    // The whole log is about to be replayed, so rewind the declaration to
    // what you actually told us and let the replay re-fold it — otherwise the
    // replayed buys and plays would be counted against it a second time.
    selfDevNote = null;
    selfDev.rewind();
    selfHand = null;
    selfHandState = { lastSig: null, stable: 0, warned: null };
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

  // --- your own dev cards -------------------------------------------------
  //
  // The log never names a drawn card — not even yours ("P bought" is the whole
  // line, whoever P is). But you can SEE your hand, so you can tell the
  // tracker, and that is an observation rather than a guess: it prunes worlds
  // outright. Because the deck is a shared pool, declaring even a single VP
  // sharpens every opponent's hidden-VP estimate and the draw odds too.
  //
  // SelfDevDeclaration (insights.js) owns the bookkeeping that keeps the
  // claim honest as you play, draw, and resync; this layer only decides what
  // to do when it stops fitting the log.

  // A live claim that stops fitting the log is dropped, not reconciled: the
  // log is the ground truth and a stale claim is exactly the wrong-but-
  // confident failure this tracker refuses to have.
  function dropStaleSelfDev(err) {
    if (!err) return;
    console.warn(TAG, 'declared dev cards contradict the log — dropping them:', err);
    selfDev.clear();
    selfDevNote = 'your card claim no longer matches the log — re-enter it';
  }

  // Read your hand off the page and condition on it. This is the automatic
  // path and it needs nothing from you; the manual declaration above only
  // comes out when this can't find the inventory.
  //
  // Guards, because a wrong constraint is worse than none at all:
  //   - the read must come back identical twice running (cards animate in)
  //   - every card must be identified by BOTH its art and its enum
  //   - the log must be fully applied (drained, not stalled)
  //   - the count on screen must equal the count the belief thinks you hold;
  //     if they disagree the log and the DOM are simply a beat apart, so skip
  //     and try again next tick rather than force it
  //
  // No staleness bookkeeping is needed here, unlike a typed-in claim: the DOM
  // is re-read every tick, so it cannot describe a hand you no longer have.
  function handTick() {
    if (devDisabled || !parser.selfColor) return;
    const read = readHandInventory();
    if (!read) {
      selfHand = null; // not in a game, or the anchor moved — manual takes over
      return;
    }
    const sig = JSON.stringify(read.dev) + '|' + read.unidentified;
    if (sig !== selfHandState.lastSig) {
      selfHandState.lastSig = sig;
      selfHandState.stable = 0;
      return;
    }
    if (++selfHandState.stable < 2) return;

    if (read.unidentified > 0) {
      // A card we can't name means colonist changed its art or its enum.
      // Refuse the whole read rather than condition on a partial hand.
      if (selfHandState.warned !== sig) {
        selfHandState.warned = sig;
        console.warn(TAG, read.unidentified, 'unidentifiable card(s) in your hand —',
          'colonist may have changed card art or enums; not reading your dev cards');
      }
      selfHand = null;
      return;
    }
    if (status.stalledAt != null || !ingestor || !ingestor.isDrained()) return;

    // O(1), deliberately: this gate decides whether to apply the constraint
    // that shrinks the world set, so it must not cost a pass over it.
    const expected = devBelief.unknownCount(parser.selfColor);
    if (expected !== read.devTotal) return; // log/DOM skew; retry next tick
    if (expected === 0 && !selfHand) return; // nothing held, nothing to learn

    // A complete observation: pin every type, zeros included.
    const constraints = {};
    for (const t of DEV_TYPES) constraints[t] = { eq: read.dev[t] || 0 };
    try {
      const before = devBelief.worlds.size;
      devBelief.constrainHolding(parser.selfColor, constraints);
      selfHand = { dev: read.dev, total: read.devTotal };
      if (devBelief.worlds.size < before) {
        console.log(TAG, 'your hand pruned dev worlds', before, '->', devBelief.worlds.size);
        render();
      }
    } catch (e) {
      // Should be unreachable given the count cross-check above; if it fires,
      // the mapping is wrong and saying so is worth more than limping on.
      if (selfHandState.warned !== sig) {
        selfHandState.warned = sig;
        console.warn(TAG, 'your hand contradicts the log-derived dev belief:', e.message);
      }
      selfHand = null;
    }
  }

  // Condition the dev belief on the declaration. Returns an error message
  // rather than throwing — constrainHolding leaves the belief untouched when
  // it contradicts, so the caller can simply decline the claim.
  function applySelfDev() {
    if (devDisabled || !parser.selfColor) return null;
    const constraints = selfDev.constraints();
    if (!constraints) return null;
    try {
      devBelief.constrainHolding(parser.selfColor, constraints);
      return null;
    } catch (e) {
      return e.message;
    }
  }

  // Dev-card stats are a full pass over the dev world set. That set stays
  // small in ordinary play (peak ~1.1k across the captured games) but a deck
  // bought out and barely played can reach six figures, where a single pass
  // costs over a second — enough to hitch the tab. Past this point the dev
  // numbers go quiet instead of blocking the page. Resource tracking, which
  // is the actual instrument, never depends on any of this. Reading your own
  // hand is the thing that collapses the set, so it is never gated.
  const DEV_STATS_WORLD_LIMIT = 15000;
  function devStatsAffordable() {
    return !devDisabled && devBelief.worlds.size <= DEV_STATS_WORLD_LIMIT;
  }

  // --- diagnostics --------------------------------------------------------
  //
  // One click in the HUD copies this. It is everything needed to tell whether
  // a live session is actually working: what was read off the page, what was
  // inferred from the log, and any place the two disagreed. Content scripts
  // run in an isolated world, so none of it is reachable from the page or
  // from colonist's own scripts — it only exists for a human to hand over.
  function diagnostics() {
    let handRead = null;
    try {
      handRead = readHandInventory();
    } catch (e) {
      handRead = { error: String(e && e.message) };
    }
    let version = null;
    try {
      version = chrome.runtime.getManifest().version;
    } catch (e) { /* not worth failing a dump over */ }
    return {
      version,
      url: typeof location !== 'undefined' ? location.href : null,
      selfColor: parser.selfColor,
      selfInferred: parser.selfInferred,
      players: belief.order.map((c) => ({
        color: c,
        name: roster.get(c) || null,
        isSelf: c === parser.selfColor,
        vpPublic: vpTracker.publicVP(c),
        devUnknown: devDisabled ? null : devBelief.unknownCount(c),
      })),
      log: {
        watermark: ingestor ? ingestor.watermark : null,
        drained: ingestor ? ingestor.isDrained() : null,
        stalledAt: status.stalledAt,
        stallKind: status.stallKind,
        error: status.error,
        resyncs: resync.count,
        unparsedCount: parser.unparsed.length,
        unparsedTail: parser.unparsed.slice(-5),
      },
      resources: { worlds: belief.worldCount(), bank: belief.bank },
      dev: devDisabled ? 'disabled' : {
        worlds: devBelief.worlds.size,
        played: devBelief.played,
        deck: devStatsAffordable() ? devBelief.deckStats() : 'skipped (world count over limit)',
      },
      // the whole point: what the page says your hand is, vs what was accepted
      handRead,
      handAccepted: selfHand,
      handGate: selfHandState,
      manualDeclaration: selfDev ? selfDev.snapshot() : null,
    };
  }

  // Derived predicates per player — each is one mass-sum over the exact
  // world set, so this is cheap even at the measured p99 world counts.
  function computeInsights() {
    const out = {};
    for (const color of belief.order) {
      const dev = devStatsAffordable() ? devBelief.handStats(color) : null;
      out[color] = {
        vpPub: vpTracker.publicVP(color),
        vpHiddenE: dev ? dev.vpMean : null,
        devUnknown: devDisabled ? 0 : devBelief.unknownCount(color),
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
      deck: deckSnapshot(),
      selfDev: selfDevSnapshot(),
      diagNote,
    };
  }

  // Odds on the next card off the deck. By exchangeability this same marginal
  // is the answer for every future draw, so it needs no "which draw" input;
  // the multi-draw numbers are genuine joints and do need one.
  function deckSnapshot() {
    if (!devStatsAffordable()) return null;
    try {
      const d = devBelief.deckStats();
      return {
        remaining: d.remaining,
        byType: d.byType,
        pVp2: devBelief.pDrawContains('vp', 2),
        pVp3: devBelief.pDrawContains('vp', 3),
      };
    } catch (e) {
      return null;
    }
  }

  function selfDevSnapshot() {
    if (devDisabled || !parser.selfColor) return null;
    const unknown = devBelief.unknownCount(parser.selfColor);
    return {
      unknown,
      declared: selfDev.snapshot(),
      note: selfDevNote,
      // When the hand reads cleanly this is the whole answer and the manual
      // controls stay out of the way.
      auto: selfHand ? { dev: selfHand.dev, total: selfHand.total } : null,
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
          if (ev.player === parser.selfColor) selfDev.track(ev);
        } catch (e) {
          devDisabled = true;
          console.warn(TAG, 'dev-card insights disabled:', e.message);
        }
        // Re-assert your declared hand after EVERY event, not once per batch.
        // Conditioning otherwise commutes with these updates, but a draw is
        // the exception: it weakens the claim, so a batch containing one of
        // your purchases would only ever apply the weakened bound and the
        // exact claim about the hand you held beforehand would be lost.
        if (!devDisabled && selfDev.isLiveAt(ev.index)) {
          dropStaleSelfDev(applySelfDev());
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

    // Your own dev cards, straight off the page. Runs before the checks below
    // because it only needs your seat, not a populated belief.
    handTick();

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
    // Copy a full diagnostic dump. The clipboard write needs a user gesture,
    // which a click is; if it is blocked anyway, fall back to the console.
    onCopyDiagnostics: () => {
      const text = JSON.stringify(diagnostics(), null, 1);
      const done = (msg) => {
        diagNote = msg;
        render();
        setTimeout(() => { diagNote = null; render(); }, 3000);
      };
      try {
        navigator.clipboard.writeText(text).then(
          () => done('diagnostics copied'),
          () => { console.log(TAG, 'diagnostics:', text); done('copy blocked — see console'); }
        );
      } catch (e) {
        console.log(TAG, 'diagnostics:', text);
        done('copy blocked — see console');
      }
    },
    // Cycle one dev-card type through: undeclared -> 0 -> 1 -> ... -> all of
    // your unknown cards -> undeclared. A weakened lower bound confirms back
    // to exact on the first click, since clicking means you just looked.
    onCycleSelfDev: (type) => {
      if (devDisabled || !parser.selfColor) return;
      const unknown = devBelief.unknownCount(parser.selfColor);
      const prev = selfDev.snapshot();
      selfDev.cycle(type, unknown);
      const err = applySelfDev();
      if (err) {
        // Impossible claim (e.g. more cards than you hold) — decline it and
        // say so; the belief was never touched.
        selfDev.restore(prev);
        selfDevNote = 'that would contradict the log';
      } else {
        selfDevNote = null;
        // Re-anchor at the current log position so a later resync rebuilds
        // from this.
        selfDev.anchorAt(ingestor ? ingestor.watermark : -1);
      }
      render();
    },
  });
  overlay.mount();
  resetState();
})();
