(async () => {
  'use strict';

  const { load, save } = self.PHH_SETTINGS;
  const boxes = Array.from(document.querySelectorAll('input[data-key]'));
  const saved = document.getElementById('saved');

  const settings = await load();
  for (const box of boxes) box.checked = !!settings[box.dataset.key];

  let hideTimer = null;
  function flash() {
    saved.classList.add('on');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => saved.classList.remove('on'), 1200);
  }

  for (const box of boxes) {
    box.addEventListener('change', async () => {
      await save({ [box.dataset.key]: box.checked });
      flash();   // changes apply to any open spot list immediately - no reload
    });
  }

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
