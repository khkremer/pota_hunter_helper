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
  let settings = self.PHH_SETTINGS.DEFAULTS;
  // Bumped whenever settings or hunted data change, so already-annotated rows are
  // re-rendered rather than skipped by the identity check.
  let settingsGen = 0;

  // Personal "have I worked this" data. Null until it arrives, and it may never
  // arrive - the user need not be signed in. Every indicator that depends on it is
  // suppressed while it is null: claiming every park is needed would be worse than
  // claiming nothing (DR-2.1).
  let hunted = null;             // { state, parks:Set, locations:Set }

  // Whether the local connector is answering, and what it says it can do. A connector
  // is a separate program on the operator's machine and can stop at any moment, so the
  // controls that need it are disabled while it is down rather than left looking
  // available and failing when pressed.
  let connector = { state: 'unknown' };

  // The scan: stepping the radio down the list. `queue` is a frozen array of
  // { activator, reference } pairs in display order; `cursor` indexes it; each tick
  // re-resolves the current pair against the live feed. It loops at the end, re-taking
  // the snapshot so spots added since Start join and dead ones drop.
  let scan = { on: false, paused: false, queue: [], cursor: -1, timer: null };
  let scanPanel = null;   // the PHH_FLOATPANEL handle, or null when the feature is off
  let scanUi = null;      // { start, pause, back, count, filter, msg } control refs
  let scanMsgTimer = null;

  // The row the operator is working, picked by clicking it. The list re-sorts under the
  // operator while they hunt, so the highlight follows the activation, not the element:
  // stored as the stable activator|reference key and re-asserted on every pass, the same
  // way the scan marker is. Set by clicking the row or tuning to it with QSY; cleared by
  // clicking the row again or by logging the contact.
  let selectedKey = null;

  // Set once the extension context is gone; everything then becomes a no-op.
  let dead = false;
  const timers = [];

  // Instrumentation for the soak test: if matching is ever wrong, these move.
  // NOTE: these are cumulative row-visits across all passes, not current state.
  const stats = { passes: 0, deferred: 0, annotated: 0, skipped: 0, unmatched: 0, mismatched: 0 };

  const key = (activator, reference) => `${activator}|${reference}`;
  const keyOf = spot => ({ activator: String(spot.activator).toUpperCase(),
                           reference: String(spot.reference).toUpperCase() });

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

  // Reloading, updating or disabling the extension orphans any content script already
  // injected into an open tab: chrome.runtime is severed and sendMessage throws
  // "Extension context invalidated". chrome.runtime.id going undefined is the signal.
  function contextAlive() {
    try { return !!chrome.runtime?.id; } catch { return false; }
  }

  // Stop cleanly rather than tick forever against a dead worker.
  //
  // Injected nodes are removed, not left in place: an orphaned script cannot update
  // them, and rows keep changing identity underneath, so within seconds every
  // annotation would describe a different spot than the row it sits on. Showing
  // nothing is the honest failure (FR-1.5).
  function shutdown(why) {
    if (dead) return;
    dead = true;
    for (const t of timers) clearInterval(t);
    timers.length = 0;
    clearTimeout(scan.timer);
    clearTimeout(scanMsgTimer);
    scanPanel?.destroy();
    scanPanel = scanUi = null;
    observer?.disconnect();
    try {
      for (const n of document.querySelectorAll('.' + MARKER + ', td.phh-cell')) n.remove();
      // Our own nodes can simply go. The frequency cells cannot: they belong to the site,
      // and all we did was decorate them. Removing the decoration is the whole cleanup -
      // left behind, the column would still invite a click that can no longer do anything,
      // because the listener's only route to the radio is a worker we can no longer reach.
      for (const n of document.querySelectorAll('.phh-freq')) {
        n.classList.remove('phh-freq');
        n.removeAttribute('title');
      }
      // Same reasoning for the scan marker: it is a class on the site's own row.
      for (const n of document.querySelectorAll('.phh-scanning')) n.classList.remove('phh-scanning');
      for (const n of document.querySelectorAll('.phh-selected')) n.classList.remove('phh-selected');
      delete document.documentElement.dataset.phhStats;
    } catch { /* the page may be tearing down too */ }
    console.info(`[PHH] stopped: ${why}. Reload the page to resume.`);
  }

  // Wraps sendMessage so an invalidated context shuts us down instead of raising an
  // unhandled rejection on every tick.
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

  async function requestSpots() {
    const res = await ask({ type: 'spots' });
    if (!res) return null;
    if (!res.ok) { console.warn('[PHH] spot fetch failed:', res.error); return null; }
    return res.spots;
  }

  function badgeFor(row) {
    let el = row.querySelector('.' + MARKER);
    if (!el) {
      el = document.createElement('span');
      el.className = MARKER;
      // The adapter decides where annotations can live - the two layouts differ, and
      // the table has no spare room in any existing cell.
      bound.adapter.mount(row).appendChild(el);
    }
    return el;
  }

  function chip(cls, text, title) {
    const s = document.createElement('span');
    s.className = 'phh-chip ' + cls;
    s.textContent = text;
    if (title) s.title = title;
    return s;
  }

  function lookupLink(label, href, title) {
    const a = document.createElement('a');
    a.className = 'phh-chip phh-link';
    a.textContent = label;
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.title = title;
    // The row itself is clickable in places; don't let a lookup trigger it.
    a.addEventListener('click', e => e.stopPropagation());
    return a;
  }

  // Whether tuning is on offer at all, and what to say when it is not.
  //
  // One definition, because two controls now ask the question - the QSY chip and the
  // frequency cell. Offering one and not the other would read as a bug in whichever
  // the operator reached for.
  //
  // Unavailable when the connector is down, and also when it is up but reports no radio:
  // a connector configured for logging only is a normal arrangement, and offering a
  // control that cannot work is worse than not offering it.
  function qsyAvailability() {
    if (!settings.enableQsy) return { ok: false, why: '' };
    if (connector.state !== 'ok') return { ok: false, why: connectorReason() };
    if (!(connector.capabilities || []).includes('qsy')) {
      return { ok: false, why: 'Your connector has no radio configured.' };
    }
    return { ok: true, why: '' };
  }

  const tuneTitle = (spot, band) => band
    ? `Tune the radio to ${spot.frequency} kHz ${spot.mode || ''}`.trim()
    : `${spot.frequency} kHz is in no amateur band — probably mistyped. ` +
      'Tuning there anyway is up to you.';

  // Rebuilt wholesale on every identity change rather than appended to. Injected
  // nodes survive the site's in-place content patching, so a stale chip would
  // otherwise sit there looking authoritative while describing a different spot
  // (FR-1.7).
  function annotate(row, spot) {
    const el = badgeFor(row);
    el.textContent = '';

    // "Have I worked this?" indicators. Rendered first - they are the reason a hunter
    // scans the list at all - and only when the personal data is actually loaded.
    if (hunted?.state === 'ok') {
      if (settings.showNeededPark && PHH_HUNTED.isNeededPark(spot.reference, hunted.parks)) {
        el.append(chip('phh-need phh-need-park', 'NEW PARK',
          `${spot.reference} is not in your hunter log`));
      }
      if (settings.showNeededLocation) {
        // A park may span several regions; it is worth chasing if ANY of them is one
        // you have never hunted. Matching the whole comma-joined string would flag
        // every multi-region park forever (FR-2.2).
        const fresh = PHH_HUNTED.newRegions(spot.locationDesc, hunted.locations);
        if (fresh.length) {
          el.append(chip('phh-need phh-need-loc', 'NEW ' + fresh.join(' '),
            `You have never hunted a park in ${fresh.join(', ')}`));
        }
      }
    }

    const band = PHH_BANDS.bandFor(spot.frequency);
    const mins = PHH_SPOTINFO.minutesLeft(spot);
    const self_ = PHH_SPOTINFO.isSelfSpot(spot);
    const auto = PHH_SPOTINFO.isAutomatic(spot);
    const rbn = PHH_SPOTINFO.rbnDetail(spot);
    const comment = PHH_SPOTINFO.bestComment(spot);

    if (settings.showBand) {
      el.append(band
        ? chip('phh-band', band, `${spot.frequency} kHz`)
        // A frequency in no allocation is almost always MHz typed where kHz was
        // expected. Flag it rather than guessing a band (FR-2.11).
        : chip('phh-band phh-warn', '?',
               `${spot.frequency} kHz is in no amateur band — probably mistyped`));
    }

    if (settings.showLifetime) {
      el.append(chip('phh-life' + (mins <= 5 ? ' phh-fading' : ''), `${mins}m`,
        `Drops off the list in ${mins} min unless re-spotted (${spot.count} spots so far)`));
    }

    if (settings.showSelfSpot) {
      const label = self_ ? 'self' : auto ? 'auto' : 'hunter';
      const why = self_ ? 'Spotted by the activator'
        : auto ? `Automatic spot via ${spot.spotter}`
        : `Spotted by ${spot.spotter}`;
      el.append(chip('phh-src phh-src-' + label, label, why));
    }

    if (settings.showRbnDetail && rbn) {
      const parts = [];
      if (rbn.db !== null) parts.push(`${rbn.db}dB`);
      if (rbn.wpm !== null) parts.push(`${rbn.wpm}wpm`);
      el.append(chip('phh-rbn', parts.join(' '),
        `Reverse Beacon report via ${spot.spotter}`));
    }

    if (settings.enableQsy) {
      const q = document.createElement('button');
      const can = qsyAvailability();
      q.className = 'phh-chip phh-qsy' + (band || !can.ok ? '' : ' phh-warn');
      q.textContent = 'QSY';
      q.disabled = !can.ok;
      q.title = can.ok ? tuneTitle(spot, band) : can.why;
      q.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        qsyTo(row, spot, buttonReporter(q));
      });
      el.append(q);
    }

    if (settings.enableLogging) {
      const b = document.createElement('button');
      b.className = 'phh-chip phh-log';
      b.textContent = 'LOG';
      b.disabled = connector.state !== 'ok';
      b.title = b.disabled
        ? connectorReason()
        : `Log a contact with ${spot.activator} at ${spot.reference}`;
      // The stable key travels with the control, so submitting can confirm the row
      // still means what it meant when the button was drawn.
      b.dataset.phhKey = `${spot.activator}|${spot.reference}`.toUpperCase();
      b.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        openLogFor(row, spot, b);
      });
      el.append(b);
    }

    if (settings.linkQrz) {
      el.append(lookupLink('QRZ', `https://www.qrz.com/db/${encodeURIComponent(spot.activator)}`,
        `Callbook entry for ${spot.activator}`));
    }
    if (settings.linkRbn) {
      el.append(lookupLink('RBN', `https://www.reversebeacon.net/main.php?spotted_call=${encodeURIComponent(spot.activator)}`,
        `Where ${spot.activator} is being heard`));
    }
    if (settings.linkPskReporter) {
      el.append(lookupLink('PSK', `https://pskreporter.info/pskmap?callsign=${encodeURIComponent(spot.activator)}`,
        `Reception reports for ${spot.activator}`));
    }

    if (settings.showActivatorComment && comment?.fromActivator) {
      const c = document.createElement('span');
      c.className = 'phh-comment';
      c.textContent = comment.text;
      c.title = `${spot.activator}: ${comment.text}`;
      el.append(c);
    }

    el.title =
      `${spot.activator} @ ${spot.reference}\n` +
      `${spot.frequency} kHz${band ? ` (${band})` : ' — no amateur band'} ${spot.mode || '(no mode)'}\n` +
      `${spot.count} spots, source ${spot.source}, ${mins} min left`;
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
        // Before any skip below: a reused row that no longer matches must lose the
        // highlight, or it would mark whatever the site has repopulated it with.
        markSelectedRow(row, got);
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

        // Re-assert where our annotations live, on every row, every pass - including
        // rows whose content has not changed. The site's framework can move a foreign
        // node while re-patching a row, and nothing else would ever put it back. Cheap:
        // a property comparison unless something has actually moved.
        bound.adapter.mount(row);

        // Re-asserted every pass for the same reason, and additionally because this one
        // decorates an element the SITE owns: a re-patch can drop our class, and the
        // connector can go up or down without any row changing identity. Both would
        // otherwise leave the column looking clickable when it is not, or the reverse.
        bindFrequency(row, spot);

        // The scan marker is re-asserted every pass too: the current pair changes as the
        // scan steps, rows change identity underneath it, and annotate() is skipped by
        // the identity stamp - so nothing else would keep it on the right row.
        markScanRow(row, got);

        // Identity stamp, not badge-presence, is the only safe skip condition (FR-1.8).
        // The settings generation is folded in so a preference change re-renders
        // rows whose spot has not otherwise changed.
        const stamp = `${spot.spotId}:${settingsGen}`;
        if (row.__phhStamp === stamp) { stats.skipped++; continue; }
        row.__phhStamp = stamp;
        annotate(row, spot);
        stats.annotated++;
      }
      stats.passes++;
      publishStats();
    } finally {
      observe();
    }
  }

  // Looks up the current feed record for whatever a row shows RIGHT NOW.
  //
  // Keyed on activator + reference, NOT spotId. spotId reflects the most recent spot for
  // an activation and changes every time anyone re-spots it - which for an RBN-fed CW
  // station is every few minutes. It identifies a record within one fetch; it does not
  // survive between them.
  function spotForRow(row) {
    const got = bound?.adapter.extract(row);
    if (!got) return null;
    return lastSpots.find(s => s.activator?.toUpperCase() === got.activator
                            && s.reference?.toUpperCase() === got.reference) || null;
  }

  // Tuning by clicking the frequency itself.
  //
  // The chips sit at the end of a variable-length list - NEW PARK, the region chip and
  // the RBN detail chip all come and go, and the region chip's width varies with how many
  // regions a park spans - so QSY lands somewhere different on every row. Picking it out
  // means hunting for it, which is miserable when working down the list. The frequency
  // column does not move, and it is already what the operator is reading when deciding
  // whether to tune.
  //
  // ⚠ This element belongs to the SITE. We never rebuild it, so unlike a chip it is NOT
  // replaced when the row changes identity - and rows are reused and repopulated
  // continuously. A handler closing over a spot would therefore go stale silently and
  // tune to a station the operator never chose. What is captured is the ROW, which is
  // stable because cells do not migrate between rows; the activation is resolved from the
  // feed at the moment of the click.
  //
  // The frequency is never read from the cell's text either. It is displayed data, and
  // the feed is the source of truth (DR-5.2).
  function bindFrequency(row, spot) {
    const cell = bound.adapter.frequencyCell?.(row);
    if (!cell) return;

    if (!cell.__phhFreqBound) {
      cell.__phhFreqBound = true;
      cell.addEventListener('click', ev => {
        // The class is the single source of truth for whether this is on offer, and it
        // is re-asserted below on every pass. Checking it here means a cell left over
        // from when the connector was up cannot act after it has gone down.
        if (!cell.classList.contains('phh-freq')) return;
        ev.preventDefault();
        ev.stopPropagation();

        const current = spotForRow(row);
        if (!current) {
          cellReporter(cell).flash({ cls: 'bad',
            message: 'That row is no longer in the spot list.' });
          return;
        }
        qsyTo(row, current, cellReporter(cell));
      });
    }

    const can = qsyAvailability();
    cell.classList.toggle('phh-freq', can.ok);
    // Left plain when tuning is unavailable, so the column reads as ordinary data - the
    // same as when rig control is switched off altogether. The tooltip carries the reason.
    cell.title = can.ok ? tuneTitle(spot, PHH_BANDS.bandFor(spot.frequency)) : can.why;
  }

  // Confirms the row still describes the activation this control was drawn for.
  //
  // This is the whole of FR-5.10, and it belongs at the moment the operator ACTS -
  // pressing a control - not later. Rows are reused and repopulated continuously, so a
  // button drawn for one activation can, seconds later, be sitting on a row showing
  // another; pressing it then would act on a station the operator never chose.
  //
  // It deliberately does NOT consult the spot feed. Whether an activation is still
  // listed has no bearing on whether a contact happened.
  function verifyRow(row, want) {
    const got = bound?.adapter.extract(row);
    if (!got) return { ok: false, why: 'That row is no longer readable. Reopen it from the list.' };
    if (got.activator !== want.activator || got.reference !== want.reference) {
      return {
        ok: false,
        why: `That row now shows ${got.activator} at ${got.reference}, not ` +
             `${want.activator} at ${want.reference}. Nothing was done — reopen it from the list.`
      };
    }
    return { ok: true };
  }

  // Once the form is open it is self-contained: callsign, park, frequency, mode, the
  // reports the operator typed, the comment. That is the whole log entry, and it is what
  // they were looking at when they decided to log it.
  //
  // So submitting consults neither the row nor the feed. An activation ending between
  // opening the form and submitting it is not merely possible but ordinary - work the
  // last station of an activation, they spot QRT, the spot leaves the list - and
  // refusing there would make a contact that genuinely happened impossible to record.
  //
  // Re-reading the feed at submit would be wrong even when it succeeded: if the station
  // moved while the form was open, it would silently log a frequency the operator never
  // saw.
  function openLogFor(row, spot, anchor) {
    const check = verifyRow(row, keyOf(spot));
    if (!check.ok) { console.warn('[PHH]', check.why); return; }

    self.PHH_LOGPANEL.open(spot, settings, async input => {
      // The operator may have corrected the spotted frequency or mode; theirs wins,
      // since both are chosen by whoever posted the spot and are sometimes wrong
      // (DR-5.5).
      const record = {
        ...spot,
        frequency: input.frequency || spot.frequency,
        mode: (input.mode || spot.mode || '').trim().toUpperCase()
      };
      const res = await ask({ type: 'logQso', spot: record, input });
      if (!res?.ok) return { state: 'failed', text: 'The extension worker did not respond.' };

      // Logged (or already in the log): this one is done, so let go of the highlight.
      // Only if it is still the selected row - the operator may have picked another
      // while the form was open.
      const st = res.result?.state;
      if ((st === 'logged' || st === 'duplicate') &&
          selectedKey === key(record.activator?.toUpperCase(), record.reference?.toUpperCase())) {
        selectedKey = null;
        schedule();
      }

      // Spotting is attempted after logging and reported separately. The two are
      // independent: a spot that fails must not suggest the contact was not logged,
      // and a contact that was already in the log is still worth spotting.
      //
      // Named spotResult, not spot: `spot` is this function's own parameter, and
      // declaring it again here put the spread above into the temporal dead zone.
      let spotResult = null;
      if (input.respot) {
        const { token, source } = localToken();
        const spotReq = {
          activator: record.activator, reference: record.reference,
          frequency: record.frequency, mode: record.mode,
          comments: input.spotComment
        };
        const sr = await ask({ type: 'respot', token, source, spot: spotReq });

        // No answer does NOT mean no spot. The worker can be shut down with the POST
        // already in flight, and the request may have been delivered even though the
        // reply was lost. Reporting that as a failure - which this did - invites the
        // operator to send a second spot on top of one that already went out.
        //
        // So an unresolved attempt is checked against the public feed rather than
        // guessed at. The confirmation is a fresh worker call, which is what makes it
        // work at all: the previous worker may be gone, and this starts a new one.
        spotResult = sr?.ok ? sr.result : { state: 'unknown' };
        if (spotResult.state === 'unknown') {
          const cr = await ask({ type: 'confirmSpot', token, source, spot: spotReq });
          spotResult = cr?.ok ? { ...spotResult, ...cr.result } : { state: 'unconfirmed' };
        }
      }
      return { ...res.result, spot: spotResult, where: PHH_CONNECTOR.base(settings) };
    }, anchor);

    // The operator's name is not in the feed; look it up so the title line can carry it
    // for when the hunter replies. Out of band - the form is already open, and the name
    // drops into the title if and when it arrives.
    ask({ type: 'activatorName', call: spot.activator }).then(res => {
      if (res?.ok && res.name) self.PHH_LOGPANEL.setActivatorName(spot.activator, res.name);
    });
  }

  // ---------------------------------------------------------------- row highlight

  function markSelectedRow(row, got) {
    row.classList.toggle('phh-selected',
      !!selectedKey && !!got && key(got.activator, got.reference) === selectedKey);
  }

  // One delegated listener rather than one per row: rows are reused, and this needs no
  // per-row state. Clicks on anything interactive - the park link, our chips, the
  // frequency cell when it tunes - are left alone; those either stop propagation
  // themselves or mean something else. A drag that selected text is not a click either.
  function onRowClick(ev) {
    if (dead || !bound || ev.button !== 0) return;
    const t = ev.target;
    if (!(t instanceof Element) || t.closest('a, button, input, select, textarea, label, .phh-cell')) return;
    if (String(getSelection?.() || '').trim()) return;

    const row = bound.adapter.findRows(bound.container).find(r => r.contains(t));
    const got = row && bound.adapter.extract(row);
    if (!got) return;

    const k = key(got.activator, got.reference);
    selectRow(selectedKey === k ? null : k);
  }

  function selectRow(k) {
    selectedKey = k;
    if (!bound) return;
    // Painted now rather than on the next frame, so it feels immediate.
    for (const r of bound.adapter.findRows(bound.container)) markSelectedRow(r, bound.adapter.extract(r));
  }

  // Tuning is one click, so the outcome has to report itself. The control briefly
  // carries the result rather than opening a dialog for it.
  // How the outcome is SHOWN differs between the two controls, so that part is passed
  // in; what it MEANS does not, so that part lives here once.
  async function qsyTo(row, spot, report) {
    // A manual tune is an override: if the scan is running, stop it stepping on top of
    // whatever the operator just chose.
    if (scan.on && !scan.paused) { pauseScan(); scanFlash('Paused — you tuned manually.'); }

    const check = verifyRow(row, keyOf(spot));
    if (!check.ok) { report.flash({ cls: 'bad', glyph: '?', message: check.why }); return; }

    report.busy(true);
    const res = await ask({ type: 'qsy', spot });
    report.busy(false);

    const r = res?.ok ? res.result : null;
    // Tuning to a spot means working it, so it becomes the highlighted row - always set,
    // never toggled, so re-tuning a row already highlighted keeps it. Only once the radio
    // has actually gone there: a failed QSY leaves whatever the operator was working.
    if (r?.state === 'tuned') selectRow(key(spot.activator?.toUpperCase(), spot.reference?.toUpperCase()));
    report.flash(r ? qsyOutcome(r)
      : { cls: 'bad', glyph: '!', message: 'The extension worker did not respond.' });
  }

  // One message table. It was written out inline when only the chip could tune; a second
  // caller is exactly how two copies of one rule start to drift.
  function qsyOutcome(r) {
    switch (r.state) {
      case 'tuned':
        return { cls: 'ok', glyph: '✓', message: `Tuned to ${r.hz} Hz ${r.mode}` };
      case 'invalid':
        return { cls: 'bad', glyph: '!', message: 'Not sent: ' + r.problems.join('; ') };
      case 'disabled':
        return { cls: 'bad', glyph: '!', message: 'Rig control is switched off in the options.' };
      case 'too-old':
        return { cls: 'bad', glyph: '!',
                 message: 'Your connector is too old for this extension — update it.' };
      case 'unreachable':
        return { cls: 'bad', glyph: '!',
                 message: `No answer from the connector at ${PHH_CONNECTOR.base(settings)}. Is it running?` };
      case 'rejected':
      default:
        // rigctl's own message names the real fault - no such device, port busy,
        // unsupported mode - so it is passed through rather than summarised.
        return { cls: 'bad', glyph: '!', message: r.text || 'The radio did not accept it.' };
    }
  }

  // The chip is ours and its label is disposable, so it carries the result itself.
  function buttonReporter(button) {
    let label = null;
    return {
      busy(on) {
        if (!button.isConnected) return;
        if (on) { label = button.textContent; button.textContent = '…'; }
        else if (label !== null) { button.textContent = label; }
        button.disabled = on;
      },
      flash: ({ cls, glyph, message }) => flashButton(button, cls, glyph, message)
    };
  }

  // The frequency cell shows the SITE's data, so its text is left alone: the result is a
  // brief background flash and a tooltip that outlives it. Blanking a number the operator
  // is reading, to show them a tick, would be a poor trade.
  function cellReporter(cell) {
    return {
      busy: on => cell.classList.toggle('phh-freq-busy', on),
      flash({ cls, message }) {
        if (cls === 'bad') console.warn('[PHH]', message);
        if (!cell.isConnected) return;
        cell.classList.add('phh-freq-' + cls);
        cell.title = message;
        setTimeout(() => {
          if (cell.isConnected) cell.classList.remove('phh-freq-' + cls);
        }, cls === 'ok' ? 900 : 2500);
      }
    };
  }

  // Result shown on the control itself, and left in its tooltip afterwards so a failure
  // can still be read once the flash has passed.
  function flashButton(button, cls, glyph, message) {
    if (!button?.isConnected) { console.warn('[PHH]', message); return; }
    const label = button.textContent;
    button.classList.add('phh-flash-' + cls);
    button.textContent = glyph;
    button.title = message;
    if (cls === 'bad') console.warn('[PHH]', message);
    setTimeout(() => {
      if (!button.isConnected) return;
      button.classList.remove('phh-flash-' + cls);
      button.textContent = label;
    }, cls === 'ok' ? 900 : 2500);
  }

  // === Scan ================================================================
  //
  // Steps the radio down the list, dwelling on each spot. The order and the arithmetic
  // are in PHH_SCAN (pure, tested); everything here is the parts that need the DOM, the
  // timer, or the radio.
  //
  // The queue is frozen at Start in on-screen row order, as { activator, reference }
  // pairs - the stable key. Each step re-resolves its pair against the live feed, so a
  // frequency corrected while the scan runs is the one tuned, and a pair that has left
  // the feed (or a spot with no mode) is skipped rather than stalled on. At the end the
  // cursor wraps and the queue is re-snapshotted, so it loops with whatever is on the
  // list then.

  const scanFilterState = () => ({
    newParksOnly: !!settings.scanNewParksOnly,
    huntedParks: hunted?.state === 'ok' ? hunted.parks : null
  });

  // Walk the rendered rows top to bottom; that, not the feed's order, is what "down the
  // list" means to the operator.
  function scanPairsInOrder() {
    if (!bound) return [];
    const out = [];
    for (const row of bound.adapter.findRows(bound.container)) {
      const got = bound.adapter.extract(row);
      if (got) out.push({ activator: got.activator, reference: got.reference });
    }
    return out;
  }

  function currentScanPair() {
    return scan.on && scan.cursor >= 0 ? scan.queue[scan.cursor] : null;
  }

  function markScanRow(row, got) {
    const cur = currentScanPair();
    row.classList.toggle('phh-scanning',
      !!cur && PHH_SCAN.keyOf(cur) === PHH_SCAN.keyOf(got));
  }

  function currentScanRow() {
    const cur = currentScanPair();
    if (!cur || !bound) return null;
    const want = PHH_SCAN.keyOf(cur);
    for (const row of bound.adapter.findRows(bound.container)) {
      const got = bound.adapter.extract(row);
      if (got && PHH_SCAN.keyOf(got) === want) return row;
    }
    return null;
  }

  function revealCurrentScanRow() {
    schedule();                              // let pass() paint the marker
    const row = currentScanRow();
    if (row) { try { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* jsdom etc. */ } }
  }

  // The panel has no room for a dialog, so a one-line message strip carries outcomes and
  // reasons, cleared after a few seconds.
  function scanFlash(text) {
    if (!scanUi) { console.info('[PHH] scan:', text); return; }
    scanUi.msg.textContent = text;
    scanUi.msgIsReason = false;
    clearTimeout(scanMsgTimer);
    // Re-rendered afterwards so a standing reason, if there is one, comes back.
    scanMsgTimer = setTimeout(() => {
      if (scanUi) { scanUi.msg.textContent = ''; renderScanUi(); }
    }, 4000);
  }

  function scanReason() {
    if (!settings.enableQsy) return 'Switch on rig control (QSY) to use the scan.';
    return qsyAvailability().why || 'Rig control is not available.';
  }

  function startScan() {
    const can = qsyAvailability();
    if (!can.ok) { scanFlash(scanReason()); return; }

    const queue = PHH_SCAN.buildQueue(scanPairsInOrder(), scanFilterState());
    if (!queue.length) {
      scanFlash(settings.scanNewParksOnly ? 'No new-park spots to scan.' : 'No spots to scan.');
      return;
    }
    clearTimeout(scan.timer);
    scan = { on: true, paused: false, queue, cursor: -1, timer: null };
    renderScanUi();
    runScan();
  }

  function stopScan() {
    clearTimeout(scan.timer);
    scan = { on: false, paused: false, queue: [], cursor: -1, timer: null };
    clearScanMarker();
    renderScanUi();
    schedule();                             // repaint the rows without the marker
  }

  function pauseScan() {
    if (!scan.on || scan.paused) return;
    scan.paused = true;
    clearTimeout(scan.timer);
    renderScanUi();
  }

  function resumeScan() {
    if (!scan.on || !scan.paused) return;
    scan.paused = false;
    renderScanUi();
    runScan();
  }

  // Back = pause, then step the cursor back one (wrapping) and tune that spot. The
  // operator heard something and wants to sit on it; Resume carries on forward from here.
  function stepBackScan() {
    if (!scan.on) return;
    scan.paused = true;
    clearTimeout(scan.timer);
    tuneStep(-1);
    renderScanUi();
  }

  function clearScanMarker() {
    for (const n of document.querySelectorAll('.phh-scanning')) n.classList.remove('phh-scanning');
  }

  function resnapshotQueue() {
    const queue = PHH_SCAN.buildQueue(scanPairsInOrder(), scanFilterState());
    // If the fresh queue is empty - everything worked, or the list momentarily gone -
    // keep stepping the old one rather than ending the scan.
    if (queue.length) { scan.queue = queue; scan.cursor = -1; }
  }

  // One tune. Moves the cursor in `dir` past anything that cannot be tuned, sets the
  // marker, scrolls the row into view, sends the QSY, and reports the outcome. Does NOT
  // schedule the next one - runScan() does that.
  async function tuneStep(dir) {
    if (!scan.on || dead) return;

    const can = qsyAvailability();
    if (!can.ok) { pauseScan(); scanFlash(scanReason()); return; }

    const found = PHH_SCAN.seek(scan.queue, scan.cursor, lastSpots, dir);
    if (found.cursor < 0) {
      pauseScan();
      scanFlash(settings.scanNewParksOnly
        ? 'No new-park spots in the queue can be tuned right now.'
        : 'Nothing in the queue can be tuned right now.');
      return;
    }
    scan.cursor = found.cursor;
    revealCurrentScanRow();
    renderScanUi();

    const res = await ask({ type: 'qsy', spot: found.spot });
    if (!scan.on) return;                   // stopped while the tune was in flight
    const r = res?.ok ? res.result : null;
    if (r && (r.state === 'unreachable' || r.state === 'too-old')) pauseScan();
    scanFlash(r ? scanOutcome(r, found.spot)
      : 'The extension worker did not respond.');
  }

  async function runScan() {
    if (!scan.on || scan.paused || dead) return;
    const before = scan.cursor;
    await tuneStep(+1);
    if (!scan.on || scan.paused || dead) return;
    // The cursor not advancing means seek() wrapped: a lap is done, so take a fresh
    // snapshot for the next one.
    if (scan.cursor <= before) resnapshotQueue();
    scan.timer = setTimeout(runScan, PHH_SCAN.dwellMs(settings));
  }

  function scanOutcome(r, spot) {
    const who = `${spot.activator} ${spot.frequency}`;
    switch (r.state) {
      case 'tuned':       return `${who} — tuned`;
      case 'rejected':    return `${who} — radio refused${r.text ? ': ' + r.text : ''}`;
      case 'unreachable': return 'Connector stopped answering — paused.';
      case 'too-old':     return 'Connector is too old — paused.';
      case 'invalid':     return `${who} — ${(r.problems || []).join('; ') || 'not sent'}`;
      case 'disabled':    return 'Rig control is switched off.';
      default:            return `${who} — ${r.text || r.state}`;
    }
  }

  // --- the panel ----------------------------------------------------------

  function scanButton(glyph, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'phh-scan-btn';
    b.textContent = glyph;
    b.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); onClick(); });
    return b;
  }

  function ensureScanPanel() {
    if (scanPanel) return;
    scanPanel = self.PHH_FLOATPANEL.create({
      storageKey: 'phhScanPanelPos', handleText: 'SCAN', className: 'phh-scanpanel'
    });

    const start = scanButton('▶', () => (scan.on ? stopScan() : startScan()));
    const pause = scanButton('⏸', () => (scan.paused ? resumeScan() : pauseScan()));
    const back = scanButton('◀', stepBackScan);

    const count = document.createElement('span');
    count.className = 'phh-scan-count';

    const filterLabel = document.createElement('label');
    filterLabel.className = 'phh-scan-filter';
    const filter = document.createElement('input');
    filter.type = 'checkbox';
    filter.addEventListener('change', () => {
      self.PHH_SETTINGS.save({ scanNewParksOnly: filter.checked });
      if (scan.on) scanFlash('New-parks filter takes effect on the next lap.');
    });
    filterLabel.append(filter, document.createTextNode(' new parks'));

    const msg = document.createElement('span');
    msg.className = 'phh-scan-msg';

    scanPanel.body.append(start, pause, back, count, filterLabel, msg);
    scanUi = { start, pause, back, count, filter, msg };
    scanPanel.mount();
    renderScanUi();
  }

  function renderScanUi() {
    if (!scanUi) return;
    const can = qsyAvailability();

    scanUi.start.textContent = scan.on ? '■' : '▶';
    scanUi.start.title = scan.on ? 'Stop the scan' : 'Start scanning down the list';
    scanUi.start.disabled = !scan.on && !can.ok;

    scanUi.pause.textContent = scan.paused ? '▶' : '⏸';
    scanUi.pause.title = scan.paused ? 'Resume' : 'Pause';
    scanUi.pause.disabled = !scan.on;

    scanUi.back.title = 'Pause and step back one';
    scanUi.back.disabled = !scan.on;

    scanUi.filter.checked = !!settings.scanNewParksOnly;
    scanUi.filter.disabled = settings.scanNewParksOnly ? false : hunted?.state !== 'ok';
    scanUi.filter.parentElement.title = hunted?.state === 'ok'
      ? 'Scan only parks not in your hunter log'
      : 'Sign in to pota.app to filter by new parks';

    scanUi.count.textContent = scan.on
      ? `${scan.queue.length ? scan.cursor + 1 : 0} / ${scan.queue.length}`
      : (can.ok ? 'ready' : '');

    scanPanel.el.classList.toggle('phh-scan-unavail', !scan.on && !can.ok);
    // The standing "why not" line is owned here and kept current: replaced when the
    // reason changes, and cleared once the scan can run. It used to be written once and
    // never cleared, so the "Checking…" shown before the first connector answer stuck
    // around with QSY working fine. A transient scanFlash message is never overwritten.
    if (scanUi.msgIsReason || !scanUi.msg.textContent) {
      const reason = !scan.on && !can.ok ? scanReason() : '';
      scanUi.msg.textContent = reason;
      scanUi.msgIsReason = !!reason;
    }
  }

  function applyScanSettings() {
    if (dead) return;
    if (settings.enableScan) {
      ensureScanPanel();
      renderScanUi();
    } else {
      if (scan.on) stopScan();
      scanPanel?.destroy();
      scanPanel = scanUi = null;
    }
  }

  // Each of these needs something different, so they are not collapsed into
  // "unavailable".
  function connectorReason() {
    switch (connector.state) {
      case 'unreachable': return 'Your connector is not running.';
      case 'too-old': return 'Your connector is too old for this extension — update it.';
      case 'off': return 'Switched off in the extension options.';
      case 'unknown': return 'Checking whether your connector is running…';
      default: return `Your connector answered with an error: ${connector.text || 'unknown'}`;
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

  // Personal data is fetched separately and never blocks rendering: spots appear as
  // soon as the feed arrives, and the needed indicators fill in behind them (DR-2.2).
  // Finding the session token.
  //
  // It is a COOKIE - the site keeps only "cookie:accepted" in localStorage - but
  // chrome.cookies.getAll() cannot see it. Verified: chrome.permissions.getAll()
  // confirmed the "cookies" permission and both host origins were granted, and
  // getAll({}) still returned an empty array, while document.cookie in the same page
  // listed the Cognito keys and POTA_SETTINGS. Partitioned cookies are the likely
  // cause; that API skips them unless a partitionKey is supplied.
  //
  // So it is read here, from the page, where it is plainly visible. localStorage is
  // still checked first because the site could move it there - the key shape is
  // amazon-cognito-identity-js's localStorage convention, and a cookie-backed store
  // is the opt-in variant, so today's arrangement is the less usual one.
  //
  // The token therefore transits page context, which DR-1.4 preferred to avoid. Since
  // the cookie is not HttpOnly and any script on the page can already read it, this
  // exposes nothing that was not exposed already.
  const ID_TOKEN_KEY = /^CognitoIdentityServiceProvider\.[^.]+\.[^.]+\.idToken$/;

  let reportedMissing = false;

  function fromLocalStorage() {
    try {
      for (const k of Object.keys(localStorage)) {
        if (ID_TOKEN_KEY.test(k)) return localStorage.getItem(k) || null;
      }
    } catch { /* storage can be blocked outright */ }
    return null;
  }

  function fromCookies() {
    try {
      for (const part of document.cookie.split(';')) {
        const eq = part.indexOf('=');
        if (eq < 0) continue;
        if (!ID_TOKEN_KEY.test(part.slice(0, eq).trim())) continue;
        const raw = part.slice(eq + 1).trim();
        // Cookie values are usually percent-encoded; a JWT survives either way, so
        // fall back to the raw value rather than losing the token to a decode error.
        try { return decodeURIComponent(raw) || null; } catch { return raw || null; }
      }
    } catch { /* document.cookie can throw in restricted contexts */ }
    return null;
  }

  // Returns { token, source } so the worker can report where it actually came from
  // rather than assuming.
  function localToken() {
    const ls = fromLocalStorage();
    if (ls) return { token: ls, source: 'localStorage' };
    const ck = fromCookies();
    if (ck) return { token: ck, source: 'cookie' };
    if (reportedMissing) return { token: null, source: null };
    reportedMissing = true;
    // Names only, never values.
    const names = [];
    try { names.push(...Object.keys(localStorage).map(k => 'ls:' + k)); } catch {}
    try {
      names.push(...document.cookie.split(';')
        .map(p => p.split('=')[0].trim()).filter(Boolean).map(n => 'cookie:' + n));
    } catch {}
    console.info(`[PHH] no session token found. Visible names: ${JSON.stringify(names)}`);
    return { token: null, source: null };
  }

  function requestConnector() {
    ask({ type: 'connector' }).then(res => {
      if (!res?.ok) return;
      const before = connector.state + (connector.capabilities || []).join();
      connector = res.status;
      const after = connector.state + (connector.capabilities || []).join();
      // Only redraw when something actually changed - this runs every half minute.
      if (before !== after) {
        settingsGen++;
        // Rig control may have just gone away under a running scan; stop it stepping
        // into a connector that is no longer there.
        if (scan.on && !scan.paused && !qsyAvailability().ok) {
          pauseScan();
          scanFlash(scanReason());
        }
        renderScanUi();
        schedule();
      }
    });
  }

  function requestHunted() {
    // Sent every time rather than cached here: the site renews the token in place, so
    // reading it fresh is what keeps the session current without a refresh flow.
    const { token, source } = localToken();
    ask({ type: 'hunted', token, source }).then(res => {
      if (!res?.ok) return;   // stays unauthenticated; ask() has already reported why
      const d = res.data;
      if (d.state === 'ok') {
        hunted = { state: 'ok', parks: new Set(d.parks), locations: new Set(Object.keys(d.locations)) };
      } else {
        hunted = { state: d.state };
        // Distinguishable causes, so the console says what would actually fix it.
        const why = {
          'signed-out': 'no pota.app session token in localStorage - sign in, or reload ' +
                        'the page if you already are',
          expired: 'pota.app session expired - reload the page to renew it',
          error: `could not load your hunter data: ${d.error || ''}`
        }[d.state];
        if (why) console.info(`[PHH] ${why}`);
      }
      settingsGen++;
      renderScanUi();                       // the new-parks filter depends on this data
      schedule();
    });
  }

  // A single self-healing loop.
  //
  // The previous version bound once, stopped retrying after 60 s, and on a hash change
  // cleared the binding with only one retry left. Navigating to a park and back after
  // that first minute therefore killed the extension silently until a full page reload.
  // Now every tick re-checks, forever, so no navigation sequence can strand it.
  function heartbeat() {
    if (dead) return;
    // Catches the case where the extension is reloaded while nothing is in flight,
    // so no message error would otherwise surface it.
    if (!contextAlive()) { shutdown('extension was reloaded'); return; }
    if (!ensureBound()) return;
    const now = Date.now();
    if (now - lastRefresh >= REFRESH_MS) {
      lastRefresh = now;
      refresh();
    }
  }

  document.addEventListener('click', onRowClick);

  addEventListener('hashchange', () => {
    if (!onSpotsPage()) unbind('left spots page');
    heartbeat();                   // rebind at once if possible, else on the next tick
  });

  // The worker asks for the token when a request originates somewhere with no access
  // to the page - the options page pressing Refresh, for instance.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'getToken') return false;
    if (dead) { sendResponse({ token: null, source: null }); return true; }
    sendResponse(localToken());
    return true;
  });

  // Preferences take effect on any open spot list without a reload (FR-9.1).
  self.PHH_SETTINGS.load().then(s => { settings = s; settingsGen++; applyScanSettings(); schedule(); });
  self.PHH_SETTINGS.onChange(s => { settings = s; settingsGen++; applyScanSettings(); schedule(); });

  requestConnector();
  // Half a minute: a connector can be stopped or restarted at any time, and the check
  // is a request to localhost.
  timers.push(setInterval(requestConnector, 30_000));

  requestHunted();
  // Retried periodically: the session may begin, expire, or renew while the page is
  // open, and the worker's own cache means this is cheap.
  timers.push(setInterval(requestHunted, 5 * 60_000));

  timers.push(setInterval(heartbeat, HEARTBEAT_MS));
  heartbeat();

  self.PHH_STATS = snapshot;
  publishStats();
  console.log(
    '[PHH] loaded. Stats: PHH_STATS() in the extension console context, or from any ' +
    'context: JSON.parse(document.documentElement.dataset.phhStats)'
  );
})();
