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

// ---------------------------------------------------------------- hunted
load('../src/lib/hunted.js');
const HU = self.PHH_HUNTED;

section('hunted: a spot may name several regions');
// Parks spanning state lines - long trails and large reserves. Matching the whole
// comma-joined string never hits the vocabulary, so such a park would be flagged as
// a new region on every appearance. Live, that was 4 false positives out of 11 flags.
check('single', HU.regionsOf('US-TN'), ['US-TN']);
check('multi', HU.regionsOf('US-AL,US-MS,US-TN'), ['US-AL', 'US-MS', 'US-TN']);
check('spaced and lowercase', HU.regionsOf(' us-al , us-tn '), ['US-AL', 'US-TN']);
check('empty', HU.regionsOf(''), []);
check('null', HU.regionsOf(null), []);

section('hunted: which regions are new');
{
  const locs = new Set(['US-AL', 'US-MS', 'US-TN', 'US-NY']);
  check('multi-region park, all hunted -> not flagged', HU.newRegions('US-AL,US-MS,US-TN', locs), []);
  check('multi-region park, one new', HU.newRegions('US-AL,US-XX', locs), ['US-XX']);
  check('single region, new', HU.newRegions('FR-IDF', locs), ['FR-IDF']);
  check('single region, hunted', HU.newRegions('US-NY', locs), []);
}

section('hunted: needed park');
{
  const parks = new Set(['US-0143', 'CA-6601']);
  check('worked', HU.isNeededPark('US-0143', parks), false);
  check('worked, lowercase input', HU.isNeededPark('us-0143', parks), false);
  check('not worked', HU.isNeededPark('US-9999', parks), true);
}

section('hunted: projections keep only what indicators read');
check('parks -> references, deduplicated',
  HU.projectParks([{ reference: 'us-1', qsos: 3, park: 'x' }, { reference: 'US-2' }, { reference: 'US-1' }]),
  ['US-1', 'US-2']);
check('locations -> code:remaining',
  HU.projectLocations([{ locationDesc: 'us-ny', toGo: 5 }, { locationDesc: 'US-RI', toGo: 0 }]),
  { 'US-NY': 5, 'US-RI': 0 });

// ---------------------------------------------------------------- jwt
load('../src/lib/jwt.js');
const JW = self.PHH_JWT;
const mkToken = exp => 'hdr.' + Buffer.from(JSON.stringify({ exp })).toString('base64url') + '.sig';
const now = () => Math.floor(Date.now() / 1000);

section('jwt: expiry, so a dead token is not spent on a doomed request');
check('valid for an hour', JW.isExpired(mkToken(now() + 3600)), false);
check('already expired', JW.isExpired(mkToken(now() - 10)), true);
check('inside the skew window counts as dead', JW.isExpired(mkToken(now() + 5)), true);
check('base64url payload decodes', JW.decodePayload(mkToken(123)), { exp: 123 });
check('malformed token', JW.isExpired('not-a-jwt'), true);
check('null token', JW.isExpired(null), true);

// ---------------------------------------------------------------- logqso
load('../src/lib/logqso.js');
const LQ = self.PHH_LOGQSO;

section('logqso: report defaults by mode');
for (const [mode, want] of [['SSB','59'],['USB','59'],['LSB','59'],['FM','59'],
                            ['CW','599'],['FT8','599'],['RTTY','599'],['','599']])
  check(`${mode || '(blank)'} -> ${want}`, LQ.defaultRst(mode), want);

section('logqso: park comment prefix');
check('reference, region, name',
  LQ.parkComment({ reference: 'US-11613', locationDesc: 'US-MA', name: 'Black Brook Wildlife Management Area' }),
  '[POTA US-11613 US-MA Black Brook Wildlife Management Area] ');
// A park spanning state lines carries all of them; space-separated reads better than
// the comma-joined form the feed uses.
check('several regions listed separately',
  LQ.parkComment({ reference: 'US-4558', locationDesc: 'US-CO,US-ID,US-MT', name: 'Continental Divide NST' }),
  '[POTA US-4558 US-CO US-ID US-MT Continental Divide NST] ');
