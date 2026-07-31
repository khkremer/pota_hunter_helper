// Mapping a POTA mode to a radio mode. Pure - no DOM, no network, no wire format.
//
// This belongs on the client because it is the only party that knows the band and the
// operator's preferences; the connector passes whatever it is given straight to the rig.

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

  self.PHH_QSY = { radioMode, sidebandFor, LOWER_SIDEBAND };
})();
