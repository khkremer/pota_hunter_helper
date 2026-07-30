// Service worker: owns all network access and the only handling of the session token.
//
// Requests issued here with matching host_permissions are not subject to page CORS,
// which is why the feed is fetched from the worker rather than the content script.
//
// The token is used and discarded - never persisted, never logged. It is preferably
// read from the cookie store, which keeps it out of page context altogether (DR-1.4);
// when the site keeps it in localStorage instead, only a content script can reach it
// and it is passed in. That is not a loss: if it is in localStorage then page context
// already has it.

importScripts('lib/jwt.js', 'lib/hunted.js');

const SPOTS_URL = 'https://api.pota.app/v1/spots';
const HUNTED_PARKS_URL = 'https://api.pota.app/user/stats/hunter/park';
const HUNTED_LOCATIONS_URL = 'https://api.pota.app/user/award/progress/hunter/allrefs';

// The site polls at roughly this cadence; going faster would gain nothing and cost the
// API (DR-3.5). Best-effort only - MV3 may evict the worker at any time.
const SPOTS_CACHE_MS = 20_000;

// Personal award data changes slowly and is expensive to fetch, so half a day is ample
// (DR-3.1). Held in storage rather than memory because the worker gets evicted.
const HUNTED_TTL_MS = 12 * 60 * 60 * 1000;
const HUNTED_KEY = 'huntedCache';

// CognitoIdentityServiceProvider.<clientId>.<userSub>.idToken
const ID_TOKEN_COOKIE = /^CognitoIdentityServiceProvider\.[^.]+\.[^.]+\.idToken$/;

let spotCache = { at: 0, spots: null, inflight: null };
let huntedInflight = null;

// --- spots (public, no token needed) -----------------------------------------

async function fetchSpots() {
  const res = await fetch(SPOTS_URL, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`spot feed ${res.status} ${res.statusText}`);
  const spots = await res.json();
  if (!Array.isArray(spots)) throw new Error('spot feed did not return an array');
  return spots;
}

async function getSpots() {
  if (spotCache.spots && Date.now() - spotCache.at < SPOTS_CACHE_MS) return spotCache.spots;
  if (!spotCache.inflight) {
    spotCache.inflight = fetchSpots()
      .then(spots => { spotCache = { at: Date.now(), spots, inflight: null }; return spots; })
      .catch(err => { spotCache.inflight = null; throw err; });
  }
  return spotCache.inflight;
}

// --- session token -----------------------------------------------------------

// Read fresh on every use, never held anywhere.
//
// No refresh flow is implemented, deliberately: the site maintains its own session and
// writes the renewed token back to wherever it keeps it, so re-reading picks up the
// fresh one for free. That avoids implementing Cognito InitiateAuth, avoids a host
// permission for the Cognito endpoint, and means the refresh token is never touched at
// all. If the token is dead we simply do not fetch, and try again later.
//
// The token can live in either of two places, and which one is not ours to choose.
//
// amazon-cognito-identity-js defaults to localStorage, which a service worker cannot
// read; a cookie-backed store is opt-in. So the cookie is tried first - it keeps the
// token out of page context entirely (DR-1.4) - and a token supplied by the content
// script from localStorage is used only as a fallback.
async function readToken(supplied) {
  const fromCookie = await readCookieToken();
  if (fromCookie) return { token: fromCookie, source: 'cookie' };
  if (supplied) return { token: supplied, source: 'localStorage' };
  return { token: null, source: null };
}

async function readCookieToken() {
  if (!chrome.cookies) {
    const e = new Error('the "cookies" permission is not granted');
    e.permission = true;
    throw e;
  }

  // Try the URL form first, then fall back to the domain form. They are not
  // equivalent: the URL form returns only cookies that would be *sent* to that exact
  // URL, so it misses anything scoped to a subdomain or a narrower path.
  let cookies = await chrome.cookies.getAll({ url: 'https://pota.app' });
  let via = 'url';
  if (!cookies.some(c => ID_TOKEN_COOKIE.test(c.name))) {
    const byDomain = await chrome.cookies.getAll({ domain: 'pota.app' });
    if (byDomain.length > cookies.length) { cookies = byDomain; via = 'domain'; }
  }

  const c = cookies.find(x => ID_TOKEN_COOKIE.test(x.name));
  if (!c) {
    // Names only - never values.
    console.debug(`[PHH] no ID token cookie (${cookies.length} cookies visible via ${via})`);
    return null;
  }
  return c.value || null;
}

// --- hunted data (authenticated) ---------------------------------------------

async function fetchAuthed(url, token) {
  const res = await fetch(url, { headers: { authorization: token, accept: 'application/json' } });
  // A 403 from this API is ambiguous: the gateway returns it both for an unauthorised
  // request and for a route that does not exist. Only the body distinguishes them.
  if (res.status === 401 || res.status === 403) {
    const body = await res.text().catch(() => '');
    const err = new Error(/Missing Authentication Token/i.test(body)
      ? `no such route: ${url}` : 'not authorised');
    err.auth = true;
    throw err;
  }
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

async function refreshHunted(supplied) {
  const { token, source } = await readToken(supplied);
  if (!token) return { state: 'signed-out' };
  if (self.PHH_JWT.isExpired(token)) return { state: 'expired' };
  console.info(`[PHH] session token found in ${source}; ${self.PHH_JWT.secondsLeft(token)}s remaining`);

  const [parks, locations] = await Promise.all([
    fetchAuthed(HUNTED_PARKS_URL, token),
    fetchAuthed(HUNTED_LOCATIONS_URL, token)
  ]);

  // Project before storing: the park response is ~1 MB of records, to answer what is
  // really a set-membership question needing only the reference (DR-3.2a).
  return {
    state: 'ok',
    updated: Date.now(),
    parks: self.PHH_HUNTED.projectParks(parks),
    locations: self.PHH_HUNTED.projectLocations(locations)
  };
}

async function getHunted({ force = false, token = null } = {}) {
  if (!force) {
    const { [HUNTED_KEY]: cached } = await chrome.storage.local.get(HUNTED_KEY);
    if (cached?.state === 'ok' && Date.now() - cached.updated < HUNTED_TTL_MS) return cached;
  }
  if (!huntedInflight) {
    huntedInflight = refreshHunted(token)
      .then(async result => {
        huntedInflight = null;
        if (result.state === 'ok') await chrome.storage.local.set({ [HUNTED_KEY]: result });
        return result;
      })
      .catch(err => {
        huntedInflight = null;
        // Each of these needs something different from the user, so they must not
        // collapse into one message (NFR-3.2).
        const state = err.permission ? 'no-permission' : err.auth ? 'expired' : 'error';
        return { state, error: String(err.message || err) };
      });
  }
  return huntedInflight;
}

// --- messaging ---------------------------------------------------------------

const handlers = {
  spots: () => getSpots().then(spots => ({ ok: true, spots })),
  hunted: msg => getHunted({ force: !!msg.force, token: msg.token || null })
            .then(data => ({ ok: true, data }))
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  handler(msg)
    .then(sendResponse)
    // Failures are reported, never swallowed (NFR-3.1).
    .catch(err => sendResponse({ ok: false, error: String(err.message || err) }));
  return true; // keep the message channel open for the async reply
});
