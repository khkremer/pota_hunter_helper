// Service worker: owns all network access and the only handling of the session token.
//
// Requests issued here with matching host_permissions are not subject to page CORS,
// which is why the feed is fetched from the worker rather than the content script.
//
// The session token is used and discarded here - never persisted, never logged. It
// arrives from the content script, which is the only thing that can read it; see the
// note above readToken for why the cookie store is not used.

importScripts('lib/jwt.js', 'lib/hunted.js', 'lib/settings.js', 'lib/bands.js',
              'lib/parks.js', 'lib/spotinfo.js', 'lib/logqso.js', 'lib/qsy.js', 'lib/csv.js',
              'lib/proxy.js', 'lib/connector.js', 'lib/spot.js', 'lib/antenna.js');

const SPOTS_URL = 'https://api.pota.app/v1/spots';
const HUNTED_PARKS_URL = 'https://api.pota.app/user/stats/hunter/park';
const HUNTED_LOCATIONS_URL = 'https://api.pota.app/user/award/progress/hunter/allrefs';
const LOGBOOK_URL = 'https://api.pota.app/user/logbook';

// The site polls at roughly this cadence; going faster would gain nothing and cost the
// API (DR-3.5). Best-effort only - MV3 may evict the worker at any time.
const SPOTS_CACHE_MS = 20_000;

// Personal award data changes slowly and is expensive to fetch, so half a day is ample
// (DR-3.1). Held in storage rather than memory because the worker gets evicted.
const HUNTED_TTL_MS = 12 * 60 * 60 * 1000;
const HUNTED_KEY = 'huntedCache';
const RECENT_SPOTS_KEY = 'recentSpots';

let spotCache = { at: 0, spots: null, inflight: null };
let huntedInflight = null;

// --- spots (public, no token needed) -----------------------------------------

