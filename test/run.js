#!/usr/bin/env node
// Test runner:  node test/run.js
//
// Covers the DOM-free libraries and, via a minimal DOM shim, both layout adapters
// against markup captured from the live site. The adapter tests are the valuable
// ones: a change to pota.app's page structure fails here rather than silently
// emptying every annotation.

'use strict';

const fs = require('fs');
const path = require('path');
const { install } = require('./dom.js');

let passed = 0, failed = 0, group = '';
const section = name => { group = name; console.log(`\n${name}`); };
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? passed++ : failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) console.log(`         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`);
}
const load = rel => {
  globalThis.self = globalThis;
  delete require.cache[require.resolve(rel)];
  require(rel);
};

// ---------------------------------------------------------------- bands
load('../src/lib/bands.js');
const { bandFor, compareBands } = self.PHH_BANDS;

section('bands: frequency (kHz) -> POTA band name');
for (const [freq, want] of [
  ['7003.5', '40M'], ['14032.4', '20M'], ['14041.0', '20M'], ['21082.0', '15M'],
  ['137.0', '2200M'], ['475', '630M'], ['144200', '2M'], ['432100', '70CM'],
  ['222100', '1.25M'],                       // decimal band name - parseInt would break it
  ['2400.042027', null],                     // MHz typed into a kHz field
  ['1500', null], ['', null], ['0', null], ['abc', null], [null, null]
]) check(`${JSON.stringify(freq)} -> ${want}`, bandFor(freq), want);

section('bands: ordering is by frequency, never lexical');
check('sorted', ['70CM','2M','10M','160M','1.25M','20M','6M'].sort(compareBands),
      ['160M','20M','10M','6M','2M','1.25M','70CM']);

// ---------------------------------------------------------------- spotinfo
load('../src/lib/spotinfo.js');
const SI = self.PHH_SPOTINFO;

section('spotinfo: callsign base (compound calls occur live)');
check('M/F4MFS', SI.base('M/F4MFS'), 'F4MFS');
check('JJ0IQS/1', SI.base('JJ0IQS/1'), 'JJ0IQS');
check('LA/PA2WLE/P', SI.base('LA/PA2WLE/P'), 'PA2WLE');

section('spotinfo: who spotted it');
check('self', SI.isSelfSpot({ spotter: 'VE9CF', activator: 'VE9CF' }), true);
check('self via portable form', SI.isSelfSpot({ spotter: 'F4MFS', activator: 'M/F4MFS' }), true);
check('skimmer is not self', SI.isSelfSpot({ spotter: 'K9LC-#', activator: 'WA3N' }), false);
check('automatic by source', SI.isAutomatic({ source: 'RBN', spotter: 'K9LC-#' }), true);
check('automatic by -# suffix', SI.isAutomatic({ source: 'Web', spotter: 'K9LC-#' }), true);
check('human', SI.isAutomatic({ source: 'Web', spotter: 'F5KEE' }), false);

section('spotinfo: RBN detail');
check('dB and WPM', SI.rbnDetail({ source: 'RBN', comments: 'RBN 23 dB 22 WPM via W8WWV-#' }), { db: 23, wpm: 22 });
check('negative dB', SI.rbnDetail({ source: 'RBN', comments: 'RBN -14 dB via K9LC-#' }), { db: -14, wpm: null });
check('non-RBN source ignored', SI.rbnDetail({ source: 'Web', comments: 'RBN 23 dB' }), null);

section('spotinfo: lifetime and comment');
check('1799s -> 30 min', SI.minutesLeft({ expire: 1799 }), 30);
check('absent -> 0', SI.minutesLeft({}), 0);
check("activator's own wins",
  SI.bestComment({ activatorLastComments: 'QSY 20m', comments: 'RBN 23 dB', source: 'RBN' }),
  { text: 'QSY 20m', fromActivator: true });
check('RBN boilerplate suppressed',
  SI.bestComment({ activatorLastComments: '', comments: 'RBN 23 dB 22 WPM via W8WWV-#', source: 'RBN' }), null);

// ---------------------------------------------------------------- adapters
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

function runAdapter(html, expectLayout, expected) {
  install(html);
  load('../src/content/adapters.js');
  const found = self.PHH_ADAPTERS.detect();
  check(`${expectLayout}: detect() binds`, found ? found.adapter.name : null, expectLayout);
  if (!found) return;
  const rows = found.adapter.findRows(found.container);
  const got = rows.map(r => found.adapter.extract(r)).filter(Boolean);
  check(`${expectLayout}: extracts every spot`, got.length, expected.length);
  check(`${expectLayout}: activator + reference`, got, expected);
  check(`${expectLayout}: keys are unique`,
    new Set(got.map(g => `${g.activator}|${g.reference}`)).size, expected.length);
}

section('adapter: tabular layout (captured markup)');
runAdapter(fixture('table.html'), 'table', [
  { activator: 'F4NBH/P', reference: 'FR-6058' },
  { activator: 'F8EXM/P', reference: 'FR-5337' },
  { activator: 'AA4AZ',   reference: 'US-4993' },
  { activator: 'AA4BC',   reference: 'US-9198' },
  { activator: 'AB4KN',   reference: 'US-3757' },
  { activator: 'AC3IE',   reference: 'US-0621' }
]);

