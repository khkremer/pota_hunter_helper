// The page adapter - the ONLY place that knows what pota.app's spot-list markup looks like.
//
// Everything downstream works from feed records, so the adapter's job is narrow: locate
// the spots, pull the two fields that tie each one to a feed record, and say where the
// frequency is shown and where our controls go.
//
// Deliberately NOT extracted: frequency, mode, spotter, location, comments. All are
// present in the feed, which is richer and more trustworthy than the rendered text.
// Frequency in particular is user-entered and drifts continuously on RBN-fed spots,
// so it must never be load-bearing (DR-5.2, DR-5.4).
//
// This is the site pota.app became in 2026-10 (Vue 3, Vuetify 3, Pinia), first served as
// the next.pota.app beta. The adapters for the previous site are in the git history.

(() => {
  'use strict';

  const clean = s => (s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

  // One adapter for all three of the spot list's views (list, table, cards).
  //
  // The site labels every spot itself: the table row, list row and card column all
  // carry data-spot-activator, and the park is the reference chip (a.ref-pill) in each.
  // So nothing here depends on column order - which differs between the two table views
  // (Frequency is third in one, Freq first in the other) - or on title text. Only where
  // the frequency is shown and where our controls can go differ by view.
  //
  // Routing is path-based (/park/US-1234, no #), and the drawer carries a /park/new link,
  // so everything is scoped to #main-content and references must look like references.
  const SPOT = '[data-spot-activator]';
  const PARK_REF = /^\/park\/([A-Z0-9]+-[A-Z0-9]+)$/i;

  const adapter = {
    name: 'spots',
    findContainer: () => document.querySelector('#main-content'),
    findRows: c => Array.from(c.querySelectorAll(SPOT)),
    extract(el) {
      const activator = clean(el.getAttribute('data-spot-activator')).toUpperCase();
      // The chip first; any park link in the spot as a fallback, should the chip's class
      // change. Both carry the same reference.
      const links = [el.querySelector('a.ref-pill'), ...el.querySelectorAll('a[href^="/park/"]')];
      const m = links.map(a => a && PARK_REF.exec(a.getAttribute('href') || '')).find(Boolean);
      if (!activator || !m) return null;
      return { activator, reference: m[1].toUpperCase() };
    },

    // Tables: the cell under the header that starts "Freq" - "Freq" in the list view,
    // "Frequency" in the table view. Cards: the line reading like "3543 kHz (CW)".
    frequencyCell(el) {
      if (el.tagName === 'TR') {
        const table = el.closest('table');
        const heads = table ? Array.from(table.querySelectorAll('thead th')) : [];
        const i = heads.findIndex(th => /^freq/i.test(clean(th.textContent)));
        return i >= 0 ? Array.from(el.cells)[i] || null : null;
      }
      return Array.from(el.querySelectorAll('.v-list-item__content'))
        .find(n => /\d[\d.]*\s*khz/i.test(n.textContent || '')) || null;
    },

    // What carries the highlight: the row itself, or the card - not the card's layout
    // column, which is padding around it and holds the data-spot-activator.
    highlightTarget: el => (el.tagName === 'TR' ? el : el.querySelector('.spot-card') || el),

    // Rows: a cell of our own at the end - the park name cell is truncated with an
    // ellipsis, so there is no room inside an existing one. Cards: a strip at the foot of
    // the card.
    mount(el) {
      if (el.tagName === 'TR') {
        let cell = el.querySelector('td.phh-cell');
        if (!cell) {
          cell = document.createElement('td');
          cell.className = 'phh-cell';
          el.appendChild(cell);
        } else if (cell !== el.lastElementChild) {
          // Put it back at the end.
          //
          // Our cell lives inside a row the site's framework manages. When that framework
          // re-patches the row it inserts its own cells relative to the nodes it knows
          // about, and a foreign node among them can end up anywhere - observed on the
          // previous site after a night of refreshes with the cell at index 1, so the
          // controls rendered in the activator column and every real column shifted.
          //
          // Appending a node already in the tree moves it, so this is a repair, not a
          // duplicate. Guarded because it runs for every row on every pass.
          el.appendChild(cell);
        }
        return cell;
      }
      const card = el.querySelector('.spot-card') || el;
      let strip = card.querySelector('.phh-card-cell');
      if (!strip) {
        strip = document.createElement('div');
        strip.className = 'phh-card-cell';
        card.appendChild(strip);
      } else if (strip !== card.lastElementChild) {
        card.appendChild(strip);
      }
      return strip;
    }
  };

  self.PHH_ADAPTER = adapter;
})();