// ⚠ The feed is served `cache-control: public, immutable, max-age=60`. `immutable` means
// the browser answers from its own HTTP cache for a minute WITHOUT revalidating, and the
// extension polls this very URL every 20 s, so a warm entry is essentially always there.
//
// For ordinary polling that is a courtesy to the API and exactly what we want. For
// confirming a spot it is fatal: the cached copy necessarily predates the spot being
// confirmed, so confirmation could not succeed however correct its matching was. Bypassing
// getSpots() - which the confirmation path already did - is not enough, because the cache
// that mattered was one layer further down.
async function fetchSpots({ bypassCache = false } = {}) {
  const res = await fetch(SPOTS_URL, {
    headers: { accept: 'application/json' },
    cache: bypassCache ? 'no-store' : 'default'
  });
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

// --- activator's name (public, no token needed) ----------------------------
//
// The log form wants the operator's name so the hunter can address them when they
// reply. It is not in the spot feed; POTA's public profile endpoint carries it.
//
// The endpoint is keyed on a bare callsign, so a compound spot (LA/PA2WLE/P) has to be
// reduced to its base first - the slashed form 404s. Names do not change, so the lookup
// is cached for the life of the worker, including a miss (empty string) so an
// unregistered call is not re-fetched on every form open.
const activatorNameCache = new Map();   // BASE CALL -> name, or '' for "looked up, none"

async function activatorName(call) {
  const base = self.PHH_SPOTINFO.base(String(call || '')).toUpperCase();
  if (!base) return '';
  if (activatorNameCache.has(base)) return activatorNameCache.get(base);

  try {
    const res = await fetch(`https://api.pota.app/stats/user/${encodeURIComponent(base)}`,
                            { headers: { accept: 'application/json' } });
    // 404 is a definite "no such callsign" and worth caching; anything else may be
    // transient, so it is left uncached to be retried next time.
    if (res.status === 404) { activatorNameCache.set(base, ''); return ''; }
    if (!res.ok) return '';
    const data = await res.json().catch(() => null);
    const name = typeof data?.name === 'string' ? data.name.trim() : '';
    activatorNameCache.set(base, name);
    return name;
  } catch {
    return '';
  }
}

// --- session token -----------------------------------------------------------

// Read fresh on every use, never held anywhere.
//
// No refresh flow is implemented, and this is now verified rather than assumed: the
// token was observed renewing itself the moment its countdown reached zero. The site
// must do this - its own API calls would fail otherwise - and it writes the new token
// back to the same cookie, so re-reading picks it up for free. That avoids implementing
// Cognito InitiateAuth, avoids a host permission for the Cognito endpoint, and means the
// refresh token is never touched at all.
//
// Renewal is lazy, at expiry rather than ahead of it, so there is a brief window where
// the cookie holds a dead token. It is handled by not caching failures: only a
// successful result is stored, so the retry a few minutes later succeeds once the site
// has polled. With a twelve-hour cache the extension needs a live token about twice a
// day, making that window very unlikely to be hit at all.
//
// The token is supplied by the content script, which reads it from the page.
//
// It is a cookie, but the chrome.cookies API cannot see it here. Verified:
// chrome.permissions.getAll() confirmed the "cookies" permission and both host origins
// were granted, and getAll({}) still returned an empty array - while document.cookie in
// the same page listed the Cognito keys plainly. Partitioned cookies are the likely
// cause, since that API skips them without a partitionKey.
//
// Hence no "cookies" permission is requested: it would grant read access to every
// cookie on these origins and return nothing usable (NFR-1.2). The content script
// reads document.cookie instead, which needs no permission beyond running there.
//
// The token therefore transits page context, which DR-1.4 preferred to avoid. The
// cookie is not HttpOnly and any script on the page can already read it, so this
// exposes nothing new. It is still never persisted here and never logged.
//
// next.pota.app (beta) is the exception to "the cookie is current". Measured 2026-10-18:
// the cookie's idToken had expired 46 hours earlier while the page's own Pinia store
// (user.token) held one valid for another 53 minutes. The beta renews the session every
// minute (refreshAuthToken -> userStore.updateAuthToken) and keeps the fresh idToken in
// the store - which is what it sends as its own Authorization header - but that renewal
// does not reach the cookie. So when the cookie's copy is dead, the tab the request came
// from is asked for its store's copy (storeToken). The current site has no such store
// and is never affected: a live cookie token is used without asking.
//
// tabId is the tab the request came from, when there is one.
async function readToken(supplied, source, tabId) {
  const live = t => t && !self.PHH_JWT.isExpired(t);
  if (live(supplied)) return { token: supplied, source: source || 'page' };

  if (tabId != null) {
    const t = await storeToken(tabId);
    if (live(t)) return { token: t, source: 'page store' };
  }
  // Dead, and nothing better on offer: returned anyway, so the caller reports it as
  // expired rather than as signed out - which would send the operator to sign in.
  if (supplied) return { token: supplied, source: source || 'page' };

  // Nothing supplied - the request came from somewhere with no access to the page,
  // such as the options page pressing Refresh. Ask the open pota.app tabs instead, and
  // prefer a live token from any of them over a dead one from the first.
  let fallback = null;
  try {
    const tabs = await chrome.tabs.query({ url: ['https://pota.app/*', 'https://next.pota.app/*'] });
    for (const tab of tabs) {
      const res = await chrome.tabs.sendMessage(tab.id, { type: 'getToken' }).catch(() => null);
      if (live(res?.token)) return { token: res.token, source: res.source || 'page' };
      const t = await storeToken(tab.id);
      if (live(t)) return { token: t, source: 'page store' };
      fallback ||= res?.token ? { token: res.token, source: res.source || 'page' } : null;
    }
  } catch { /* no tabs permission, or no tab is listening */ }
  return fallback || { token: null, source: null };
}

// The idToken next.pota.app keeps in its own Pinia store, read in the page's world (a
// content script cannot see the page's objects). Not an API - reverse-engineered from
// the beta's bundle - so any failure is just "no token here", and on the current site,
// which has no Pinia, the answer is always null.
async function storeToken(tabId) {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        try {
          const pinia = document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$pinia;
          const t = pinia?._s?.get('user')?.token;
          return typeof t === 'string' ? t : null;
        } catch { return null; }
      }
    });
    return typeof res?.result === 'string' ? res.result : null;
  } catch {
    return null;    // tab gone, no permission for it, or not a page we can script
  }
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

