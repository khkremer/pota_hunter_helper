// Which radio QSY tunes, when the connector has more than one.
//
// A page-global control like the antenna panel, kept apart from main.js for the same
// reason: it belongs to no row. It never talks to the radios. Choosing one only saves
// `activeRadio`; the worker reads that when the next QSY - chip, frequency click or
// scan step - is sent. Saving it goes through PHH_SETTINGS, so main.js redraws the
// rows and their tooltips name the newly selected radio.
//
// Shown only while QSY is on and the connector lists two or more radios. With one there
// is nothing to choose, and a control that does nothing is clutter.

(() => {
  'use strict';

  // Its own position, like the other panels. Not a setting, so dragging it does not
  // redraw the rows.
  const POS_KEY = 'phhRigBarPos';
  const POLL_MS = 30_000;

  let settings = self.PHH_SETTINGS.DEFAULTS;
  let connector = { state: 'unknown' };
  // The last list the connector gave, kept while it is unreachable so the bar can say
  // so in place rather than vanish and reappear.
  let radios = [];
  let panel = null;
  let buttons = new Map();     // id -> button
  let shownIds = '';
  let pollTimer = null;
  let polling = false;         // one chain of polls, however often poll() is called
  let dead = false;

  function contextAlive() {
    try { return !!chrome.runtime?.id; } catch { return false; }
  }

  function shutdown(why) {
    if (dead) return;
    dead = true;
    clearTimeout(pollTimer);
    panel?.destroy();
    panel = null;
    console.info(`[PHH] radio selector stopped: ${why}.`);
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

  function teardown() {
    panel?.destroy();
    panel = null;
    buttons = new Map();
    shownIds = '';
  }

  function build() {
    const ids = radios.map(r => r.id + ':' + r.name).join('|');
    if (panel && ids === shownIds) return;
    teardown();
    shownIds = ids;

    panel = self.PHH_FLOATPANEL.create({
      storageKey: POS_KEY, handleText: 'RIG', className: 'phh-rigbar'
    });
    for (const r of radios) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'phh-rigbar-btn';
      b.textContent = r.name;
      b.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        choose(r.id);
      });
      panel.body.append(b);
      buttons.set(r.id, b);
    }
    panel.mount();
  }

  function render() {
    if (dead) return;
    const live = self.PHH_RADIOS.list(connector);
    if (live.length) radios = live;

    // Nothing to choose, or rig control switched off: no bar. A connector that has gone
    // away keeps the bar it had, marked down, like LOG and QSY struck through.
    const down = connector.state !== 'ok';
    if (!settings.enableQsy || radios.length < 2 || (!down && live.length < 2)) {
      teardown();
      return;
    }
    build();

    const current = down ? null : self.PHH_RADIOS.selected(settings, connector);
    const missing = settings.activeRadio && !radios.some(r => r.id === settings.activeRadio);
    panel.el.classList.toggle('phh-rigbar-down', down);
    for (const r of radios) {
      const b = buttons.get(r.id);
      const on = current?.id === r.id;
      b.classList.toggle('phh-rigbar-on', on);
      b.disabled = down;
      b.title = down ? 'Your connector is not answering, so no radio can be tuned.'
        : on ? `QSY, the frequency and the scan tune the ${r.name}` +
               (missing ? ` (the radio chosen before, "${settings.activeRadio}", ` +
                          'is not on the connector now)' : '')
        : `Tune the ${r.name} instead`;
    }
  }

  async function choose(id) {
    if (!panel || panel.el.classList.contains('phh-rigbar-down')) return;
    if (self.PHH_RADIOS.selected(settings, connector)?.id === id) return;
    // Highlight at once; the save comes back through onChange and renders for real.
    for (const [rid, b] of buttons) b.classList.toggle('phh-rigbar-on', rid === id);
    try {
      await self.PHH_SETTINGS.save({ activeRadio: id });
    } catch (err) {
      shutdown(String(err.message || err));
    }
  }

  async function poll() {
    if (dead || polling) return;
    polling = true;
    clearTimeout(pollTimer);
    if (settings.enableQsy) {
      const res = await ask({ type: 'connector' });
      if (res?.ok) connector = res.status;
      render();
    }
    polling = false;
    if (!dead) pollTimer = setTimeout(poll, POLL_MS);
  }

  function apply(next) {
    const wasOn = settings.enableQsy;
    settings = next;
    if (dead) return;
    if (!settings.enableQsy) { teardown(); return; }
    render();
    if (!wasOn) poll();
  }

  // DEFAULTS has QSY off, so the first apply() with it on starts the polling.
  self.PHH_SETTINGS.load().then(apply);
  self.PHH_SETTINGS.onChange(apply);
})();
