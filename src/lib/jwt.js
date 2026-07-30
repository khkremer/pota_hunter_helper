// Just enough JWT handling to know whether a token is still usable.
//
// No verification: the token is not ours to validate, it is simply relayed back to the
// service that issued it. All we need is the expiry, so an obviously-dead token is not
// spent on a request that is certain to fail.

(() => {
  'use strict';

  // A JWT is base64url (- and _ rather than + and /) with padding stripped, so plain
  // atob rejects it. Decode the payload segment only.
  function decodePayload(token) {
    try {
      const seg = String(token).split('.')[1];
      if (!seg) return null;
      const b64 = seg.replace(/-/g, '+').replace(/_/g, '/')
                     .padEnd(seg.length + ((4 - seg.length % 4) % 4), '=');
      return JSON.parse(atob(b64));
    } catch {
      return null;
    }
  }

  // Treat a token expiring within `skewSec` as already dead, so a request is not sent
  // that will land after expiry.
  function isExpired(token, skewSec = 30) {
    const p = decodePayload(token);
    if (!p || typeof p.exp !== 'number') return true;
    return p.exp - skewSec <= Date.now() / 1000;
  }

  const secondsLeft = token => {
    const p = decodePayload(token);
    return p && typeof p.exp === 'number' ? Math.round(p.exp - Date.now() / 1000) : 0;
  };

  self.PHH_JWT = { decodePayload, isExpired, secondsLeft };
})();
