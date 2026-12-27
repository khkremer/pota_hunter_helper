# Testing and diagnostics

## Running the tests

```bash
node test/run.js
```

No dependencies, no build step.

Everything under `src/lib/` is DOM-free and tested directly. The page adapter runs against
markup captured from the live site through a minimal DOM shim in `test/dom.js` — just
enough of `querySelector`, `textContent`, `.cells`, `contains`, `closest` and
`createElement` to run it unmodified, plus the handful of selector forms it uses. The scan
control is driven through its own panel buttons against stand-in elements.

The adapter tests are the ones that earn their keep: a change to pota.app's page structure
fails a test run rather than silently leaving the spot list without controls.

## Fixtures

`test/fixtures/spots-{list,table,cards}.html` hold the spot list's three views, trimmed
from captures of the live page (taken on the next.pota.app beta of today's site): two
spots each, one a compound callsign (`K4SWL/P`), with the navigation drawer's
`/park/new` link left outside `#main-content` so it must never be taken for a spot.

Synthetic cases cover what captured markup cannot: a spot with no park reference, one with
an empty activator, and a page with no spot list at all.

The previous site's fixtures and adapter tests are in the git history, tagged `v0.6.0`.

Full-page captures are useful when the site changes and are ignored by git — `tmp/` is
where they go.

## Mutation testing

A suite that cannot fail is worth nothing, so each guard is broken deliberately and the
run confirmed to fail. This has repeatedly found gaps that a green run did not:

- **Three survived the first adapter suite** (the previous site's). The park-link filter
  turned out to be nearly equivalent — `extract()` already rejected cards without a link —
  so the test was rewritten to assert the *container* rather than the extracted values. Case normalisation was
  invisible because every captured value is already uppercase. The missing-reference guard
  was unreachable while every fixture href was well-formed.
- **The CSV column rule survived** because `columnsOf` was tested directly while `toCsv`
  was never given rows where a later one adds a field — silent data loss in an export.

Run mutations from a script rather than through shell arguments; quoting failures produce
false "not caught" results that look like coverage gaps.

## What the tests do not cover

`src/background.js` needs the browser's extension APIs and is not exercised. Reintroducing a bug there
would still pass the suite — which is exactly how a successful tune came to be reported as
a failure. The protection for that class of defect is the API shape (a required argument
that throws when omitted), not the tests.

The same applies to anything visual. Clipped controls, a wrong cursor, a hover state that
made a control vanish — none were caught by any test, because they only exist in a
rendered browser.

**Content-script callbacks are not exercised either.** `node --check` parses but does not
run, so a runtime error reachable only by pressing a button — a variable shadowing a
parameter, say — passes every check here and fails in the browser. The mitigation is that
those paths now fail *loudly*: the log form catches anything thrown by its submit handler,
reports it, and re-enables itself, rather than sitting on "Sending…" with the real error
visible only in the console.

**Service worker lifetime is not reproducible here at all.** The worker being shut down
mid-request is what made a re-spot report itself as failed in Vivaldi, and nothing in this
suite can produce that. The pure consequences are tested — how an unresolved attempt is
confirmed against the feed, and that the repeat guard survives it — but the trigger is a
browser scheduling decision. Only using the extension finds these.

**Every source file is parsed, and that is all that check does.** `src/options.js` shipped
with `const testBtn` declared twice in one scope. That is a `SyntaxError`, so the file never
ran and *nothing* on the options page worked — including the self-test button meant to
prove the re-spot confirmation path, which is why that path went unverified while a real
defect sat in it. The suite stayed green throughout, because it only ever loaded `src/lib`.
The parse section now walks all of `src/`. It promises nothing about behaviour; it promises
each file can be parsed at all, which is the failure that hides best in an untested file.

**The frequency cell is located here, but never clicked here.** The adapter tests pin
which cell it is, against all three captured views — by header text in the two table
views, whose column orders differ, and by the "kHz" line in the cards. That
matters because picking the *wrong* cell fails silently: it would just offer to tune from
whatever that column happens to hold. What no test here covers is the click itself, the
cursor and hover states, the flash, or the handler re-deriving the activation after a row
has changed identity underneath it. Those need the live site.

**Caches below the one you are bypassing are invisible here.** The confirmation fetch is
correct in the suite and was correct against the live feed, and still failed in the browser,
because `/v1/spots` is served `immutable, max-age=60` and the browser answered from its own
HTTP cache. `fetch` is stubbed in these tests, so no test here can see an HTTP cache at all.

**The antenna switch is tested at the request boundary only.** `src/lib/antenna.js` is
pure and fully covered: route building and trailing-slash collapse, the one-position
select body, reading every status reply (each antenna, all-off, `ok:false`, a
brace-truncated frame, non-JSON, an HTTP error), the select reply as a bare
acknowledgement, label fallback, poll-interval clamping, and the permission origin
(including an address that will not parse). What no test here touches is the floating
control itself — the DOM it builds, the optimistic highlight, the poll loop and the
double confirming read after a set, the down/switch-error styling, the permission
prompt. Those need Node-RED reachable and the live page. The POST reply not being the
new state is a fact about that flow, encoded in `interpretSelect` returning only
`{state:'sent'}`; a test cannot prove the relay had not switched yet.

**The scan is tested as arithmetic and through its panel.** `src/lib/scan.js` is fully
covered: queue building from display-order pairs (normalise, dedupe, drop junk), the
cursor wrapping both ways, resolving a pair against a live feed, what counts as tunable
(gone, no mode, no frequency), and `seek()` walking past untunable entries and wrapping.
`src/content/scanner.js` is driven through its buttons: Start tunes the top spot and
marks it, a manual tune pauses, Back wraps and skips an untunable spot, losing the
connector pauses with the reason shown, Stop clears the marker. What no test here
exercises is the dwell timer running for real, `scrollIntoView`, the marker being
re-asserted by `main.js`'s pass on the live page, or the lap-boundary re-snapshot. Those
need the live site and a running connector.

**The activator-name lookup is not covered.** `fetch` is stubbed, so the worker's call
to `stats/user/{call}`, its 404-caching, and the compound-call base reduction are only
exercised against the live API. `base()` itself (the reduction) is tested in `spotinfo:`.
The title line updating after the form is already open needs the live site.

**One test is silently weaker on a UTC machine.** `spot: the feed stamps time as UTC
without saying so` checks that a stamp with no zone marker is read as UTC. Where the
machine's own zone *is* UTC, the buggy and correct readings coincide and the test passes
either way. It was verified by mutation in EDT. If this suite ever runs in CI, pin `TZ` to
something with an offset or that check stops meaning anything.

## The re-spot self-test

The one check that covers the whole write-and-confirm round trip in a real browser. It
exists because the failure it guards against — the service worker being reclaimed with the
POST in flight — cannot be produced from the suite at all, and because the defect that
actually shipped there lived in the browser's HTTP cache, which the suite cannot see
either.

It is **hidden by default**. Set `SHOW_SELF_TEST = true` in `src/options.js`, reload the
extension, and a dashed *Self-test* fieldset appears at the foot of the options page. Turn
it off again afterwards: it means nothing to someone just using the extension, and it posts
a real spot.

What it does: spots `K-TEST` — POTA's designated test park — as yourself, discards the
reply on purpose to imitate a reclaimed worker, and then requires the confirmation path to
find that spot in the live feed. No real activation is touched and nothing is logged. It
needs a **pota.app tab open and signed in**, because the options page cannot read the
session token itself.

A pass reads `PASS — spot went out as <call> and was confirmed in the feed.` Anything else
means the safety net is broken, and the message says which step stopped.

Run it after touching `respot()`, `confirmSpot()`, `findRecent()`, or anything to do with
how the feed is fetched or cached.

## Diagnostics

The extension's content script logs `[PHH] loaded: QSY, LOG, the row highlight and the
scan.` in the page console when it starts, and `[PHH] stopped: …` if it shuts down.
Content scripts run in an isolated world, so their variables are visible only after
switching the console's context dropdown to **POTA Hunter Helper**.

For the instantaneous picture — how many spots are on the page, and how many carry our
controls:

```js
(() => {
  const spots = [...document.querySelectorAll('#main-content [data-spot-activator]')];
  const withControls = spots.filter(s => s.querySelector('.phh-badge')).length;
  console.log(`spots ${spots.length} | with controls ${withControls}`);
})()
```

`withControls` falls short of `spots` by the few spots the page shows before the
extension's copy of the feed has them (it refreshes every 30 s), plus any with QSY and LOG
both switched off. A large gap means extraction is failing: check the adapter against a
fresh capture.

## Soak testing

The matching rule is the assumption everything rests on, so it is worth re-checking after
any change to the adapter or the pass loop: leave the spot list open for twenty minutes,
doing nothing, then check that every spot's controls still act on the spot they sit on
(the log form's title names the activation).

The first soak, on the previous site's table, counted **13,970 row-matches with no
mismatch**, 90.7 rows per pass against 89 feed records, 1.2% unmatched. It also exposed a
defect no amount of code reading would have: the extension bound to the layout once and
never re-checked, so crossing a responsive breakpoint left it permanently unbound and
silent. The binding has been re-checked every second since. (The counters that soak used
were part of the previous site's script and went with it.)

## If something looks wrong

| Symptom | Likely cause |
|---|---|
| `[PHH] stopped: extension was reloaded` | Expected. Reload the page to re-inject. |
| No controls on any spot | The markup was not recognised — check the adapter against a fresh capture. Or QSY and LOG are both off in the options. |
| Re-spot says the session expired | Look for a `[PHH]` line in the page console; signed-out, expired and failed are reported separately. |
| A floating panel is missing | It may be under the site's top bar: dragged positions are remembered. See `phhScanPanelPosNext` / `phhAntennaBarPosNext` in `chrome.storage.local`. |
| A connector action fails | The message distinguishes "not running" from "answered with an error". The latter carries the program's own text. |
| Antenna control struck through | Node-RED unreachable at the configured address, or the feature's host permission was not granted — re-toggle it in the options. |
| Antenna buttons live but the control is marked | Node-RED answered but the switch reported `ok:false` — the serial device is not responding. |
| Antenna highlight snaps back after a click | The confirming status read disagreed with the button pressed — the switch did not take the command. |