async function refreshHunted(supplied, suppliedSource, tabId) {
  const { token, source } = await readToken(supplied, suppliedSource, tabId);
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

async function getHunted({ force = false, token = null, source = null, tabId = null } = {}) {
  if (!force) {
    const { [HUNTED_KEY]: cached } = await chrome.storage.local.get(HUNTED_KEY);
    if (cached?.state === 'ok' && Date.now() - cached.updated < HUNTED_TTL_MS) return cached;
  }
  if (!huntedInflight) {
    huntedInflight = refreshHunted(token, source, tabId)
      .then(async result => {
        huntedInflight = null;
        if (result.state === 'ok') await chrome.storage.local.set({ [HUNTED_KEY]: result });
        return result;
      })
      .catch(err => {
        huntedInflight = null;
        // Each of these needs something different from the user, so they must not
        // collapse into one message (NFR-3.2).
        const state = err.auth ? 'expired' : 'error';
        return { state, error: String(err.message || err) };
      });
  }
  return huntedInflight;
}

// --- logging to the local proxy ----------------------------------------------

// Every call names its own interpreter. Logging and rig control speak to the same
// connector but read its replies differently - "OK" means logged for one and tuned for
// the other, and only rig control distinguishes a 400 rejection from a 500 failure.
const callProxy = (url, interpret, body) =>
  self.PHH_PROXY.callProxy(url, interpret, undefined, body);

async function logQso(msg) {
  const settings = await self.PHH_SETTINGS.load();
  if (!settings.enableLogging) return { state: 'disabled' };

  const built = self.PHH_CONNECTOR.buildQso(msg.spot, msg.input, settings);
  // Nothing is sent if the record does not survive validation: a wrong contact is a
  // permanent entry in an awards submission (FR-5.10).
  if (built.problems) return { state: 'invalid', problems: built.problems };

  const result = await callProxy(built.url, self.PHH_CONNECTOR.interpretQso, built.body);
  if (result.state === 'unreachable' || result.state === 'too-old') checkConnector({ force: true });
  // Remember the power for the next contact, but only once one has actually been made.
  if (result.state === 'logged' && String(msg.input.txPower || '').trim()) {
    await self.PHH_SETTINGS.save({ lastTxPower: String(msg.input.txPower).trim() });
  }
  return result;
}

async function qsy(msg) {
  const settings = await self.PHH_SETTINGS.load();
  if (!settings.enableQsy) return { state: 'disabled' };

  const built = self.PHH_CONNECTOR.buildQsy(msg.spot, settings);
  if (built.problems) return { state: 'invalid', problems: built.problems };

  const result = await callProxy(built.url, self.PHH_CONNECTOR.interpretQsy, built.body);
  if (result.state === 'unreachable' || result.state === 'too-old') checkConnector({ force: true });
  // Echo what was actually asked for, so a wrong outcome can be traced to the request
  // rather than guessed at.
  return { hz: built.body.frequencyHz, mode: built.body.mode, band: built.band, ...result };
}

// Asks the connector what it is and what it can do, so a version mismatch reports
// itself plainly rather than as a mystery failure at the moment of use.
async function pingProxy() {
  const settings = await self.PHH_SETTINGS.load();
  return callProxy(self.PHH_CONNECTOR.healthUrl(settings), self.PHH_CONNECTOR.interpretHealth);
}

// --- antenna switch (Node-RED) ---------------------------------------------
//
// A GET for the current position and a POST to set it. Both go through the worker for
// the same reason every other request does: host permissions here exempt it from page
// CORS, and the Node-RED flow sends none. The content control never fetches - it only
// messages these.

async function antennaStatus() {
  const settings = await self.PHH_SETTINGS.load();
  if (!settings.enableAntenna) return { state: 'disabled' };
  return callProxy(self.PHH_ANTENNA.statusUrl(settings), self.PHH_ANTENNA.interpretStatus);
}

// The options page's "Test connection", which must work before the control is switched
// on - the same way pingProxy does not gate on enableLogging/enableQsy.
async function pingAntenna() {
  const settings = await self.PHH_SETTINGS.load();
  return callProxy(self.PHH_ANTENNA.statusUrl(settings), self.PHH_ANTENNA.interpretStatus);
}

async function antennaSelect(msg) {
  const settings = await self.PHH_SETTINGS.load();
  if (!settings.enableAntenna) return { state: 'disabled' };
  const position = Number(msg.position);
  if (!Number.isInteger(position) || position < 0 || position > 3) {
    return { state: 'invalid', text: `no such antenna position: ${msg.position}` };
  }
  const result = await callProxy(self.PHH_ANTENNA.selectUrl(settings),
                                 self.PHH_ANTENNA.interpretSelect,
                                 self.PHH_ANTENNA.selectBody(position));
  // Echo the position asked for so the caller can confirm against it, and never trust
  // the POST reply as the new state - the relay switches after the 200 goes out.
  return { ...result, position };
}

// --- is the connector there? -------------------------------------------------
//
// Polled so the controls can be disabled while it is down, rather than looking
// available and failing when pressed. A connector is a separate program on the
// operator's machine: it can be stopped, crash, or be restarted at any moment.

const CONNECTOR_TTL_MS = 30_000;
let connectorStatus = { state: 'unknown', at: 0 };

async function checkConnector({ force = false } = {}) {
  const settings = await self.PHH_SETTINGS.load();

  // Nothing to check, and no reason to knock on a port every half minute.
  if (!settings.enableLogging && !settings.enableQsy) {
    connectorStatus = { state: 'off', at: Date.now() };
    return connectorStatus;
  }
  if (!force && Date.now() - connectorStatus.at < CONNECTOR_TTL_MS) return connectorStatus;

  const health = await callProxy(self.PHH_CONNECTOR.healthUrl(settings),
                                 self.PHH_CONNECTOR.interpretHealth);
  connectorStatus = { ...health, at: Date.now() };
  return connectorStatus;
}

// --- exporting the hunter log ------------------------------------------------

// Page size the API honours: asking for 500 returns 100 regardless.
const LOG_PAGE_SIZE = 100;
// Fetched in small batches. Sequential would take minutes over ~230 pages; all at once
// would be inconsiderate to an undocumented API (DR-3.5).
const LOG_BATCH = 10;

// Streamed over a port rather than returned from a message, so the ~230 requests can
// report progress. The result is handed back and discarded - never cached. The logbook
// is ~11.7 MB and DR-3.2 exists to keep it out of storage; exporting is not caching.
async function exportHunterLog(port) {
  const say = msg => { try { port.postMessage(msg); } catch { /* page closed */ } };

  const page = (n, token) => fetchAuthed(
    `${LOGBOOK_URL}?hunterOnly=1&page=${n}&size=${LOG_PAGE_SIZE}`, token);

  try {
    // Re-read before every batch. The token lasts an hour and the site renews it in
    // place, so picking it up afresh makes expiry during a long export a non-issue
    // rather than something to detect and recover from.
    let { token } = await readToken(null);
    if (!token) return say({ state: 'signed-out' });

    const first = await page(1, token);
    const total = first.count || 0;
    if (!total) return say({ state: 'empty' });

    let rows = first.entries || [];
    const pages = Math.ceil(total / LOG_PAGE_SIZE);
    say({ state: 'progress', fetched: rows.length, total });

    for (let p = 2; p <= pages; p += LOG_BATCH) {
      ({ token } = await readToken(null));
      if (!token) return say({ state: 'expired' });

      const batch = [];
      for (let q = p; q < p + LOG_BATCH && q <= pages; q++) batch.push(page(q, token));
      for (const result of await Promise.all(batch)) rows = rows.concat(result.entries || []);
      say({ state: 'progress', fetched: rows.length, total });
    }

    // ISO 8601 keeps the T; spreadsheets generally do not recognise it as a timestamp.
    for (const r of rows) {
      if (typeof r.qsoDateTime === 'string') r.qsoDateTime = r.qsoDateTime.replace('T', ' ');
    }

    const callsign = self.PHH_JWT.decodePayload(token)?.['pota:callsign'] || 'log';
    say({
      state: 'done',
      count: rows.length,
      callsign,
      csv: self.PHH_CSV.BOM + self.PHH_CSV.toCsv(rows)
    });
  } catch (err) {
    say({ state: err.auth ? 'expired' : 'error', error: String(err.message || err) });
  }
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name === 'exportHunterLog') exportHunterLog(port);
});

