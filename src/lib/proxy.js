// Calling the local proxy.
//
// `interpret` is a REQUIRED argument, deliberately. It used to be hardcoded to the
// logging interpreter, so rig control silently ran its replies through the wrong one:
// a successful tune came back as {state:'logged'}, which the QSY caller had no case
// for, and a correctly tuned radio was reported to the user as a failure. Forcing the
// choice at every call site is what stops that recurring.
//
// `fetchImpl` is injectable purely so this seam can be tested. Both units either side
// of it were covered; the wiring between them was not, which is exactly where the bug
// lived.

(() => {
  'use strict';

  // `body`, when given, makes this a POST with a JSON payload - state-changing
  // operations are not GETs with the request in the query string.
  async function callProxy(url, interpret, fetchImpl, body) {
    const doFetch = fetchImpl || ((...args) => fetch(...args));
    const init = body === undefined
      ? { cache: 'no-store' }
      : { method: 'POST', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body) };
    let res;
    try {
      res = await doFetch(url, init);
    } catch (err) {
      // The connector is not running, or the address is wrong. Distinct from a
      // connector that answered with a failure (DR-4.6).
      return { state: 'unreachable', text: String(err.message || err) };
    }
    const text = await res.text().catch(() => '');
    return interpret(res.status, text);
  }

  self.PHH_PROXY = { callProxy };
})();
