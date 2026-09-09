// A draggable, position-remembered floating panel.
//
// Lifted out so more than one control can reuse it. The antenna panel still carries its
// own copy for now; the scan panel uses this. Both sit BELOW the site's menus and
// dialogs (z-index 1000 vs. their 2000+), the lesson from the antenna panel blocking an
// account menu.
//
// create() returns { el, handle, body, mount, destroy }. The caller fills `body` with
// its own controls and adds its own class to `el` for styling. Position is kept in
// chrome.storage.local under the caller's key - its own key, not a setting, so writing
// it does not re-enter PHH_SETTINGS.onChange.

(() => {
  'use strict';

  function create({ storageKey, handleText = '', handleTitle = 'Drag to move', className = '' }) {
    const el = document.createElement('div');
    el.className = 'phh-fpanel' + (className ? ' ' + className : '');

    const handle = document.createElement('span');
    handle.className = 'phh-fpanel-tag';
    handle.textContent = handleText;
    handle.title = handleTitle;
    el.append(handle);

    const body = document.createElement('div');
    body.className = 'phh-fpanel-body';
    el.append(body);

    let mounted = false;

    // Left/top in pixels, clamped so at least the handle stays on screen however the
    // window has since been resized. Setting left/top means also clearing the CSS
    // default corner, or the box is pinned to two edges at once.
    function applyPosition(left, top) {
      const maxLeft = Math.max(0, innerWidth - el.offsetWidth - 2);
      const maxTop = Math.max(0, innerHeight - el.offsetHeight - 2);
      el.style.left = Math.min(Math.max(0, left), maxLeft) + 'px';
      el.style.top = Math.min(Math.max(0, top), maxTop) + 'px';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
    }

    function clampIntoView() {
      if (!mounted || !el.style.left) return;
      applyPosition(parseFloat(el.style.left), parseFloat(el.style.top));
    }

    function savePosition() {
      if (!el.style.left) return;
      try {
        chrome.storage.local.set({
          [storageKey]: { left: parseFloat(el.style.left), top: parseFloat(el.style.top) }
        });
      } catch { /* context gone */ }
    }

    function restorePosition() {
      try {
        chrome.storage.local.get(storageKey, got => {
          if (chrome.runtime.lastError || !mounted) return;
          const p = got && got[storageKey];
          if (p && Number.isFinite(p.left) && Number.isFinite(p.top)) applyPosition(p.left, p.top);
        });
      } catch { /* context gone */ }
    }

    handle.addEventListener('pointerdown', ev => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      const rect = el.getBoundingClientRect();
      const offX = ev.clientX - rect.left;
      const offY = ev.clientY - rect.top;
      el.classList.add('phh-fpanel-dragging');
      try { handle.setPointerCapture(ev.pointerId); } catch { /* not capturable */ }

      const move = e => applyPosition(e.clientX - offX, e.clientY - offY);
      const end = e => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', end);
        handle.removeEventListener('pointercancel', end);
        try { handle.releasePointerCapture(e.pointerId); } catch { /* already released */ }
        el.classList.remove('phh-fpanel-dragging');
        savePosition();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    });

    addEventListener('resize', clampIntoView);

    return {
      el, handle, body,
      mount(parent) {
        if (mounted) return;
        (parent || document.body || document.documentElement).append(el);
        mounted = true;
        restorePosition();
      },
      destroy() {
        removeEventListener('resize', clampIntoView);
        el.remove();
        mounted = false;
      }
    };
  }

  self.PHH_FLOATPANEL = { create };
})();
