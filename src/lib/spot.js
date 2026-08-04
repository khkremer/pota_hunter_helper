// Re-spotting an activation on POTA. Pure - builds the request and reads the reply.
//
// This is the one thing the extension WRITES to POTA. A spot is public: other hunters
// act on it and it lands on the activator's record. Everything here is shaped by that -
// the frequency is checked before it goes out, the extension names itself honestly, and
// the same activation cannot be spotted twice in quick succession.

(() => {
  'use strict';

  const URL_SPOT = 'https://api.pota.app/spot';

  // How this extension appears in the spot list.
  //
  // NOT "Web", which is what the site itself sends. Third-party tools name themselves -
  // the live feed carries Ham2K Portable Logger, HAMRS Pro, Smart Logger, parkwatch -
  // and `source` is what tells a human spot from an automatic one, including in this
  // extension's own indicators. Claiming to be the website would be a small lie with
  // visible consequences.
  const SOURCE = 'POTA Hunter Helper';

  // The same activation should not be re-spotted twice in a few minutes: the second adds
  // nothing and pushes other activations down the list.
  const REPEAT_WINDOW_MS = 5 * 60_000;

  // The comment other hunters read. "599 in WNY" says how you heard them and from where,
  // which is what a re-spot is for.
  function buildComment(template, { rst, qth, grid } = {}) {
    return String(template || '')
      .replace(/\{rst\}/gi, rst || '')
      .replace(/\{qth\}/gi, qth || '')
      .replace(/\{grid\}/gi, grid || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function validate({ activator, reference, frequency, mode, spotter }, bandFor) {
    const problems = [];
    if (!/^[A-Z0-9/]{3,}$/i.test(activator || '')) problems.push('callsign looks wrong');
    if (!self.PHH_PARKS.isReference(reference)) problems.push('park reference looks wrong');
    if (!String(mode || '').trim()) problems.push('no mode');
    // Without this the spotter field would be blank or wrong, and a spot is attributed.
    if (!/^[A-Z0-9/]{3,}$/i.test(spotter || '')) problems.push('your callsign is not known yet');

    const n = parseFloat(frequency);
    if (!Number.isFinite(n) || n <= 0) {
      problems.push('frequency is not a number');
    } else if (bandFor && !bandFor(frequency)) {
      // A backstop for gross errors - MHz typed into a kHz field - not a typo detector.
      // A missing decimal point usually lands nowhere: 14195.0 mistyped as 141950 is in
      // no band. But 7043.3 as 70433 lands in 4 m, which is a real allocation in parts
      // of Europe, so this cannot catch that one.
      //
      // The actual guard against spotting a wrong frequency is that the operator sees
      // and can edit it in the dialog before it goes out (DR-5.5). This only stops the
      // obviously impossible.
      problems.push(`${frequency} kHz is in no amateur band — check it before spotting`);
    }
    return problems;
  }

  // Returns { url, body } or { problems }.
  function buildSpot(spot, bandFor) {
    const problems = validate(spot, bandFor);
    if (problems.length) return { problems };
    return {
      url: URL_SPOT,
      body: {
        activator: String(spot.activator).toUpperCase(),
        spotter: String(spot.spotter).toUpperCase(),
        // Kilohertz as a string, exactly as the feed carries it and the site sends it.
        frequency: String(spot.frequency).trim(),
        reference: String(spot.reference).toUpperCase(),
        mode: String(spot.mode).trim().toUpperCase(),
        source: SOURCE,
        comments: String(spot.comments || '').trim()
      }
    };
  }

  // The reply is the whole refreshed spot list, so a successful spot also hands back
  // current data for free.
  function interpret(status, body) {
    if (status === 200 || status === 201) {
      let spots = null;
      try { spots = JSON.parse(body); } catch { /* the spot still went out */ }
      return { state: 'spotted', spots: Array.isArray(spots) ? spots : null };
    }
    if (status === 401 || status === 403) return { state: 'unauthorised' };
    let text = String(body || '').trim();
    try { text = JSON.parse(text)?.message || text; } catch { /* leave it as it came */ }
    return { state: 'failed', text: text || `HTTP ${status}` };
  }

  // Guards against spotting the same activation twice in quick succession. `recent` is
  // a plain object of key -> timestamp, so it survives the worker being evicted.
  const repeatKey = (activator, reference) =>
    `${String(activator).toUpperCase()}|${String(reference).toUpperCase()}`;

  // The feed stamps spotTime as "2026-08-01T11:44:51" - UTC, but carrying no zone
  // marker, which JavaScript parses as LOCAL time. Left alone that shifts every spot by
  // the operator's own offset, so a spot posted seconds ago can look hours old and the
  // confirmation below silently stops matching. Verified against a captured reply.
  function parseSpotTime(value) {
    const s = String(value || '').trim();
    if (!s) return NaN;
    // Skip the date, which has its own hyphens, before looking for a zone.
    const hasZone = /Z$|[+-]\d\d:?\d\d$/.test(s.slice(10));
    return Date.parse(hasZone ? s : s + 'Z');
  }

  // How recently a spot must appear for it to be the one we just sent. Confirmation runs
  // seconds after the POST, so this only needs to absorb feed lag - and staying tight
  // matters, because the hunterLast* match below carries no source to check.
  const CONFIRM_WINDOW_MS = 3 * 60_000;

  // Did our own spot actually land?
  //
  // A POST whose reply never arrives leaves the outcome genuinely unknown - the request
  // may have been delivered and only the response lost. A spot is public, so guessing
  // costs something either way.
  //
  // ⚠ /v1/spots is NOT a list of spots. It is one aggregated row per activation, and the
  // top-level source/spotter/spotTime describe whichever spot currently HEADS that
  // activation - not ours. On CW the RBN re-spots within seconds and takes that place: in
  // a captured feed, 42 of 59 rows already had a top-level spotter different from the last
  // hunter's. Matching only the top level therefore fails for most spots a hunter sends,
  // which is exactly how a spot that had plainly landed was reported as missing.
  //
  // hunterLastSpotter/hunterLastSpotTime survive that displacement and are the reliable
  // signal. The top level is still checked, for the case where ours is still newest.
  function findRecent(spots, { activator, reference, spotter } = {},
                      withinMs = CONFIRM_WINDOW_MS, now = Date.now()) {
    const key = repeatKey(activator, reference);
    const who = String(spotter || '').toUpperCase();
    // Without a callsign there is nothing to match on, and matching anything would
    // confirm someone else's spot as our own.
    if (!who) return null;

    // A stamp that cannot be read is not evidence of anything, so it never confirms.
    const fresh = value => {
      const t = parseSpotTime(value);
      return Number.isFinite(t) && now - t <= withinMs;
    };

    for (const s of spots || []) {
      if (repeatKey(s.activator, s.reference) !== key) continue;
      // Ours is still the newest spot on this activation.
      if (String(s.spotter || '').toUpperCase() === who
          && String(s.source || '') === SOURCE
          && fresh(s.spotTime)) return s;
      // Ours has been displaced, but the row still records the last hunter to spot it.
      // No source travels alongside those fields, so this matches on callsign and time
      // alone - hence the tight window.
      if (String(s.hunterLastSpotter || '').toUpperCase() === who
          && fresh(s.hunterLastSpotTime)) return s;
    }
    return null;
  }

  function spottedRecently(recent, activator, reference, now = Date.now()) {
    const at = recent?.[repeatKey(activator, reference)];
    return !!at && now - at < REPEAT_WINDOW_MS;
  }

  function rememberSpot(recent, activator, reference, now = Date.now()) {
    const out = {};
    // Drop anything past the window while we are here, so this cannot grow forever.
    for (const [k, t] of Object.entries(recent || {})) {
      if (now - t < REPEAT_WINDOW_MS) out[k] = t;
    }
    out[repeatKey(activator, reference)] = now;
    return out;
  }

  self.PHH_SPOT = {
    SOURCE, REPEAT_WINDOW_MS, URL_SPOT,
    buildComment, validate, buildSpot, interpret,
    repeatKey, spottedRecently, rememberSpot,
    CONFIRM_WINDOW_MS, parseSpotTime, findRecent
  };
})();
