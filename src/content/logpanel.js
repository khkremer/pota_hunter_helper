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

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  function field(labelText, value, opts = {}) {
    const wrap = el('label', 'phh-field');
    wrap.append(el('span', 'phh-field-label', labelText));
    const input = el('input');
    input.value = value ?? '';
    input.type = 'text';
    if (opts.size) input.size = opts.size;
    if (opts.title) input.title = opts.title;
    if (opts.inputMode) input.inputMode = opts.inputMode;
    wrap.append(input);
    return { wrap, input };
  }

  function close() {
    panel?.remove();
    panel = null;
    onDismiss = null;
    document.removeEventListener('keydown', onKey, true);
  }

  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  }

  // spot     - snapshot taken when the button was pressed
  // settings - for the remembered transmit power
  // submit   - async (input) => result, does the identity re-check and the send
  function open(spot, settings, submit, anchor) {
    close();

    panel = el('div', 'phh-panel');
    panel.append(el('div', 'phh-panel-title', `${spot.activator} @ ${spot.reference}`));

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
    const pwr = field('Watts', settings.lastTxPower || '', { size: 5 });
    rows.append(rstS.wrap, rstR.wrap, freq.wrap, pwr.wrap);
    panel.append(rows);

    const comment = field('Comment',
      settings.prefillParkComment ? self.PHH_LOGQSO.parkComment(spot) : '',
      { size: 24 });
    comment.wrap.classList.add('phh-field-wide');
    panel.append(comment.wrap);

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
      const result = await submit({
        rstSent: rstS.input.value,
        rstRcvd: rstR.input.value,
        txPower: pwr.input.value,
        comment: comment.input.value,
        frequency: freq.input.value
      });
      logBtn.disabled = false;

      const say = (cls, text) => { status.className = 'phh-panel-status ' + cls; status.textContent = text; };
      switch (result.state) {
        case 'logged':    say('ok', 'Logged.'); setTimeout(close, 900); break;
        case 'duplicate': say('warn', 'Already logged — the connector rejected it as a duplicate.'); break;
        case 'changed':   say('bad', result.text); break;
        case 'invalid':   say('bad', 'Not sent: ' + result.problems.join('; ')); break;
        case 'disabled':  say('bad', 'Logging is switched off in the extension options.'); break;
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

  self.PHH_LOGPANEL = { open, close, isOpen: () => !!panel };
})();
