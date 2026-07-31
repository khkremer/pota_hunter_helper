// Building a QSO log submission. Pure - no DOM, no network.
//
// Targets the endpoint the user's existing proxy already serves, so logging works
// against a running installation with no proxy changes (DR-4.4). The endpoint is named
// for Log4OM only because that is the format POTAPlus could emit; nothing about the
// request is Log4OM-specific, and the proxy forwards to RUMlogNG.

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

  // ADIF wants UTC, always: QSO_DATE as YYYYMMDD and TIME_ON as HHMMSS. Taken at the
  // moment of logging rather than when the form opened (FR-5.2).
  function utcStamp(now = new Date()) {
    const iso = now.toISOString();
    return { date: iso.slice(0, 10).replace(/-/g, ''), time: iso.slice(11, 19).replace(/:/g, '') };
  }

  // The feed carries kHz; ADIF FREQ is MHz. The QSY endpoint on the same proxy takes Hz.
  // Three units across two endpoints, so every conversion happens here and nowhere else
  // (DR-4.5).
  function khzToMhz(khz) {
    const n = parseFloat(khz);
    if (!Number.isFinite(n) || n <= 0) return null;
    // Six decimals in kHz becomes nine in MHz; trim trailing zeros without rounding.
    return String(Number((n / 1000).toFixed(9)));
  }

  // A contact is a permanent record submitted to an awards programme, so a wrong entry
  // costs the user and the operator they worked. Every field the user cannot see is
  // checked before anything is sent (FR-5.10).
  function validate(spot, input) {
    const problems = [];
    if (!spot) return ['no spot'];
    if (!/^[A-Z0-9/]{3,}$/i.test(spot.activator || '')) problems.push('callsign looks wrong');
    if (!/^[A-Z0-9]{1,3}-\d+$/i.test(spot.reference || '')) problems.push('park reference looks wrong');
    if (khzToMhz(spot.frequency) === null) problems.push('frequency is not a number');
    // A contact with no mode is an incomplete record, and the feed does sometimes carry
    // none - blank on a meaningful minority of spots. The form makes it correctable, so
    // requiring it here turns a silently empty ADIF field into something the user fixes.
    if (!String(spot.mode || '').trim()) problems.push('no mode');
    if (!String(input.rstSent || '').trim()) problems.push('no report sent');
    if (!String(input.rstRcvd || '').trim()) problems.push('no report received');
    const pwr = String(input.txPower ?? '').trim();
    if (pwr && !(Number(pwr) > 0)) problems.push('transmit power is not a number');
    return problems;
  }

  // The park reference and its region travel inside a Log4OM award-reference blob,
  // because that is the shape the existing proxy unpacks them from. A contract of our
  // own would carry them as plain fields (DR-4.3) - noted, not fixed here, so that a
  // proxy already in use keeps working.
  const awardReferences = spot =>
    JSON.stringify([{ AC: 'POTA', R: spot.reference, G: spot.locationDesc || '', SUB: [], GRA: [] }]);

  // Returns { url } ready to fetch, or { problems } if anything failed validation.
  function buildLogRequest(spot, input, config, now = new Date()) {
    const problems = validate(spot, input);
    if (problems.length) return { problems };

    const { date, time } = utcStamp(now);
    const params = new URLSearchParams({
      CALL: spot.activator.toUpperCase(),
      QSO_DATE: date,
      TIME_ON: time,
      FREQ: khzToMhz(spot.frequency),
      MODE: (spot.mode || '').toUpperCase(),
      RST_SENT: String(input.rstSent).trim(),
      RST_RCVD: String(input.rstRcvd).trim(),
      APP_L4ONG_QSO_AWARD_REFERENCES: awardReferences(spot)
    });
    const pwr = String(input.txPower ?? '').trim();
    if (pwr) params.set('TX_PWR', pwr);
    const comment = String(input.comment ?? '').trim();
    if (comment) params.set('COMMENT', comment);

    return { url: `${proxyBase(config)}/log4om/log?${params}` };
  }

  const proxyBase = config =>
    `${config.proxyProto || 'http'}://${config.proxyHost || 'localhost'}:${config.proxyPort || 8073}`;

  const pingUrl = config => `${proxyBase(config)}/log4om/ping`;

  // The proxy answers in plain text. "DUPE" is information the user needs, not an
  // error: it means the contact was already logged (DR-4.2, FR-5.9).
  function interpret(status, body) {
    const text = String(body || '').trim();
    if (status === 200 && /^DUPE$/i.test(text)) return { state: 'duplicate', text };
    if (status === 200) return { state: 'logged', text: text || 'OK' };
    return { state: 'failed', text: text || `HTTP ${status}` };
  }

  self.PHH_LOGQSO = {
    defaultRst, parkComment, utcStamp, khzToMhz, validate, buildLogRequest, proxyBase, pingUrl, interpret
  };
})();