// --- re-spotting (the one write to POTA) -------------------------------------
//
// A spot is public: other hunters act on it and it lands on the activator's record.
// So it is never a side effect of logging - the operator asks for it, per contact,
// having seen exactly what will be sent.

// A fetch is not an extension API call, so it does not reset the service worker's idle
// timer. Chromium can therefore shut the worker down with a request still in flight,
// losing the reply - which surfaces in the page as "The message port closed before a
// response was received". Touching an extension API on an interval holds the worker up
// until the request settles.
//
// This bites here and not on logging because the POST to /spot is the heaviest call the
// extension makes: POTA answers it with the whole refreshed spot list, while the
// connector is on localhost and replies at once. Reported in Vivaldi.
const IDLE_RESET_MS = 20_000;

// Bounded so the request always settles rather than hanging until the worker is
// reclaimed. Generous: exceeding it is reported as unknown, not as failure.
const SPOT_TIMEOUT_MS = 25_000;

// How long to wait before looking a second time for a spot that was not in the feed on
// the first look. Short: the log form is waiting on the answer.
const CONFIRM_RETRY_MS = 3_000;

function holdWorkerUp() {
  const id = setInterval(() => {
    try { chrome.runtime.getPlatformInfo().catch(() => {}); } catch { /* shutting down */ }
  }, IDLE_RESET_MS);
  return () => clearInterval(id);
}

