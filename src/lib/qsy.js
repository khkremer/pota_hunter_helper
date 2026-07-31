// Tuning the radio to a spot. Pure - no DOM, no network.
//
// Targets the /omnirig/qsy endpoint the user's proxy already serves, which passes the
// frequency and mode to hamlib's rigctl. The endpoint name is historical: nothing about
// the request is OmniRig-specific.

(() => {
  'use strict';

  // POTA records what was operated - SSB, FT8, CW. A radio needs a sideband or a
  // demodulator name. The two vocabularies are not the same and the gap has to be
  // bridged somewhere.
  //
  // Below 10 MHz, phone is lower sideband by long convention; above it, upper. 60 m is
  // the exception operators expect to be upper, and falls out correctly here because it
  // is not in the lower-sideband set.
  const LOWER_SIDEBAND = new Set(['160M', '80M', '40M']);

  // Already radio modes - pass through untouched.
  const RADIO_MODES = /^(USB|LSB|CW|CWR|AM|FM|RTTY|RTTYR|PKTUSB|PKTLSB|PKTFM|DATA-U|DATA-L)$/;

  function sidebandFor(frequencyKhz) {
    const band = self.PHH_BANDS.bandFor(frequencyKhz);
    return LOWER_SIDEBAND.has(band) ? 'LSB' : 'USB';
  }

  // Which mode string to send the radio.
  //
  // CW and the data modes are configurable because rigs and control software disagree:
  // one wants USB for FT8, another PKTUSB or DATA-U, and CW may need CWR depending on
  // which sideband the rig uses (FR-4.2).
  function radioMode(spot, settings = {}) {
    const mode = String(spot?.mode || '').trim().toUpperCase();
    if (!mode) return null;
    if (mode === 'CW') return (settings.qsyCwMode || 'CW').toUpperCase();
    if (mode === 'SSB' || mode === 'PHONE') return sidebandFor(spot.frequency);
    if (RADIO_MODES.test(mode)) return mode;
    // Everything else - FT8, FT4, PSK31, JS8, MFSK and whatever appears next - is a
    // data mode carried on a sideband.
    return (settings.qsyDataMode || 'USB').toUpperCase();
  }

  // The feed carries kHz and this endpoint wants Hz. Rounded to whole hertz: the proxy
  // parses it as an integer anyway, and sub-hertz precision means nothing to a dial.
  function toHz(frequencyKhz) {
    const n = parseFloat(frequencyKhz);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.round(n * 1000);
  }

  function validate(spot, settings) {
    const problems = [];
    if (!spot) return ['no spot'];
    if (toHz(spot.frequency) === null) problems.push('frequency is not a number');
    if (!radioMode(spot, settings)) problems.push('the spot has no mode, so the radio cannot be set');
    return problems;
  }

  // Returns { url, hz, mode, band } or { problems }.
  //
  // A frequency in no amateur band is NOT refused. It is the user's radio and their
  // decision - but it is surfaced rather than acted on silently (DR-5.6), so the caller
  // can mark the control and say so afterwards.
  function buildQsyRequest(spot, settings = {}) {
    const problems = validate(spot, settings);
    if (problems.length) return { problems };

    const hz = toHz(spot.frequency);
    const mode = radioMode(spot, settings);
    const base = `${settings.proxyProto || 'http'}://${settings.proxyHost || 'localhost'}:${settings.proxyPort || 8073}`;
    return {
      url: `${base}/omnirig/qsy?freq=${hz}&mode=${encodeURIComponent(mode)}`,
      hz,
      mode,
      band: self.PHH_BANDS.bandFor(spot.frequency)
    };
  }

  // The proxy answers "OK", or 400 for a frequency or mode it would not accept, or 500
  // carrying rigctl's own stderr - which is worth passing through verbatim, since it
  // names the actual fault (no such device, port busy, unsupported mode).
  function interpret(status, body) {
    const text = String(body || '').trim();
    if (status === 200) return { state: 'tuned', text: text || 'OK' };
    if (status === 400) return { state: 'rejected', text: text || 'the proxy would not accept that frequency or mode' };
    return { state: 'failed', text: text || `HTTP ${status}` };
  }

  self.PHH_QSY = { radioMode, sidebandFor, toHz, validate, buildQsyRequest, interpret, LOWER_SIDEBAND };
})();
