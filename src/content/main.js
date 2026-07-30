// Walking skeleton: match feed records to rendered rows, and annotate.
//
// The design constraint this exists to prove: the site REUSES row elements and
// mutates their content in place. A row that showed one activation a moment ago may
// now show a different one, with no element replacement and no user action - the list
// is sorted by most-recent spot and re-spots arrive continuously. So the presence of
// an annotation is never evidence that it is still correct (FR-1.6).

(() => {
  'use strict';

  const { detect } = self.PHH_ADAPTERS;

  const SPOTS_PAGE = () => location.hash === '' || location.hash === '#/';
  const MARKER = 'phh-badge';

  let observer = null;
  let bound = null;      // { adapter, container }
  let pending = false;
  let lastSpots = [];

  // Instrumentation for the soak test: if matching is ever wrong, these move.
  const stats = { passes: 0, annotated: 0, skipped: 0, unmatched: 0, mismatched: 0 };

  const key = (activator, reference) => `${activator}|${reference}`;

  function requestSpots() {
    return new Promise(resolve => {
      chrome.runtime.sendMessage({ type: 'spots' }, res => {
        if (chrome.runtime.lastError) {
          console.warn('[PHH] worker unreachable:', chrome.runtime.lastError.message);
          return resolve(null);
        }
        if (!res?.ok) {
          console.warn('[PHH] spot fetch failed:', res?.error);
          return resolve(null);
        }
        resolve(res.spots);
      });
    });
  }

  function badgeFor(row) {
    let el = row.querySelector('.' + MARKER);
    if (!el) {
      el = document.createElement('span');
      el.className = MARKER;
      // Anchor to the park cell so the badge travels with content we can locate again.
      const link = row.querySelector('a[href*="#/park/"]');
      (link?.parentElement || row).appendChild(el);
    }
    return el;
  }

  // Update in place - never blind-append, or stale badges accumulate on a row whose
  // content has changed underneath them (FR-1.7).
  function annotate(row, spot) {
    const el = badgeFor(row);
    const mins = Math.max(0, Math.round((spot.expire ?? 0) / 60));
    el.textContent = `#${spot.spotId} ×${spot.count} ${mins}m`;
    el.title =
      `${spot.activator} @ ${spot.reference}\n` +
      `${spot.frequency} kHz ${spot.mode || '(no mode)'}\n` +
      `source: ${spot.source}\n` +
      `spotId ${spot.spotId}, ${spot.count} spots, expires in ${mins} min`;
  }

  function pass() {
    if (!bound || !SPOTS_PAGE()) return;
    const { adapter, container } = bound;
    if (!container.isConnected) { bound = null; return start(); }

    const index = new Map();
    for (const s of lastSpots) index.set(key(s.activator?.toUpperCase(), s.reference?.toUpperCase()), s);

    // Our own insertions would otherwise re-trigger the observer.
    observer.disconnect();
    try {
      for (const row of adapter.findRows(container)) {
        const got = adapter.extract(row);
        if (!got) continue;

        const spot = index.get(key(got.activator, got.reference));
        if (!spot) { stats.unmatched++; continue; }

        // Self-check: the feed record we matched must agree with what the row shows.
        // If this ever fires, the matching rule is wrong - which is the whole point
        // of running this skeleton against live churn before building on it.
        if (spot.activator?.toUpperCase() !== got.activator) {
          stats.mismatched++;
          console.error('[PHH] MISMATCH', { row: got, spot });
          continue;
        }

        // Identity stamp, not badge-presence, is the only safe skip condition (FR-1.8).
        if (row.__phhSpotId === spot.spotId) { stats.skipped++; continue; }
        row.__phhSpotId = spot.spotId;
        annotate(row, spot);
        stats.annotated++;
      }
      stats.passes++;
    } finally {
      observe();
    }
  }

  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; pass(); });
  }

  function observe() {
    if (!bound) return;
    observer.observe(bound.container, { childList: true, subtree: true, characterData: true });
  }

  async function refresh() {
    const spots = await requestSpots();
    if (spots) { lastSpots = spots; schedule(); }
  }

  function start() {
    if (!SPOTS_PAGE()) return;
    const found = detect();
    if (!found) return; // markup unrecognized - do nothing visible (FR-1.5)

    bound = found;
    observer ||= new MutationObserver(schedule);
    observe();
    console.log(`[PHH] bound to "${found.adapter.name}" layout`);
    refresh();
    setInterval(refresh, 30_000);
  }

  // The site is a hash-routed SPA; the spot list appears asynchronously.
  const boot = setInterval(() => { if (!bound) start(); }, 1000);
  addEventListener('hashchange', () => { bound = null; observer?.disconnect(); start(); });
  setTimeout(() => clearInterval(boot), 60_000);

  self.PHH_STATS = () => ({ ...stats, spots: lastSpots.length, layout: bound?.adapter.name });
  console.log('[PHH] loaded - call PHH_STATS() in this console to inspect matching');
})();