// ===========================================================================
// msg.forceUnresolved - the developer self-test's hook into respot().
// ===========================================================================
//
// Why it exists: the worker being reclaimed mid-request cannot be reproduced from the
// test suite, so the code that recovers from it is otherwise never run. That is exactly
// where every browser-side defect in this extension has been found - and where the last
// one was, an HTTP cache no test can see. See SHOW_SELF_TEST in options.js.
//
// What it does: lets the POST complete normally - the spot really does go out - and then
// throws the reply away, which is precisely what happens when the worker is reclaimed.
// The caller must then confirm against the public feed.
//
// Expected result: "PASS - spot went out as <call> and was confirmed in the feed."
// Anything else means the safety net itself is broken.
//
// It is asked for PER CALL, by the self-test alone, and is not a global switch. It was
// one, left on, and every ordinary re-spot went down the unresolved path for days - which
// is how the confirmation defect showed up as "my spots are never confirmed" rather than
// as a self-test failure. A test mode that ordinary use can wander into is the wrong
// shape, however loudly it announces itself.

async function respot(msg, sender) {
  const settings = await self.PHH_SETTINGS.load();
  if (!settings.enableRespot) return { state: 'disabled' };

  const { token } = await readToken(msg.token, msg.source, sender?.tab?.id);
  if (!token) return { state: 'signed-out' };
  if (self.PHH_JWT.isExpired(token)) return { state: 'expired' };

  // The spotter is whoever the session belongs to. Taking it from the token rather than
  // a setting means a spot cannot be attributed to a callsign that is not yours.
  const spotter = self.PHH_JWT.decodePayload(token)?.['pota:callsign'];

  const { [RECENT_SPOTS_KEY]: recent = {} } = await chrome.storage.local.get(RECENT_SPOTS_KEY);
  if (self.PHH_SPOT.spottedRecently(recent, msg.spot.activator, msg.spot.reference)) {
    return { state: 'too-soon' };
  }

  const built = self.PHH_SPOT.buildSpot({ ...msg.spot, spotter }, self.PHH_BANDS.bandFor);
  if (built.problems) return { state: 'invalid', problems: built.problems };

  // Recorded before the request goes out rather than after it succeeds. If the reply
  // never arrives the spot may still have landed, and this guard is exactly what stops a
  // second one going out on top of it. Rolled back below on a definite refusal, so a
  // spot POTA actually rejected can be retried without waiting out the window.
  await chrome.storage.local.set({
    [RECENT_SPOTS_KEY]: self.PHH_SPOT.rememberSpot(recent, msg.spot.activator, msg.spot.reference)
  });
  const rollBack = () => chrome.storage.local.set({ [RECENT_SPOTS_KEY]: recent });

  const release = holdWorkerUp();
  try {
    let res;
    try {
      res = await fetch(built.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', authorization: token,
                   accept: 'application/json, text/plain, */*' },
        body: JSON.stringify(built.body),
        signal: AbortSignal.timeout(SPOT_TIMEOUT_MS)
      });
    } catch (err) {
      // A timeout is not a failure. The request may well have been delivered and only
      // the reply lost, so this must not be reported as "not spotted" - that invites a
      // duplicate. The guard stays set and the caller confirms against the feed.
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        return { state: 'unknown', sent: built.body };
      }
      // Never left the machine: nothing was spotted, so let it be retried.
      await rollBack();
      return { state: 'unreachable', text: String(err.message || err) };
    }

    const result = self.PHH_SPOT.interpret(res.status, await res.text().catch(() => ''));

    // Best-effort mirror of what pota.app's own respot dialog does on success: tell the
    // live page's own Vuex store the spot is hunted, so its own reactive spot list hides
    // it exactly the way a manual respot through pota.app itself would. A failure here
    // (pota.app's internals changed, tab closed mid-request) must never affect the respot
    // result below - it's a UI nicety layered on a respot that has already landed.
    if (result.state === 'spotted' && sender?.tab?.id != null) {
      markHuntedOnPage(sender.tab.id, {
        activator: built.body.activator,
        reference: built.body.reference,
        mode: built.body.mode,
        frequency: built.body.frequency
      }).catch(err => console.warn('[PHH] session-hunted page mark failed:', err));
    }

    // Only the self-test sets this - see the note above.
    // The spot has already landed at this point; only the reply is being discarded, so
    // the caller is forced down the same path as a worker that was reclaimed mid-request.
    if (msg.forceUnresolved && result.state === 'spotted') {
      console.warn('[PHH] TEST MODE: spot went out, reply discarded on purpose. ' +
                   'The confirmation path should now run and find it in the feed.');
      return { state: 'unknown', sent: built.body };
    }

    // The reply carries a spot list, but deliberately NOT into spotCache: it is the
    // unaggregated shape, without the hunterLast*/activatorLast* fields that /v1/spots
    // carries and the content script reads. Seeding the cache from it silently dropped
    // activatorLastComments from every row until the cache expired.
    if (result.state !== 'spotted') await rollBack();
    return { state: result.state, text: result.text, sent: built.body };
  } finally {
    release();
  }
}

