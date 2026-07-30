// Service worker: owns all network access.
//
// Requests issued here with matching host_permissions are not subject to page CORS,
// which is why the feed is fetched from the worker rather than the content script.
// It also means responses are readable - the constraint that shaped DR-4.2.

const SPOTS_URL = 'https://api.pota.app/v1/spots';

// The site itself polls on this sort of cadence; going faster would gain nothing
// and cost the API (DR-3.5). Best-effort only: MV3 may evict the worker at any time.
const CACHE_MS = 20_000;

let cache = { at: 0, spots: null, inflight: null };

async function fetchSpots() {
  const res = await fetch(SPOTS_URL, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`spot feed ${res.status} ${res.statusText}`);
  const spots = await res.json();
  if (!Array.isArray(spots)) throw new Error('spot feed did not return an array');
  return spots;
}

async function getSpots() {
  const now = Date.now();
  if (cache.spots && now - cache.at < CACHE_MS) return cache.spots;
  // Collapse concurrent callers onto one request.
  if (!cache.inflight) {
    cache.inflight = fetchSpots()
      .then(spots => {
        cache = { at: Date.now(), spots, inflight: null };
        return spots;
      })
      .catch(err => {
        cache.inflight = null;
        throw err;
      });
  }
  return cache.inflight;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'spots') return false;
  getSpots()
    .then(spots => sendResponse({ ok: true, spots }))
    // Failures are reported, never swallowed (NFR-3.1).
    .catch(err => sendResponse({ ok: false, error: String(err) }));
  return true; // keep the message channel open for the async reply
});
