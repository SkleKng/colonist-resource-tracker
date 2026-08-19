// parse.js — normalized token stream -> typed game events.
//
// Input entry: { index, tokens } where tokens are:
//   { t: 'text',   v: string }
//   { t: 'img',    v: basename }            e.g. 'card_wool', 'dice_3', 'icon_robber'
//   { t: 'player', color: '#rrggbb', name } (a colored name span)
//   { t: 'hr' }
//
// Identity is the normalized color, never the name. Self-perspective lines
// ("You stole ...") resolve against selfColor when known; otherwise the event
// carries null for the self side and belief.js branches over candidates.
(function (global) {
  'use strict';

  const RESOURCES = ['lumber', 'brick', 'wool', 'grain', 'ore'];

  const RES_IMG = {
    card_lumber: 'lumber',
    card_brick: 'brick',
    card_wool: 'wool',
    card_grain: 'grain',
    card_ore: 'ore',
  };

  const COSTS = {
    road: { lumber: 1, brick: 1 },
    settlement: { lumber: 1, brick: 1, wool: 1, grain: 1 },
    city: { grain: 2, ore: 3 },
    devcard: { wool: 1, grain: 1, ore: 1 },
  };

  // Normalize any CSS color ('#CF4449', 'rgb(207, 68, 73)') to '#rrggbb'.
  function normColor(s) {
    if (!s) return null;
    s = String(s).trim().toLowerCase();
    let m = s.match(/^#([0-9a-f]{3})$/);
    if (m) return '#' + m[1].split('').map((c) => c + c).join('');
    if (/^#[0-9a-f]{6}$/.test(s)) return s;
    m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (m) {
      return (
        '#' +
        [1, 2, 3].map((i) => (+m[i]).toString(16).padStart(2, '0')).join('')
      );
    }
    return s;
  }

  // Collapse whitespace, merge adjacent text tokens, drop empties.
  function normTokens(raw) {
    const out = [];
    for (const t of raw) {
      if (t.t === 'text') {
        const v = t.v.replace(/\s+/g, ' ').trim();
        if (!v) continue;
        const prev = out[out.length - 1];
        if (prev && prev.t === 'text') prev.v += ' ' + v;
        else out.push({ t: 'text', v });
      } else if (t.t === 'player') {
        out.push({ t: 'player', color: normColor(t.color), name: t.name });
      } else {
        out.push(t);
      }
    }
    return out;
  }

  function flatText(tokens) {
    return tokens
      .map((t) => (t.t === 'text' ? t.v : t.t === 'player' ? t.name : ''))
      .filter(Boolean)
      .join(' ');
  }

  // Collect resource-card imgs starting at i. Stops (and consumes) the first
  // text token matching stopText; stops (without consuming) on anything else.
  function cardsUntil(tokens, i, stopText) {
    const cards = {};
    let sentinels = 0;
    while (i < tokens.length) {
      const t = tokens[i];
      if (t.t === 'img' && RES_IMG[t.v]) {
        const r = RES_IMG[t.v];
        cards[r] = (cards[r] || 0) + 1;
        i++;
        continue;
      }
      if (t.t === 'img' && (t.v === 'card_rescardback' || t.v === 'card_devcardback')) {
        sentinels++;
        i++;
        continue;
      }
      if (t.t === 'text' && stopText && t.v.startsWith(stopText)) {
        i++;
        break;
      }
      break;
    }
    return { cards, i, sentinels };
  }

  function cardCount(cards) {
    let n = 0;
    for (const r in cards) n += cards[r];
    return n;
  }

  const INFO_PATTERNS = [
    /^Happy settling!/,
    /^No player to steal from$/,
    /^Karma System:/,
    /^Half or more of the players left/,
    / has disconnected\. A bot will take over/,
    / has left the game$/,
  ];

  class Parser {
    constructor(opts = {}) {
      this.selfColor = opts.selfColor ? normColor(opts.selfColor) : null;
      this.selfInferred = false;
      this.lastRobberMover = null; // color of the most recent robber mover
      this.unparsed = []; // entries that matched nothing (chat, unknown grammar)
    }

    setSelfColor(color) {
      this.selfColor = normColor(color);
    }

    parse(entry) {
      const tokens = normTokens(entry.tokens);
      const ev = this._classify(tokens) || { type: 'unparsed', text: flatText(tokens) };
      ev.index = entry.index;
      if (ev.type === 'unparsed') {
        this.unparsed.push({ index: entry.index, text: ev.text });
      }
      return ev;
    }

    _classify(tokens) {
      if (tokens.length === 0) return { type: 'empty' };
      if (tokens.some((t) => t.t === 'hr')) return { type: 'turn' };

      // Live feed entries are prefixed with the acting player's avatar icon
      // (icon_bot / icon_player...) before the name span. Identity comes from
      // the colored span, so drop them. (The capture dumps lacked these.)
      while (tokens.length && tokens[0].t === 'img' && /^icon_(bot|player)/.test(tokens[0].v)) {
        tokens = tokens.slice(1);
      }
      if (tokens.length === 0) return { type: 'empty' };

      const text = flatText(tokens);

      // Bare-text system lines (no colored span, or span irrelevant).
      // Info only — these never touch hands, so name-injection is harmless.
      for (const re of INFO_PATTERNS) {
        if (re.test(text)) return { type: 'info', text };
      }

      // "Bot is selecting cards to discard for <P>" — free hard constraint:
      // a discard only happens with 8+ cards in hand.
      if (/^Bot is selecting cards to discard for /.test(text)) {
        const p = tokens.find((t) => t.t === 'player');
        return p ? { type: 'discardPending', player: p.color } : { type: 'info', text };
      }
      // Other bot-on-behalf notices ("Bot is selecting where to place Robber
      // for <P>", and whatever siblings exist) — no hand effect.
      if (/^Bot is selecting /.test(text)) return { type: 'info', text };

      // "You stole <card> from <P>" — self is thief, card known.
      if (
        tokens[0].t === 'text' &&
        tokens[0].v === 'You stole' &&
        tokens[1] && tokens[1].t === 'img' && RES_IMG[tokens[1].v] &&
        tokens[2] && tokens[2].t === 'text' && tokens[2].v === 'from' &&
        tokens[3] && tokens[3].t === 'player'
      ) {
        const victim = tokens[3].color;
        // A "You stole" always follows self's own robber move (7 or Knight),
        // so the last robber mover is self. Learn it if we don't know yet.
        if (!this.selfColor && this.lastRobberMover && this.lastRobberMover !== victim) {
          this.selfColor = this.lastRobberMover;
          this.selfInferred = true;
        }
        return {
          type: 'steal',
          thief: this.selfColor, // may be null; belief branches
          victim,
          card: RES_IMG[tokens[1].v],
        };
      }

      // "<trophy> P won the game! <trophy>"
      if (tokens[0].t === 'img' && tokens[0].v === 'icon_trophy') {
        const p = tokens.find((t) => t.t === 'player');
        if (p && / won the game!/.test(text)) return { type: 'win', player: p.color };
      }

      // "<prob><tile> is blocked by the Robber..."
      if (/is blocked by the Robber/.test(text)) return { type: 'info', text };

      // "Longest Road <icon> passed from P to Q (+2 VPs)" (Largest Army by symmetry)
      if (/^(Longest Road|Largest Army)\b/.test(text) && /passed from/.test(text)) {
        const players = tokens.filter((t) => t.t === 'player');
        if (players.length === 2) {
          return {
            type: 'trophyPass',
            which: /^Longest Road/.test(text) ? 'road' : 'army',
            from: players[0].color,
            to: players[1].color,
          };
        }
        return { type: 'info', text };
      }

      // Everything else that affects state starts with a colored player span.
      if (tokens[0].t !== 'player') return null;
      const player = tokens[0].color;
      const verbTok = tokens[1];
      if (!verbTok || verbTok.t !== 'text') return null;
      const verb = verbTok.v;

      if (verb === 'rolled' || verb.startsWith('rolled')) {
        const dice = tokens.filter((t) => t.t === 'img' && /^dice_[1-6]$/.test(t.v));
        if (dice.length === 2) {
          const total = dice.reduce((s, d) => s + +d.v.slice(5), 0);
          return { type: 'roll', player, total };
        }
        return null;
      }

      if (verb === 'received starting resources' || verb === 'got' || verb === 'took from bank') {
        const { cards, sentinels } = cardsUntil(tokens, 2);
        if (sentinels || cardCount(cards) === 0) return null;
        return {
          type: 'gain',
          player,
          cards,
          source: verb === 'took from bank' ? 'yop' : verb === 'got' ? 'roll' : 'start',
        };
      }

      if (verb.startsWith('built a ')) {
        const what = verb === 'built a Road' ? 'road'
          : verb === 'built a Settlement' ? 'settlement'
          : verb === 'built a City' ? 'city' : null;
        if (!what) return null;
        return { type: 'build', player, what };
      }

      if (verb.startsWith('placed a ')) {
        return {
          type: 'place',
          player,
          what: /placed a Settlement/.test(verb) ? 'settlement' : 'road',
        };
      }

      if (verb === 'bought') {
        if (tokens[2] && tokens[2].t === 'img' && tokens[2].v === 'card_devcardback') {
          return { type: 'buyDev', player };
        }
        return null;
      }

      if (verb === 'discarded') {
        const { cards, sentinels } = cardsUntil(tokens, 2);
        if (sentinels || cardCount(cards) === 0) return null;
        return { type: 'discard', player, cards };
      }

      if (verb === 'gave bank') {
        const gave = cardsUntil(tokens, 2, 'and took');
        const took = cardsUntil(tokens, gave.i);
        if (gave.sentinels || took.sentinels) return null;
        if (cardCount(gave.cards) === 0 || cardCount(took.cards) === 0) return null;
        return { type: 'bankTrade', player, gave: gave.cards, took: took.cards };
      }

      if (verb === 'gave') {
        const gave = cardsUntil(tokens, 2, 'and got');
        const got = cardsUntil(tokens, gave.i, 'from');
        const partnerTok = tokens[got.i];
        if (gave.sentinels || got.sentinels) return null;
        if (!partnerTok || partnerTok.t !== 'player') return null;
        if (cardCount(gave.cards) === 0 || cardCount(got.cards) === 0) return null;
        return { type: 'trade', player, partner: partnerTok.color, gave: gave.cards, got: got.cards };
      }

      if (verb === 'wants to give') {
        const offered = cardsUntil(tokens, 2, 'for');
        return { type: 'offer', player, cards: offered.cards };
      }

      if (verb === 'proposed counter offer to') {
        // <P> proposed counter offer to <Q> , offering <cards> for <cards>
        let i = 2;
        if (tokens[i] && tokens[i].t === 'player') i++;
        if (tokens[i] && tokens[i].t === 'text' && /offering/.test(tokens[i].v)) i++;
        const offered = cardsUntil(tokens, i, 'for');
        return { type: 'offer', player, cards: offered.cards };
      }

      if (verb === 'moved Robber' || verb.startsWith('moved Robber')) {
        this.lastRobberMover = player;
        return { type: 'robber', player };
      }

      if (verb === 'used' || verb.startsWith('used ')) {
        // Card name is text in a sibling span: "used" + "Knight", or "used Knight".
        const rest = tokens
          .slice(1)
          .map((t) => (t.t === 'text' ? t.v : ''))
          .join(' ')
          .replace(/^used\s*/, '')
          .trim();
        if (!rest) return null;
        return { type: 'devUsed', player, card: rest };
      }

      if (verb.startsWith('stole')) {
        // Monopoly resolution: "<P> stole 6 <img grain>" — count is a bare
        // text node. Anchor on the verb token itself so digits in usernames
        // can never leak in.
        const mono = verb.match(/^stole (\d+)$/);
        if (mono && tokens[2] && tokens[2].t === 'img' && RES_IMG[tokens[2].v]) {
          return {
            type: 'monopoly',
            player,
            resource: RES_IMG[tokens[2].v],
            count: +mono[1],
          };
        }
        if (verb === 'stole' && tokens[2] && tokens[2].t === 'img') {
          const cardImg = tokens[2].v;
          const after = tokens[3];
          // "<P> stole <card> from you" — self is victim, card known.
          if (after && after.t === 'text' && after.v === 'from you' && RES_IMG[cardImg]) {
            return { type: 'steal', thief: player, victim: this.selfColor, card: RES_IMG[cardImg] };
          }
          // "<P> stole <rescardback> from <Q>" — the one unknown transfer.
          if (
            after && after.t === 'text' && after.v === 'from' &&
            tokens[4] && tokens[4].t === 'player'
          ) {
            if (cardImg === 'card_rescardback') {
              return { type: 'steal', thief: player, victim: tokens[4].color, card: null };
            }
            if (RES_IMG[cardImg]) {
              // Unobserved in captures (spectator view?) — accept but note it.
              return { type: 'steal', thief: player, victim: tokens[4].color, card: RES_IMG[cardImg] };
            }
          }
        }
        return null;
      }

      if (verb.startsWith('received Longest Road') || verb.startsWith('received Largest Army')) {
        return {
          type: 'trophy',
          player,
          which: verb.startsWith('received Longest Road') ? 'road' : 'army',
        };
      }

      if (verb === 'has reconnected' || verb.startsWith('is inactive')) {
        return { type: 'info', text };
      }

      if (/won the game!/.test(verb)) {
        return { type: 'win', player };
      }

      return null; // -> unparsed, counted and surfaced, never guessed at
    }
  }

  // Semantic completeness probe for the ingestion layer: these verbs ALWAYS
  // carry card (or dice) images in a finished render. A matching entry with
  // zero such images is a progressive render caught mid-paint — hold it
  // rather than applying a lossy read. (The two-read stability gate catches
  // fast tears; this catches slow ones, e.g. re-render storms after tab-in.)
  const IMG_REQUIRED_VERBS = /^(got|received starting resources|took from bank|discarded|bought|gave bank|gave|stole|rolled|wants to give|proposed counter offer)/;

  function looksTornEntry(rawTokens) {
    const tokens = normTokens(rawTokens);
    let i = 0;
    while (i < tokens.length && tokens[i].t === 'img' && /^icon_(bot|player)/.test(tokens[i].v)) i++;
    const isYouSteal = tokens[i] && tokens[i].t === 'text' && /^You stole/.test(tokens[i].v);
    const verbTok = tokens[i] && tokens[i].t === 'player' ? tokens[i + 1] : null;
    const needsImgs = isYouSteal ||
      (verbTok && verbTok.t === 'text' && IMG_REQUIRED_VERBS.test(verbTok.v));
    if (!needsImgs) return false;
    return !tokens.some(
      (t) => t.t === 'img' && (t.v.startsWith('card_') || /^dice_[1-6]$/.test(t.v))
    );
  }

  const api = { Parser, looksTornEntry, normColor, normTokens, flatText, RESOURCES, RES_IMG, COSTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CRT = Object.assign(global.CRT || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : window);
