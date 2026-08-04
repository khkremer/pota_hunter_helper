// What a POTA park reference looks like.
//
// One definition, because the logging path and the spotting path each carried their own
// copy of this rule. Two identical validators for the same thing is how an exception gets
// added to one and not the other - which is exactly what nearly happened here.

(() => {
  'use strict';

  // Ordinary references are a one-to-three character prefix and a number: US-6305,
  // GB-1641, JP-0012. Every reference in a captured live feed has this shape.
  //
  // K-TEST is the exception. POTA provides it as a designated test park, and it is
  // deliberately shaped unlike a real reference so it cannot be confused with one.
  // TEST is the ONLY non-numeric suffix accepted: this guard is the last thing between
  // a typo and a public API, so it stays narrow.
  const REFERENCE = /^[A-Z0-9]{1,3}-(\d+|TEST)$/i;

  const isReference = value => REFERENCE.test(String(value || '').trim());

  self.PHH_PARKS = { REFERENCE, isReference };
})();
