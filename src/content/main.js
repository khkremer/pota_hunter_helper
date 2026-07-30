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

  const MARKER = 'phh-badge';
  const HEARTBEAT_MS = 1_000;
  const REFRESH_MS = 30_000;

  const onSpotsPage = () => location.hash === '' || location.hash === '#/';

  let observer = null;
  let bound = null;      // { adapter, container }
  let pending = false;
  let lastSpots = [];
  let lastRefresh = 0;

  // Instrumentation for the soak test: if matching is ever wrong, these move.
  // NOTE: these are cumulative row-visits across all passes, not current state.
  const stats = { passes: 0, deferred: 0, annotated: 0, skipped: 0, unmatched: 0, mismatched: 0 };

  const key = (activator, reference) => `${activator}|${reference}`;

  function snapshot() {
    return {
      ...stats,
      spots: lastSpots.length,
      // Explicit null, never undefined: JSON.stringify drops undefined keys, which
      // made an unbound extension look like a merely truncated stats object.
      layout: bound ? bound.adapter.name : null
    };
  }

  // Mirrored onto the DOM so stats are readable from the page's console context too.
  // Content-script globals are not, because content scripts run in an isolated world.
  function publishStats() {
    try {
      document.documentElement.dataset.phhStats = JSON.stringify(snapshot());
    } catch { /* diagnostics must never break the page */ }
  }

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

  function observe() {
    if (!bound) return;
    observer.observe(bound.container, { childList: true, subtree: true, characterData: true });
  }

  function unbind(why) {
    if (!bound) return;
    observer?.disconnect();
    bound = null;
    console.log(`[PHH] unbound (${why})`);
    publishStats();
  }

  // Idempotent, and cheap when already bound: a property check, no DOM query.
  function ensureBound() {
    if (bound && bound.container.isConnected) return true;
    if (bound) unbind('container detached');
    if (!onSpotsPage()) return false;

    const found = detect();
    if (!found) return false;      // markup unrecognized - nothing visible (FR-1.5)

    bound = found;
    observer ||= new MutationObserver(schedule);
    observe();
    console.log(`[PHH] bound to "${found.adapter.name}" layout`);
    publishStats();
    return true;
  }

  function pass() {
    if (!ensureBound()) return;

    // Nothing to match against yet. The observer fires as soon as the list renders,
    // which on a fresh page load is before the first feed fetch resolves - so without
    // this guard every row is counted unmatched for the first few passes, wasting the
    // work and making a short run look badly broken (~45% unmatched over 11 passes)
    // when it is only startup ordering.
    if (!lastSpots.length) { stats.deferred++; return; }

    const { adapter, container } = bound;

    const index = new Map();
    for (const s of lastSpots) {
      index.set(key(s.activator?.toUpperCase(), s.reference?.toUpperCase()), s);
    }

    // Our own insertions would otherwise re-trigger the observer.
    observer.disconnect();
    try {
      for (const row of adapter.findRows(container)) {
        const got = adapter.extract(row);
        if (!got) continue;

        const spot = index.get(key(got.activator, got.reference));
        if (!spot) { stats.unmatched++; continue; }

        // Self-check: the feed record we matched must agree with what the row shows.
        // If this ever fires, the matching rule is wrong.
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
      publishStats();
    } finally {
      observe();
    }
  }

  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; pass(); });
  }

  async function refresh() {
    const spots = await requestSpots();
    if (spots) { lastSpots = spots; schedule(); }
  }

  // A single self-healing loop.
  //
  // The previous version bound once, stopped retrying after 60 s, and on a hash change
  // cleared the binding with only one retry left. Navigating to a park and back after
  // that first minute therefore killed the extension silently until a full page reload.
  // Now every tick re-checks, forever, so no navigation sequence can strand it.
  function heartbeat() {
    if (!ensureBound()) return;
    const now = Date.now();
    if (now - lastRefresh >= REFRESH_MS) {
      lastRefresh = now;
      refresh();
    }
  }

  addEventListener('hashchange', () => {
    if (!onSpotsPage()) unbind('left spots page');
    heartbeat();                   // rebind at once if possible, else on the next tick
  });

  setInterval(heartbeat, HEARTBEAT_MS);
  heartbeat();

  self.PHH_STATS = snapshot;
  publishStats();
  console.log(
    '[PHH] loaded. Stats: PHH_STATS() in the extension console context, or from any ' +
    'context: JSON.parse(document.documentElement.dataset.phhStats)'
  );
})();