section('adapter: card layout (captured markup)');
{
  install(fixture('cards.html'));
  load('../src/content/adapters.js');
  const found = self.PHH_ADAPTERS.detect();
  check('card: detect() binds', found ? found.adapter.name : null, 'card');
  if (found) {
    const got = found.adapter.findRows(found.container).map(r => found.adapter.extract(r)).filter(Boolean);
    check('card: extracts 6 spots', got.length, 6);
    check('card: all callsign-shaped', got.every(g => /^[A-Z0-9/]+$/.test(g.activator)), true);
    check('card: all references shaped', got.every(g => /^[A-Z]{1,3}-\d+$/.test(g.reference)), true);
    // The container must be the grid itself. If it climbs higher the observer
    // ends up watching the whole page, which is a performance failure that no
    // assertion on extracted values would reveal.
    check('card: container is the grid, not an ancestor',
      found.container.getAttribute('class'), 'layout quiet-links row wrap');
    check('card: keys unique', new Set(got.map(g => `${g.activator}|${g.reference}`)).size, got.length);
    // The title repeats the reference; the activator must be the part before the first '@'.
    check('card: no "@" leaks into activator', got.every(g => !g.activator.includes('@')), true);
  }
}

section('adapter: where annotations are mounted');
{
  install(fixture('table.html'));
  load('../src/content/adapters.js');
  const found = self.PHH_ADAPTERS.detect();
  const row = found.adapter.findRows(found.container).find(r => found.adapter.extract(r));
  const before = row.cells.length;

  const cell = found.adapter.mount(row);
  check('table: mounts into a cell of its own', cell.tag, 'td');
  check('table: not the park cell (width20 + ellipsis clips it)',
    /ellipsis/.test(cell.getAttribute('class') || ''), false);
  check('table: adds one column', row.cells.length, before + 1);

  // Called on every annotation pass - a fresh cell each time would leak columns
  // until the row is unreadable.
  found.adapter.mount(row); found.adapter.mount(row);
  check('table: mount is idempotent', row.cells.length, before + 1);

  // Our own cell is appended, so it must not disturb the park-cell index that
  // extract() relies on.
  check('table: extraction still correct after mounting',
    found.adapter.extract(row), { activator: 'F4NBH/P', reference: 'FR-6058' });
}
{
  install(fixture('cards.html'));
  load('../src/content/adapters.js');
  const found = self.PHH_ADAPTERS.detect();
  const card = found.adapter.findRows(found.container).find(c => found.adapter.extract(c));
  const mount = found.adapter.mount(card);
  check('card: mounts beside the park link', !!mount.querySelector('a[href*="#/park/"]'), true);
}

// Captured markup is uniformly uppercase, so it cannot exercise the normalisation
// that keeps DOM values comparable with feed records. Synthetic input for that,
// deliberately not mixed into the real-markup fixtures.
section('adapter: case normalisation');
install(`<div class="v-data-table__wrapper"><table><tbody>
  <tr><td>2 mins ago</td><td> jj0iqs/1 </td><td>7003.5 (CW)</td>
      <td><a href="#/park/jp-1227">jp-1227 Kasai</a></td><td>JP-TK</td></tr>
</tbody></table></div>`);
load('../src/content/adapters.js');
{
  const found = self.PHH_ADAPTERS.detect();
  const got = found ? found.adapter.findRows(found.container).map(r => found.adapter.extract(r)).filter(Boolean) : [];
  check('lowercase input is upper-cased both sides', got,
        [{ activator: 'JJ0IQS/1', reference: 'JP-1227' }]);
}

// A park link whose href stops matching the expected shape must yield no row at all,
// rather than a record with a null reference that would form a bogus matching key.
// This is the failure mode if pota.app ever changes its URL scheme (FR-1.5).
section('adapter: malformed park links are skipped');
install(`<div class="v-data-table__wrapper"><table><tbody>
  <tr><td>1 min ago</td><td> K5KHK </td><td>7003.5 (CW)</td>
      <td><a href="#/park/">no reference at all</a></td><td>US-NY</td></tr>
  <tr><td>1 min ago</td><td></td><td>7003.5 (CW)</td>
      <td><a href="#/park/US-0002">US-0002 No activator cell</a></td><td>US-NY</td></tr>
  <tr><td>2 mins ago</td><td> W1AW </td><td>14032.4 (CW)</td>
      <td><a href="#/park/US-0001">US-0001 Fine</a></td><td>US-CT</td></tr>
</tbody></table></div>`);
load('../src/content/adapters.js');
{
  const found = self.PHH_ADAPTERS.detect();
  const got = found ? found.adapter.findRows(found.container).map(r => found.adapter.extract(r)).filter(Boolean) : [];
  check('only the well-formed row survives', got, [{ activator: 'W1AW', reference: 'US-0001' }]);
}

section('adapter: unrecognised markup does nothing (FR-1.5)');
install('<div><p>no spot list here</p></div>');
load('../src/content/adapters.js');
check('detect() returns null', self.PHH_ADAPTERS.detect(), null);

// ----------------------------------------------------------------
console.log(`\n${failed ? 'FAILED' : 'PASSED'} — ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
