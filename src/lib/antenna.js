// Talking to the Node-RED antenna-switch flow. Pure - builds requests and reads
// replies, no network. Mirrors connector.js.
//
// The flow serves two routes off its root (not under /api):
//
//   GET  /antenna_status  -> {"ant1":bool,"ant2":bool,"ant3":bool,"ok":bool}
//   POST /select_antenna  <- {"ant1":bool,"ant2":bool,"ant3":bool}
//
// Behind it is a Raspberry Pi Pico on a serial port. Exactly one antenna is on at a
// time, or none. Two failures are worth telling apart: Node-RED not answering at all
// (the whole request fails), and Node-RED answering while the Pico stays silent - which
// the flow reports as `ok:false` with every antenna false.
//
// The POST is answered straight off the http-in node, before the serial command has
// been sent, so its reply only echoes the body. It is never read as confirmation; a
// follow-up status read is.

(() => {
  'use strict';

  // Positions 1..3 are the antennas; 0 is all off. The flow's function checks ant1,
  // then ant2, then ant3 - first truthy wins - and falls through to "s0;", so exactly
  // one true, or none, is the shape it expects.
  const DEFAULT_LABELS = ['Ant 1', 'Ant 2', 'Ant 3'];
  const DEFAULT_POLL_SEC = 60;
  const MIN_POLL_SEC = 10;   // a request to the LAN; faster buys nothing
  const MAX_POLL_SEC = 3600;

  // Trailing slashes, however many, collapse. "http://nodered.local:1880/" and
  // "http://nodered.local:1880" must yield the same routes.
  const base = s => String(s.antennaUrl || '').trim().replace(/\/+$/, '');

  const statusUrl = s => `${base(s)}/antenna_status`;
  const selectUrl = s => `${base(s)}/select_antenna`;

  function selectBody(position) {
    const p = Number(position);
    return { ant1: p === 1, ant2: p === 2, ant3: p === 3 };
  }

  // The status route returns well-formed JSON, but the flow itself guards against serial
  // framing eating the closing brace, so this matches that leniency rather than being
  // stricter than the source it reads from.
  function parseBody(body) {
    let s = typeof body === 'string' ? body.trim() : body;
    if (typeof s === 'string') {
      if (s.indexOf('{') === 0 && s.lastIndexOf('}') !== s.length - 1) s += '}';
      try { return JSON.parse(s); } catch { return null; }
    }
    return s && typeof s === 'object' ? s : null;
  }

  const positionOf = d => (d.ant1 ? 1 : d.ant2 ? 2 : d.ant3 ? 3 : 0);

  function interpretStatus(status, body) {
    if (status !== 200) return { state: 'failed', text: `HTTP ${status}` };
    const d = parseBody(body);
    if (!d || typeof d.ant1 === 'undefined') {
      return { state: 'failed', text: 'unreadable reply from Node-RED' };
    }
    // Node-RED reached, switch silent. A distinct state so the control can say which
    // half of the path is wrong rather than a bare "unavailable".
    if (d.ok === false) return { state: 'switch-error', position: 0 };
    return { state: 'ok', position: positionOf(d) };
  }

  // 2xx means "accepted", nothing more - see the header note. Confirmation is a status
  // read, never this reply.
  function interpretSelect(status) {
    return status >= 200 && status < 300
      ? { state: 'sent' }
      : { state: 'failed', text: `HTTP ${status}` };
  }

  // The match pattern to request host permission for, or null if the address will not
  // parse - the options page reports that rather than calling permissions.request with
  // rubbish.
  function origin(s) {
    try { return new URL(base(s)).origin + '/*'; }
    catch { return null; }
  }

  // Three labels, comma-separated. Missing or blank entries fall back to the defaults,
  // position by position, so a partial list still names every button.
  function labels(s) {
    const given = String(s.antennaLabels || '')
      .split(',').map(x => x.trim()).filter(Boolean);
    return DEFAULT_LABELS.map((d, i) => given[i] || d);
  }

  function pollMs(s) {
    const n = parseInt(s.antennaPollSec, 10);
    const sec = Number.isFinite(n)
      ? Math.min(MAX_POLL_SEC, Math.max(MIN_POLL_SEC, n))
      : DEFAULT_POLL_SEC;
    return sec * 1000;
  }

  self.PHH_ANTENNA = {
    DEFAULT_LABELS, statusUrl, selectUrl, selectBody,
    interpretStatus, interpretSelect, origin, labels, pollMs
  };
})();
