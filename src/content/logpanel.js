// The log-a-contact panel.
//
// Attached to document.body rather than to the row, and holding its own snapshot of the
// spot. The row cannot be relied on to survive: the site reuses row elements and mutates
// their content, so by the time the form is filled in, the row that opened it may be
// showing a different activation entirely.
//
// That is also why submitting re-verifies identity against the live feed rather than
// trusting the snapshot (FR-5.10).

(() => {
  'use strict';

  let panel = null;
  let onDismiss = null;
  // Retained so the activator's name can be dropped into the title line when its
  // lookup resolves, which is after the form is already on screen. openName is kept
  // separate rather than written onto the spot snapshot, which is a shared feed record.
  let openSpot = null;
  let titleEl = null;
  let openName = '';

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  // Modes seen on the feed, offered as suggestions rather than a fixed list - digital
  // modes proliferate and an operator may legitimately log one not named here.
  const MODES = ['CW', 'SSB', 'USB', 'LSB', 'AM', 'FM', 'FT8', 'FT4', 'RTTY', 'PSK31', 'JS8', 'MFSK', 'DATA'];

  function field(labelText, value, opts = {}) {
    const wrap = el('label', 'phh-field');
    wrap.append(el('span', 'phh-field-label', labelText));
    const input = el('input');
    input.value = value ?? '';
    input.type = 'text';
    if (opts.size) input.size = opts.size;
    if (opts.title) input.title = opts.title;
    if (opts.inputMode) input.inputMode = opts.inputMode;
    if (opts.options) {
      const id = 'phh-list-' + labelText.toLowerCase().replace(/\W+/g, '');
      const list = el('datalist');
      list.id = id;
      for (const v of opts.options) list.append(el('option', null, v));
      wrap.append(list);
      input.setAttribute('list', id);
    }
    wrap.append(input);
    return { wrap, input };
  }

  function checkbox(labelText, checked, hint) {
    const wrap = el('label', 'phh-check');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = !!checked;
    wrap.append(input, el('span', 'phh-check-label', labelText));
    if (hint) wrap.title = hint;
    return { wrap, input };
  }

  function close() {
    panel?.remove();
    panel = null;
    onDismiss = null;
    openSpot = null;
    titleEl = null;
    openName = '';
    document.removeEventListener('keydown', onKey, true);
  }

  // "<call> @ <reference>", with the operator's name appended once it is known - it is
  // fetched separately and arrives after the form is open.
  function renderTitle() {
    if (!titleEl || !openSpot) return;
    titleEl.textContent = `${openSpot.activator} @ ${openSpot.reference}` +
      (openName ? ` — ${openName}` : '');
  }

  // Called by main.js when the name lookup resolves. Ignored unless the form is still
  // open on the same activation.
  function setActivatorName(call, name) {
    if (!openSpot || !name) return;
    if (String(call).toUpperCase() !== String(openSpot.activator).toUpperCase()) return;
    openName = String(name).trim();
    renderTitle();
  }

  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  }

  // spot     - snapshot taken when the button was pressed
  // settings - for the remembered transmit power
  // submit   - async (input) => result, does the identity re-check and the send
  function open(spot, settings, submit, anchor) {
    close();

    openSpot = spot;
    panel = el('div', 'phh-panel');
    titleEl = el('div', 'phh-panel-title');
    panel.append(titleEl);
    renderTitle();   // name filled in later via setActivatorName(), if any

    const sub = el('div', 'phh-panel-sub',
      `${spot.mode || 'no mode'} · ${spot.locationDesc || 'no region'}` +
      (spot.name ? ` · ${spot.name}` : ''));
    panel.append(sub);

    const rows = el('div', 'phh-panel-grid');
    const rstS = field('Sent', self.PHH_LOGQSO.defaultRst(spot.mode), { size: 5 });
    const rstR = field('Rcvd', self.PHH_LOGQSO.defaultRst(spot.mode), { size: 5 });
    // Editable, and deliberately so: the spotted frequency is typed by whoever posted
    // the spot and drifts on automatic re-spots, so it must never reach a permanent log
    // entry without the user having seen it (DR-5.5).
    const freq = field('kHz', spot.frequency, {
      size: 10, inputMode: 'decimal',
      title: 'As spotted — check it against your radio before logging'
    });
    // Editable for the same reason as the frequency: whoever posted the spot chose the
    // mode, and it is sometimes simply wrong - an SSB spot that is really CW, or the
    // reverse. Some spots carry no mode at all, and this is where that gets supplied.
    const mode = field('Mode', (spot.mode || '').toUpperCase(), {
      size: 6, options: MODES,
      title: 'As spotted — correct it if the spot is mislabelled'
    });
    const pwr = field('Watts', settings.lastTxPower || '', { size: 5 });
    rows.append(rstS.wrap, rstR.wrap, freq.wrap, mode.wrap, pwr.wrap);
    panel.append(rows);

    // Correcting the mode should carry the reports with it - an SSB spot that is really
    // CW wants 599, not 59. Only fields still holding the default are updated, so
    // anything typed by hand is left alone.
    let shownFor = (spot.mode || '').toUpperCase();
    mode.input.addEventListener('input', () => {
      const next = mode.input.value.trim().toUpperCase();
      const was = self.PHH_LOGQSO.defaultRst(shownFor);
      const now = self.PHH_LOGQSO.defaultRst(next);
      if (was !== now) {
        if (rstS.input.value.trim() === was) rstS.input.value = now;
        if (rstR.input.value.trim() === was) rstR.input.value = now;
      }
      shownFor = next;
    });

    const comment = field('Comment',
      settings.prefillParkComment ? self.PHH_LOGQSO.parkComment(spot) : '',
      { size: 24 });
    comment.wrap.classList.add('phh-field-wide');
    panel.append(comment.wrap);

    // Re-spotting. Separate from logging because it goes somewhere else and says
    // something different: the log comment records the park for your own records, the
    // spot comment tells other hunters how you heard them and from where.
    //
    // The frequency and mode sent are the ones in this form, which is the point - an
    // activator who mistypes their frequency stays invisible until someone who worked
    // them corrects it.
    let respot = null;
    if (settings.enableRespot) {
      respot = checkbox('Also re-spot', settings.respotDefault,
        'Posts a spot to POTA using the frequency and mode above.');
      const spotComment = field('Spot says',
        self.PHH_SPOT.buildComment(settings.respotTemplate, {
          rst: rstS.input.value, qth: settings.myQth, grid: settings.myGrid
        }), { size: 22 });
      spotComment.wrap.classList.add('phh-field-wide');

      // Shown and editable before it goes out - nothing is composed invisibly and
      // published on the operator's behalf.
      const sync = () => {
        spotComment.wrap.style.display = respot.input.checked ? '' : 'none';
        // Ticking this makes the panel taller. It was placed against the height it had
        // when it opened, so on a row near the bottom of the window the extra field
        // pushed the buttons below the edge of the screen with no way to reach them.
        // Anything that changes the height has to re-place it.
        //
        // Guarded because sync() also runs once before the panel is in the document,
        // where every measurement would be zero.
        if (panel?.isConnected) position(panel, anchor);
      };
      respot.input.addEventListener('change', sync);
      // The report is what the spot comment is mostly about, so keep them together
      // until the operator edits the comment themselves.
      let commentTouched = false;
      spotComment.input.addEventListener('input', () => { commentTouched = true; });
      rstS.input.addEventListener('input', () => {
        if (commentTouched) return;
        spotComment.input.value = self.PHH_SPOT.buildComment(settings.respotTemplate, {
          rst: rstS.input.value, qth: settings.myQth, grid: settings.myGrid
        });
      });
      sync();

      panel.append(respot.wrap, spotComment.wrap);
      respot.comment = spotComment.input;
    }

    const status = el('div', 'phh-panel-status');
    panel.append(status);

    const actions = el('div', 'phh-panel-actions');
    const logBtn = el('button', 'phh-panel-log', 'Log contact');
    const cancel = el('button', 'phh-panel-cancel', 'Cancel');
    actions.append(logBtn, cancel);
    panel.append(actions);

    cancel.addEventListener('click', close);

    logBtn.addEventListener('click', async () => {
      logBtn.disabled = true;
      status.textContent = 'Sending…';
      status.className = 'phh-panel-status';

      // A throwing submit used to leave the button disabled and the status stuck on
      // "Sending…" for ever, with the real error visible only in the console. Whatever
      // goes wrong, the form has to become usable again and say something.
      let result;
      try {
        result = await submit({
          rstSent: rstS.input.value,
          rstRcvd: rstR.input.value,
          txPower: pwr.input.value,
          comment: comment.input.value,
          frequency: freq.input.value,
          mode: mode.input.value,
          respot: !!respot?.input.checked,
          spotComment: respot ? respot.comment.value : ''
        });
      } catch (err) {
        console.error('[PHH] logging failed:', err);
        result = { state: 'failed', text: `Something went wrong: ${err.message || err}` };
      }
      logBtn.disabled = false;

      const say = (cls, text) => { status.className = 'phh-panel-status ' + cls; status.textContent = text; };

      // Logging and spotting succeed or fail independently, and are reported that way:
      // a failed spot must never suggest the contact was not logged.
      const spotNote = {
        // Confirmed says the reply was lost but the spot is in the feed - worth
        // distinguishing, because the operator saw it stall.
        spotted: result.spot?.confirmed
          ? ' Re-spotted — confirmed in the spot list.'
          : ' Re-spotted.',
        'too-soon': ' Not re-spotted — already spotted in the last few minutes.',
        invalid: ` Not re-spotted: ${(result.spot?.problems || []).join('; ')}`,
        disabled: '',
        expired: ' Not re-spotted — your pota.app session expired.',
        'signed-out': ' Not re-spotted — not signed in to pota.app.',
        // POTA rejected the token on the spot itself. Without this the outcome fell
        // through to '' and the operator was told nothing at all.
        unauthorised: ' Not re-spotted — pota.app rejected the sign-in. Reload the page and try again.',
        unreachable: ' Not re-spotted — could not reach POTA.',
        // The outcome is not known either way. Never say "not spotted" here, and never
        // say POTA did not receive it: the feed aggregates and can lag, so not seeing a
        // spot is no evidence it is missing. An earlier version claimed absence on
        // exactly this evidence and sent the operator to duplicate a spot that had landed.
        unknown: ' Re-spot sent, but POTA did not reply — check the spot list before sending another.',
        unconfirmed: ' Re-spot sent, but not yet visible in the spot list — check there before sending another.',
        failed: ` Not re-spotted: ${result.spot?.text || 'POTA refused it'}`
      }[result.spot?.state] ?? '';

      switch (result.state) {
        case 'logged':
          say(result.spot && result.spot.state !== 'spotted' ? 'warn' : 'ok', 'Logged.' + spotNote);
          if (!result.spot || result.spot.state === 'spotted') setTimeout(close, 1400);
          break;
        case 'duplicate': say('warn', 'Already logged — the connector rejected it as a duplicate.' + spotNote); break;
        case 'invalid':   say('bad', 'Not sent: ' + result.problems.join('; ')); break;
        case 'disabled':  say('bad', 'Logging is switched off in the extension options.'); break;
        case 'too-old':   say('bad', 'Your connector is too old for this extension — update it.'); break;
        case 'unreachable':
          say('bad', `No answer from the connector at ${result.where}. Is it running?`); break;
        default:          say('bad', result.text || 'Failed.'); break;
      }
    });

    document.body.append(panel);
    position(panel, anchor);
    rstR.input.focus();
    rstR.input.select();
    document.addEventListener('keydown', onKey, true);
  }

  // Kept inside the viewport, and anchored near whatever was clicked so the connection
  // between the row and the form stays obvious.
  function position(node, anchor) {
    const r = anchor?.getBoundingClientRect?.();
    const w = node.offsetWidth, h = node.offsetHeight;
    let left = r ? r.left : (innerWidth - w) / 2;
    let top = r ? r.bottom + 6 : 80;
    left = Math.max(8, Math.min(left, innerWidth - w - 8));
    top = Math.max(8, Math.min(top, innerHeight - h - 8));
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
  }

  self.PHH_LOGPANEL = { open, close, setActivatorName, isOpen: () => !!panel };
})();