check('falls back to parkName',
  LQ.parkComment({ reference: 'US-1', locationDesc: 'US-NY', parkName: 'Fallback Park' }),
  '[POTA US-1 US-NY Fallback Park] ');
// Missing parts must not leave stray separators behind.
check('no name', LQ.parkComment({ reference: 'US-1', locationDesc: 'US-NY' }), '[POTA US-1 US-NY] ');
check('no region', LQ.parkComment({ reference: 'US-1', name: 'Somewhere' }), '[POTA US-1 Somewhere] ');
check('reference only', LQ.parkComment({ reference: 'US-1' }), '[POTA US-1] ');
check('no reference at all yields nothing', LQ.parkComment({ locationDesc: 'US-NY' }), '');
check('undefined spot', LQ.parkComment(undefined), '');
// The trailing space is a typing affordance; it must not survive into the log entry.
{
  const spot = { activator: 'K5KHK', reference: 'US-1', frequency: '14032.4', mode: 'CW', locationDesc: 'US-NY', name: 'P' };
  const u = new URL(LQ.buildLogRequest(spot,
    { rstSent: '599', rstRcvd: '599', comment: LQ.parkComment(spot) },
    { proxyHost: 'localhost', proxyPort: 8073 }).url);
  check('trailing space trimmed on send', u.searchParams.get('COMMENT'), '[POTA US-1 US-NY P]');
}

section('logqso: kHz -> MHz, never rounded');
// Six decimals of kHz is nine of MHz. Rounding here would corrupt microwave entries
// in a permanent log record.
check('14032.4', LQ.khzToMhz('14032.4'), '14.0324');
check('14041.0 keeps no trailing zero', LQ.khzToMhz('14041.0'), '14.041');
check('2400.042027 survives intact', LQ.khzToMhz('2400.042027'), '2.400042027');
check('not a number', LQ.khzToMhz('abc'), null);
check('zero', LQ.khzToMhz('0'), null);

section('logqso: nothing invalid is ever sent');
{
  const spot = { activator: 'K5KHK', reference: 'US-1234', frequency: '14032.4', mode: 'CW', locationDesc: 'US-NY' };
  const input = { rstSent: '599', rstRcvd: '599', txPower: '100' };
  check('a complete record passes', LQ.validate(spot, input), []);
  check('no report sent', LQ.validate(spot, { ...input, rstSent: '' }), ['no report sent']);
  check('no report received', LQ.validate(spot, { ...input, rstRcvd: '  ' }), ['no report received']);
  check('callsign malformed', LQ.validate({ ...spot, activator: '??' }, input), ['callsign looks wrong']);
  check('reference malformed', LQ.validate({ ...spot, reference: 'nope' }, input), ['park reference looks wrong']);
  check('frequency malformed', LQ.validate({ ...spot, frequency: 'abc' }, input), ['frequency is not a number']);
  check('power not a number', LQ.validate(spot, { ...input, txPower: 'lots' }), ['transmit power is not a number']);
  check('power may be blank', LQ.validate(spot, { ...input, txPower: '' }), []);
  // A meaningful minority of spots arrive with no mode at all. Requiring it turns a
  // silently empty ADIF field into something the form makes the user supply.
  check('no mode', LQ.validate({ ...spot, mode: '' }, input), ['no mode']);
  check('mode of spaces', LQ.validate({ ...spot, mode: '   ' }, input), ['no mode']);

  const at = new Date(Date.UTC(2026, 6, 30, 14, 5, 9));
  const cfg = { proxyHost: 'localhost', proxyPort: 8073 };
  const u = new URL(LQ.buildLogRequest(spot, { ...input, comment: 'TNX 73' }, cfg, at).url);
  section('logqso: the request the proxy receives');
  check('endpoint', u.pathname, '/log4om/log');
  check('CALL', u.searchParams.get('CALL'), 'K5KHK');
  check('QSO_DATE is UTC at send time', u.searchParams.get('QSO_DATE'), '20260730');
  check('TIME_ON is UTC at send time', u.searchParams.get('TIME_ON'), '140509');
  check('FREQ converted to MHz', u.searchParams.get('FREQ'), '14.0324');
  check('park reference and region', JSON.parse(u.searchParams.get('APP_L4ONG_QSO_AWARD_REFERENCES')),
    [{ AC: 'POTA', R: 'US-1234', G: 'US-NY', SUB: [], GRA: [] }]);
  check('blank power is omitted, not sent empty',
    new URL(LQ.buildLogRequest(spot, { ...input, txPower: '' }, cfg, at).url).searchParams.has('TX_PWR'), false);
  check('a failing record yields no url at all',
    LQ.buildLogRequest(spot, { ...input, rstSent: '' }, cfg).url, undefined);
}