// Dispatches pota.app's own `addHunted` Vuex action directly on the live page, the same
// action its own respot dialog calls after a successful POST /spot. This is not a public
// API - it's reverse-engineered from pota.app's client bundle (see docs/SPOT_HUNTED.md) -
// so it's wrapped in try/catch on the page side: if pota.app's internals change, this
// silently stops working rather than throwing anywhere that matters.
//
// next.pota.app (beta) has the same action on its Pinia `spots` store instead of Vuex;
// its own spot form calls spotsStore.addHunted() with the same payload. Whichever store
// the page has is used.
async function markHuntedOnPage(tabId, payload) {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: (e) => {
      try {
        const app = document.querySelector('#app');
        const vuex = app?.__vue__?.$store;                                   // pota.app
        if (vuex) { vuex.dispatch('addHunted', e); return; }
        const pinia = app?.__vue_app__?.config?.globalProperties?.$pinia;    // next.pota.app
        pinia?._s?.get('spots')?.addHunted?.(e);
      } catch (_) {
        // pota.app's internal Vue/Vuex/Pinia structure may have changed; nothing to do here.
      }
    },
    args: [payload]
  });
}

// Answers "did my spot actually go out?" after an unresolved POST.
//
// Reads the public feed, so the only thing the token is needed for is knowing whose
// callsign to look for. Deliberately not getSpots(): a cached list can predate the spot
// being confirmed, which would report a spot that did land as missing.
async function confirmSpot(msg, sender) {
  const { token } = await readToken(msg.token, msg.source, sender?.tab?.id);
  const spotter = token ? self.PHH_JWT.decodePayload(token)?.['pota:callsign'] : null;

  // Read past the HTTP cache - see fetchSpots. Without this the answer is a copy of the
  // feed from up to a minute before the spot was sent, and "not visible" is guaranteed.
  const look = async () => {
    const spots = await fetchSpots({ bypassCache: true });
    spotCache = { at: Date.now(), spots, inflight: null };
    return self.PHH_SPOT.findRecent(spots, {
      activator: msg.spot.activator, reference: msg.spot.reference, spotter
    });
  };

  try {
    if (await look()) return { state: 'spotted', confirmed: true };
    // One more look before giving up. The feed is aggregated rather than written through,
    // so it can trail a write by a moment, and an edge cache can still hand back a copy up
    // to a minute old even on a no-store request. A couple of seconds here is cheaper than
    // telling the operator to go and check by hand.
    await new Promise(resolve => setTimeout(resolve, CONFIRM_RETRY_MS));
    if (await look()) return { state: 'spotted', confirmed: true };
  } catch (err) {
    return { state: 'unconfirmed', text: String(err.message || err) };
  }

  // Not finding it is NOT proof it never arrived, and this must never be reported as
  // one. The feed aggregates rather than listing spots, it can lag a moment behind a
  // write, and the activation may already have dropped off it. Claiming absence on this
  // evidence is what told the operator to re-send a spot that had plainly landed.
  //
  // The repeat guard set before the attempt deliberately stays: if the spot did go out, a
  // second one adds nothing, and the guard lapses on its own within a few minutes.
  return { state: 'unconfirmed' };
}

