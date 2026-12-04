// QSY, LOG, the row highlight and the scan on pota.app's spot list.
//
// Deliberately small. The site already does much of what an extension might add - the
// never-hunted highlight and filter, the activator's comment, the region, hiding a spot
// once re-spotted - so this adds only what it lacks: tuning the radio, logging the contact
// through the local connector, the highlight, and the scan. What those controls DO is in
// actions.js and scanner.js; this file is about finding the spots and putting the
// controls on them. (The previous pota.app, before 2026-10, had a script of its own with
// annotations; it is in the git history.)
//
// The site renders spots from a live list and re-uses elements as it re-sorts, so:
//  - a control never trusts what it was drawn for; the row is re-read when it is pressed
//    and must still show the same activation (verifyRow);
//  - the frequency cell belongs to the site, so its listener captures the ROW and
//    resolves the spot from the feed at click time;
//  - our nodes are re-asserted on every pass, and rebuilt only when the spot changes.

(() => {
  'use strict';

  const A = self.PHH_ADAPTER;
  const HEARTBEAT_MS = 1_000;
  const REFRESH_MS = 30_000;

  let settings = self.PHH_SETTINGS.DEFAULTS;
  let settingsGen = 0;
  let connector = { state: 'unknown' };
  let lastSpots = [];
  let lastRefresh = 0;
  let container = null;
  let observer = null;
  let pending = false;
  let dead = false;
  const timers = [];

  // The spot being worked. The list re-sorts under the operator while they hunt, so the
  // highlight follows the activation, not the element: held as the activator|reference
  // key and re-asserted on every pass. Set by clicking the spot or by a successful QSY,
  // cleared by clicking it again or by logging it.
  let selectedKey = null;

  const key = (activator, reference) => `${activator}|${reference}`;
  const keyOf = spot => ({ activator: String(spot.activator).toUpperCase(),
                           reference: String(spot.reference).toUpperCase() });

  const wanted = () => settings.enableQsy || settings.enableLogging || settings.enableScan;

  // --- reaching the worker ---------------------------------------------------

  // Reloading, updating or disabling the extension orphans any content script already
  // injected into an open tab: chrome.runtime is severed and sendMessage throws
  // "Extension context invalidated". chrome.runtime.id going undefined is the signal.
  function contextAlive() {
    try { return !!chrome.runtime?.id; } catch { return false; }
  }

  // An orphaned script cannot update its controls, and rows keep changing underneath
  // them, so everything we added is removed rather than left to describe the wrong spot.
  function shutdown(why) {
    if (dead) return;
    dead = true;
    for (const t of timers) clearInterval(t);
    timers.length = 0;
    observer?.disconnect();
    scanner.destroy();
    try { clearAll(); } catch { /* the page may be tearing down too */ }
    console.info(`[PHH] stopped: ${why}. Reload the page to resume.`);
  }

  function ask(message) {
    return new Promise(resolve => {
      if (dead) return resolve(null);
      if (!contextAlive()) { shutdown('extension was reloaded'); return resolve(null); }
      try {
        chrome.runtime.sendMessage(message, res => {
          if (chrome.runtime.lastError) {
            const msg = chrome.runtime.lastError.message || '';
            if (/context invalidated|Receiving end does not exist/i.test(msg)) shutdown(msg);
            else console.warn('[PHH] worker unreachable:', msg);
            return resolve(null);
          }
          resolve(res);
        });
      } catch (err) {
        shutdown(String(err.message || err));
        resolve(null);
      }
    });
  }

  const actions = self.PHH_ACTIONS.create({
    ask, settings: () => settings, connector: () => connector
  });

  // The scan walks the spots as rendered, top to bottom, whichever view is showing.
  function scanPairsInOrder() {
    if (!container) return [];
    const out = [];
    for (const row of A.findRows(container)) {
      const got = A.extract(row);
      if (got) out.push({ activator: got.activator, reference: got.reference });
    }
    return out;
  }

  function scanRowFor(pair) {
    if (!container) return null;
    const want = PHH_SCAN.keyOf(pair);
    return A.findRows(container).find(r => {
      const got = A.extract(r);
      return got && PHH_SCAN.keyOf(got) === want;
    }) || null;
  }

  const scanner = self.PHH_SCANNER.create({
    ask, settings: () => settings, spots: () => lastSpots,
    qsyAvailability: actions.qsyAvailability, pairsInOrder: scanPairsInOrder,
    findRow: scanRowFor, schedule: () => schedule(), isDead: () => dead,
  });

  // --- the controls ------------------------------------------------------------

  function clearAll() {
    for (const n of document.querySelectorAll('td.phh-cell, .phh-card-cell')) n.remove();
    for (const n of document.querySelectorAll('.phh-freq')) {
      n.classList.remove('phh-freq');
      n.removeAttribute('title');
    }
    for (const r of document.querySelectorAll('[data-spot-activator]')) delete r.__phhStamp;
    for (const n of document.querySelectorAll('.phh-selected')) n.classList.remove('phh-selected');
    for (const n of document.querySelectorAll('.phh-scanning')) n.classList.remove('phh-scanning');
  }

  // --- the highlight -------------------------------------------------------------

  function markSelected(row, got) {
    A.highlightTarget(row).classList.toggle('phh-selected',
      !!selectedKey && !!got && key(got.activator, got.reference) === selectedKey);
  }

  function selectKey(k) {
    selectedKey = k;
    // Painted now rather than on the next frame, so the click feels immediate.
    if (container) for (const r of A.findRows(container)) markSelected(r, A.extract(r));
  }

  // Clicks on anything interactive are left alone: links, buttons, the activator's
  // statistics menu (role=button), the park chip, our own controls. So is a drag that
  // selected text.
  function onSpotClick(ev) {
    if (dead || !container || ev.button !== 0 || !wanted()) return;
    const t = ev.target;
    if (!(t instanceof Element) || !container.contains(t)) return;
    if (t.closest('a, button, input, select, textarea, label, [role="button"], .phh-cell, .phh-card-cell')) return;
    if (String(getSelection?.() || '').trim()) return;
    const row = t.closest('[data-spot-activator]');
    const got = row && A.extract(row);
    if (!got) return;
    const k = key(got.activator, got.reference);
    selectKey(selectedKey === k ? null : k);
  }

  function verifyRow(row, want) {
    const got = A.extract(row);
    if (!got) return { ok: false, why: 'That spot is no longer readable. Try again from the list.' };
    if (got.activator !== want.activator || got.reference !== want.reference) {
      return {
        ok: false,
        why: `That spot now shows ${got.activator} at ${got.reference}, not ` +
             `${want.activator} at ${want.reference}. Nothing was done — try again from the list.`
      };
    }
    return { ok: true };
  }

  // Keyed on activator + reference, NOT spotId. spotId reflects the most recent spot for
  // an activation and changes every time anyone re-spots it, so it does not survive
  // between fetches.
  function spotForRow(row) {
    const got = A.extract(row);
    if (!got) return null;
    return lastSpots.find(s => s.activator?.toUpperCase() === got.activator
                            && s.reference?.toUpperCase() === got.reference) || null;
  }

  async function qsyTo(row, spot, report) {
    scanner.manualTune();
    const check = verifyRow(row, keyOf(spot));
    if (!check.ok) { report.flash({ cls: 'bad', glyph: '?', message: check.why }); return; }
    const r = await actions.tune(spot, report);
    // Tuning to a spot means working it: always set, never toggled, and only once the
    // radio has actually gone there.
    if (r?.state === 'tuned') selectKey(key(keyOf(spot).activator, keyOf(spot).reference));
  }

  // Rebuilt wholesale when the spot changes, never patched: a stale control would sit
  // there looking authoritative while describing a different spot.
  function annotate(row, spot) {
    const holder = A.mount(row);
    let el = holder.querySelector('.phh-badge');
    if (!el) {
      el = document.createElement('span');
      el.className = 'phh-badge';
      holder.appendChild(el);
    }
    el.textContent = '';
    const band = PHH_BANDS.bandFor(spot.frequency);

    if (settings.enableQsy) {
      const q = document.createElement('button');
      const can = actions.qsyAvailability();
      q.className = 'phh-chip phh-qsy' + (band || !can.ok ? '' : ' phh-warn');
      q.textContent = 'QSY';
      q.disabled = !can.ok;
      q.title = can.ok ? actions.tuneTitle(spot, band) : can.why;
      q.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        qsyTo(row, spot, actions.buttonReporter(q));
      });
      el.append(q);
    }

    if (settings.enableLogging) {
      const b = document.createElement('button');
      const can = actions.logAvailability();
      b.className = 'phh-chip phh-log';
      b.textContent = 'LOG';
      b.disabled = !can.ok;
      b.title = can.ok ? `Log a contact with ${spot.activator} at ${spot.reference}` : can.why;
      b.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const check = verifyRow(row, keyOf(spot));
        if (!check.ok) { actions.flashButton(b, 'bad', '?', check.why); return; }
        actions.openLog(spot, b, {
          // Logged: this one is done. Only if it is still the highlighted spot - another
          // may have been picked while the form was open.
          onLogged(record) {
            const k = keyOf(record);
            if (selectedKey === key(k.activator, k.reference)) selectKey(null);
          }
        });
      });
      el.append(b);
    }
  }

  // Tuning by clicking the frequency the site shows: it does not move from row to row,
  // and it is already what the operator is reading when deciding whether to tune.
  //
  // ⚠ This element belongs to the SITE. We never rebuild it, so unlike our controls it is
  // NOT replaced when the row changes identity - and rows are reused and repopulated
  // continuously. A handler closing over a spot would therefore go stale silently and
  // tune to a station the operator never chose. What is captured is the ROW; the
  // activation is resolved from the feed at the moment of the click. The frequency is
  // never read from the cell's text either: the feed is the source of truth (DR-5.2).
  function bindFrequency(row, spot) {
    const cell = A.frequencyCell(row);
    if (!cell) return;
    if (!cell.__phhFreqBound) {
      cell.__phhFreqBound = true;
      cell.addEventListener('click', ev => {
        if (!cell.classList.contains('phh-freq')) return;
        ev.preventDefault();
        ev.stopPropagation();
        const current = spotForRow(row);
        if (!current) {
          actions.cellReporter(cell).flash({ cls: 'bad',
            message: 'That spot is no longer in the spot list.' });
          return;
        }
        qsyTo(row, current, actions.cellReporter(cell));
      });
    }
    const can = actions.qsyAvailability();
    cell.classList.toggle('phh-freq', can.ok);
    if (can.ok) cell.title = actions.tuneTitle(spot, PHH_BANDS.bandFor(spot.frequency));
    else cell.removeAttribute('title');
  }

  // --- matching rows to the feed -----------------------------------------------

  function observe() {
    if (container) observer.observe(container, { childList: true, subtree: true, characterData: true });
  }

  function pass() {
    if (dead) return;
    if (!wanted()) return;
    if (!container?.isConnected) return;
    if (!lastSpots.length) return;

    const index = new Map();
    for (const s of lastSpots) index.set(key(s.activator?.toUpperCase(), s.reference?.toUpperCase()), s);

    observer.disconnect();          // our own insertions would re-trigger it
    try {
      for (const row of A.findRows(container)) {
        const got = A.extract(row);
        // Before any skip: a re-used element that now shows another spot must lose it.
        markSelected(row, got);
        scanner.mark(A.highlightTarget(row), got);
        if (!got) continue;
        const spot = index.get(key(got.activator, got.reference));
        if (!spot) continue;

        A.mount(row);               // re-asserted every pass: the site may move our node
        bindFrequency(row, spot);

        const stamp = `${got.activator}|${got.reference}|${spot.spotId}:${settingsGen}`;
        if (row.__phhStamp === stamp) continue;
        row.__phhStamp = stamp;
        annotate(row, spot);
      }
    } finally {
      observe();
    }
  }

  function schedule() {
    if (pending || dead) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; pass(); });
  }

  async function refresh() {
    const res = await ask({ type: 'spots' });
    if (!res) return;
    if (!res.ok) { console.warn('[PHH] spot fetch failed:', res.error); return; }
    lastSpots = res.spots;
    schedule();
  }

  function requestConnector() {
    if (!wanted()) return;
    ask({ type: 'connector' }).then(res => {
      if (!res?.ok) return;
      // The radios count too: QSY tooltips name the selected one.
      const sig = c => c.state + (c.capabilities || []).join() +
        (c.radios || []).map(r => r.id + ':' + r.name).join();
      const before = sig(connector);
      connector = res.status;
      const after = sig(connector);
      if (before !== after) { settingsGen++; scanner.connectorChanged(); schedule(); }
    });
  }

  // The hunter log. Nothing on this page reads it - the site marks and filters
  // never-hunted parks itself - but fetching it from here keeps the worker's copy current
  // for the options page (status, export) while the operator works the list. The worker
  // reads the site's own token when this one - the cookie copy, which the site lets go
  // stale - has expired.
  function requestHunted() {
    const { token, source } = self.PHH_ACTIONS.localToken();
    ask({ type: 'hunted', token, source }).then(res => {
      if (res?.ok && res.data.state !== 'ok') console.info(`[PHH] no hunter log: ${res.data.state}`);
    });
  }

  // Self-healing: the site routes without reloading, and #main-content's content is
  // replaced wholesale when it does, so the binding is re-checked every tick.
  function heartbeat() {
    if (dead) return;
    if (!contextAlive()) { shutdown('extension was reloaded'); return; }
    if (!wanted()) return;

    const c = A.findContainer();
    if (c !== container) {
      observer.disconnect();
      container = c;
      observe();
      schedule();
    }
    const now = Date.now();
    if (now - lastRefresh >= REFRESH_MS) { lastRefresh = now; refresh(); }
  }

  function applySettings(s) {
    const was = wanted();
    settings = s;
    settingsGen++;
    scanner.apply();
    if (!wanted()) { clearAll(); return; }
    if (!was) { connector = { state: 'unknown' }; requestConnector(); lastRefresh = 0; heartbeat(); }
    schedule();
  }

  // The worker asks an open tab for the token when a request starts somewhere with no
  // access to the page - the options page, for instance. Either site's tab can answer.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'getToken') return false;
    sendResponse(dead ? { token: null, source: null } : self.PHH_ACTIONS.localToken());
    return true;
  });

  observer = new MutationObserver(schedule);
  document.addEventListener('click', onSpotClick);

  self.PHH_SETTINGS.load().then(applySettings);
  self.PHH_SETTINGS.onChange(applySettings);

  requestConnector();
  timers.push(setInterval(requestConnector, 30_000));
  requestHunted();
  timers.push(setInterval(requestHunted, 5 * 60_000));
  timers.push(setInterval(heartbeat, HEARTBEAT_MS));
  heartbeat();

  console.log('[PHH] loaded: QSY, LOG, the row highlight and the scan.');
})();
