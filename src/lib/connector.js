// Speaking v1 of the connector API. Pure - builds requests and reads replies, no network.
//
// See CONTRACT.md in the connector repository. The shape is deliberately unlike the
// interface this replaces: JSON bodies rather than query strings, one frequency unit
// (hertz) rather than three, one ISO timestamp rather than a date and a time, and the
// park's regions as an array rather than a comma-joined string inside a vendor blob.
//
// Only this version is spoken. A connector may serve older routes for other clients,
// but that is its business, not ours - carrying two dialects here would double what has
// to be tested for no benefit.

(() => {
  'use strict';

  const base = s =>
    `${s.proxyProto || 'http'}://${s.proxyHost || 'localhost'}:${s.proxyPort || 8073}`;

  const url = (s, path) => `${base(s)}/api/v1/${path}`;

  // The feed carries kilohertz; everything across this boundary is hertz. Fractional is
  // allowed - a 13 cm spot really does carry sub-kilohertz digits - and the connector
  // discards what a log format or a radio cannot represent.
  function khzToHz(khz) {
    const n = parseFloat(khz);
    return Number.isFinite(n) && n > 0 ? n * 1000 : null;
  }

  const isoUtc = (now = new Date()) => now.toISOString().replace(/\.\d+Z$/, 'Z');

  // A park may lie in several regions; they travel as an array so that neither side has
  // to split or join a string and get it wrong.
  const regionsOf = locationDesc =>
    String(locationDesc || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean);

  // A contact is a permanent record in an awards submission, so nothing incomplete is
  // sent (FR-5.10).
  function validateQso(spot, input) {
    const problems = [];
    if (!spot) return ['no spot'];
    if (!/^[A-Z0-9/]{3,}$/i.test(spot.activator || '')) problems.push('callsign looks wrong');
    if (!self.PHH_PARKS.isReference(spot.reference)) problems.push('park reference looks wrong');
    if (khzToHz(spot.frequency) === null) problems.push('frequency is not a number');
    if (!String(spot.mode || '').trim()) problems.push('no mode');
    if (!String(input.rstSent || '').trim()) problems.push('no report sent');
    if (!String(input.rstRcvd || '').trim()) problems.push('no report received');
    const pwr = String(input.txPower ?? '').trim();
    if (pwr && !(Number(pwr) > 0)) problems.push('transmit power is not a number');
    return problems;
  }

  // Returns { url, body } or { problems }. `radio` is the one selected for tuning, from
  // PHH_RADIOS.selected(); a contact made on it records its name as ADIF MY_RIG.
  function buildQso(spot, input, settings, now = new Date(), radio = null) {
    const problems = validateQso(spot, input);
    if (problems.length) return { problems };

    const body = {
      startedAt: isoUtc(now),
      frequencyHz: khzToHz(spot.frequency),
      mode: String(spot.mode).trim().toUpperCase(),
      // An array from the outset. Several operators at one site is ordinary, and a shape
      // that has to change later is worse than one that looks heavy now.
      contacts: [{
        call: String(spot.activator).toUpperCase(),
        rstSent: String(input.rstSent).trim(),
        rstRcvd: String(input.rstRcvd).trim()
      }],
      park: {
        reference: String(spot.reference).toUpperCase(),
        regions: regionsOf(spot.locationDesc),
        name: spot.name || spot.parkName || undefined
      }
    };
    const pwr = String(input.txPower ?? '').trim();
    if (pwr) body.txPowerW = Number(pwr);
    const comment = String(input.comment ?? '').trim();
    if (comment) body.comment = comment;
    // No field of its own in the API: extra ADIF goes in `fields`, passed through verbatim.
    const rig = self.PHH_RADIOS.myRig(radio);
    if (rig) body.fields = { MY_RIG: rig };

    return { url: url(settings, 'qso'), body };
  }

  // `mode` here is a RADIO mode, already mapped. Choosing it is ours to do - only the
  // client knows the band and the operator's preferences - and the connector passes it
  // straight to the rig. Which name a mode goes by depends on the rig, so it is mapped
  // with the selected radio's own names.
  //
  // `radio` comes from PHH_RADIOS.selected(). No id - an older connector with one
  // radio - sends no `radio` field, and the connector tunes its default.
  function buildQsy(spot, settings, radio = null) {
    const hz = khzToHz(spot.frequency);
    const mode = self.PHH_QSY.radioMode(spot, self.PHH_RADIOS.modeSettings(settings, radio));
    const problems = [];
    if (hz === null) problems.push('frequency is not a number');
    if (!mode) problems.push('the spot has no mode, so the radio cannot be set');
    if (problems.length) return { problems };
    const body = { frequencyHz: hz, mode };
    if (radio?.id) body.radio = radio.id;
    return {
      url: url(settings, 'qsy'),
      body,
      band: self.PHH_BANDS.bandFor(spot.frequency),
      radioName: radio?.name || ''
    };
  }

  const healthUrl = settings => url(settings, 'health');

  // Reading a reply.
  //
  // 404 on any v1 route means a connector predating this API. Saying so is worth the
  // special case: "too old, update it" is actionable where a bare failure is not.
  function interpretQso(status, body) {
    if (status === 404) return { state: 'too-old' };
    const data = parse(body);
    if (status === 200 && data?.ok) {
      const results = data.results || [];
      // A duplicate is information the operator needs, not a failure: the contact is
      // already in the log.
      const anyLogged = results.some(r => r.status === 'logged');
      const allDupes = results.length > 0 && results.every(r => r.status === 'duplicate');
      return {
        state: allDupes ? 'duplicate' : anyLogged ? 'logged' : 'failed',
        results,
        text: results.map(r => `${r.call}: ${r.status}`).join(', ')
      };
    }
    return { state: 'failed', text: data?.error || `HTTP ${status}` };
  }

  function interpretQsy(status, body) {
    if (status === 404) return { state: 'too-old' };
    const data = parse(body);
    if (status === 200 && data?.ok) {
      return { state: 'tuned', hz: data.frequencyHz, mode: data.mode, radio: data.radio, text: 'OK' };
    }
    // 400 is our fault, 502 the radio's; the connector's message names which.
    return {
      state: status === 400 ? 'rejected' : 'failed',
      text: data?.error || `HTTP ${status}`
    };
  }

  function interpretHealth(status, body) {
    if (status === 404) return { state: 'too-old' };
    const data = parse(body);
    if (status === 200 && data?.ok) {
      return {
        state: 'ok',
        name: data.name, version: data.version,
        capabilities: data.capabilities || [],
        logger: data.logger, rig: data.rig,
        // Absent from a connector that predates multi-radio; PHH_RADIOS.list() reads
        // that as a single unnamed radio.
        radios: Array.isArray(data.radios) ? data.radios : []
      };
    }
    return { state: 'failed', text: data?.error || `HTTP ${status}` };
  }

  function parse(body) {
    try { return typeof body === 'string' ? JSON.parse(body) : body; } catch { return null; }
  }

  self.PHH_CONNECTOR = {
    base, khzToHz, isoUtc, regionsOf, validateQso,
    buildQso, buildQsy, healthUrl,
    interpretQso, interpretQsy, interpretHealth
  };
})();