// ===========================================================================
// Developer self-test, reached only from the options page with SHOW_SELF_TEST on.
// ===========================================================================
//
// Runs the whole re-spot round trip on demand against K-TEST, POTA's designated test
// park, so the confirmation path can be exercised without waiting for a station to be
// audible and without putting a spot on a real activator's record.
//
// Asking respot() to force it, this returns 'unknown' after the spot has actually gone
// out, which is exactly what a worker reclaimed mid-request produces. confirmSpot() must
// then find it in the feed.
const TEST_REFERENCE = 'K-TEST';

async function testRespot() {
  const settings = await self.PHH_SETTINGS.load();
  if (!settings.enableRespot) {
    return { step: 'settings', state: 'disabled',
             note: 'Re-spotting is switched off above. Tick it, then try again.' };
  }

  // The options page cannot read the token itself; readToken falls back to asking an
  // open pota.app tab, which is why one has to be open and signed in.
  const { token } = await readToken(null);
  if (!token) {
    return { step: 'token', state: 'signed-out',
             note: 'Open pota.app in a tab, signed in, then try again.' };
  }
  const call = self.PHH_JWT.decodePayload(token)?.['pota:callsign'];
  if (!call) return { step: 'token', state: 'no-callsign', note: 'No callsign in the session token.' };

  // The repeat guard would refuse a second run within five minutes. A test needs to be
  // repeatable, so it clears its own entry - only ever for the test park.
  const { [RECENT_SPOTS_KEY]: recent = {} } = await chrome.storage.local.get(RECENT_SPOTS_KEY);
  delete recent[self.PHH_SPOT.repeatKey(call, TEST_REFERENCE)];
  await chrome.storage.local.set({ [RECENT_SPOTS_KEY]: recent });

  const spot = {
    activator: call, reference: TEST_REFERENCE,
    frequency: '7030', mode: 'CW',
    comments: 'POTA Hunter Helper self-test'
  };

  // The forcing lives here and nowhere else: only this call discards a good reply.
  const sent = await respot({ spot, token, forceUnresolved: true });
  if (sent.state !== 'unknown') {
    // The spot itself failed. Worth saying plainly rather than dressing up as a test
    // result - the confirmation path was never reached.
    return { step: 'respot', state: sent.state, text: sent.text,
             problems: sent.problems, forced: true };
  }

  const confirmed = await confirmSpot({ spot, token });
  return { step: 'confirm', state: confirmed.state, text: confirmed.text, callsign: call };
}

// --- messaging ---------------------------------------------------------------

const handlers = {
  spots: () => getSpots().then(spots => ({ ok: true, spots })),
  activatorName: msg => activatorName(msg.call).then(name => ({ ok: true, name })),
  hunted: (msg, sender) => getHunted({ force: !!msg.force, token: msg.token || null,
                                      source: msg.source || null, tabId: sender?.tab?.id ?? null })
            .then(data => ({ ok: true, data })),
  logQso: msg => logQso(msg).then(result => ({ ok: true, result })),
  qsy: msg => qsy(msg).then(result => ({ ok: true, result })),
  pingProxy: () => pingProxy().then(result => ({ ok: true, result })),
  connector: msg => checkConnector({ force: !!msg.force }).then(status => ({ ok: true, status })),
  antennaStatus: () => antennaStatus().then(result => ({ ok: true, result })),
  antennaSelect: msg => antennaSelect(msg).then(result => ({ ok: true, result })),
  pingAntenna: () => pingAntenna().then(result => ({ ok: true, result })),
  respot: (msg, sender) => respot(msg, sender).then(result => ({ ok: true, result })),
  confirmSpot: (msg, sender) => confirmSpot(msg, sender).then(result => ({ ok: true, result })),
  // Developer self-test; the options page is the only thing that can send this.
  testRespot: () => testRespot().then(result => ({ ok: true, result }))
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  handler(msg, sender)
    .then(sendResponse)
    // Failures are reported, never swallowed (NFR-3.1).
    .catch(err => sendResponse({ ok: false, error: String(err.message || err) }));
  return true; // keep the message channel open for the async reply
});
