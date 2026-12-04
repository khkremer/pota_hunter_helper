// Which radio QSY tunes, and what follows from that choice. Pure - no DOM, no network.
//
// The connector owns the list of radios (its /health names them); the extension owns
// which one is selected, and the per-radio preferences that only the operator knows -
// what this rig calls CW and the data modes, and the power last used on it.
//
// A connector from before multi-radio support lists none but may still tune one radio.
// That is represented as a single radio with no id, so the request carries no `radio`
// field and the old connector tunes the only rig it has.

(() => {
  'use strict';

  // The radios a connector status offers, in the connector's order. Empty when it cannot
  // tune at all.
  function list(connector) {
    if (connector?.state !== 'ok') return [];
    if (!(connector.capabilities || []).includes('qsy')) return [];
    const named = (connector.radios || []).filter(r => r && r.id);
    return named.length
      ? named.map(r => ({ id: String(r.id), name: String(r.name || r.id) }))
      : [{ id: '', name: '' }];
  }

  // The selected radio: the one saved in settings if the connector still has it, the
  // connector's default (its first) otherwise. A saved choice is kept, not overwritten,
  // when its radio disappears - a connector restarted without it should get it back.
  function selected(settings, connector) {
    const radios = list(connector);
    return radios.find(r => r.id && r.id === settings?.activeRadio) || radios[0] || null;
  }

  // Worth showing a choice only when there is one to make.
  const choosable = connector => list(connector).length > 1;

  // Settings with this radio's mode names in place of the shared ones, for radioMode().
  // An empty per-radio field means "the same as the shared setting".
  function modeSettings(settings, radio) {
    const own = (radio?.id && settings?.radioModes?.[radio.id]) || {};
    return {
      ...settings,
      qsyCwMode: String(own.cw || '').trim() || settings?.qsyCwMode,
      qsyDataMode: String(own.data || '').trim() || settings?.qsyDataMode
    };
  }

  // Transmit power to prefill: what was last logged on this radio, else the last power
  // logged at all. Radios differ - a QRP rig and a 100 W one - so one shared value would
  // be wrong half the time.
  function txPower(settings, radio) {
    const own = radio?.id ? settings?.radioTxPower?.[radio.id] : '';
    return String(own || settings?.lastTxPower || '');
  }

  // The settings patch that remembers a power just logged on this radio.
  function txPowerPatch(settings, radio, watts) {
    const w = String(watts ?? '').trim();
    if (!w) return null;
    const patch = { lastTxPower: w };
    if (radio?.id) patch.radioTxPower = { ...(settings?.radioTxPower || {}), [radio.id]: w };
    return patch;
  }

  // ADIF MY_RIG for a contact. Only a radio the connector actually named: an unnamed
  // single radio from an older connector says nothing worth recording.
  const myRig = radio => (radio?.id && radio.name) ? radio.name : null;

  self.PHH_RADIOS = { list, selected, choosable, modeSettings, txPower, txPowerPatch, myRig };
})();
