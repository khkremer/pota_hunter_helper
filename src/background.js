// Service worker: owns all network access and the only handling of the session token.
//
// Requests issued here with matching host_permissions are not subject to page CORS,
// which is why the feed is fetched from the worker rather than the content script.
//
// The session token is used and discarded here - never persisted, never logged. It
// arrives from the content script, which is the only thing that can read it; see the
// note above readToken for why the cookie store is not used.

importScripts('lib/jwt.js', 'lib/hunted.js', 'lib/settings.js', 'lib/bands.js',
              'lib/parks.js', 'lib/logqso.js', 'lib/qsy.js', 'lib/csv.js',
              'lib/proxy.js', 'lib/connector.js', 'lib/spot.js');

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
async function readToken(supplied, source) {
  if (supplied) return { token: supplied, source: source || 'page' };

  // Nothing supplied - the request came from somewhere with no access to the page,
  // such as the options page pressing Refresh. Ask an open pota.app tab instead.
  try {
    const tabs = await chrome.tabs.query({ url: 'https://pota.app/*' });
    for (const tab of tabs) {
      const res = await chrome.tabs.sendMessage(tab.id, { type: 'getToken' }).catch(() => null);
      if (res?.token) return { token: res.token, source: res.source || 'page' };
    }
  } catch { /* no tabs permission, or no tab is listening */ }
  return { token: null, source: null };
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

async function refreshHunted(supplied, suppliedSource) {
  const { token, source } = await readToken(supplied, suppliedSource);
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

async function getHunted({ force = false, token = null, source = null } = {}) {
  if (!force) {
    const { [HUNTED_KEY]: cached } = await chrome.storage.local.get(HUNTED_KEY);
    if (cached?.state === 'ok' && Date.now() - cached.updated < HUNTED_TTL_MS) return cached;
  }
  if (!huntedInflight) {
    huntedInflight = refreshHunted(token, source)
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

async function respot(msg) {
  const settings = await self.PHH_SETTINGS.load();
  if (!settings.enableRespot) return { state: 'disabled' };

  const { token } = await readToken(msg.token, msg.source);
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

  let res;
  try {
    res = await fetch(built.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: token,
                 accept: 'application/json, text/plain, */*' },
      body: JSON.stringify(built.body)
    });
  } catch (err) {
    return { state: 'unreachable', text: String(err.message || err) };
  }

  const result = self.PHH_SPOT.interpret(res.status, await res.text().catch(() => ''));
  if (result.state === 'spotted') {
    await chrome.storage.local.set({
      [RECENT_SPOTS_KEY]: self.PHH_SPOT.rememberSpot(recent, msg.spot.activator, msg.spot.reference)
    });
    // The reply is the whole refreshed list, so the spot cache can be updated for free.
    if (result.spots) spotCache = { at: Date.now(), spots: result.spots, inflight: null };
  }
  return { state: result.state, text: result.text, sent: built.body };
}

// --- messaging ---------------------------------------------------------------

const handlers = {
  spots: () => getSpots().then(spots => ({ ok: true, spots })),
  hunted: msg => getHunted({ force: !!msg.force, token: msg.token || null, source: msg.source || null })
            .then(data => ({ ok: true, data })),
  logQso: msg => logQso(msg).then(result => ({ ok: true, result })),
  qsy: msg => qsy(msg).then(result => ({ ok: true, result })),
  pingProxy: () => pingProxy().then(result => ({ ok: true, result })),
  connector: msg => checkConnector({ force: !!msg.force }).then(status => ({ ok: true, status })),
  respot: msg => respot(msg).then(result => ({ ok: true, result }))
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