section('logqso: reports follow a corrected mode');
{
  // The panel's rule: when the mode changes, move the reports with it - but only if
  // they still hold the default, so anything typed by hand survives.
  const follow = (from, to, sent, rcvd) => {
    const was = LQ.defaultRst(from), now = LQ.defaultRst(to);
    return was === now ? [sent, rcvd]
      : [sent.trim() === was ? now : sent, rcvd.trim() === was ? now : rcvd];
  };
  check('SSB corrected to CW', follow('SSB', 'CW', '59', '59'), ['599', '599']);
  check('CW corrected to SSB', follow('CW', 'SSB', '599', '599'), ['59', '59']);
  check('a hand-typed report is kept', follow('SSB', 'CW', '57', '59'), ['57', '599']);
  check('both hand-typed, both kept', follow('SSB', 'CW', '57', '33'), ['57', '33']);
  check('CW to FT8 shares a default, nothing moves', follow('CW', 'FT8', '599', '599'), ['599', '599']);
  check('supplying a mode where there was none', follow('', 'SSB', '599', '599'), ['59', '59']);
}

section('logqso: what the proxy said');
check('logged', LQ.interpret(200, 'OK'), { state: 'logged', text: 'OK' });
// Not an error - it means the contact is already in the log, which the user needs told.
check('duplicate', LQ.interpret(200, 'DUPE'), { state: 'duplicate', text: 'DUPE' });
check('downstream failure keeps its message',
  LQ.interpret(500, 'rigctl failed: no such device'),
  { state: 'failed', text: 'rigctl failed: no such device' });

section('logqso: a row that changed identity must not be logged (FR-5.10)');
{
  // Rows are reused and repopulated continuously, so a LOG button drawn for one
  // activation can end up on a row showing another. This is the check that catches it.
  const verify = (rowNow, spot) =>
    rowNow.activator === spot.activator.toUpperCase() && rowNow.reference === spot.reference.toUpperCase();
  const spot = { activator: 'K5KHK', reference: 'US-1234' };
  check('unchanged row passes', verify({ activator: 'K5KHK', reference: 'US-1234' }, spot), true);
  check('row now shows another operator', verify({ activator: 'W1AW', reference: 'US-1234' }, spot), false);
  check('row now shows another park', verify({ activator: 'K5KHK', reference: 'US-9999' }, spot), false);
}

// ---------------------------------------------------------------- csv
load('../src/lib/csv.js');
const CSV = self.PHH_CSV;

section('csv: field escaping');
check('plain value untouched', CSV.cell('US-0143'), 'US-0143');
check('comma forces quoting', CSV.cell('Three Rivers, P.E.I.'), '"Three Rivers, P.E.I."');
// The one that matters: JSON escaping would emit \" here and split the column in a
// spreadsheet. Nothing in the current data triggers it, but a park could.
check('a double quote is doubled, not backslashed',
  CSV.cell('The "Big Woods" Preserve'), '"The ""Big Woods"" Preserve"');
check('newline', CSV.cell('a\nb'), '"a\nb"');
check('leading space preserved', CSV.cell(' x'), '" x"');
check('null', CSV.cell(null), '');
check('undefined', CSV.cell(undefined), '');
check('zero is not blank', CSV.cell(0), '0');
check('false is not blank', CSV.cell(false), 'false');

section('csv: columns are the union of all rows');
// Taking columns from the first row alone would silently drop a field only later rows
// carry.
check('a later row contributes a column', CSV.columnsOf([{ a: 1, b: 2 }, { a: 3, c: 4 }]), ['a', 'b', 'c']);
check('no duplicates', CSV.columnsOf([{ a: 1 }, { a: 2 }]), ['a']);

