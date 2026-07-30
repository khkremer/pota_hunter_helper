// Frequency -> band name.
//
// The spot feed carries no band field, but band is the dimension awards are counted
// on, so this sits on the critical path for the needed/dupe indicators - not just for
// the band-edge warning it was first written for.
//
// Names must match POTA's own vocabulary exactly, because every comparison against
// logbook and award data is string equality. Observed live: 160M 80M 60M 40M 30M 20M
// 17M 15M 12M 10M 6M 2M 1.25M 70CM. Note 1.25M is NOT an integer - parsing band names
// with parseInt corrupts it.
//
// Ranges are deliberately generous: the job is to NAME the band, not to enforce any
// country's licence privileges. They are the union of regional allocations, so a spot
// legal in one ITU region is not reported as bandless in another.

(() => {
  'use strict';

  // [name, lowKHz, highKHz] - ordered by frequency, which also gives correct
  // band sorting for free (FR-2.12: never sort band names lexically).
  const BANDS = [
    ['2200M',      135.7,       137.8],
    ['630M',       472,         479],
    ['160M',      1800,        2000],
    ['80M',       3500,        4000],
    ['60M',       5250,        5450],
    ['40M',       7000,        7300],
    ['30M',      10100,       10150],
    ['20M',      14000,       14350],
    ['17M',      18068,       18168],
    ['15M',      21000,       21450],
    ['12M',      24890,       24990],
    ['10M',      28000,       29700],
    ['6M',       50000,       54000],
    ['4M',       70000,       70500],
    ['2M',      144000,      148000],
    ['1.25M',   219000,      225000],
    ['70CM',    420000,      450000],
    ['33CM',    902000,      928000],
    ['23CM',   1240000,     1300000],
    ['13CM',   2300000,     2450000],
    ['9CM',    3300000,     3500000],
    ['6CM',    5650000,     5925000],
    ['3CM',   10000000,    10500000]
  ];

  const ORDER = new Map(BANDS.map(([name], i) => [name, i]));

  // Frequency arrives as a string in kHz, e.g. "14032.4" or "2400.042027".
  // Never round it: legitimate spots carry up to six decimals, and trailing-zero
  // forms ("14041.0") also occur. Normalising for comparison must not lose precision.
  function toKHz(freq) {
    const n = typeof freq === 'number' ? freq : parseFloat(freq);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  // Returns the band name, or null when the frequency falls in no allocation.
  //
  // null is a real answer, not a failure: it usually means a magnitude typo - MHz
  // entered where kHz was expected. A live example was "2400.042027", a genuine
  // 13 cm operation recorded in MHz, which as kHz lands at 2.4 MHz and is bandless.
  // Callers must make no needed/dupe claim about such a spot (FR-2.11).
  function bandFor(freq) {
    const khz = toKHz(freq);
    if (khz === null) return null;
    for (const [name, lo, hi] of BANDS) {
      if (khz >= lo && khz <= hi) return name;
    }
    return null;
  }

  // Sort key by frequency. Unknown names sort last rather than throwing, so a band
  // POTA adds before we do cannot break a display.
  const bandOrder = name => (ORDER.has(name) ? ORDER.get(name) : Number.MAX_SAFE_INTEGER);
  const compareBands = (a, b) => bandOrder(a) - bandOrder(b);

  self.PHH_BANDS = { bandFor, bandOrder, compareBands, toKHz, BANDS };
})();
