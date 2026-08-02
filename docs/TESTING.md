# Testing and diagnostics

## Running the tests

```bash
node test/run.js
```

No dependencies, no build step.

Everything under `src/lib/` is DOM-free and tested directly. The layout adapters run
against markup captured from the live site through a minimal DOM shim in `test/dom.js` —
just enough of `querySelector`, `textContent`, `.cells`, `contains` and `createElement`
to run the adapters unmodified, plus the handful of selector forms they use.

The adapter tests are the ones that earn their keep: a change to pota.app's page structure
fails a test run rather than silently emptying every annotation.

## Fixtures

`test/fixtures/` holds markup trimmed from real page captures, keeping the cases that have
actually caused bugs:

- compound callsigns (`F4NBH/P`, and `LA/PA2WLE/P` in the log)
- RBN-sourced spots
- a `.v-card` that is **not** a spot, placed outside the grid
- a header row with no park link

Synthetic cases cover what captured markup cannot, being uniformly well-formed: lowercase
input, a malformed park link, and a missing activator cell.

Full-page captures are useful when the site changes and are ignored by git — `tmp/` is
where they go.

## Mutation testing

A suite that cannot fail is worth nothing, so each guard is broken deliberately and the
run confirmed to fail. This has repeatedly found gaps that a green run did not:

- **Three survived the first adapter suite.** The park-link filter turned out to be nearly
  equivalent — `extract()` already rejects cards without a link — so the test was rewritten
  to assert the *container* rather than the extracted values. Case normalisation was
  invisible because every captured value is already uppercase. The missing-reference guard
  was unreachable while every fixture href was well-formed.
- **The CSV column rule survived** because `columnsOf` was tested directly while `toCsv`
  was never given rows where a later one adds a field — silent data loss in an export.

Run mutations from a script rather than through shell arguments; quoting failures produce
false "not caught" results that look like coverage gaps.

## What the tests do not cover

`src/background.js` needs Chrome APIs and is not exercised. Reintroducing a bug there
would still pass the suite — which is exactly how a successful tune came to be reported as
a failure. The protection for that class of defect is the API shape (a required argument
that throws when omitted), not the tests.

The same applies to anything visual. Clipped chips, a wrong cursor, a hover state that
made a control vanish — none were caught by any test, because they only exist in a
rendered browser.

**Content-script callbacks are not exercised either.** `node --check` parses but does not
run, so a runtime error reachable only by pressing a button — a variable shadowing a
parameter, say — passes every check here and fails in the browser. The mitigation is that
those paths now fail *loudly*: the log form catches anything thrown by its submit handler,
reports it, and re-enables itself, rather than sitting on "Sending…" with the real error
visible only in the console.

## Diagnostics

Content scripts run in an isolated world, so `PHH_STATS` is **not** visible from the
console's default `top` context. Either switch the console's context dropdown to **Pota
Hunter Helper**, or read the copy mirrored onto the DOM, which works anywhere:

```js
JSON.parse(document.documentElement.dataset.phhStats)
// { passes, deferred, annotated, skipped, unmatched, mismatched, spots, layout }
```

**The counters are cumulative row-visits, not current state.** Every pass visits every row
and increments exactly one of `annotated` / `skipped` / `unmatched`, so all three grow
without bound. Read them as ratios:

- **`mismatched` — absolute, must be 0.** Anything else means a matched feed record
  disagreed with the callsign its row displays: the matching rule is wrong. Offending
  row/spot pairs are logged as console errors.
- **`annotated + skipped + unmatched` divided by `passes`** should equal the row count,
  confirming every row was accounted for on every pass.
- **`unmatched` as a fraction of that total** should be a few percent. The worker caches
  the feed for 20 s and the content script refreshes every 30 s, so our view can trail the
  page by ~50 s and freshly rendered spots land here legitimately. A large fraction means
  extraction is failing, not staleness.
- **`skipped / annotated`** well above 1 means the identity stamp is suppressing redundant
  work.
- **`deferred`** counts passes that ran before the feed arrived. A handful at start-up is
  normal.
- **`layout`** is `"table"`, `"card"`, or `null` when unbound. A `null` with counters that
  have stopped advancing means the extension is not attached.

For the instantaneous picture instead of cumulative totals:

```js
(() => {
  const rows = [...document.querySelectorAll('.v-data-table__wrapper tbody tr')];
  const badged = rows.filter(r => r.querySelector('.phh-badge')).length;
  console.log(`rows ${rows.length} | badged ${badged} | unbadged ${rows.length - badged}`);
})()
```

## Soak testing

The matching rule is the assumption everything rests on, so it is worth re-running after
any change to the adapters or the pass loop: leave the spot list open for twenty minutes,
doing nothing, then read the counters.

First soak, tabular layout on a live list: **13,970 row-matches, `mismatched: 0`**, 90.7
rows per pass against 89 feed records, 1.2% unmatched, 51× skip ratio.

That run also exposed a defect no amount of code reading would have: the extension bound
to the layout once and never re-checked, so crossing a responsive breakpoint left it
permanently unbound and silent.

## If something looks wrong

| Symptom | Likely cause |
|---|---|
| `[PHH] stopped: extension was reloaded` | Expected. Reload the page to re-inject. |
| No chips at all, `layout: null` | The markup was not recognised — check the adapters against a fresh capture. |
| `NEW PARK` missing while signed in | Look for a `[PHH]` line in the page console; signed-out, expired and failed are reported separately. |
| Indicators stale after working a park | Twelve-hour cache. Press **Refresh now** in the options. |
| A connector action fails | The message distinguishes "not running" from "answered with an error". The latter carries the program's own text. |
