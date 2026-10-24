// Derived facts about a spot record. Pure functions over feed data - no DOM.
//
// Only the base-callsign rule is left; the previous site's annotations (self-spot, RBN
// detail, minutes left, best comment) are in the git history.

(() => {
  'use strict';

  // Base callsign, ignoring portable prefixes and suffixes: M/F4MFS and JJ0IQS/1
  // both reduce to their operator. Used to look up the operator's name, never as an
  // identity key.
  const base = call =>
    String(call || '').toUpperCase().split('/').sort((a, b) => b.length - a.length)[0] || '';

  self.PHH_SPOTINFO = { base };
})();
