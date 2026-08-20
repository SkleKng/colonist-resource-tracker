# DOM field notes

Things colonist.io's DOM taught us the hard way. Each of these is encoded in
code and pinned by a test; several were found by the tracker's own
cross-checks failing live.

- The log is a **recycling virtual scroller** — node identity is meaningless;
  `data-index` is the only truth. Events apply strictly in contiguous order
  behind a watermark. A gap stalls the tracker; it never skips ahead.
- Entries **render progressively** (text first, card images later). A single
  read can silently corrupt counts even though no index was skipped. Every
  entry must read identically twice before it counts, and entries whose
  grammar requires images (`bought`, `got`, `rolled`, …) are held until the
  images exist.
- Player identity is the **inline color** on the name span — names are
  duplicable, contain digits, and may carry `#1234` tags. Cards are keyed on
  **img src basenames** (`card_wool`), never `alt` text (inconsistent casing,
  localization risk).
- **Road Building's free roads are logged with the *placed* verb**, paid
  roads with *built*. The log's own verb distinction is the cost model — a
  defensive "next two roads free" workaround was itself a bug (it comped a
  later paid road) and was deleted once a capture revealed the grammar.
- The `virtualScroller-*` element isn't necessarily what scrolls (simplebar
  wrappers). Find the element with actual scroll range before touching
  `scrollTop`, and verify every programmatic scroll actually moved something
  — a no-op scroll write once caused a recovery loop to recurse to stack
  overflow.
- When you tab out, **a bot plays your turns** and logs extra lines
  ("Bot is selecting where to place Robber for X").
- The sidebar marks your own row with `currentUser-*` classes (automatic
  seat detection), exposes exact hand counts via the unhashed
  `[data-resource-card]` anchor, and — trap — renders the count badge with
  the same background color on every row, so badge color must never be used
  for identity.
- **Your own hand lives in `#player-card-inventory`** — an unhashed id, like
  `#bank-container`, and one of the few stable anchors on the page. It holds
  your resource *and* development cards, which is the only place a dev card's
  identity is ever exposed: the log says `P bought` even when P is you.
- The hand renders **one element per physical card**, unlike the bank, which
  renders a stack of three and puts the true count in a badge. The badge in
  the hand is the card's 1-based position in its stack, not a count — so the
  reader counts elements and cross-checks the total against the sidebar's
  `[data-development-card]` badge rather than trusting either alone.
- Hand cards carry **both** `data-card-enum` and their art, and the reader
  requires the two to agree before it will believe a card. Enum values are
  pinned from colonist's own bundle (`ui-game.js`): `Lumber=1 … Ore=5`,
  `Knight=11, VictoryPoint=12, Monopoly=13, RoadBuilding=14, YearOfPlenty=15`
  — note the same bundle has an unrelated `Knight=6` in a different enum, so
  the enum alone is not a safe key. Cards also animate in (`animateIn-*`), so
  a single read can catch a hand mid-transition.
- In bot games the bank shows per-resource count badges (`[data-card-enum]`);
  real games don't. The tracker's bank is fully deterministic, so the badges
  serve as a free ground-truth cross-check while testing — they caught the
  Road Building bug.
- All meaningful classes are webpack CSS-module hashes that change per
  deploy: match with `[class*="prefix-"]`, never full class strings. The few
  unhashed anchors (`lobbyChatTextIcon`, `data-resource-card`,
  `data-player-information-container`) are the most stable selectors
  available and are pinned by a selector-contract test against captured HTML.
- Chat lives in a separate container from the game log, but the parser still
  requires colored-span + known-verb + expected-image shape before an entry
  can touch state — defense in depth against verb-shaped usernames.
