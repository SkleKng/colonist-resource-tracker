# colonist-resource-tracker

A Chrome extension that watches the [colonist.io](https://colonist.io) game log
and maintains an **exact belief state** over every player's hand — not a guess,
a provable set of possible worlds with probability mass.

It reads only what the page already renders to you: the public game log and the
public sidebar. No WebSocket interception, no debugger APIs, no internal
endpoints. Everything it knows, you could know with a notepad and infinite
patience.

Vanilla JS, Manifest V3, zero dependencies, no build step.

## What it shows

**Resources view** — for each player and resource: the exact count when it's
provable, otherwise the expected value, the min–max range, and P(holds ≥ 1).
Proven values render differently from estimates, because they're different
kinds of knowledge.

**Insights view** (⬦ toggle) — derived predicates, each one sum over the world
set:

- **VP** — public victory points plus the expected hidden VP dev cards
- **Rd / St / Ct / Dv** — probability they can afford each build right now
- **4:1** — probability they hold 4+ of one resource (bank-trade capable)
- **K** — probability they hold an unplayed Knight (robber threat)
- **7!** — probability they'd discard on a 7

Hover anything for a plain-language explanation.

## Install

1. `chrome://extensions` → enable **Developer mode**
2. **Load unpacked** → select this directory
3. Open a colonist.io game. The panel finds your seat automatically from the
   sidebar; drag it wherever you like (position persists).

## How it works

```
src/ingest.js   virtual-scroller observer, data-index watermark, gap recovery
src/parse.js    DOM token stream -> typed events (the empirical log grammar)
src/belief.js   Map<worldKey, mass> over complete hand assignments
src/insights.js dev-card deck belief (hidden VP) + public VP tracking
src/panel.js    sidebar reader: card counts, colors, self detection
src/overlay.js  the HUD (shadow DOM, uses the game's own card art)
src/content.js  glue; on contradiction it resyncs from the log, never guesses
```

The core idea: almost everything in Catan's log is **fully observed** — gains,
builds, trades, and discards are itemized. The only true unknown is
`X stole [cardback] from Y`. Each steal branches every world by the victim's
hand composition *in that world*, weighted by the actual game rule (the stolen
card is a uniform draw). Worlds then die to hard constraints:

1. **Monopoly announcements** pin the global count of a resource. The
   strongest prune in the game.
2. **Affordability** — every build, purchase, and trade must be payable in a
   surviving world. Retroactively kills impossible steal branches.
3. **Sidebar card totals** — every world must match the exact hand sizes the
   UI displays.
4. **Discard arithmetic** — discarding k cards proves the hand was 2k or 2k+1.
5. **Trade offers** — you can only offer cards you hold (give side only; the
   ask side is a wish, not evidence).

Colliding worlds merge by summing mass, so steal-order permutations collapse.
Measured over 400 simulated games the peak world count is p50=8, p99=99,
max=273 — exact inference is effectively free, so nothing is sampled or
approximated, ever.

The dev-card deck (14 Knights, 5 VP, 2 each of the rest) gets the same
treatment in a second world set: buys branch over the remaining deck, revealed
plays prune, and hidden-VP probability falls out as pure deduction.

**There are no tunable parameters anywhere.** Deduction plus one exact game
rule. A consequence worth stating: the probabilities are calibrated by
construction, so the test suite treats calibration as a *bug detector* — if
70% claims stop landing 70% of the time, something is misparsed.

## Hard-won implementation notes

Things the DOM taught us the hard way, encoded in code and tests:

- The log is a **recycling virtual scroller** — node identity is meaningless;
  `data-index` is the only truth. Events apply strictly in contiguous order
  behind a watermark. A gap stalls the tracker; it never skips ahead.
- Entries **render progressively** (text first, card images later). Every
  entry must read identically twice before it counts, and entries whose
  grammar requires images are held until the images exist.
- Player identity is the **inline color** on the name span — names are
  duplicable and contain digits. Cards are keyed on **img src basenames**,
  never `alt` text.
- Road Building's free roads are logged with the *placed* verb, paid roads
  with *built*. The log's own verb distinction is the cost model.
- The `virtualScroller` element isn't necessarily what scrolls. Find the
  element with actual scroll range before touching `scrollTop`.
- When you tab out, **a bot plays your turns** and logs slightly different
  lines. The tracker survives this; the fixtures include such a game.
- On any contradiction the tracker rebuilds itself from the full log rather
  than showing wrong numbers. Wrong-but-confident is the one unforgivable
  failure mode for a tool like this.

## Testing

```
npm test    # node --test, no dependencies
```

- **Replay fixtures**: three captured games (bots and real players, including
  Road Building, Monopoly, disconnects, and a full game to victory) must
  replay with zero contradictions and land on the exact hand totals the game
  UI showed at capture time.
- **Simulator**: seeded random legal games with ground truth; the invariant
  is that truth never leaves the belief support with nonzero mass.
- **Calibration**: across 400 rule-exact games, predicted probabilities must
  match empirical frequencies bucket by bucket.
- **Selector contracts**: the DOM anchors the extension relies on are pinned
  against captured HTML snapshots, so a site redeploy fails loudly.

## Scope and fair use

Built for personal use in unranked games against bots. It automates nothing —
it plays no moves, clicks no buttons, and sees nothing hidden; it does the
bookkeeping a strong player does in their head. If you use it beyond that
context, that's between you and colonist.io's terms of service.
