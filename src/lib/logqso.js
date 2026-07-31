// Helpers for the log form. Pure - no DOM, no network, and nothing about the wire
// format, which lives in connector.js.

(() => {
  'use strict';

  // Phone gets a readability/strength pair, everything else the three-figure form.
  // Both are editable - these are a starting point, not an assertion (FR-5.3).
  const PHONE = /^(SSB|USB|LSB|AM|FM|PHONE)$/i;
  const defaultRst = mode => (PHONE.test(String(mode || '')) ? '59' : '599');

  // Comment prefix identifying the park: "[POTA US-11613 US-MA Black Brook Wildlife
  // Management Area] ", with a trailing space so anything the user types follows on.
  //
  // Regions are space-separated rather than comma-joined, because a park spanning state
  // lines carries all of them and they read better apart: "US-AL US-MS US-TN".
  //
  // Every part is optional - a spot missing a name or a region still produces a sensible
  // prefix rather than stray separators.
  function parkComment(spot) {
    if (!spot?.reference) return '';
    const regions = String(spot.locationDesc || '').split(',').map(s => s.trim()).filter(Boolean);
    const name = String(spot.name || spot.parkName || '').trim();
    const parts = ['POTA', String(spot.reference).toUpperCase(), ...regions];
    if (name) parts.push(name);
    return `[${parts.join(' ')}] `;
  }

  self.PHH_LOGQSO = { defaultRst, parkComment };
})();