section('csv: whole file');
check('header and rows, CRLF separated', CSV.toCsv([{ a: 1, b: 'x' }, { a: 2, b: 'y,z' }]),
  'a,b\r\n1,x\r\n2,"y,z"');
check('a row missing a field gets an empty cell', CSV.toCsv([{ a: 1, b: 2 }, { a: 3 }]), 'a,b\r\n1,2\r\n3,');
// Deriving columns from the first row alone would drop `c` here entirely - silent data
// loss in an export, which is the worst kind.
check('a field only later rows carry still gets a column',
  CSV.toCsv([{ a: 1 }, { a: 2, c: 9 }]), 'a,c\r\n1,\r\n2,9');
check('no rows', CSV.toCsv([]), '');
// Excel and Numbers need it to read the file as UTF-8; without it accented park names
// arrive mangled.
check('BOM is U+FEFF', CSV.BOM.charCodeAt(0), 0xFEFF);

section('csv: survives a strict RFC 4180 parser');
{
  const rows = [
    { ref: 'US-0143', park: 'Alaska Maritime National Wildlife Refuge', qsos: 1 },
    { ref: 'CA-0011', park: 'Jean-Pierre Roma at Three Rivers, P.E.I. National Historic Site', qsos: 3 },
    { ref: 'US-9999', park: 'The "Big Woods" Preserve', qsos: 2 }
  ];
  const parse = text => {
    const out = []; let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\r' && text[i + 1] === '\n') { row.push(field); out.push(row); row = []; field = ''; i++; }
      else field += c;
    }
    if (field || row.length) { row.push(field); out.push(row); }
    return out;
  };
  const back = parse(CSV.toCsv(rows));
  check('header', back[0], ['ref', 'park', 'qsos']);
  check('a name containing a comma survives', back[2][1], rows[1].park);
  check('a name containing quotes survives', back[3][1], rows[2].park);
  check('row count', back.length, 4);
}

// ---------------------------------------------------------------- qsy
load('../src/lib/qsy.js');
const QS = self.PHH_QSY;

section('qsy: phone sideband follows the band');
// Below 10 MHz is lower sideband by long convention, above it upper - and 60 m is the
// exception operators expect to be upper, which falls out correctly here.
for (const [khz, want] of [['1840','LSB'], ['3573','LSB'], ['7185','LSB'],
                           ['5357','USB'], ['10120','USB'], ['14285','USB'],
                           ['21300','USB'], ['28400','USB'], ['144200','USB']])
  check(`${khz} kHz -> ${want}`, QS.sidebandFor(khz), want);

section('qsy: POTA mode -> radio mode');
// POTA records what was operated; a radio needs a demodulator name. Rigs and control
// software disagree on those names, so CW and data are configurable (FR-4.2).
check('SSB on 40 m', QS.radioMode({ mode: 'SSB', frequency: '7185' }, {}), 'LSB');
check('SSB on 20 m', QS.radioMode({ mode: 'SSB', frequency: '14285' }, {}), 'USB');
check('CW, default', QS.radioMode({ mode: 'CW', frequency: '7003.5' }, {}), 'CW');
check('CW, rig wants CWR', QS.radioMode({ mode: 'CW', frequency: '7003.5' }, { qsyCwMode: 'CWR' }), 'CWR');
check('FT8, default', QS.radioMode({ mode: 'FT8', frequency: '14074' }, {}), 'USB');
check('FT8, rig wants PKTUSB', QS.radioMode({ mode: 'FT8', frequency: '14074' }, { qsyDataMode: 'PKTUSB' }), 'PKTUSB');
check('FT4 uses the same data setting', QS.radioMode({ mode: 'FT4', frequency: '14080' }, { qsyDataMode: 'DATA-U' }), 'DATA-U');
// Digital modes keep appearing; anything unrecognised is still a data mode.
check('an unknown digital mode', QS.radioMode({ mode: 'JS8', frequency: '14078' }, { qsyDataMode: 'PKTUSB' }), 'PKTUSB');
check('a real radio mode passes through', QS.radioMode({ mode: 'AM', frequency: '3885' }, {}), 'AM');
check('no mode, no answer', QS.radioMode({ mode: '', frequency: '14032' }, {}), null);

