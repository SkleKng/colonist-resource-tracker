# colonist-resource-tracker

**How much of a hidden-information game's state is recoverable from its
public log alone?**

This project answers that question for Catan, empirically, by maintaining
the *exact posterior* over every player's hidden hand — a distribution over
complete card assignments, not a heuristic estimate — using nothing but the
public game log and sidebar that [colonist.io](https://colonist.io) already
renders to every player. The instrument is a Chrome extension; the work is
the inference.

Vanilla JS, zero dependencies, no build step. No WebSocket interception, no
debugger APIs — everything it knows, you could know with a notepad and
infinite patience.

## Results

Full analysis with figures: **[docs/analysis.md](docs/analysis.md)**
(regenerated end-to-end by `npm run analyze`). Highlights:

- **Most of Catan's hidden state is not actually hidden.** Across 8,000
  per-turn snapshots of simulated games, **81.7% of player-resource counts
  are provably exact** at any given time, **69.6% of hands are fully
  determined**, and residual uncertainty about the complete assignment
  averages **0.99 bits** — less than two binary questions from perfect
  information. In a captured 542-entry game against real humans, 72.9% of
  cells were provably exact on average and the game ended with 3 possible
  worlds.
- **Exact inference is effectively free.** The belief is a flat
  `Map<world, mass>` with merging; peak world count over 400 simulated
  games: p50=8, p99=99, max=273. Nothing is sampled or approximated.
- **The ablation contradicted this project's own intuitions.** The itemized
  log is the dominant information channel: totals-based constraints
  (sidebar hand counts, discard arithmetic) turn out to carry *no
  information* in ordinary base-game play — hand sizes are derivable from
  the log — and their real value is error detection. Monopoly's announced
  count only matters when the monopolized resource is itself uncertain: in
  the real game, one Monopoly collapsed the belief from 2.27 to 0.84 bits
  and the other recovered exactly nothing.
- **Calibration by construction.** The system has no tunable parameters —
  deduction plus one exact stochastic rule (a stolen card is a uniform draw
  from the victim's hand). Its probabilities must therefore be calibrated,
  which turns calibration testing into a *bug detector*: reliability
  diagrams over 400 rule-exact games sit on the diagonal.

## Method

Almost everything in colonist's log is fully observed — gains, builds,
trades, and discards are itemized. The single intentionally hidden transfer
is `X stole [cardback] from Y`. Each steal branches every world by the
victim's hand composition *in that world* (weighted by the actual game
rule); worlds then die to hard constraints:

1. **Monopoly announcements** pin the global count of a resource.
2. **Affordability** — every build, purchase, and trade must be payable in
   a surviving world; retroactively kills impossible steal branches.
3. **Sidebar card totals** — every world must match the exact hand sizes
   the UI displays.
4. **Discard arithmetic** — discarding k cards proves the hand was 2k or
   2k+1.
5. **Trade offers** — you can only offer cards you hold (give side only;
   the ask side is a wish, not evidence).

One channel is not in the log at all: **your own dev cards**. Colonist never
names a drawn card to anyone — `P bought` is the entire line, even when P is
you — so a purchase is a branch over the deck for every player, including
the one who can see what they drew. But the game renders your hand face up
to you, and that hand is in the DOM (`#player-card-inventory`), so the
tracker reads it. Nothing is typed in.

Your dev cards are therefore an observation, not a hidden variable, and they
prune worlds outright. Your own row goes exact — and because the deck is a
shared pool, so does everyone else's: holding one Victory Point takes a VP
out of the 25 cards your opponents are drawing from, which sharpens their
hidden-VP estimates and the draw odds below. Proving a card *absent* pays
just as well as proving one present.

A wrong constraint is worse than no constraint, so the read has to survive
four checks before it is believed: it must come back identical twice (cards
animate in), every card must be identified by its art *and* its
`data-card-enum` independently, the log must be fully applied, and the
number of cards on screen must equal the number the belief thinks you hold.
Any disagreement means the DOM and the log are a beat apart, and the read is
skipped rather than forced. If colonist ever renames the art or renumbers
the enum, the reader refuses the hand and says so instead of relabelling
your Victory Point as a Knight; a click-to-declare fallback appears in its
place.

Colliding worlds merge by summing mass, so steal-order permutations
collapse. Player *choices* (what they didn't build, what they ask for) have
policy-dependent likelihoods, so they are deliberately modeled by
consistency alone — soft behavioral evidence never prunes. The dev-card
deck gets the same treatment in a second world set (buys branch over the
known 25-card deck, revealed plays prune), which yields hidden-VP
probabilities as pure deduction.

```
src/parse.js    DOM token stream -> typed events (empirical log grammar)
src/belief.js   Map<worldKey, mass> over complete hand assignments
src/insights.js dev-card deck belief (hidden VP, draw odds) + public VP
src/ingest.js   virtual-scroller observer, data-index watermark, recovery
src/panel.js    sidebar reader: card counts, colors, self detection
src/overlay.js  the HUD (shadow DOM, uses the game's own card art)
src/content.js  glue; on contradiction it resyncs from the log, never guesses
analysis/run.js regenerates docs/analysis.md and every figure from scratch
```

On any contradiction the tracker rebuilds itself from the full log rather
than showing wrong numbers — wrong-but-confident is the one unforgivable
failure mode for a tool like this. The DOM itself fought back harder than
the math did; the field notes are in
[docs/dom-notes.md](docs/dom-notes.md).

## The extension

Two views: per-resource belief (exact count when provable, otherwise
expected value, min–max, and P(≥1) — proven values render differently from
estimates, because they are different kinds of knowledge), and derived
predicates (victory points including expected hidden VP, P(can afford each
build), bank-trade capability, Knight threat, discard risk). Hover anything
for a plain-language explanation. Your seat is detected automatically.

The insights view also carries the **deck**: the odds on the next
development card, per type, derived from the same world set — every world
implies a composition for what's left, so the answer is one mass-sum away.
Draws are exchangeable (the deck is shuffled once and seen by nobody), so
that single distribution is the answer for *every* future draw, not just the
next one; a useful invariant falls out, which is that the odds sit at the
deck's opening ratios no matter how many cards have been bought, and move
only when something is actually revealed. Multi-draw questions are genuine
joints and get computed as such — "a VP within your next 2 buys" is
hypergeometric per world, not a repeated coin flip. Alongside it, your own
dev cards are listed as read from your hand — the input to all of the above,
and the reason your rivals' numbers are sharper than the log alone allows.

Install: `chrome://extensions` → Developer mode → **Load unpacked** → this
directory → open a colonist.io game.

## Testing

```
npm test        # node --test, no dependencies
npm run analyze # regenerate docs/analysis.md + figures
```

Three captured games (bots and humans; Monopoly, Road Building, disconnects,
a full game to victory) must replay with **zero contradictions** and land on
the exact hand totals the game UI showed at capture time. A seeded simulator
asserts ground truth never leaves the belief support, reliability is checked
bucket-by-bucket, and the DOM anchors are pinned by selector-contract tests
against captured HTML so a site redeploy fails loudly.

## Scope and fair use

Built for personal use in unranked games against bots. It automates nothing
— it plays no moves, clicks no buttons, and sees nothing hidden; it does the
bookkeeping a strong player does in their head, and then measures how far
that bookkeeping can go.
