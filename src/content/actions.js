// What the QSY and LOG controls do: the worker requests, the messages for each outcome,
// the log form, the re-spot rules.
//
// Kept apart from main.js, which is only about the page - finding rows, matching them to
// the feed, and where the controls go. It was split out when the extension served the
// previous pota.app and its successor at once, so the two could not drift apart; the
// split still keeps page markup out of the behaviour, and the behaviour testable.
//
// A factory, because the state it reads (settings, connector status) and the way it
// reaches the worker belong to the content script that uses it.

(() => {
  'use strict';

  // ask(message) -> Promise<response|null>; settings() and connector() return the
  // content script's current values, read at the moment they are needed.
  function create({ ask, settings, connector }) {

    // Each of these needs something different, so they are not collapsed into
    // "unavailable".
    function connectorReason() {
      const c = connector();
      switch (c.state) {
        case 'unreachable': return 'Your connector is not running.';
        case 'too-old': return 'Your connector is too old for this extension — update it.';
        case 'off': return 'Switched off in the extension options.';
        case 'unknown': return 'Checking whether your connector is running…';
        default: return `Your connector answered with an error: ${c.text || 'unknown'}`;
      }
    }

    // Whether tuning is on offer at all, and what to say when it is not.
    //
    // One definition, because two controls ask the question - the QSY chip and the
    // frequency cell. Offering one and not the other would read as a bug in whichever
    // the operator reached for.
    //
    // Unavailable when the connector is down, and also when it is up but reports no radio:
    // a connector configured for logging only is a normal arrangement, and offering a
    // control that cannot work is worse than not offering it.
    function qsyAvailability() {
      if (!settings().enableQsy) return { ok: false, why: '' };
      if (connector().state !== 'ok') return { ok: false, why: connectorReason() };
      if (!(connector().capabilities || []).includes('qsy')) {
        return { ok: false, why: 'Your connector has no radio configured.' };
      }
      return { ok: true, why: '' };
    }

    const logAvailability = () => connector().state === 'ok'
      ? { ok: true, why: '' }
      : { ok: false, why: connectorReason() };

    // Which radio a tune goes to, named only when there is a choice - with one radio,
    // "the radio" is unambiguous and its name is noise.
    function radioLabel() {
      if (!self.PHH_RADIOS.choosable(connector())) return 'the radio';
      return self.PHH_RADIOS.selected(settings(), connector())?.name || 'the radio';
    }

    const tuneTitle = (spot, band) => band
      ? `Tune ${radioLabel()} to ${spot.frequency} kHz ${spot.mode || ''}`.trim()
      : `${spot.frequency} kHz is in no amateur band — probably mistyped. ` +
        `Tuning ${radioLabel()} there anyway is up to you.`;

    // One message table. It was written out inline when only the chip could tune; a second
    // caller is exactly how two copies of one rule start to drift.
    function qsyOutcome(r) {
      switch (r.state) {
        case 'tuned':
          return { cls: 'ok', glyph: '✓',
                   message: `Tuned ${r.radioName ? r.radioName + ' ' : ''}to ${r.hz} Hz ${r.mode}` };
        case 'invalid':
          return { cls: 'bad', glyph: '!', message: 'Not sent: ' + r.problems.join('; ') };
        case 'disabled':
          return { cls: 'bad', glyph: '!', message: 'Rig control is switched off in the options.' };
        case 'too-old':
          return { cls: 'bad', glyph: '!',
                   message: 'Your connector is too old for this extension — update it.' };
        case 'unreachable':
          return { cls: 'bad', glyph: '!',
                   message: `No answer from the connector at ${PHH_CONNECTOR.base(settings())}. Is it running?` };
        case 'rejected':
        default:
          // rigctl's own message names the real fault - no such device, port busy,
          // unsupported mode - so it is passed through rather than summarised.
          return { cls: 'bad', glyph: '!', message: r.text || 'The radio did not accept it.' };
      }
    }

    // Sends the QSY and reports the outcome through `report`. Returns the worker's result
    // (or null) so the caller can react to a successful tune in its own way.
    async function tune(spot, report) {
      report.busy(true);
      const res = await ask({ type: 'qsy', spot });
      report.busy(false);
      const r = res?.ok ? res.result : null;
      report.flash(r ? qsyOutcome(r)
        : { cls: 'bad', glyph: '!', message: 'The extension worker did not respond.' });
      return r;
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
    //
    // Confirming the row still shows this activation is the CALLER's job, done before
    // calling this - it is the one part that depends on the page. onLogged(record, state)
    // is told about a contact that is now in the log, for page-specific follow-up.
    function openLog(spot, anchor, { onLogged } = {}) {
      // The power last logged on the selected radio, not on whichever was used last.
      const s = settings();
      const radio = self.PHH_RADIOS.selected(s, connector());
      const formSettings = { ...s, lastTxPower: self.PHH_RADIOS.txPower(s, radio) };
      self.PHH_LOGPANEL.open(spot, formSettings, async input => {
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

        const st = res.result?.state;
        if (st === 'logged' || st === 'duplicate') onLogged?.(record, st);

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
        return { ...res.result, spot: spotResult, where: PHH_CONNECTOR.base(settings()) };
      }, anchor);

      // The operator's name is not in the feed; look it up so the title line can carry it
      // for when the hunter replies. Out of band - the form is already open, and the name
      // drops into the title if and when it arrives.
      ask({ type: 'activatorName', call: spot.activator }).then(res => {
        if (res?.ok && res.name) self.PHH_LOGPANEL.setActivatorName(spot.activator, res.name);
      });
    }

    return {
      connectorReason, qsyAvailability, logAvailability, tuneTitle, qsyOutcome, tune,
      buttonReporter, cellReporter, flashButton, openLog, localToken
    };
  }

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
  // The site renews its session only in its own store and lets this cookie copy go
  // stale, so the worker falls back to the store's token when this one has expired
  // (storeToken() in background.js).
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

  self.PHH_ACTIONS = { create, localToken };
})();
