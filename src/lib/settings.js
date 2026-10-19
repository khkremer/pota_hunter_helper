// Settings: defaults, persistence, and change notification.
//
// FR-9.2 - a fresh install with no configuration must already be useful to a hunter,
// so every default here is chosen to be worth having rather than to be unobtrusive.
// FR-2.6 - every indicator is individually switchable.
// FR-9.5 - unknown keys added by a later version take their default without
// discarding what the user has already set.

(() => {
  'use strict';

  const DEFAULTS = {
    // Need your pota.app session. Silently inert when signed out.
    showNeededPark: true,       // a park absent from your hunter log
    showNeededLocation: true,   // a region you have never hunted

    // Derived from the spot feed - no authentication needed for any of these.
    showBand: true,             // band derived from frequency
    showLifetime: true,         // minutes before the activation drops off
    showSelfSpot: true,         // posted by the activator vs. relayed by others
    showRbnDetail: true,        // signal strength and code speed from RBN comments
    showActivatorComment: true, // the activator's own words, not the last re-spotter's

    // External lookups. QRZ is the one hunters reach for constantly; the others are
    // useful but add clutter to a dense table, so they start off.
    linkQrz: true,
    linkRbn: false,
    linkPskReporter: false,

    // Logging and rig control both go through a local proxy, sharing one address.
    // Off until configured: they need software running on the user's machine, and
    // permission for that origin is requested only when one is turned on (NFR-1.2).
    enableLogging: false,
    enableQsy: false,
    // Rigs and control software disagree on mode names: one wants USB for FT8,
    // another PKTUSB or DATA-U, and CW may need CWR depending on sideband (FR-4.2).
    qsyCwMode: 'CW',
    qsyDataMode: 'USB',
    proxyProto: 'http',
    proxyHost: 'localhost',
    proxyPort: '8073',
    // Prefill the comment with the park's reference, region and name.
    prefillParkComment: true,

    // Re-spotting from the log form. This is the one thing the extension writes to
    // POTA, and a spot is public, so it is off until asked for and confirmed per
    // contact rather than following automatically from logging.
    enableRespot: false,
    // What other hunters read. {rst} is the report you sent - your assessment of their
    // signal - and {qth}/{grid} are yours, below.
    respotTemplate: '{rst} in {qth}',
    myQth: '',
    myGrid: '',
    // Remembered between contacts, since it rarely changes within a session (FR-5.4).
    lastTxPower: '',

    // Antenna switch, driven through a Node-RED flow that exposes GET /antenna_status
    // and POST /select_antenna. Off until configured, like the connector, and Chrome
    // asks permission for that one address when it is switched on (NFR-1.2). The switch
    // itself enforces one-antenna-at-a-time; the control only ever asks for a position.
    enableAntenna: false,
    antennaUrl: 'http://nodered.local:1880',
    // Three names, comma-separated, for positions 1-3; "All Off" is fixed. The defaults
    // are generic: what is on each port is particular to each station.
    antennaLabels: 'Ant 1, Ant 2, Ant 3',
    // Seconds between status polls. Someone may throw the switch elsewhere, so the
    // control cannot assume its last write still holds.
    antennaPollSec: '60',

    // Scan: step the radio down the spot list, dwelling on each. Rides on rig control -
    // it needs QSY switched on and a radio configured - so it asks for no permission of
    // its own. Loops at the end of the list.
    enableScan: false,
    scanDwellSec: '5',
    // Toggled on the panel itself, since it is flipped mid-session, but remembered.
    scanNewParksOnly: false
  };

  const KEY = 'settings';

  async function load() {
    const stored = await chrome.storage.local.get(KEY);
    // Defaults first so a key added in a later version appears without wiping
    // anything the user has already chosen.
    return { ...DEFAULTS, ...(stored[KEY] || {}) };
  }

  async function save(patch) {
    const current = await load();
    const next = { ...current, ...patch };
    await chrome.storage.local.set({ [KEY]: next });
    return next;
  }

  // Settings must take effect without reloading the page.
  function onChange(fn) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[KEY]) {
        fn({ ...DEFAULTS, ...(changes[KEY].newValue || {}) });
      }
    });
  }

  self.PHH_SETTINGS = { DEFAULTS, load, save, onChange };
})();
