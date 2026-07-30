// Derived facts about a spot record. Pure functions over feed data - no DOM.
//
// Everything here comes from the public feed, so none of it requires a token.

(() => {
  'use strict';

  // Base callsign, ignoring portable prefixes and suffixes: M/F4MFS and JJ0IQS/1
  // both reduce to their operator. Used only for comparing spotter against
  // activator, never as an identity key.
  const base = call =>
    String(call || '').toUpperCase().split('/').sort((a, b) => b.length - a.length)[0] || '';

  // A third of spots are posted by the activator announcing themselves; the rest are
  // hunters or automation confirming they are audible. The distinction is meaningful
  // to someone deciding whether a station is actually workable (FR-3.10).
  const isSelfSpot = s => !!s && base(s.spotter) === base(s.activator);

  // Automatic spots from the Reverse Beacon Network carry structured detail that the
  // original never surfaced: "RBN 23 dB 22 WPM via W8WWV-#". Signal strength and
  // sending speed both bear on whether a hunter chooses to chase (DR-5.12).
  function rbnDetail(s) {
    if (!s || s.source !== 'RBN') return null;
    const c = s.comments || '';
    const db = /(-?\d+)\s*dB/i.exec(c);
    const wpm = /(\d+)\s*WPM/i.exec(c);
    if (!db && !wpm) return null;
    return { db: db ? Number(db[1]) : null, wpm: wpm ? Number(wpm[1]) : null };
  }

  // Every spotter callsign from the RBN ends in "-#".
  const isAutomatic = s => !!s && (s.source === 'RBN' || /-#$/.test(s.spotter || ''));

  // Activations vanish 30 minutes after their last spot; `expire` counts that down.
  const minutesLeft = s => Math.max(0, Math.round((s?.expire ?? 0) / 60));

  // The activator's own most recent comment is authoritative operational information
  // ("QSY to 20m", "QRT in 10"). The plain `comments` field is whoever spotted last,
  // frequently RBN boilerplate. They differ on roughly two thirds of spots (FR-3.8).
  function bestComment(s) {
    if (!s) return null;
    const own = (s.activatorLastComments || '').trim();
    if (own) return { text: own, fromActivator: true };
    const last = (s.comments || '').trim();
    // Suppress RBN boilerplate: it is rendered separately as dB/WPM.
    if (!last || (s.source === 'RBN' && /^RBN\b/i.test(last))) return null;
    return { text: last, fromActivator: false };
  }

  self.PHH_SPOTINFO = { base, isSelfSpot, rbnDetail, isAutomatic, minutesLeft, bestComment };
})();
