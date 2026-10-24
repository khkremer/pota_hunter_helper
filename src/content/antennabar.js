// A floating control for the Node-RED antenna switch.
//
// Kept out of main.js on purpose. That file matches feed records to rows and puts
// controls on them; this is a single page-global control that has nothing to do with
// any row. It carries its own small lifecycle - context check, ask(), shutdown - rather
// than share main.js's, so the two features stay independent and this one's placement
// can move without touching the row code.
//
// The control never fetches. Content scripts cannot read a cross-origin reply anyway;
// it messages the worker, which holds the host permission. See src/lib/antenna.js and
// the antennaStatus/antennaSelect handlers in src/background.js.

(() => {
  'use strict';

  const OFF_LABEL = 'All Off';
  // Where the operator dragged the control to, if anywhere. Its own storage key, not a
  // setting, so writing it does not go through PHH_SETTINGS.onChange and re-enter apply().
  // The key the next.pota.app beta used, kept so the position chosen there carries over.
  // The previous site's key holds positions from a different layout, some of them under
  // this one's app bar, which draws above this panel and would leave it unreachable.
  const POS_KEY = 'phhAntennaBarPosNext';

  let settings = self.PHH_SETTINGS.DEFAULTS;
  let bar = null;             // the container, or null when not built
  let buttons = [];           // [offBtn, ant1Btn, ant2Btn, ant3Btn]
  let pollTimer = null;
  // Bumped on every apply(); a poll loop from a superseded settings generation sees the
  // mismatch and stops rescheduling itself, so overlapping chains cannot pile up.
  let generation = 0;
  let dead = false;

  // Same signal main.js uses: reloading, updating or disabling the extension severs
  // chrome.runtime and every call throws "Extension context invalidated".
  function contextAlive() {
    try { return !!chrome.runtime?.id; } catch { return false; }
  }

  function shutdown(why) {
    if (dead) return;
    dead = true;
    clearTimeout(pollTimer);
    removeEventListener('resize', clampIntoView);
    bar?.remove();
    bar = null;
    console.info(`[PHH] antenna control stopped: ${why}.`);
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

  // --- building -------------------------------------------------------------

  function build() {
    if (bar) return;
    bar = document.createElement('div');
    bar.className = 'phh-antbar';

    const tag = document.createElement('span');
    tag.className = 'phh-antbar-tag';
    tag.textContent = 'ANT';
    tag.title = 'Drag to move';
    makeDraggable(tag);
    bar.append(tag);

    // Position 0 is All Off, then one button per antenna. The position is the index.
    buttons = [OFF_LABEL, '', '', ''].map((_, position) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'phh-antbar-btn';
      b.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        select(position);
      });
      bar.append(b);
      return b;
    });

    (document.body || document.documentElement).append(bar);
    relabel();
    restorePosition();
  }

  // --- placement: default bottom-right, dragged by the "ANT" handle, remembered ------

  // Left/top in pixels, clamped so at least the handle stays reachable however the
  // window has since been resized. Setting left/top means also clearing the CSS default
  // corner, or the box would be pinned to two edges at once.
  function applyPosition(left, top) {
    if (!bar) return;
    const maxLeft = Math.max(0, innerWidth - bar.offsetWidth - 2);
    const maxTop = Math.max(0, innerHeight - bar.offsetHeight - 2);
    bar.style.left = Math.min(Math.max(0, left), maxLeft) + 'px';
    bar.style.top = Math.min(Math.max(0, top), maxTop) + 'px';
    bar.style.right = 'auto';
    bar.style.bottom = 'auto';
  }

  // A moved control that a smaller window has pushed off-screen is dragged back on the
  // next resize rather than being lost. Untouched (still corner-anchored) it is left be.
  function clampIntoView() {
    if (!bar || !bar.style.left) return;
    applyPosition(parseFloat(bar.style.left), parseFloat(bar.style.top));
  }

  function savePosition() {
    if (!bar || !bar.style.left) return;
    try {
      chrome.storage.local.set({
        [POS_KEY]: { left: parseFloat(bar.style.left), top: parseFloat(bar.style.top) }
      });
    } catch { /* context gone */ }
  }

  function restorePosition() {
    try {
      chrome.storage.local.get(POS_KEY, got => {
        if (chrome.runtime.lastError || !bar) return;
        const p = got?.[POS_KEY];
        if (p && Number.isFinite(p.left) && Number.isFinite(p.top)) applyPosition(p.left, p.top);
      });
    } catch { /* context gone */ }
  }

  function makeDraggable(handle) {
    handle.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || !bar) return;
      ev.preventDefault();
      const rect = bar.getBoundingClientRect();
      const offX = ev.clientX - rect.left;
      const offY = ev.clientY - rect.top;
      bar.classList.add('phh-antbar-dragging');
      try { handle.setPointerCapture(ev.pointerId); } catch { /* not capturable */ }

      const move = e => applyPosition(e.clientX - offX, e.clientY - offY);
      const end = e => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', end);
        handle.removeEventListener('pointercancel', end);
        try { handle.releasePointerCapture(e.pointerId); } catch { /* already released */ }
        bar?.classList.remove('phh-antbar-dragging');
        savePosition();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    });
  }

  function relabel() {
    if (!bar) return;
    const names = self.PHH_ANTENNA.labels(settings);
    buttons[0].textContent = OFF_LABEL;
    for (let i = 1; i <= 3; i++) buttons[i].textContent = names[i - 1];
  }

  // --- state on the control ----------------------------------------------------

  function setActive(position) {
    buttons.forEach((b, i) => b.classList.toggle('phh-antbar-on', i === position));
  }

  // Node-RED unreachable: the buttons cannot do anything, so they say so rather than
  // look pressable. Same idea as LOG/QSY struck through when the connector is down.
  function setDown(why) {
    bar.classList.add('phh-antbar-down');
    bar.classList.remove('phh-antbar-warn');
    setActive(-1);
    for (const b of buttons) { b.disabled = true; b.title = why; }
  }

  // Node-RED answered but the switch (the Pico) did not. Different fault, different fix.
  function setSwitchError() {
    bar.classList.add('phh-antbar-warn');
    bar.classList.remove('phh-antbar-down');
    setActive(0);
    for (const b of buttons) {
      b.disabled = false;
      b.title = 'Node-RED answered, but the antenna switch did not respond.';
    }
  }

  function setLive(position) {
    bar.classList.remove('phh-antbar-down', 'phh-antbar-warn');
    setActive(position);
    const names = [OFF_LABEL, ...self.PHH_ANTENNA.labels(settings)];
    buttons.forEach((b, i) => {
      b.disabled = false;
      b.title = i === position ? `${names[i]} is selected` : `Switch to ${names[i]}`;
    });
  }

  function flash(button, cls) {
    if (!button?.isConnected) return;
    button.classList.add('phh-flash-' + cls);
    setTimeout(() => button.classList.remove('phh-flash-' + cls),
      cls === 'ok' ? 900 : 2200);
  }

  // --- polling and acting ----------------------------------------------------

  const base = () => String(settings.antennaUrl || '').replace(/\/+$/, '');

  async function poll() {
    if (dead || !bar) return;
    const res = await ask({ type: 'antennaStatus' });
    if (!bar) return;                       // switched off, or shut down, while waiting
    const r = res?.ok ? res.result : null;

    if (!r) { setDown('The extension worker did not respond.'); return; }
    switch (r.state) {
      case 'ok':           setLive(r.position); break;
      case 'switch-error': setSwitchError(); break;
      case 'disabled':     teardown(); break;   // setting went off underneath us
      case 'unreachable':
        setDown(`No answer from ${base()} — is Node-RED running?`);
        break;
      default:
        setDown(`Node-RED replied: ${r.text || 'error'}`);
    }
  }

  async function select(position) {
    if (!bar || bar.classList.contains('phh-antbar-down')) return;
    const button = buttons[position];

    // Move the highlight at once so the press feels answered; the confirming poll below
    // is the source of truth and will correct it if the switch disagrees.
    setActive(position);
    button.classList.add('phh-antbar-pending');

    const res = await ask({ type: 'antennaSelect', position });
    button?.classList.remove('phh-antbar-pending');
    const r = res?.ok ? res.result : null;

    if (r?.state === 'sent') {
      flash(button, 'ok');
      // The relay switches after the 200 came back, so read the real state twice: once
      // almost immediately, once after the serial round-trip has had time to settle.
      setTimeout(poll, 400);
      setTimeout(poll, 1500);
      return;
    }

    flash(button, 'bad');
    const why =
      !r ? 'The extension worker did not respond.'
      : r.state === 'unreachable' ? `No answer from ${base()}.`
      : r.state === 'disabled' ? 'The antenna control is switched off in the options.'
      : r.state === 'invalid' ? (r.text || 'That is not a valid position.')
      : `Node-RED replied: ${r.text || 'error'}`;
    console.warn('[PHH]', why);
    if (button) button.title = why;
    poll();   // put the highlight back where it really is
  }

  // --- wiring --------------------------------------------------------------

  function teardown() {
    clearTimeout(pollTimer);
    pollTimer = null;
    bar?.remove();
    bar = null;
    buttons = [];
  }

  function apply(next) {
    settings = next;
    if (dead) return;

    const mine = ++generation;
    clearTimeout(pollTimer);

    if (!settings.enableAntenna) { teardown(); return; }

    build();
    relabel();
    // Restart the cadence from the new interval, and read once now so the control is
    // not blank until the first tick.
    const loop = () => {
      if (mine !== generation || dead || !bar) return;
      poll();
      pollTimer = setTimeout(loop, self.PHH_ANTENNA.pollMs(settings));
    };
    loop();
  }

  self.PHH_SETTINGS.load().then(apply);
  self.PHH_SETTINGS.onChange(apply);
  addEventListener('resize', clampIntoView);
})();
