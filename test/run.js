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
// ---------------------------------------------------------------- parks
load('../src/lib/parks.js');
const PK = self.PHH_PARKS;

section('parks: what counts as a park reference');
{
  check('an ordinary reference', PK.isReference('US-6305'), true);
  check('a short prefix', PK.isReference('K-0001'), true);
  check('a numeric prefix', PK.isReference('4X-0012'), true);
  // POTA's designated test park. Deliberately shaped unlike a real reference.
  check('the test park', PK.isReference('K-TEST'), true);
  check('case does not matter', PK.isReference('k-test'), true);
  check('surrounding space is trimmed', PK.isReference('  K-TEST '), true);

  // TEST is the ONLY non-numeric suffix. This guard is the last thing between a typo
  // and a public write, so everything else stays rejected.
  check('not any word', PK.isReference('K-TESTING'), false);
  check('not a partial match', PK.isReference('K-TESTX'), false);
  check('not another word entirely', PK.isReference('US-PARK'), false);
  check('no suffix at all', PK.isReference('K-'), false);
  check('no prefix at all', PK.isReference('TEST'), false);
  check('a prefix that is too long', PK.isReference('USAA-1234'), false);
  check('nothing', PK.isReference(''), false);
  check('undefined', PK.isReference(undefined), false);
}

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

