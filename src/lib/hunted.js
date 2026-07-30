// "Have I worked this already?" - pure logic over projected personal data.
//
// The projections are deliberately narrow (DR-3.2a): a set of park references and a
// map of location code -> parks remaining. The full responses are 1.05 MB and 16 KB
// respectively, almost all of it fields no indicator reads.

(() => {
  'use strict';

  const up = s => String(s || '').trim().toUpperCase();

  // A spot's locationDesc may name SEVERAL regions, comma separated - parks that span
  // state lines, such as long trails: "US-AL,US-MS,US-TN".
  //
  // Matching the whole string against the hunted-locations vocabulary therefore never
  // hits, and such a park would be flagged as a new region on every appearance. Against
  // a live feed that was 4 false positives out of 11 flags.
  const regionsOf = locationDesc =>
    up(locationDesc).split(',').map(s => s.trim()).filter(Boolean);

  // Needed when the reference is absent from the hunted set.
  //
  // `huntedParks` empty means "not signed in" rather than "nothing worked", so the
  // caller must not render a needed indicator at all in that case - claiming every
  // park is needed would be worse than claiming nothing.
  const isNeededPark = (reference, huntedParks) =>
    !huntedParks.has(up(reference));

  // Which of a park's regions the user has never hunted.
  //
  // Absence is the signal, not a remaining-parks count: 113 of 117 touched locations
  // still have parks outstanding, so a "parks remaining" test would be lit on ~97% of
  // rows and carry no information (FR-2.2).
  //
  // A multi-region park counts toward every region it lies in, so one un-hunted region
  // is reason enough to chase it - hence ANY rather than ALL.
  const newRegions = (locationDesc, huntedLocations) =>
    regionsOf(locationDesc).filter(r => !huntedLocations.has(r));

  // Projections. Applied in the worker before anything is cached or messaged.
  const projectParks = rows =>
    Array.from(new Set((rows || []).map(r => up(r.reference)).filter(Boolean)));

  const projectLocations = rows => {
    const out = {};
    for (const r of rows || []) {
      const k = up(r.locationDesc);
      if (k) out[k] = r.toGo ?? 0;
    }
    return out;
  };

  self.PHH_HUNTED = { regionsOf, isNeededPark, newRegions, projectParks, projectLocations, up };
})();
