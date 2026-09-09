// Layout adapters - the ONLY place that knows what pota.app's markup looks like.
//
// Everything downstream works from feed records, so an adapter's job is narrow:
// locate the rows, and pull the two fields needed to tie each row to a feed record.
//
// Deliberately NOT extracted: frequency, mode, spotter, location, comments. All are
// present in the feed, which is richer and more trustworthy than the rendered text.
// Frequency in particular is user-entered and drifts continuously on RBN-fed spots,
// so it must never be load-bearing (DR-5.2, DR-5.4).

(() => {
  'use strict';

  const PARK_LINK = 'a[href*="#/park/"]';
  const NBSP = / /g;

  const clean = s => (s || '').replace(NBSP, ' ').replace(/\s+/g, ' ').trim();

  // "#/park/US-2153" -> "US-2153"
  function referenceFromLink(link) {
    const m = /#\/park\/([A-Z0-9-]+)/i.exec(link.getAttribute('href') || '');
    return m ? m[1].toUpperCase() : null;
  }

  // A spot card is a .v-card containing a park link. The filter matters: the page
  // carries other .v-card elements (dialogs and menus), and picking those up would
  // produce rows that can never match a feed record.
  const spotCards = root =>
    Array.from(root.querySelectorAll('.v-card')).filter(c => c.querySelector(PARK_LINK));

  // Tabular layout: <tr> with cells [time, activator, freq, park, location, spotter, ...]
  //
  // The activator cell is located RELATIVE to the park-link cell rather than by
  // absolute index, so hiding or reordering columns shifts both together. Anchoring
  // on data-v-* attributes would be worse: those are build-time hashes that change
  // whenever the site is rebuilt.
  const tableAdapter = {
    name: 'table',
    findContainer: () => document.querySelector('.v-data-table__wrapper tbody'),
    findRows: c => Array.from(c.querySelectorAll('tr')),
    extract(row) {
      const link = row.querySelector(PARK_LINK);
      if (!link) return null;
      const reference = referenceFromLink(link);
      if (!reference) return null;

      const cells = Array.from(row.cells || []);
      const parkIdx = cells.findIndex(td => td.contains(link));
      const activatorCell = cells[parkIdx - 2];
      const activator = clean(activatorCell && activatorCell.textContent);
      if (!activator) return null;

      return { activator: activator.toUpperCase(), reference };
    },

    // The frequency cell, for tuning by clicking the number itself.
    //
    // Located one column LEFT of the park cell, the same way the activator cell is
    // located two columns left of it. Anchoring relatively means hiding or reordering
    // columns moves all three together; an absolute index would not survive that, and
    // data-v-* attributes are build-time hashes that change whenever the site is rebuilt.
    //
    // This returns the site's own element. Nothing here writes to it - see main.js for
    // why a listener on it must never close over a spot.
    frequencyCell(row) {
      const link = row.querySelector(PARK_LINK);
      if (!link) return null;
      const cells = Array.from(row.cells || []);
      const parkIdx = cells.findIndex(td => td.contains(link));
      return parkIdx > 0 ? cells[parkIdx - 1] : null;
    },

    // Annotations get a cell of their own, appended to the row.
    //
    // They must not go in the park cell: it carries width20 + ellipsis + no-wrap, so
    // anything added overflows a clipped fixed-width box and lands on top of the park
    // name. Every other cell is no-wrap too, so there is nowhere to borrow space from -
    // a new cell is the only way to actually widen the table.
    //
    // Appending keeps the park cell's index stable, so extract() is unaffected by our
    // own insertion.
    mount(row) {
      let cell = row.querySelector('td.phh-cell');
      if (!cell) {
        cell = document.createElement('td');
        cell.className = 'phh-cell';
        row.appendChild(cell);
      } else if (cell !== row.lastElementChild) {
        // Put it back at the end.
        //
        // Our cell lives inside a row the site's framework manages. When that framework
        // re-patches the row it inserts its own cells relative to the nodes it knows
        // about, and a foreign node among them can end up anywhere - observed after a
        // night of refreshes with the cell sitting at index 1, so the chips rendered in
        // the activator column and every real column shifted right.
        //
        // Appending a node already in the tree moves it, so this is a repair, not a
        // duplicate. Guarded because it runs for every row on every pass.
        row.appendChild(cell);
      }
      return cell;
    }
  };

  // Card layout: title reads "CALL &nbsp; @ &nbsp; REF", so one element yields both.
  const cardAdapter = {
    name: 'card',
    findContainer: () => {
      // Locate the spot cards themselves, then climb to their lowest common
      // ancestor. Deriving the container from a fixed nesting depth was wrong:
      // the park link lives in the card body, not the title, and the grid depth
      // is not something to assume from a single markup sample.
      const cards = spotCards(document);
      if (!cards.length) return null;

      let node = cards[0].parentElement;
      while (node && node !== document.documentElement
             && !cards.every(c => node.contains(c))) {
        node = node.parentElement;
      }
      return node || null;
    },
    findRows: c => spotCards(c),
    extract(card) {
      const link = card.querySelector(PARK_LINK);
      if (!link) return null;
      const reference = referenceFromLink(link);
      if (!reference) return null;

      const title = clean(card.querySelector('.v-card__title span')?.textContent);
      const activator = clean(title.split('@')[0]);
      if (!activator) return null;

      return { activator: activator.toUpperCase(), reference };
    },

    // A card has no columns, so the frequency is found by what it says rather than by
    // where it sits: the one list row reading like "21074.0 kHz (FT8)". Matching on the
    // unit keeps this from latching onto the park reference or the spot count, which are
    // also bare numbers.
    frequencyCell(card) {
      return Array.from(card.querySelectorAll('.v-list-item__content'))
        .find(n => /\d[\d.]*\s*khz/i.test(n.textContent || '')) || null;
    },

    // Cards are not width-constrained the way table cells are, so annotations sit
    // beside the park link and wrap naturally.
    mount(card) {
      const link = card.querySelector(PARK_LINK);
      return link?.parentElement || card;
    }
  };

  // Table first - it is the layout being built against (FR-1.4).
  function detect() {
    for (const a of [tableAdapter, cardAdapter]) {
      const container = a.findContainer();
      if (container && a.findRows(container).some(r => a.extract(r))) {
        return { adapter: a, container };
      }
    }
    return null; // unrecognized markup -> caller does nothing visible (FR-1.5)
  }

  self.PHH_ADAPTERS = { detect, tableAdapter, cardAdapter };
})();
