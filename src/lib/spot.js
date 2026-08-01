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
  const SOURCE = 'Pota Hunter Helper';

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
    if (!/^[A-Z0-9]{1,3}-\d+$/i.test(reference || '')) problems.push('park reference looks wrong');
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
    repeatKey, spottedRecently, rememberSpot
  };
})();
