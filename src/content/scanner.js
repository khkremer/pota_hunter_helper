// The scan control - stepping the radio down the list - shared by both sites.
//
// Steps the radio down the list, dwelling on each spot. The order and the arithmetic
// are in PHH_SCAN (pure, tested); everything here is the parts that need the DOM, the
// timer, or the radio. What it does not know is the page: which rows there are, in what
// order, and which element carries the marker. Each site's content script answers
// those, the same split as actions.js.
//
// The queue is frozen at Start in on-screen row order, as { activator, reference }
// pairs - the stable key. Each step re-resolves its pair against the live feed, so a
// frequency corrected while the scan runs is the one tuned, and a pair that has left
// the feed (or a spot with no mode) is skipped rather than stalled on. At the end the
// cursor wraps and the queue is re-snapshotted, so it loops with whatever is on the
// list then.

(() => {
  'use strict';

  // ask(message) -> Promise<response|null>. settings(), hunted(), spots() return the
  // content script's current values. pairsInOrder() lists the rendered spots top to
  // bottom as { activator, reference }; findRow(pair) returns the element to scroll to,
  // or null. schedule() asks for a pass, which repaints the marker through mark().
  //
  // newParksFilter: whether the panel offers its own "new parks" checkbox. A site that
  // filters its list by hunted status itself passes false, and the scan follows whatever
  // the list shows; startHint then says where that filter is.
  //
  // panelKey: where the panel's dragged position is remembered. Each site needs its own:
  // a spot that is clear on one can be under the other's app bar, which draws above our
  // panels (deliberately - they stay below the sites' menus), leaving the panel there
  // but unreachable.
  function create({ ask, settings, hunted, spots, qsyAvailability, pairsInOrder,
                    findRow, schedule, isDead, newParksFilter = true, startHint = '',
                    panelKey = 'phhScanPanelPos' }) {

    // `queue` is a frozen array of pairs in display order; `cursor` indexes it.
    let scan = { on: false, paused: false, queue: [], cursor: -1, timer: null };
    let panel = null;     // the PHH_FLOATPANEL handle, or null when the feature is off
    let ui = null;        // { start, pause, back, count, filter, msg } control refs
    let msgTimer = null;

    // Without the checkbox the setting is ignored outright: it is shared with the other
    // site, and honouring it here would narrow the scan with nothing on screen saying so.
    const newOnly = () => newParksFilter && !!settings().scanNewParksOnly;

    const filterState = () => ({
      newParksOnly: newOnly(),
      huntedParks: hunted()?.state === 'ok' ? hunted().parks : null
    });

    const currentPair = () => (scan.on && scan.cursor >= 0 ? scan.queue[scan.cursor] : null);

    // Called by the site's pass for every row, every time: the current pair changes as
    // the scan steps, rows change identity underneath it, and the annotation is skipped
    // by the identity stamp - so nothing else would keep the marker on the right row.
    function mark(el, got) {
      const cur = currentPair();
      el.classList.toggle('phh-scanning', !!cur && !!got && PHH_SCAN.keyOf(cur) === PHH_SCAN.keyOf(got));
    }

    function clearMarker() {
      for (const n of document.querySelectorAll('.phh-scanning')) n.classList.remove('phh-scanning');
    }

    function revealCurrent() {
      schedule();                              // let the pass paint the marker
      const cur = currentPair();
      const row = cur && findRow(cur);
      if (row) { try { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* jsdom etc. */ } }
    }

    // The panel has no room for a dialog, so a one-line message strip carries outcomes and
    // reasons, cleared after a few seconds.
    function flash(text) {
      if (!ui) { console.info('[PHH] scan:', text); return; }
      ui.msg.textContent = text;
      ui.msgIsReason = false;
      clearTimeout(msgTimer);
      // Re-rendered afterwards so a standing reason, if there is one, comes back.
      msgTimer = setTimeout(() => {
        if (ui) { ui.msg.textContent = ''; render(); }
      }, 4000);
    }

    function reason() {
      if (!settings().enableQsy) return 'Switch on rig control (QSY) to use the scan.';
      return qsyAvailability().why || 'Rig control is not available.';
    }

    function start() {
      const can = qsyAvailability();
      if (!can.ok) { flash(reason()); return; }

      const queue = PHH_SCAN.buildQueue(pairsInOrder(), filterState());
      if (!queue.length) {
        flash(newOnly() ? 'No new-park spots to scan.' : 'No spots to scan.');
        return;
      }
      clearTimeout(scan.timer);
      scan = { on: true, paused: false, queue, cursor: -1, timer: null };
      render();
      run();
    }

    function stop() {
      clearTimeout(scan.timer);
      scan = { on: false, paused: false, queue: [], cursor: -1, timer: null };
      clearMarker();
      render();
      schedule();                             // repaint the rows without the marker
    }

    function pause() {
      if (!scan.on || scan.paused) return;
      scan.paused = true;
      clearTimeout(scan.timer);
      render();
    }

    function resume() {
      if (!scan.on || !scan.paused) return;
      scan.paused = false;
      render();
      run();
    }

    // Back = pause, then step the cursor back one (wrapping) and tune that spot. The
    // operator heard something and wants to sit on it; Resume carries on forward from here.
    function back() {
      if (!scan.on) return;
      scan.paused = true;
      clearTimeout(scan.timer);
      tuneStep(-1);
      render();
    }

    function resnapshot() {
      const queue = PHH_SCAN.buildQueue(pairsInOrder(), filterState());
      // If the fresh queue is empty - everything worked, or the list momentarily gone -
      // keep stepping the old one rather than ending the scan.
      if (queue.length) { scan.queue = queue; scan.cursor = -1; }
    }

    // One tune. Moves the cursor in `dir` past anything that cannot be tuned, sets the
    // marker, scrolls the row into view, sends the QSY, and reports the outcome. Does NOT
    // schedule the next one - run() does that.
    async function tuneStep(dir) {
      if (!scan.on || isDead()) return;

      const can = qsyAvailability();
      if (!can.ok) { pause(); flash(reason()); return; }

      const found = PHH_SCAN.seek(scan.queue, scan.cursor, spots(), dir);
      if (found.cursor < 0) {
        pause();
        flash(newOnly()
          ? 'No new-park spots in the queue can be tuned right now.'
          : 'Nothing in the queue can be tuned right now.');
        return;
      }
      scan.cursor = found.cursor;
      revealCurrent();
      render();

      const res = await ask({ type: 'qsy', spot: found.spot });
      if (!scan.on) return;                   // stopped while the tune was in flight
      const r = res?.ok ? res.result : null;
      if (r && (r.state === 'unreachable' || r.state === 'too-old')) pause();
      flash(r ? outcome(r, found.spot) : 'The extension worker did not respond.');
    }

    async function run() {
      if (!scan.on || scan.paused || isDead()) return;
      const before = scan.cursor;
      await tuneStep(+1);
      if (!scan.on || scan.paused || isDead()) return;
      // The cursor not advancing means seek() wrapped: a lap is done, so take a fresh
      // snapshot for the next one.
      if (scan.cursor <= before) resnapshot();
      scan.timer = setTimeout(run, PHH_SCAN.dwellMs(settings()));
    }

    function outcome(r, spot) {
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

    // A manual tune is an override: if the scan is running, stop it stepping on top of
    // whatever the operator just chose.
    function manualTune() {
      if (scan.on && !scan.paused) { pause(); flash('Paused — you tuned manually.'); }
    }

    // Rig control may have just gone away under a running scan; stop it stepping into a
    // connector that is no longer there.
    function connectorChanged() {
      if (scan.on && !scan.paused && !qsyAvailability().ok) { pause(); flash(reason()); }
      render();
    }

    // --- the panel ----------------------------------------------------------

    function button(glyph, onClick) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'phh-scan-btn';
      b.textContent = glyph;
      b.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); onClick(); });
      return b;
    }

    function ensurePanel() {
      if (panel) return;
      panel = self.PHH_FLOATPANEL.create({
        storageKey: panelKey, handleText: 'SCAN', className: 'phh-scanpanel'
      });

      const startBtn = button('▶', () => (scan.on ? stop() : start()));
      const pauseBtn = button('⏸', () => (scan.paused ? resume() : pause()));
      const backBtn = button('◀', back);

      const count = document.createElement('span');
      count.className = 'phh-scan-count';

      let filter = null;
      let filterLabel = null;
      if (newParksFilter) {
        filterLabel = document.createElement('label');
        filterLabel.className = 'phh-scan-filter';
        filter = document.createElement('input');
        filter.type = 'checkbox';
        filter.addEventListener('change', () => {
          self.PHH_SETTINGS.save({ scanNewParksOnly: filter.checked });
          if (scan.on) flash('New-parks filter takes effect on the next lap.');
        });
        filterLabel.append(filter, document.createTextNode(' new parks'));
      }

      const msg = document.createElement('span');
      msg.className = 'phh-scan-msg';

      panel.body.append(...[startBtn, pauseBtn, backBtn, count, filterLabel, msg].filter(Boolean));
      ui = { start: startBtn, pause: pauseBtn, back: backBtn, count, filter, msg };
      panel.mount();
      render();
    }

    function render() {
      if (!ui) return;
      const can = qsyAvailability();
      const signedIn = hunted()?.state === 'ok';

      ui.start.textContent = scan.on ? '■' : '▶';
      ui.start.title = scan.on ? 'Stop the scan'
        : 'Start scanning down the list' + (startHint ? '. ' + startHint : '');
      ui.start.disabled = !scan.on && !can.ok;

      ui.pause.textContent = scan.paused ? '▶' : '⏸';
      ui.pause.title = scan.paused ? 'Resume' : 'Pause';
      ui.pause.disabled = !scan.on;

      ui.back.title = 'Pause and step back one';
      ui.back.disabled = !scan.on;

      if (ui.filter) {
        ui.filter.checked = !!settings().scanNewParksOnly;
        ui.filter.disabled = settings().scanNewParksOnly ? false : !signedIn;
        ui.filter.parentElement.title = signedIn
          ? 'Scan only parks not in your hunter log'
          : 'Sign in to pota.app to filter by new parks';
      }

      ui.count.textContent = scan.on
        ? `${scan.queue.length ? scan.cursor + 1 : 0} / ${scan.queue.length}`
        : (can.ok ? 'ready' : '');

      panel.el.classList.toggle('phh-scan-unavail', !scan.on && !can.ok);
      // The standing "why not" line is owned here and kept current: replaced when the
      // reason changes, and cleared once the scan can run. It used to be written once and
      // never cleared, so the "Checking…" shown before the first connector answer stuck
      // around with QSY working fine. A transient flash message is never overwritten.
      if (ui.msgIsReason || !ui.msg.textContent) {
        const why = !scan.on && !can.ok ? reason() : '';
        ui.msg.textContent = why;
        ui.msgIsReason = !!why;
      }
    }

    // Shows or removes the panel to match the settings.
    function apply() {
      if (isDead()) return;
      if (settings().enableScan) {
        ensurePanel();
        render();
      } else {
        if (scan.on) stop();
        panel?.destroy();
        panel = ui = null;
      }
    }

    // For shutdown: the marker is a class on the site's own row, so it is stripped too.
    function destroy() {
      clearTimeout(scan.timer);
      clearTimeout(msgTimer);
      scan = { on: false, paused: false, queue: [], cursor: -1, timer: null };
      panel?.destroy();
      panel = ui = null;
      clearMarker();
    }

    return { mark, apply, render, flash, manualTune, connectorChanged, destroy };
  }

  self.PHH_SCANNER = { create };
})();
