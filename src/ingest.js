// ingest.js — watch the recycling virtual scroller, extract token streams,
// and release entries in strict data-index order behind a watermark.
//
// Hard-won rules encoded here (each from a live failure):
//   - Node identity means nothing (recycling); data-index is the only truth.
//   - An entry may render PROGRESSIVELY (images pop in after the text), so an
//     entry is only applied after two identical reads — a single read can be
//     torn and silently corrupt counts even though no index was skipped.
//   - The [class*="virtualScroller-"] element is not necessarily what
//     scrolls (simplebar wrappers); resolve the real scrolling element, and
//     verify every programmatic scroll actually moved something.
//   - Recovery must never re-enter itself synchronously and never fight the
//     user. If a sweep can't make progress, stop and ask the user to scroll.
//   - While document.hidden, do nothing active; catch up on visibilitychange.
(function (global) {
  'use strict';

  const ROW_PX = 18; // rough log row height, used only for jump estimation

  function imgBase(src) {
    // '.../card_wool.a1b2c3.svg' -> 'card_wool'
    const file = (src || '').split('/').pop().split('?')[0];
    return file.split('.')[0];
  }

  // Depth-first walk emitting text / img / player tokens in document order.
  function walkTokens(node, out) {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.textContent) out.push({ t: 'text', v: child.textContent });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const tag = child.tagName;
        if (tag === 'IMG') {
          out.push({ t: 'img', v: imgBase(child.getAttribute('src')) });
        } else if (tag === 'HR') {
          out.push({ t: 'hr' });
        } else if (
          tag === 'SPAN' &&
          child.style && child.style.color &&
          !child.classList.contains('vp-text')
        ) {
          out.push({ t: 'player', color: child.style.color, name: child.textContent.trim() });
        } else {
          walkTokens(child, out);
        }
      }
    }
  }

  // The chat pane lives in a separate container from the game log; prefer the
  // scroller that actually holds feedMessage entries.
  function findScroller(root) {
    const candidates = (root || document).querySelectorAll('[class*="virtualScroller-"]');
    for (const el of candidates) {
      if (el.querySelector('[data-index] [class*="feedMessage-"]')) return el;
    }
    for (const el of candidates) {
      if (el.querySelector('[data-index]')) return el;
    }
    return candidates[0] || null;
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  class Ingestor {
    constructor({ scroller, onBatch, onStatus }) {
      this.scroller = scroller;
      this.onBatch = onBatch; // (entries[]) => void, contiguous, in order
      this.onStatus = onStatus || (() => {});
      this.cache = new Map(); // index -> { tokens, sig, confirmed }
      this.watermark = -1; // last applied index
      this.recovering = false;
      this.lastRecoverEnd = 0;
      this.stalledSince = null;
      this.reportedStall = null;
      this.observer = null;
      this.timer = null;
      this.rescanTimer = null;
      this.stopped = false;
      this.diverged = false;
      this._onVis = null;
      this._scrollElCache = null;
    }

    start() {
      this.observer = new MutationObserver(() => this._scheduleRescan());
      this.observer.observe(this.scroller, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['data-index'],
      });
      this.timer = setInterval(() => this._tick(), 250);
      this._onVis = () => {
        if (!document.hidden) this.rescan(); // catch up the moment we're back
      };
      document.addEventListener('visibilitychange', this._onVis);
      this.rescan();
    }

    stop() {
      this.stopped = true;
      if (this.observer) this.observer.disconnect();
      if (this.timer) clearInterval(this.timer);
      if (this.rescanTimer) clearTimeout(this.rescanTimer);
      if (this._onVis) document.removeEventListener('visibilitychange', this._onVis);
    }

    // The element whose scrollTop actually moves the log. The virtualScroller
    // node itself may be a non-scrolling wrapper (simplebar); probe it, its
    // scrollable descendants, then a few ancestors.
    _scrollEl() {
      const ok = (el) => el && el.isConnected && el.scrollHeight > el.clientHeight + 4;
      if (ok(this._scrollElCache)) return this._scrollElCache;
      const cands = [this.scroller];
      for (const el of this.scroller.querySelectorAll('.simplebar-content-wrapper, [class*="croll"]')) {
        cands.push(el);
      }
      let up = this.scroller.parentElement;
      for (let i = 0; i < 4 && up; i++, up = up.parentElement) cands.push(up);
      for (const el of cands) {
        if (ok(el)) {
          this._scrollElCache = el;
          return el;
        }
      }
      return this.scroller;
    }

    // Coalesce mutation storms (scrolling a virtual list fires hundreds).
    _scheduleRescan() {
      if (this.rescanTimer || this.stopped) return;
      this.rescanTimer = setTimeout(() => {
        this.rescanTimer = null;
        this.rescan();
      }, 60);
    }

    _tick() {
      if (this.stopped) return;
      if (!this.scroller.isConnected) {
        this.onStatus({ detached: true });
        return;
      }
      this.rescan();
    }

    // true when every entry we've seen rendered has been applied
    isDrained() {
      for (const i of this.cache.keys()) {
        if (i > this.watermark) return false;
      }
      return true;
    }

    _nearBottom() {
      const s = this._scrollEl();
      return s.scrollHeight - s.scrollTop - s.clientHeight < 80;
    }

    // {min, max} of data-index currently rendered, or null
    _renderedRange() {
      let min = Infinity;
      let max = -Infinity;
      for (const node of this.scroller.querySelectorAll('[data-index]')) {
        const i = parseInt(node.getAttribute('data-index'), 10);
        if (Number.isNaN(i)) continue;
        if (i < min) min = i;
        if (i > max) max = i;
      }
      return max === -Infinity ? null : { min, max };
    }

    _extract(node) {
      const tokens = [];
      if (node.querySelector('hr')) tokens.push({ t: 'hr' });
      else {
        const msg = node.querySelector('[class*="feedMessage-"]') || node;
        walkTokens(msg, tokens);
      }
      return tokens;
    }

    rescan() {
      if (this.stopped) return;
      // Full pass over rendered [data-index] nodes (~20-30). Entries at or
      // below the watermark are already applied — skip extraction, except a
      // cheap divergence probe on index 0 (a fresh game reusing the tab).
      for (const node of this.scroller.querySelectorAll('[data-index]')) {
        const index = parseInt(node.getAttribute('data-index'), 10);
        if (Number.isNaN(index)) continue;
        if (index <= this.watermark) {
          if (index === 0 && this.watermark >= 0 && !this.diverged) {
            const tokens = this._extract(node);
            const cached = this.cache.get(0);
            if (tokens.length && cached && cached.sig !== JSON.stringify(tokens)) {
              this.diverged = true;
              this.onStatus({ diverged: 0 });
            }
          }
          continue;
        }
        const tokens = this._extract(node);
        if (tokens.length === 0) continue;
        const sig = JSON.stringify(tokens);
        const cached = this.cache.get(index);
        if (!cached || cached.sig !== sig) {
          // first sight, or the content changed (progressive render / recycle
          // healing) — cache it UNCONFIRMED; it must read identically again
          // before it can be applied
          this.cache.set(index, { tokens, sig, confirmed: false });
        } else if (!cached.confirmed) {
          cached.confirmed = true;
        }
      }
      this._drain();
    }

    _drain() {
      const wasNearBottom = this._nearBottom();
      const batch = [];
      for (;;) {
        const next = this.cache.get(this.watermark + 1);
        if (!next || !next.confirmed) break;
        // Semantically incomplete entry (a resource verb with no card imgs):
        // a progressive render caught mid-paint. Hold the watermark — a
        // finished render will change the sig and re-confirm. Give up after
        // 2.5s in case the line genuinely has no images (new grammar).
        if (global.CRT.looksTornEntry && global.CRT.looksTornEntry(next.tokens)) {
          if (!next.tornSince) next.tornSince = Date.now();
          if (Date.now() - next.tornSince < 2500) break;
          console.warn('[colonist-tracker] entry', this.watermark + 1,
            'still image-less after 2.5s — applying as-is:', JSON.stringify(next.tokens));
        }
        this.watermark++;
        batch.push({ index: this.watermark, tokens: next.tokens });
      }
      if (batch.length) {
        this.onBatch(batch);
        // Keep the live tail rendering — only nudge when the user was already
        // at the bottom, never while hidden or mid-sweep.
        if (wasNearBottom && !this.recovering && !document.hidden) {
          const s = this._scrollEl();
          s.scrollTop = s.scrollHeight;
        }
      }

      // Gap assessment. An unconfirmed-but-cached next entry is not a gap —
      // it confirms on the next rescan (<300ms) and the grace period hides it.
      const missing = this.watermark + 1;
      if (this.cache.has(missing) || !this._hasNewerCached()) {
        this.stalledSince = null;
        if (this.reportedStall != null) {
          this.reportedStall = null;
          this.onStatus({ stalled: null });
        }
        return;
      }
      if (this.stalledSince == null) this.stalledSince = Date.now();
      if (Date.now() - this.stalledSince < 500) return; // transient

      const range = this._renderedRange();
      const kind = range && missing < range.min ? 'catchup' : 'render';
      if (this.reportedStall !== missing) {
        this.reportedStall = missing;
        this.onStatus({ stalled: missing, kind });
      }
      if (
        kind === 'catchup' &&
        !this.recovering &&
        !document.hidden &&
        Date.now() - this.lastRecoverEnd > 1500
      ) {
        this._recover();
      }
    }

    _hasNewerCached() {
      for (const i of this.cache.keys()) {
        if (i > this.watermark) return true;
      }
      return false;
    }

    _gapBehindRendered() {
      const missing = this.watermark + 1;
      if (this.cache.has(missing) || !this._hasNewerCached()) return false;
      return !!this._renderedRange();
    }

    // Active catch-up sweep: hop near the missing index, then page down in
    // overlapping hops. Each position is read TWICE (the stability gate needs
    // two identical reads). If a hop moves nothing — wrong scroll element,
    // pruned history, anything — abort and hand recovery to the user instead
    // of looping.
    async _recover() {
      if (this.recovering || this.stopped || document.hidden) return;
      this.recovering = true;
      this.onStatus({ recovering: true });
      const s = this._scrollEl();
      let filled = false;
      let noProgress = 0;
      try {
        let guard = 300;
        while (guard-- > 0 && !this.stopped && !document.hidden) {
          if (!this._gapBehindRendered()) {
            filled = true;
            break;
          }
          const missing = this.watermark + 1;
          const range = this._renderedRange();
          if (!range) break;
          const before = { top: s.scrollTop, min: range.min, max: range.max };
          if (missing < range.min) {
            const jump = Math.max(s.clientHeight * 0.6, (range.min - missing) * ROW_PX);
            s.scrollTop = Math.max(0, s.scrollTop - jump);
          } else if (missing > range.max) {
            s.scrollTop = Math.min(s.scrollHeight, s.scrollTop + s.clientHeight * 0.6);
          }
          // two reads per position — the stability gate needs both
          await sleep(60);
          this.rescan();
          await sleep(50);
          this.rescan();
          const after = this._renderedRange();
          const moved =
            s.scrollTop !== before.top ||
            (after && (after.min !== before.min || after.max !== before.max));
          noProgress = moved ? 0 : noProgress + 1;
          if (noProgress >= 3) break; // stuck — stop before we loop forever
        }
      } finally {
        this.recovering = false;
        this.lastRecoverEnd = Date.now();
        if (!this.stopped) {
          if (filled) {
            s.scrollTop = s.scrollHeight; // back to the live tail
            this.onStatus({ recovering: false });
          } else {
            // Couldn't reach the history on our own: leave the scroller where
            // it is and ask the user to scroll — rescans capture passively.
            this.onStatus({ recovering: false, stalled: this.watermark + 1, kind: 'manual' });
            this.reportedStall = this.watermark + 1;
          }
          this._scheduleRescan(); // async on purpose: never re-enter from here
        }
      }
    }
  }

  const api = { Ingestor, findScroller, imgBase, walkTokens };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CRT = Object.assign(global.CRT || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : window);
