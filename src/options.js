(async () => {
  'use strict';

  const { load, save } = self.PHH_SETTINGS;
  const saved = document.getElementById('saved');

  // These two selectors must not overlap. `input[data-key]` would also match the text
  // fields, attaching both handlers to them - so typing a hostname would fire the
  // checkbox handler too and save `proxyHost: false` alongside the real value, with
  // whichever write landed last deciding the outcome.
  const boxes = Array.from(document.querySelectorAll('input[type=checkbox][data-key]'));
  const texts = Array.from(document.querySelectorAll('input[type=text][data-key], select[data-key]'));

  const settings = await load();
  for (const box of boxes) box.checked = !!settings[box.dataset.key];
  for (const t of texts) t.value = settings[t.dataset.key] ?? '';

  let hideTimer = null;
  function flash() {
    saved.classList.add('on');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => saved.classList.remove('on'), 1200);
  }

  const proxyOrigin = s => `${s.proxyProto || 'http'}://${s.proxyHost || 'localhost'}:${s.proxyPort || 8073}/*`;

  // Permission for the connector's address is requested only when logging or rig
  // control is switched on, and only for that one origin (NFR-1.2). It must be asked
  // for from a user gesture, which is why it lives on the checkbox handler.
  async function ensureProxyPermission() {
    const current = await load();
    const origins = [proxyOrigin(current)];
    if (await chrome.permissions.contains({ origins })) return true;
    try { return await chrome.permissions.request({ origins }); }
    catch { return false; }
  }

  // Same idea for the antenna switch's Node-RED address. Its origin is derived from a
  // single URL field, so it can fail to parse - say so rather than call request() with
  // nothing usable.
  async function ensureAntennaPermission() {
    const current = await load();
    const origin = self.PHH_ANTENNA.origin(current);
    if (!origin) {
      document.getElementById('antenna_status').textContent = 'Enter a valid address first.';
      return false;
    }
    if (await chrome.permissions.contains({ origins: [origin] })) return true;
    try { return await chrome.permissions.request({ origins: [origin] }); }
    catch { return false; }
  }

  for (const box of boxes) {
    box.addEventListener('change', async () => {
      if (box.checked && (box.dataset.key === 'enableLogging' || box.dataset.key === 'enableQsy')) {
        if (!await ensureProxyPermission()) {
          box.checked = false;
          document.getElementById('proxy_status').textContent =
            'Permission declined — that stays off.';
          return;
        }
      }
      if (box.checked && box.dataset.key === 'enableAntenna') {
        if (!await ensureAntennaPermission()) {
          box.checked = false;
          const el = document.getElementById('antenna_status');
          if (!el.textContent) el.textContent = 'Permission declined — that stays off.';
          return;
        }
      }
      await save({ [box.dataset.key]: box.checked });
      flash();   // changes apply to any open spot list immediately - no reload
    });
  }

  for (const t of texts) {
    t.addEventListener('change', async () => {
      await save({ [t.dataset.key]: t.value.trim() });
      flash();
      // The address moved, so any permission granted for the old one no longer applies.
      const s = await load();
      // Either feature reaching the proxy needs permission for the new address.
      if ((s.enableLogging || s.enableQsy) && !await chrome.permissions.contains({ origins: [proxyOrigin(s)] })) {
        document.getElementById('proxy_status').textContent =
          'New address needs permission — switch logging or QSY off and on again to grant it.';
      }
      // Same for the antenna switch when its address changes.
      if (t.dataset.key === 'antennaUrl' && s.enableAntenna) {
        const origin = self.PHH_ANTENNA.origin(s);
        document.getElementById('antenna_status').textContent =
          !origin ? 'That address will not parse.'
          : !await chrome.permissions.contains({ origins: [origin] })
            ? 'New address needs permission — switch the antenna control off and on again to grant it.'
            : '';
      }
    });
  }

  // --- connection test -------------------------------------------------------
  const testBtn = document.getElementById('proxy_test');
  const proxyStatus = document.getElementById('proxy_status');

  testBtn.addEventListener('click', async () => {
    const s = await load();
    if (!await chrome.permissions.contains({ origins: [proxyOrigin(s)] })) {
      if (!await ensureProxyPermission()) {
        proxyStatus.textContent = 'Permission is needed to reach that address.';
        return;
      }
    }
    testBtn.disabled = true;
    proxyStatus.textContent = 'Testing…';
    chrome.runtime.sendMessage({ type: 'pingProxy' }, res => {
      testBtn.disabled = false;
      const r = res?.result;
      // "Unreachable" and "answered with an error" are different faults with different
      // fixes, and saying which saves a lot of guessing (DR-4.6).
      // Four outcomes, each needing something different: nothing there, something too
      // old, something broken, or a working connector - in which case say what it can do,
      // since a connector without rig control is a normal configuration.
      proxyStatus.textContent =
        !r ? 'The extension worker did not respond.'
        : r.state === 'unreachable'
          ? `No answer from ${proxyOrigin(s).slice(0, -2)} — is the connector running?`
        : r.state === 'too-old'
          ? 'Found something, but it does not speak this API — update your connector.'
        : r.state !== 'ok' ? `Reached it, but it replied: ${r.text}`
        : `${r.name} ${r.version} — ${r.capabilities.join(' and ') || 'nothing'} available` +
          (r.capabilities.includes('qsy') ? '' : ' (no radio configured)') + '.' +
          (r.radios?.length > 1 ? ` Radios: ${r.radios.map(x => x.name || x.id).join(', ')}.` : '');
      if (r?.state === 'ok') showRadioModes(r);
    });
  });

  // --- per-radio mode names ----------------------------------------------------
  //
  // Only the connector knows which radios there are, so these rows are built from its
  // answer - on load when it is reachable, and again after "Test connection". With one
  // radio the shared fields above are all there is, and the section stays hidden.
  const radioModesBox = document.getElementById('radio_modes');
  const radioModesTable = document.getElementById('radio_modes_table');

  async function showRadioModes(status) {
    const radios = self.PHH_RADIOS.list(status);
    radioModesBox.hidden = radios.length < 2;
    if (radioModesBox.hidden) return;

    const s = await load();
    radioModesTable.replaceChildren();
    for (const r of radios) {
      const own = s.radioModes?.[r.id] || {};
      const tr = document.createElement('tr');
      const name = document.createElement('td');
      name.textContent = r.name;
      name.style.paddingRight = '10px';
      tr.append(name);
      for (const [field, label, size, shared] of [
        ['cw', 'CW', 6, s.qsyCwMode || 'CW'],
        ['data', 'data', 8, s.qsyDataMode || 'USB']
      ]) {
        const td = document.createElement('td');
        td.className = 'hint';
        const input = document.createElement('input');
        input.type = 'text';
        input.size = size;
        input.placeholder = shared;
        input.value = own[field] || '';
        input.addEventListener('change', async () => {
          // Read fresh: another field may have been saved since this row was built.
          const cur = await load();
          const all = { ...(cur.radioModes || {}) };
          all[r.id] = { ...(all[r.id] || {}), [field]: input.value.trim().toUpperCase() };
          input.value = all[r.id][field];
          await save({ radioModes: all });
          flash();
        });
        td.append(label + ' ', input, ' ');
        tr.append(td);
      }
      radioModesTable.append(tr);
    }
  }

  // Asked on load only when permission is already there: asking for it needs a click.
  if ((settings.enableLogging || settings.enableQsy) &&
      await chrome.permissions.contains({ origins: [proxyOrigin(settings)] })) {
    chrome.runtime.sendMessage({ type: 'connector', force: true }, res => {
      if (res?.ok) showRadioModes(res.status);
    });
  }

  // --- antenna switch connection test --------------------------------------
  const antTestBtn = document.getElementById('antenna_test');
  const antStatus = document.getElementById('antenna_status');

  antTestBtn.addEventListener('click', async () => {
    const s = await load();
    const origin = self.PHH_ANTENNA.origin(s);
    if (!origin) { antStatus.textContent = 'Enter a valid address first.'; return; }
    if (!await chrome.permissions.contains({ origins: [origin] })) {
      if (!await ensureAntennaPermission()) {
        antStatus.textContent = 'Permission is needed to reach that address.';
        return;
      }
    }
    antTestBtn.disabled = true;
    antStatus.textContent = 'Testing…';
    const where = origin.slice(0, -2);
    chrome.runtime.sendMessage({ type: 'pingAntenna' }, res => {
      antTestBtn.disabled = false;
      const r = res?.result;
      const names = ['All off', ...self.PHH_ANTENNA.labels(s)];
      // Four outcomes, each with its own fix: nothing there, Node-RED up but the switch
      // silent, Node-RED replying with an error, or a working switch - in which case say
      // which antenna it has selected right now.
      antStatus.textContent =
        !r ? 'The extension worker did not respond.'
        : r.state === 'unreachable' ? `No answer from ${where} — is Node-RED running?`
        : r.state === 'switch-error' ? 'Reached Node-RED, but the antenna switch did not respond.'
        : r.state === 'ok' ? `Connected — ${names[r.position] || `position ${r.position}`} is selected.`
        : `Reached it, but it replied: ${r.text || 'error'}`;
    });
  });

  // --- hunted data status and manual refresh (DR-3.3) ------------------------
  //
  // Cached for twelve hours, so this is the way to bring the copy up to date sooner.

  const statusEl = document.getElementById('hunted_status');
  const refreshEl = document.getElementById('hunted_refresh');

  const ago = ms => {
    const m = Math.round(ms / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
  };

  async function showStatus() {
    const { huntedCache: c } = await chrome.storage.local.get('huntedCache');
    if (c?.state === 'ok') {
      statusEl.textContent =
        `${c.parks.length.toLocaleString()} parks and ` +
        `${Object.keys(c.locations).length} regions — updated ${ago(Date.now() - c.updated)}.`;
    } else {
      statusEl.textContent = 'Not loaded yet. Open pota.app signed in, or press Refresh.';
    }
  }

  refreshEl.addEventListener('click', () => {
    refreshEl.disabled = true;
    statusEl.textContent = 'Refreshing…';
    // The token lives in the page, so the worker can only fetch when a pota.app tab is
    // open to supply it. Say so plainly rather than reporting a bare failure.
    chrome.runtime.sendMessage({ type: 'hunted', force: true }, res => {
      refreshEl.disabled = false;
      const d = res?.data;
      if (d?.state === 'ok') return showStatus();
      statusEl.textContent = {
        'signed-out': 'No session found. Open pota.app in a tab, signed in, then try again.',
        expired: 'Your pota.app session expired. Reload a pota.app tab, then try again.',
        error: `Could not refresh: ${d?.error || 'unknown error'}`
      }[d?.state] || 'Could not reach the extension worker.';
    });
  });

  showStatus();

  // --- exporting the hunter QSO log ------------------------------------------
  //
  // Roughly 230 requests, so it runs over a port and reports progress rather than
  // sitting silent for a minute. The worker does the fetching - it owns network access -
  // and hands back finished CSV text; the download itself happens here, which avoids
  // needing the "downloads" permission at all.

  const exportBtn = document.getElementById('export_log');
  const exportStatus = document.getElementById('export_status');

  function saveCsv(text, filename) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    // Revoked on the next turn: revoking immediately can cancel the download in flight.
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  exportBtn.addEventListener('click', () => {
    exportBtn.disabled = true;
    exportStatus.textContent = ' Starting…';

    const port = chrome.runtime.connect({ name: 'exportHunterLog' });
    const finish = text => { exportBtn.disabled = false; exportStatus.textContent = ' ' + text; };

    port.onMessage.addListener(msg => {
      switch (msg.state) {
        case 'progress':
          exportStatus.textContent =
            ` ${msg.fetched.toLocaleString()} of ${msg.total.toLocaleString()} contacts…`;
          break;
        case 'done': {
          const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
          saveCsv(msg.csv, `hunter-log-${msg.callsign}-${stamp}.csv`);
          finish(`Downloaded ${msg.count.toLocaleString()} contacts.`);
          port.disconnect();
          break;
        }
        case 'empty':      finish('Your hunter log is empty.'); port.disconnect(); break;
        case 'signed-out': finish('No session found. Open pota.app in a tab, signed in, then try again.'); port.disconnect(); break;
        case 'expired':    finish('Your pota.app session expired. Reload a pota.app tab and try again.'); port.disconnect(); break;
        default:           finish(`Failed: ${msg.error || 'unknown error'}`); port.disconnect(); break;
      }
    });

    // The worker can be evicted mid-export; without this the button would stay disabled
    // and the page would sit there claiming to be working.
    port.onDisconnect.addListener(() => {
      if (exportBtn.disabled) finish('Interrupted — try again.');
    });
  });

  // =========================================================================
  // Developer self-test - kept, but deliberately out of sight.
  // =========================================================================
  //
  // ⚠ TURN THIS ON BY HAND to expose the control, and turn it off again afterwards.
  // There is no setting for it and there should not be: it posts a REAL spot to POTA,
  // and it answers a question ("does the confirmation path still work?") that means
  // nothing to someone just using the extension.
  //
  // It stays in the tree because the unit suite cannot reach what it tests. Confirmation
  // failed in the browser while every test was green and the matching was provably right
  // against the live feed, because the browser answered the fetch from its own HTTP cache
  // - and `fetch` is stubbed in the tests, so no test there can ever see that. Pressing
  // this is the only check that the whole write-and-confirm round trip still works.
  //
  // Requires a pota.app tab open and signed in; this page cannot read the token itself.
  // A pass reads: "PASS - spot went out as <call> and was confirmed in the feed."
  const SHOW_SELF_TEST = false;

  const selfTestBtn = document.getElementById('selftest');
  const selfTestStatus = document.getElementById('selftest-status');
  if (SHOW_SELF_TEST) document.getElementById('selftest-panel')?.removeAttribute('hidden');

  selfTestBtn?.addEventListener('click', () => {
    selfTestBtn.disabled = true;
    selfTestStatus.textContent = ' Spotting K-TEST…';

    chrome.runtime.sendMessage({ type: 'testRespot' }, res => {
      selfTestBtn.disabled = false;

      if (chrome.runtime.lastError) {
        selfTestStatus.textContent = ` Worker did not respond: ${chrome.runtime.lastError.message}`;
        return;
      }
      if (!res?.ok) { selfTestStatus.textContent = ` Failed: ${res?.error || 'unknown error'}`; return; }

      const r = res.result;
      if (r.step === 'confirm') {
        // The result the whole exercise exists for.
        selfTestStatus.textContent = r.state === 'spotted'
          ? ` PASS — spot went out as ${r.callsign} and was confirmed in the feed.`
          : ` FAIL — the spot went out but was not found in the feed (${r.state}).` +
            ' Check the spot list: if K-TEST is there, the matching is still wrong.';
        return;
      }
      selfTestStatus.textContent = ` Stopped at ${r.step}: ${r.state}.` +
        (r.note ? ` ${r.note}` : '') +
        (r.problems ? ` ${r.problems.join('; ')}` : '') +
        (r.text ? ` ${r.text}` : '');
    });
  });
})();
