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

  for (const box of boxes) {
    box.addEventListener('change', async () => {
      if ((box.dataset.key === 'enableLogging' || box.dataset.key === 'enableQsy') && box.checked) {
        if (!await ensureProxyPermission()) {
          box.checked = false;
          document.getElementById('proxy_status').textContent =
            'Permission declined — that stays off.';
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
      proxyStatus.textContent =
        !r ? 'The extension worker did not respond.'
        : r.state === 'unreachable'
          ? `No answer from ${proxyOrigin(s).slice(0, -2)} — is the connector running?`
        : r.state === 'failed' ? `Reached it, but it replied: ${r.text}`
        : `Connector reachable (${r.text}).`;
    });
  });

  // --- hunted data status and manual refresh (DR-3.3) ------------------------
  //
  // Needed for more than convenience: cached for twelve hours, the indicators would
  // otherwise keep calling a park "new" for the rest of the day after you work it.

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
})();