section('qsy: kHz -> Hz');
check('14032.4', QS.toHz('14032.4'), 14032400);
check('sub-hertz rounded away', QS.toHz('2400.042027'), 2400042);
check('not a number', QS.toHz('abc'), null);

section('qsy: the request');
{
  const cfg = { proxyHost: 'localhost', proxyPort: 8073, qsyDataMode: 'PKTUSB' };
  const b = QS.buildQsyRequest({ mode: 'FT8', frequency: '14074.0' }, cfg);
  check('url', b.url, 'http://localhost:8073/omnirig/qsy?freq=14074000&mode=PKTUSB');
  check('band reported back', b.band, '20M');
  check('no mode yields no url', QS.buildQsyRequest({ mode: '', frequency: '14074' }, cfg).url, undefined);
  // A bandless frequency is the user's radio and their call - surfaced, not refused.
  check('bandless frequency still builds', !!QS.buildQsyRequest({ mode: 'FT4', frequency: '2400.042027' }, cfg).url, true);
  check('  ...and reports no band', QS.buildQsyRequest({ mode: 'FT4', frequency: '2400.042027' }, cfg).band, null);
}

section('qsy: what the radio said');
check('tuned', QS.interpret(200, 'OK'), { state: 'tuned', text: 'OK' });
check('proxy rejected it', QS.interpret(400, 'Invalid or missing freq/mode'),
  { state: 'rejected', text: 'Invalid or missing freq/mode' });
// rigctl's own stderr names the real fault, so it is passed through rather than summarised.
check('rigctl error survives intact', QS.interpret(500, 'rigctl failed: open: No such file or directory'),
  { state: 'failed', text: 'rigctl failed: open: No such file or directory' });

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
// ---------------------------------------------------------------- proxy wiring
// Async, so it runs from a function rather than inline - the runner is CommonJS
// and has no top-level await.
async function proxySections() {
  load('../src/lib/proxy.js');
  const PX = self.PHH_PROXY;

// A stub connector. The real bug this section exists for was not in any unit - both
// interpreters were correct and tested - but in the wiring between them.
  const fakeFetch = (status, body) => async () => ({ status, text: async () => body });
  const throwingFetch = message => async () => { throw new Error(message); };

  section('proxy: each caller must get ITS OWN interpreter');
  {
    // The regression: callProxy hardcoded the logging interpreter, so a successful tune
    // came back as {state:'logged'} - which the QSY caller had no case for, and reported
    // a correctly tuned radio as a failure.
    const logged = await PX.callProxy('u', LQ.interpret, fakeFetch(200, 'OK'));
    const tuned = await PX.callProxy('u', QS.interpret, fakeFetch(200, 'OK'));
    check('same reply, logging reads "logged"', logged.state, 'logged');
    check('same reply, rig control reads "tuned"', tuned.state, 'tuned');
    check('the two interpreters genuinely differ', logged.state === tuned.state, false);
}

  section('proxy: replies are routed correctly');
  check('a duplicate contact', (await PX.callProxy('u', LQ.interpret, fakeFetch(200, 'DUPE'))).state, 'duplicate');
// Only rig control distinguishes these two; the logging interpreter calls both "failed".
  check('rig control: 400 is a rejection', (await PX.callProxy('u', QS.interpret, fakeFetch(400, 'Invalid'))).state, 'rejected');
  check('rig control: 500 is a failure', (await PX.callProxy('u', QS.interpret, fakeFetch(500, 'rigctl failed'))).state, 'failed');
  check('rigctl stderr survives the round trip',
    (await PX.callProxy('u', QS.interpret, fakeFetch(500, 'rigctl failed: no such device'))).text,
    'rigctl failed: no such device');

  section('proxy: an unreachable connector is not a downstream failure');
// Distinct faults with distinct fixes - one means the connector is not running, the
// other that the radio or logger refused (DR-4.6).
  {
    const dead = await PX.callProxy('u', QS.interpret, throwingFetch('Failed to fetch'));
    check('state', dead.state, 'unreachable');
    check('reason is kept', dead.text, 'Failed to fetch');
    check('the interpreter is never consulted', dead.text !== 'OK', true);
}
}

proxySections().then(() => {
  console.log(`\n${failed ? 'FAILED' : 'PASSED'} — ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
});
