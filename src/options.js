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
})();
