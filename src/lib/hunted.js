// Projecting the hunter log the worker downloads and caches.
//
// The projections are deliberately narrow (DR-3.2a): a set of park references and a
// map of location code -> parks remaining. The full responses are 1.05 MB and 16 KB
// respectively, almost all of it fields nothing reads. (The previous site's needed-park
// and needed-region indicators also lived here; they are in the git history.)

(() => {
  'use strict';

  const up = s => String(s || '').trim().toUpperCase();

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

  self.PHH_HUNTED = { projectParks, projectLocations, up };
})();
