// The scan: step the radio down the spot list, dwelling on each.
//
// DOM-free. main.js owns the rows, the timer and the radio; this owns the order and the
// arithmetic - which entry comes next, how the cursor wraps at the ends (it loops),
// which entries to skip because they cannot be tuned, and how the "new parks only"
// filter narrows the queue.
//
// The queue is a frozen list of { activator, reference } pairs - the STABLE key, never
// spotId or a row element - captured in display order when the scan starts. Each step
// re-resolves its pair against the live feed, so a frequency corrected mid-scan is the
// one actually tuned, and a pair that has left the feed is skipped rather than tuned to
// a stale number.

(() => {
  'use strict';

  const norm = s => String(s == null ? '' : s).trim().toUpperCase();
  const keyOf = p => `${norm(p && p.activator)}|${norm(p && p.reference)}`;

  // Display-order pairs -> the queue to step through. Deduped (one activation is not
  // scanned twice in a lap) and, when asked, narrowed to parks not in the hunter log.
  //
  // huntedParks is the Set of worked references, or null when signed out. With the
  // filter on and no hunted data there is nothing to filter against, so the queue comes
  // back empty rather than "everything" - the caller keeps the toggle disabled in that
  // state, and this is the backstop.
  function buildQueue(pairs, { newParksOnly = false, huntedParks = null } = {}) {
    const seen = new Set();
    const out = [];
    for (const p of pairs || []) {
      const pair = { activator: norm(p.activator), reference: norm(p.reference) };
      if (!pair.activator || !pair.reference) continue;
      const k = keyOf(pair);
      if (seen.has(k)) continue;
      seen.add(k);
      if (newParksOnly) {
        if (!huntedParks) continue;
        if (!self.PHH_HUNTED.isNeededPark(pair.reference, huntedParks)) continue;
      }
      out.push(pair);
    }
    return out;
  }

  // The cursor wraps in both directions: the scan loops rather than stopping at the end,
  // and Back from the first entry lands on the last.
  function step(cursor, len, dir) {
    if (!len) return 0;
    return ((cursor + dir) % len + len) % len;
  }

  function resolve(pair, spots) {
    if (!pair) return null;
    const a = norm(pair.activator), r = norm(pair.reference);
    return (spots || []).find(s => norm(s.activator) === a && norm(s.reference) === r) || null;
  }

  // Whether a resolved spot can actually be tuned. A pair that has dropped off the feed
  // resolves to null ("gone"); a spot with no mode cannot be sent to the radio
  // (connector.js refuses it), and neither can a non-numeric frequency.
  function tunable(spot) {
    if (!spot) return { ok: false, why: 'gone' };
    if (!(parseFloat(spot.frequency) > 0)) return { ok: false, why: 'no frequency' };
    if (!norm(spot.mode)) return { ok: false, why: 'no mode' };
    return { ok: true };
  }

  // From `cursor`, move one in `dir` and keep moving past entries that cannot be tuned,
  // at most one full lap. Returns the landing cursor and its live spot, or cursor -1
  // when nothing in the whole queue is tunable right now.
  function seek(queue, cursor, spots, dir) {
    const len = (queue || []).length;
    if (!len) return { cursor: -1, spot: null };
    let c = cursor;
    for (let i = 0; i < len; i++) {
      c = step(c, len, dir);
      const spot = resolve(queue[c], spots);
      if (tunable(spot).ok) return { cursor: c, spot };
    }
    return { cursor: -1, spot: null };
  }

  // Seconds to dwell on each spot, clamped to a sane range.
  function dwellMs(settings) {
    const n = parseInt(settings && settings.scanDwellSec, 10);
    const sec = Number.isFinite(n) ? Math.min(60, Math.max(2, n)) : 5;
    return sec * 1000;
  }

  self.PHH_SCAN = { buildQueue, step, resolve, tunable, seek, dwellMs, keyOf };
})();