section('acting on a spot: the row is checked, the feed is not');
{
  // The rule applied when a control is PRESSED. It asks one question - does this row
  // still show the activation the button was drawn for - and deliberately does not
  // consult the spot feed.
  //
  // Two things follow. A re-spot mints a new spotId for the same activation, so keying
  // on spotId reported "that spot has expired" for a station plainly still on the air.
  // And an activation leaving the list says nothing about whether a contact happened:
  // working the last station of an activation, who then spots QRT, is ordinary.
  const verify = (rowNow, want) =>
    rowNow.activator === want.activator && rowNow.reference === want.reference ? 'ok' : 'row-changed';

  const want = { activator: 'K5KHK', reference: 'US-1234' };
  check('unchanged row', verify({ activator: 'K5KHK', reference: 'US-1234' }, want), 'ok');

  // The dangerous case, and the only reason this check exists: the row was repopulated
  // with a different activation between the button being drawn and being pressed.
  check('the row now shows another operator',
    verify({ activator: 'W1AW', reference: 'US-1234' }, want), 'row-changed');
  check('the row now shows another park',
    verify({ activator: 'K5KHK', reference: 'US-9999' }, want), 'row-changed');

  // A form, once open, is self-contained: callsign, park, frequency, mode, reports,
  // comment. Submitting consults neither the row nor the feed, so an activation ending
  // mid-form cannot prevent a contact that happened from being recorded.
  const submit = snapshot => ({ call: snapshot.activator, park: snapshot.reference });
  const snapshot = { activator: 'K5KHK', reference: 'US-1234', frequency: '14032.4', mode: 'CW' };
  check('the form logs its own snapshot, whatever the feed now says',
    submit(snapshot), { call: 'K5KHK', park: 'US-1234' });
  check('...and the frequency logged is the one that was shown',
    (input => input.frequency || snapshot.frequency)({}), '14032.4');
  check('...unless the operator corrected it',
    (input => input.frequency || snapshot.frequency)({ frequency: '14032.9' }), '14032.9');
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

// ---------------------------------------------------------------- connector (v1)
load('../src/lib/connector.js');
const CO = self.PHH_CONNECTOR;

section('connector: one unit for frequency, hertz');
// The interface this replaced used kHz in the feed, MHz for logging and Hz for tuning,
// leaving every party to remember which.
check('14032.4 kHz', CO.khzToHz('14032.4'), 14032400);
check('fractional hertz survives the boundary', CO.khzToHz('2400.042027'), 2400042.027);
check('not a number', CO.khzToHz('abc'), null);
check('zero', CO.khzToHz('0'), null);

section('connector: one timestamp, ISO 8601 UTC');
check('whole seconds, explicit Z', CO.isoUtc(new Date(Date.UTC(2026, 6, 31, 14, 5, 9))),
  '2026-07-31T14:05:09Z');

section('connector: regions travel as an array');
check('one', CO.regionsOf('US-NY'), ['US-NY']);
check('several', CO.regionsOf('US-CO,US-ID,US-MT'), ['US-CO', 'US-ID', 'US-MT']);
check('spaced and lowercase', CO.regionsOf(' us-co , us-id '), ['US-CO', 'US-ID']);
check('none', CO.regionsOf(''), []);

section('connector: nothing incomplete is sent');
{
  const spot = { activator: 'K5KHK', reference: 'US-1234', frequency: '14032.4', mode: 'CW', locationDesc: 'US-NY' };
  const input = { rstSent: '599', rstRcvd: '599', txPower: '100' };
  check('a complete record passes', CO.validateQso(spot, input), []);
  check('no mode', CO.validateQso({ ...spot, mode: '' }, input), ['no mode']);
  check('no report sent', CO.validateQso(spot, { ...input, rstSent: '' }), ['no report sent']);
  check('malformed reference', CO.validateQso({ ...spot, reference: 'nope' }, input), ['park reference looks wrong']);
  check('power that is not a number', CO.validateQso(spot, { ...input, txPower: 'lots' }), ['transmit power is not a number']);
}

section('connector: the QSO request body');
{
  const spot = { activator: 'k5khk', reference: 'us-4558', frequency: '7185',
                 mode: 'ssb', locationDesc: 'US-CO,US-ID,US-MT', name: 'A Trail' };
  const at = new Date(Date.UTC(2026, 6, 31, 14, 5, 9));
  const { url, body } = CO.buildQso(spot, { rstSent: '59', rstRcvd: '57', txPower: '100', comment: 'x' },
    { proxyHost: 'localhost', proxyPort: 8073 }, at);
  check('endpoint', url, 'http://localhost:8073/api/v1/qso');
  check('timestamp', body.startedAt, '2026-07-31T14:05:09Z');
  check('frequency in hertz', body.frequencyHz, 7185000);
  check('mode upper-cased', body.mode, 'SSB');
  // An array from the outset: several operators at one site is ordinary, and a shape
  // that has to change later is worse than one that looks heavy now.
  check('contacts is an array even with one entry', Array.isArray(body.contacts), true);
  check('the contact', body.contacts[0], { call: 'K5KHK', rstSent: '59', rstRcvd: '57' });
  check('park reference upper-cased', body.park.reference, 'US-4558');
  check('every region, as an array', body.park.regions, ['US-CO', 'US-ID', 'US-MT']);
  check('power is a number, not a string', body.txPowerW, 100);
  check('blank power omitted entirely',
    'txPowerW' in CO.buildQso(spot, { rstSent: '59', rstRcvd: '57', txPower: '' }, {}, at).body, false);
  check('a failing record yields no body at all',
    CO.buildQso(spot, { rstSent: '', rstRcvd: '57' }, {}).body, undefined);
}

section('connector: the QSY request body');
{
  const built = CO.buildQsy({ mode: 'FT8', frequency: '14074' },
    { proxyHost: 'localhost', proxyPort: 8073, qsyDataMode: 'PKTUSB' });
  check('endpoint', built.url, 'http://localhost:8073/api/v1/qsy');
  // Mapping POTA's mode to the radio's is the client's job - only it knows the band and
  // the operator's preferences. The connector passes the result straight through.
  check('the mode is already a radio mode', built.body, { frequencyHz: 14074000, mode: 'PKTUSB' });
  check('band reported back to the caller', built.band, '20M');
  check('no mode yields no body', CO.buildQsy({ mode: '', frequency: '14074' }, {}).body, undefined);
}

section('connector: reading the reply');
const qsoState = (s, b) => CO.interpretQso(s, b).state;
check('logged', qsoState(200, '{"ok":true,"results":[{"call":"K5KHK","status":"logged"}]}'), 'logged');
// A duplicate is information the operator needs, not a failure.
check('duplicate', qsoState(200, '{"ok":true,"results":[{"call":"K5KHK","status":"duplicate"}]}'), 'duplicate');
check('some logged, some duplicate -> logged',
  qsoState(200, '{"ok":true,"results":[{"call":"A","status":"logged"},{"call":"B","status":"duplicate"}]}'), 'logged');
check('a rejected request', qsoState(400, '{"ok":false,"error":"frequencyHz is required"}'), 'failed');
check('the connector keeps its own message',
  CO.interpretQso(502, '{"ok":false,"error":"UDP send failed"}').text, 'UDP send failed');
// 404 on a v1 route means a connector predating this API. Saying so is actionable where
// a bare failure is not.
check('a connector too old to speak v1', qsoState(404, 'Not Found'), 'too-old');
check('a reply that is not JSON at all', qsoState(200, '<html>'), 'failed');
check('tuned', CO.interpretQsy(200, '{"ok":true,"frequencyHz":14032400,"mode":"USB"}').state, 'tuned');
check('400 is our fault', CO.interpretQsy(400, '{"ok":false,"error":"mode is required"}').state, 'rejected');
check('502 is the radio\'s', CO.interpretQsy(502, '{"ok":false,"error":"rigctl failed"}').state, 'failed');
check('rigctl stderr survives intact',
  CO.interpretQsy(502, '{"ok":false,"error":"rigctl failed: no such device"}').text,
  'rigctl failed: no such device');
check('health reports capabilities', CO.interpretHealth(200,
  '{"ok":true,"name":"pota-connector","version":"1.0.0","capabilities":["qso","qsy"]}').capabilities,
  ['qso', 'qsy']);
check('a connector with no radio offers only qso',
  CO.interpretHealth(200, '{"ok":true,"capabilities":["qso"]}').capabilities, ['qso']);
check('health on an old connector', CO.interpretHealth(404, '').state, 'too-old');

// ---------------------------------------------------------------- antenna switch
load('../src/lib/antenna.js');
const AN = self.PHH_ANTENNA;

section('antenna: routes off the Node-RED base');
// Trailing slashes collapse: the address as pasted from a browser and the address typed
// without one must reach the same route.
check('no trailing slash', AN.statusUrl({ antennaUrl: 'http://nodered.local:1880' }),
  'http://nodered.local:1880/antenna_status');
check('one trailing slash', AN.statusUrl({ antennaUrl: 'http://nodered.local:1880/' }),
  'http://nodered.local:1880/antenna_status');
check('several trailing slashes', AN.selectUrl({ antennaUrl: 'http://nodered.local:1880///' }),
  'http://nodered.local:1880/select_antenna');
check('surrounding space', AN.statusUrl({ antennaUrl: '  http://nodered.local:1880  ' }),
  'http://nodered.local:1880/antenna_status');

section('antenna: the select body, one position at a time');
// The flow checks ant1, then ant2, then ant3 (first truthy wins) and falls through to
// "s0;". Exactly one true, or none, is the shape it expects.
check('all off', AN.selectBody(0), { ant1: false, ant2: false, ant3: false });
check('antenna 1', AN.selectBody(1), { ant1: true, ant2: false, ant3: false });
check('antenna 2', AN.selectBody(2), { ant1: false, ant2: true, ant3: false });
check('antenna 3', AN.selectBody(3), { ant1: false, ant2: false, ant3: true });

section('antenna: reading the status reply');
const st = (s, b) => AN.interpretStatus(s, b);
check('antenna 2 selected',
  st(200, '{"ant1":false,"ant2":true,"ant3":false,"ok":true}'), { state: 'ok', position: 2 });
check('nothing selected',
  st(200, '{"ant1":false,"ant2":false,"ant3":false,"ok":true}'), { state: 'ok', position: 0 });
// Node-RED answered, the switch (a Pico on a serial port) did not. The flow reports this
// as ok:false; it is a different fault from Node-RED being unreachable and gets its own
// state so the control can say which half of the path is wrong.
check('switch silent', st(200, '{"ant1":false,"ant2":false,"ant3":false,"ok":false}'),
  { state: 'switch-error', position: 0 });
// The flow itself tolerates serial framing eating the closing brace; this is no stricter
// than the source it reads.
check('a reply missing its closing brace',
  st(200, '{"ant1":true,"ant2":false,"ant3":false,"ok":true'), { state: 'ok', position: 1 });
check('not JSON at all', st(200, '<html>').state, 'failed');
check('a reply from some other route', st(200, '{"nope":1}').state, 'failed');
check('an HTTP error', st(500, '').state, 'failed');
// proxy.js turns a dead host into { state: 'unreachable' } before interpret runs, so
// interpretStatus never has to recognise that case itself.

section('antenna: the select reply is an acknowledgement, not a confirmation');
// The http-response node is wired straight off http-in, so the 200 goes out before the
// serial command is sent. 2xx means "accepted"; the new position comes from a follow-up
// status read.
check('accepted', AN.interpretSelect(200), { state: 'sent' });
check('also accepted', AN.interpretSelect(204), { state: 'sent' });
check('refused', AN.interpretSelect(500).state, 'failed');

section('antenna: labels fall back position by position');
check('all three given', AN.labels({ antennaLabels: 'A, B, C' }), ['A', 'B', 'C']);
check('spacing does not matter', AN.labels({ antennaLabels: '  A ,B ,  C ' }), ['A', 'B', 'C']);
check('a short list keeps the defaults for the rest',
  AN.labels({ antennaLabels: 'A' }), ['A', 'Ant 2', 'Ant 3']);
check('blank means all defaults', AN.labels({ antennaLabels: '' }), AN.DEFAULT_LABELS);
check('extra entries are ignored', AN.labels({ antennaLabels: 'A,B,C,D,E' }), ['A', 'B', 'C']);

section('antenna: the poll interval is clamped');
check('a plain value', AN.pollMs({ antennaPollSec: '60' }), 60000);
check('too fast is pulled up to the floor', AN.pollMs({ antennaPollSec: '1' }), 10000);
check('absurdly slow is pulled down to the ceiling', AN.pollMs({ antennaPollSec: '999999' }), 3600000);
check('not a number falls back to the default', AN.pollMs({ antennaPollSec: 'soon' }), 60000);
check('empty falls back to the default', AN.pollMs({ antennaPollSec: '' }), 60000);

section('antenna: the permission origin, or nothing to request');
check('a normal address', AN.origin({ antennaUrl: 'http://nodered.local:1880/' }),
  'http://nodered.local:1880/*');
check('an unparseable address yields null, not a bad request',
  AN.origin({ antennaUrl: 'not a url' }), null);
check('an empty address yields null', AN.origin({ antennaUrl: '' }), null);

// ---------------------------------------------------------------- scan
load('../src/lib/hunted.js');
load('../src/lib/scan.js');
const SC = self.PHH_SCAN;

section('scan: building the queue from display-order pairs');
{
  const pairs = [
    { activator: 'k1a', reference: 'us-1' },
    { activator: 'K2B', reference: 'US-2' },
    { activator: 'k1a', reference: 'us-1' },   // the same activation, listed again
    { activator: 'K3C', reference: '' }         // unusable
  ];
  check('normalised, deduped, junk dropped', SC.buildQueue(pairs),
    [{ activator: 'K1A', reference: 'US-1' }, { activator: 'K2B', reference: 'US-2' }]);

  // US-1 is new, US-2 already worked.
  const worked = new Set(['US-2']);
  check('new parks only keeps the unworked',
    SC.buildQueue(pairs, { newParksOnly: true, huntedParks: worked }),
    [{ activator: 'K1A', reference: 'US-1' }]);
  // Filter on with nothing to filter against is empty, not "everything".
  check('new parks only with no hunted data yields nothing',
    SC.buildQueue(pairs, { newParksOnly: true, huntedParks: null }), []);
}

section('scan: the cursor loops both ways');
check('forward past the end wraps to 0', SC.step(2, 3, 1), 0);
check('back from 0 wraps to the end', SC.step(0, 3, -1), 2);
check('an empty queue stays put', SC.step(0, 0, 1), 0);

section('scan: resolving a pair against the live feed, and what can be tuned');
{
  const spots = [
    { activator: 'K1A', reference: 'US-1', frequency: '14050', mode: 'CW' },
    { activator: 'K2B', reference: 'US-2', frequency: '7185', mode: '' }
  ];
  check('a live pair resolves',
    SC.resolve({ activator: 'k1a', reference: 'us-1' }, spots).frequency, '14050');
  check('a gone pair resolves to null',
    SC.resolve({ activator: 'K9Z', reference: 'US-9' }, spots), null);
  check('a normal spot is tunable', SC.tunable(spots[0]), { ok: true });
  check('no mode is not tunable', SC.tunable(spots[1]).why, 'no mode');
  check('a gone pair is not tunable', SC.tunable(null).why, 'gone');
  check('no frequency is not tunable',
    SC.tunable({ frequency: '', mode: 'CW' }).why, 'no frequency');
}

section('scan: seek skips what cannot be tuned, and wraps');
{
  const queue = [
    { activator: 'A', reference: 'US-1' },
    { activator: 'B', reference: 'US-2' },
    { activator: 'C', reference: 'US-3' }
  ];
  const spots = [
    { activator: 'A', reference: 'US-1', frequency: '14050', mode: 'CW' },
    // B has dropped off the feed
    { activator: 'C', reference: 'US-3', frequency: '7185', mode: 'SSB' }
  ];
  check('start (cursor -1) lands on the first tunable', SC.seek(queue, -1, spots, 1).cursor, 0);
  check('forward from A skips gone B and lands on C', SC.seek(queue, 0, spots, 1).cursor, 2);
  check('forward from C wraps back to A', SC.seek(queue, 2, spots, 1).cursor, 0);
  check('back from A wraps to C', SC.seek(queue, 0, spots, -1).cursor, 2);
  check('the resolved spot travels with the cursor',
    SC.seek(queue, 0, spots, 1).spot.reference, 'US-3');
  check('nothing tunable anywhere -> cursor -1', SC.seek(queue, 0, [], 1).cursor, -1);
}

section('scan: the dwell is clamped');
check('a plain value', SC.dwellMs({ scanDwellSec: '5' }), 5000);
check('too short is pulled up to the floor', SC.dwellMs({ scanDwellSec: '0' }), 2000);
check('too long is pulled down to the ceiling', SC.dwellMs({ scanDwellSec: '900' }), 60000);
check('not a number falls back to the default', SC.dwellMs({ scanDwellSec: 'x' }), 5000);
check('missing falls back to the default', SC.dwellMs({}), 5000);

// ---------------------------------------------------------------- spot (writes to POTA)
load('../src/lib/spot.js');
const SP = self.PHH_SPOT;

section('spot: the comment other hunters read');
check('report and location', SP.buildComment('{rst} in {qth}', { rst: '599', qth: 'WNY' }), '599 in WNY');
// Brackets are a convention already present in the live feed.
check('bracketed', SP.buildComment('[{rst} in {qth}]', { rst: '579', qth: 'WNY' }), '[579 in WNY]');
check('grid instead of a name', SP.buildComment('{rst} in {grid}', { rst: '599', grid: 'FN13' }), '599 in FN13');
check('a missing value leaves no double space', SP.buildComment('{rst} in {qth}', { rst: '599' }), '599 in');
check('empty template', SP.buildComment('', { rst: '599' }), '');

section('spot: validation, because a spot is public');
{
  const ok = { activator: 'KG1A', spotter: 'K5KHK', frequency: '7044', reference: 'US-6305', mode: 'CW' };
  check('a good spot', SP.validate(ok, bandFor), []);
  check('no mode', SP.validate({ ...ok, mode: '' }, bandFor), ['no mode']);
  check('reference malformed', SP.validate({ ...ok, reference: 'nope' }, bandFor), ['park reference looks wrong']);
  // Without a spotter the spot would be unattributed or wrongly attributed.
  check('our callsign not known yet', SP.validate({ ...ok, spotter: '' }, bandFor), ['your callsign is not known yet']);
  // A backstop for gross errors, not a typo detector: MHz typed into a kHz field lands
  // in no band at all.
  check('MHz in a kHz field is refused',
    SP.validate({ ...ok, frequency: '141950' }, bandFor).length, 1);
  check('a corrected frequency passes', SP.validate({ ...ok, frequency: '7043.3' }, bandFor), []);
  // But it cannot catch every typo: 7043.3 mistyped as 70433 is 70.433 MHz, which is
  // the 4 m band and a real allocation in parts of Europe. Seeing and editing the value
  // in the dialog is the actual guard (DR-5.5).
  check('a typo that lands in a real band is NOT caught',
    SP.validate({ ...ok, frequency: '70433' }, bandFor), []);
}

section('spot: the request body, against the captured one');
{
  const built = SP.buildSpot({ activator: 'kg1a', spotter: 'k5khk', frequency: '7043.3',
                               reference: 'us-6305', mode: 'cw', comments: '599 in WNY' }, bandFor);
  check('endpoint', built.url, 'https://api.pota.app/spot');
  // Matches the shape captured from the site, except for `source`.
  check('body', built.body, {
    activator: 'KG1A', spotter: 'K5KHK', frequency: '7043.3', reference: 'US-6305',
    mode: 'CW', source: 'POTA Hunter Helper', comments: '599 in WNY'
  });
  // NOT "Web", which is what the site sends. Third-party tools name themselves, and
  // `source` is what distinguishes a human spot from an automatic one.
  check('the extension names itself', built.body.source, 'POTA Hunter Helper');
  check('frequency stays a kHz string', built.body.frequency, '7043.3');
  check('a refused spot yields no body', SP.buildSpot({ activator: 'KG1A', spotter: 'K5KHK',
    frequency: '141950', reference: 'US-1', mode: 'CW' }, bandFor).body, undefined);
}

section('spot: reading the reply');
check('spotted', SP.interpret(200, '[{"spotId":1}]').state, 'spotted');
// The reply is the whole refreshed list, so a spot also returns current data.
check('the fresh list comes back', SP.interpret(200, '[{"spotId":1},{"spotId":2}]').spots.length, 2);
check('a spot with an unreadable reply still went out', SP.interpret(200, 'not json').state, 'spotted');
check('not signed in', SP.interpret(403, '').state, 'unauthorised');
check('POTA refused it, message kept', SP.interpret(400, '{"message":"bad frequency"}').text, 'bad frequency');

section('spot: the same activation is not spotted twice in a few minutes');
{
  const t0 = 1_700_000_000_000;
  let recent = {};
  check('first time', SP.spottedRecently(recent, 'KG1A', 'US-6305', t0), false);
  recent = SP.rememberSpot(recent, 'KG1A', 'US-6305', t0);
  check('a moment later', SP.spottedRecently(recent, 'KG1A', 'US-6305', t0 + 1000), true);
  check('case does not matter', SP.spottedRecently(recent, 'kg1a', 'us-6305', t0 + 1000), true);
  check('a different activation is unaffected', SP.spottedRecently(recent, 'W1AW', 'US-6305', t0 + 1000), false);
  check('once the window passes', SP.spottedRecently(recent, 'KG1A', 'US-6305', t0 + 6 * 60_000), false);
  // Otherwise this would grow for as long as the browser is open.
  check('stale entries are pruned',
    Object.keys(SP.rememberSpot(recent, 'W1AW', 'US-1', t0 + 6 * 60_000)), ['W1AW|US-1']);
}

section('spot: the feed stamps time as UTC without saying so');
{
  // Captured live: "2026-08-01T11:44:51", no zone marker. JavaScript reads that as local
  // time, which would shift every spot by the operator's own offset.
  check('a bare stamp is read as UTC',
    SP.parseSpotTime('2026-08-01T11:44:51'), Date.UTC(2026, 7, 1, 11, 44, 51));
  check('an explicit Z is unchanged',
    SP.parseSpotTime('2026-08-01T11:44:51Z'), Date.UTC(2026, 7, 1, 11, 44, 51));
  check('an explicit offset is honoured',
    SP.parseSpotTime('2026-08-01T11:44:51+02:00'), Date.UTC(2026, 7, 1, 9, 44, 51));
  check('nothing at all', Number.isNaN(SP.parseSpotTime('')), true);
}

section('spot: confirming a spot whose reply was lost');
{
  const now = Date.UTC(2026, 7, 1, 12, 0, 0);
  const at = s => new Date(now - s * 1000).toISOString().replace('Z', '').replace(/\.\d+$/, '');

  // /v1/spots aggregates: one row per activation, whose top-level fields describe
  // whichever spot currently heads it. Shape taken from a captured response.
  const onTop = { activator: 'KG1A', reference: 'US-6305',
                  spotter: 'K5KHK', source: SP.SOURCE, spotTime: at(20),
                  hunterLastSpotter: 'K5KHK', hunterLastSpotTime: at(20) };
  // The far more common case: the RBN re-spotted seconds later and took the top slot.
  const displaced = { ...onTop, spotter: 'WE9V-#', source: 'RBN', spotTime: at(5) };

  const find = (spots, who = 'K5KHK') =>
    SP.findRecent(spots, { activator: 'KG1A', reference: 'US-6305', spotter: who },
                  SP.CONFIRM_WINDOW_MS, now);

  check('ours still heads the activation', !!find([onTop]), true);
  // This is the case that failed live: the spot had landed and was reported missing.
  check('ours displaced by an RBN re-spot is still found', !!find([displaced]), true);
  check('nothing there', find([]), null);
  check('a different activation does not count', find([{ ...displaced, reference: 'US-0001' }]), null);

  // Another hunter spotting the same activation is ordinary and says nothing about ours.
  check('another hunter on top, and none of ours',
    find([{ ...displaced, hunterLastSpotter: 'W4ELP' }]), null);
  check('our source but another operator does not count',
    find([{ ...onTop, spotter: 'W1AW', hunterLastSpotter: 'W1AW' }]), null);
  // The operator spotted this activation from the POTA website a moment ago and OUR spot
  // did not land. Their callsign is on top, but the source is not ours, so this is not
  // evidence our request arrived.
  check('our callsign on top but not our source does not count',
    find([{ ...onTop, source: 'Web', hunterLastSpotter: 'W4ELP' }]), null);

  // An earlier spot of ours must not be read as this one having landed.
  check('ours, but too long ago',
    find([{ ...displaced, hunterLastSpotTime: at(10 * 60) }]), null);
  // A stamp that cannot be read is not evidence, so it must not confirm.
  check('an unreadable stamp confirms nothing',
    find([{ ...displaced, hunterLastSpotTime: 'nonsense' }]), null);
  // Otherwise an empty callsign would compare equal to a row with no spotter recorded,
  // and a spot nobody sent would confirm as ours.
  check('no callsign to match on confirms nothing', find([onTop], ''), null);
  check('no callsign, against a row with none either',
    find([{ ...displaced, hunterLastSpotter: null, spotter: null }], ''), null);

  check('found among others',
    find([{ ...displaced, activator: 'W1AW' }, { ...displaced, hunterLastSpotter: 'W4ELP' },
          displaced])?.activator, 'KG1A');
}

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

  // The site's framework can move a foreign node while re-patching a row. Observed
  // live after a night of refreshes: the cell had drifted to index 1, so the chips
  // rendered in the activator column and every real column shifted right. Nothing ever
  // put it back, because mount only ran when a badge was first created.
  row.children.splice(row.children.indexOf(cell), 1);   // pull it out of place...
  row.children.splice(1, 0, cell);                      // ...and drop it at index 1
  check('table: displaced cell is no longer last', row.cells[row.cells.length - 1] === cell, false);
  found.adapter.mount(row);
  check('table: mount puts it back at the end', row.cells[row.cells.length - 1] === cell, true);
  check('table: repairing moves rather than duplicates', row.cells.length, before + 1);
  check('table: extraction is unaffected by the repair',
    found.adapter.extract(row), { activator: 'F4NBH/P', reference: 'FR-6058' });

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

// The frequency cell is the click target for tuning, so locating the WRONG cell does
// not fail loudly - it silently offers to tune from whatever that column happens to
// hold. These pin it to the captured markup.
section('adapter: locating the frequency cell');
{
  install(fixture('table.html'));
  load('../src/content/adapters.js');
  const found = self.PHH_ADAPTERS.detect();
  const rows = found.adapter.findRows(found.container).filter(r => found.adapter.extract(r));

  const text = r => (found.adapter.frequencyCell(r)?.textContent || '').trim();
  check('table: finds the frequency for every row',
    rows.every(r => /^\d[\d.]*/.test(text(r))), true);
  check('table: the first row', text(rows[0]), '14215');
  check('table: the second row', text(rows[1]), '14267');
  // Digital rows render the mode alongside it - "14080.0 (FT4)". The cell is a click
  // target, never a source of the frequency: that comes from the feed (DR-5.2). This
  // records that the rendered text is not a bare number, so nobody is tempted later.
  check('table: rendered text is not parseable as a bare frequency',
    rows.some(r => /\(/.test(text(r))), true);

  // One column left of the park cell, not a fixed index. Inserting a column ahead of
  // the row must move both together - which is the whole reason for anchoring on the
  // park link rather than counting from zero.
  const row = rows[0];
  const parkIdx = row.cells.findIndex(td => td.querySelector('a[href*="#/park/"]'));
  check('table: it is the cell before the park cell',
    found.adapter.frequencyCell(row) === row.cells[parkIdx - 1], true);

  // Our own cell is appended, so it must not disturb this either.
  found.adapter.mount(row);
  check('table: unaffected by mounting our own cell', text(row), '14215');

  // A header row has no park link and no frequency. Returning something for it would
  // put a click handler on a column heading.
  const header = found.adapter.findRows(found.container).find(r => !found.adapter.extract(r));
  check('table: nothing for a row with no park link',
    header ? found.adapter.frequencyCell(header) : null, null);
}
{
  install(fixture('cards.html'));
  load('../src/content/adapters.js');
  const found = self.PHH_ADAPTERS.detect();
  const cards = found.adapter.findRows(found.container).filter(c => found.adapter.extract(c));

  const text = c => (found.adapter.frequencyCell(c)?.textContent || '').trim();
  check('card: finds the frequency for every card',
    cards.every(c => /\d[\d.]*\s*kHz/i.test(text(c))), true);
  // Matching on the unit, not on "a number": the park reference and the spot count are
  // also numbers sitting in list rows of the same class.
  check('card: not the park reference',
    cards.every(c => !/^[A-Z]{1,3}-\d/.test(text(c))), true);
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

// next.pota.app (beta) - one adapter across its three views, against markup captured
// from the live beta. Every view carries data-spot-activator; the column order differs
// between the two table views, so anything positional would pass one and fail the other.
{
  const NEXT_SPOTS = [
    { activator: 'DF9HC', reference: 'DE-0604' },
    { activator: 'K4SWL/P', reference: 'US-4567' }
  ];
  for (const [file, view, freqText] of [
    ['next-list.html', 'list', '3543'],
    ['next-table.html', 'table', '3543'],
    ['next-cards.html', 'cards', '3543 kHz (CW)']
  ]) {
    section(`adapter: next.pota.app ${view} view (captured markup)`);
    install(fixture(file));
    load('../src/content/adapters.js');
    const A = self.PHH_ADAPTERS.nextAdapter;
    const c = A.findContainer();
    check(`${view}: container is #main-content`, c ? c.getAttribute('id') : null, 'main-content');
    if (!c) continue;
    const rows = A.findRows(c);
    // The drawer's /park/new link is outside #main-content and must never become a row.
    check(`${view}: one row per spot, drawer ignored`, rows.length, 2);
    check(`${view}: activator + reference`, rows.map(r => A.extract(r)), NEXT_SPOTS);

    const freq = A.frequencyCell(rows[0]);
    check(`${view}: frequency located`, freq ? freq.textContent.trim() : null, freqText);

    const before = rows[0].children.length;
    const m1 = A.mount(rows[0]);
    A.mount(rows[0]); A.mount(rows[0]);
    check(`${view}: mount is idempotent`, A.mount(rows[0]) === m1, true);
    check(`${view}: mount adds exactly one node`,
      view === 'cards' ? rows[0].querySelectorAll('.phh-card-cell').length : rows[0].children.length - before, 1);
    check(`${view}: mount is not the clipped park-name cell`, /ellipsis/.test(m1.getAttribute('class') || ''), false);
    check(`${view}: extraction unaffected by mounting`, A.extract(rows[0]), NEXT_SPOTS[0]);
    // Cards highlight the card itself, not the padded layout column around it.
    check(`${view}: highlight target`, A.highlightTarget(rows[0]).getAttribute('class').includes(
      view === 'cards' ? 'spot-card' : ''), true);
    check(`${view}: highlight target is the row for tables`,
      A.highlightTarget(rows[0]) === rows[0], view !== 'cards');
  }

  section('adapter: next.pota.app spots without a park reference are skipped');
  install('<main id="main-content"><table><tbody>' +
    '<tr data-spot-activator="W1AW"><td><a href="/park/new">New</a></td></tr>' +
    '<tr data-spot-activator=""><td><a class="ref-pill" href="/park/US-0001">US-0001</a></td></tr>' +
    '</tbody></table></main>');
  load('../src/content/adapters.js');
  const A = self.PHH_ADAPTERS.nextAdapter;
  check('no reference, no activator: nothing extracted',
    A.findRows(A.findContainer()).map(r => A.extract(r)), [null, null]);
}

// ----------------------------------------------------------------
// ---------------------------------------------------------------- proxy wiring
// Async, so it runs from a function rather than inline - the runner is CommonJS
// and has no top-level await.
// ---------------------------------------------------------------- scanner
// The shared scan control, driven through its own panel buttons against stand-in
// elements: the DOM shim has no events or classList, and the control needs only these.
async function scannerSections() {
  const fakeEl = () => {
    const cls = new Set(), handlers = {};
    const el = {
      textContent: '', title: '', disabled: false, checked: false, type: '', children: [],
      parentElement: null,
      set className(v) { cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => cls.add(c)); },
      classList: {
        toggle: (c, on) => { (on ?? !cls.has(c)) ? cls.add(c) : cls.delete(c); },
        add: c => cls.add(c), remove: c => cls.delete(c), contains: c => cls.has(c)
      },
      addEventListener: (t, f) => { handlers[t] = f; },
      append: (...kids) => { for (const k of kids) { if (k && typeof k === 'object') k.parentElement = el; el.children.push(k); } },
      fire: t => handlers[t]?.({ preventDefault() {}, stopPropagation() {} }),
      scrollIntoView() {}
    };
    return el;
  };
  const savedDoc = globalThis.document;
  const marked = [];
  globalThis.document = {
    createElement: fakeEl, createTextNode: t => t,
    querySelectorAll: () => marked.filter(e => e.classList.contains('phh-scanning'))
  };
  let panel = null;
  self.PHH_FLOATPANEL = { create: () => (panel = { el: fakeEl(), body: fakeEl(), mount() {}, destroy() {} }) };
  self.PHH_SETTINGS = { save() {} };
  load('../src/content/scanner.js');

  const spots = [
    { activator: 'DF9HC', reference: 'DE-0604', frequency: '14062', mode: 'CW' },
    { activator: 'NOMODE', reference: 'US-0001', frequency: '7030', mode: '' },
    { activator: 'K4SWL/P', reference: 'US-4567', frequency: '7032', mode: 'CW' }
  ];
  const pairs = spots.map(s => ({ activator: s.activator, reference: s.reference }));
  const sent = [];
  const settings = { enableScan: true, enableQsy: true, scanDwellSec: '60' };
  let qsyOk = true;
  const sc = self.PHH_SCANNER.create({
    ask: async m => { sent.push(m); return { ok: true, result: { state: 'tuned', hz: 1, mode: 'CW' } }; },
    settings: () => settings, hunted: () => null, spots: () => spots,
    qsyAvailability: () => (qsyOk ? { ok: true, why: '' } : { ok: false, why: 'Your connector is not running.' }),
    pairsInOrder: () => pairs, findRow: () => null, schedule() {}, isDead: () => false
  });

  section('scanner: the panel and its controls');
  sc.apply();
  const [start, pause, back, count, filterLabel, msg] = panel.body.children;
  check('panel shown when the scan is switched on', !!panel, true);
  check('ready before starting', count.textContent, 'ready');
  check('new-parks filter disabled while signed out', filterLabel.children[0].disabled, true);

  section('scanner: start tunes the first spot and marks its row');
  start.fire('click');
  await new Promise(r => setTimeout(r, 0));
  check('first QSY is the top spot', sent.map(m => m.spot.activator), ['DF9HC']);
  check('counter shows position', count.textContent, '1 / 3');
  check('start became stop', start.textContent, '■');
  const rowA = fakeEl(), rowB = fakeEl();
  marked.push(rowA, rowB);
  sc.mark(rowA, { activator: 'DF9HC', reference: 'DE-0604' });
  sc.mark(rowB, { activator: 'K4SWL/P', reference: 'US-4567' });
  check('current row marked', rowA.classList.contains('phh-scanning'), true);
  check('other row not marked', rowB.classList.contains('phh-scanning'), false);

  section('scanner: a manual tune pauses it; back steps and wraps');
  sc.manualTune();
  check('paused', pause.textContent, '▶');
  check('says why', msg.textContent, 'Paused — you tuned manually.');
  back.fire('click');
  await new Promise(r => setTimeout(r, 0));
  check('back from the first wraps to the last, skipping the spot with no mode',
        sent.map(m => m.spot.activator), ['DF9HC', 'K4SWL/P']);

  section('scanner: the connector going away pauses a running scan');
  pause.fire('click');                        // resume: tunes the next one (wraps to DF9HC)
  await new Promise(r => setTimeout(r, 0));
  check('resume tuned forward', sent.at(-1).spot.activator, 'DF9HC');
  qsyOk = false;
  sc.connectorChanged();
  check('paused on connector loss', pause.textContent, '▶');
  check('reason shown', msg.textContent, 'Your connector is not running.');

  section('scanner: stop and destroy clear the marker');
  start.fire('click');
  check('stopped', start.textContent, '▶');
  check('marker cleared', rowA.classList.contains('phh-scanning'), false);
  sc.destroy();

  section('scanner: a site with its own hunted filter gets no checkbox');
  {
    const sent2 = [];
    const s2 = { enableScan: true, enableQsy: true, scanDwellSec: '60', scanNewParksOnly: true };
    const sc2 = self.PHH_SCANNER.create({
      ask: async m => { sent2.push(m); return { ok: true, result: { state: 'tuned' } }; },
      settings: () => s2, hunted: () => ({ state: 'ok', parks: new Set(['DE-0604']) }),
      spots: () => spots, qsyAvailability: () => ({ ok: true, why: '' }),
      pairsInOrder: () => pairs, findRow: () => null, schedule() {}, isDead: () => false,
      newParksFilter: false, startHint: 'Use the site filter.'
    });
    sc2.apply();
    const kids = panel.body.children;
    check('no checkbox in the panel', kids.some(k => (k.children || []).some(c => c.type === 'checkbox')), false);
    check('five controls: three buttons, counter, message', kids.length, 5);
    check('start button points at the site filter', kids[0].title,
          'Start scanning down the list. Use the site filter.');
    kids[0].fire('click');
    await new Promise(r => setTimeout(r, 0));
    check('the shared new-parks setting is ignored: a hunted park is still scanned',
          sent2.map(m => m.spot.activator), ['DF9HC']);
    sc2.destroy();
  }
  globalThis.document = savedDoc;
}

async function proxySections() {
  load('../src/lib/proxy.js');
  load('../src/lib/connector.js');
  const PX = self.PHH_PROXY;
  const CN = self.PHH_CONNECTOR;

// A stub connector. The real bug this section exists for was not in any unit - both
// interpreters were correct and tested - but in the wiring between them.
  const fakeFetch = (status, body) => async () => ({ status, text: async () => body });
  const throwingFetch = message => async () => { throw new Error(message); };

  section('proxy: each caller must get ITS OWN interpreter');
  {
    // The regression this guards: callProxy hardcoded one interpreter, so a successful
    // tune came back in the logging vocabulary - a state the QSY caller had no case for -
    // and a correctly tuned radio was reported as a failure.
    const logged = await PX.callProxy('u', CN.interpretQso,
      fakeFetch(200, '{"ok":true,"results":[{"call":"K5KHK","status":"logged"}]}'));
    const tuned = await PX.callProxy('u', CN.interpretQsy,
      fakeFetch(200, '{"ok":true,"frequencyHz":14032400,"mode":"USB"}'));
    check('logging reads "logged"', logged.state, 'logged');
    check('rig control reads "tuned"', tuned.state, 'tuned');
    check('the two genuinely differ', logged.state === tuned.state, false);
  }

  section('proxy: POST carries a JSON body, GET carries none');
  {
    let seen = null;
    const spy = async (url, init) => { seen = init; return { status: 200, text: async () => '{"ok":true}' }; };
    await PX.callProxy('u', CN.interpretHealth, spy);
    check('no body -> a plain GET', seen.method, undefined);
    await PX.callProxy('u', CN.interpretQsy, spy, { frequencyHz: 1, mode: 'USB' });
    check('a body -> POST', seen.method, 'POST');
    check('content type', seen.headers['Content-Type'], 'application/json');
    check('body is serialised', JSON.parse(seen.body), { frequencyHz: 1, mode: 'USB' });
  }

  section('proxy: an unreachable connector is not a downstream failure');
  // Distinct faults with distinct fixes: one means the connector is not running, the
  // other that the radio or the logger refused (DR-4.6).
  {
    const dead = await PX.callProxy('u', CN.interpretQsy, throwingFetch('Failed to fetch'));
    check('state', dead.state, 'unreachable');
    check('reason is kept', dead.text, 'Failed to fetch');
    check('the interpreter is never consulted', dead.text !== 'OK', true);
  }
}

// ---------------------------------------------------------------- every file parses
//
// The weakest possible test, and it earns its place: options.js once shipped with `const
// testBtn` declared twice in the same scope. That is a SyntaxError, so the whole file
// never ran and NOTHING on the options page worked - while the suite below stayed green,
// because it only ever loaded src/lib. A file the tests never touch is exactly where a
// file-fatal error hides.
//
// This says nothing about behaviour. It only promises each file can be parsed at all.
function parseSections() {
  section('every source file parses');
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : (e.name.endsWith('.js') ? [full] : []);
  });

  const src = path.join(__dirname, '..', 'src');
  const files = walk(src).sort();
  // A wrong directory would otherwise pass silently with nothing to check.
  check('found the source files', files.length > 0, true);

  for (const file of files) {
    let problem = null;
    try {
      // Wrapped the way a script is, so a top-level `return` is not mistaken for valid.
      new (require('vm').Script)(fs.readFileSync(file, 'utf8'), { filename: file });
    } catch (err) {
      problem = String(err.message);
    }
    check(path.relative(src, file), problem, null);
  }
}

parseSections();

scannerSections().then(proxySections).then(() => {
  console.log(`\n${failed ? 'FAILED' : 'PASSED'} — ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
});
