# Pota Hunter Helper

A Chrome extension that annotates the [POTA.app](https://pota.app) spot list with the
information a hunter needs at a glance — which parks, locations and bands are still
needed, and which contacts would not count.

**Status: stage 5.** Annotates each spot with what a hunter needs to decide whether to
chase it, tunes the radio to it, and logs the contact afterwards. Exports the hunter log.

## What it shows

Each spot gains a row of chips, every one individually switchable in the options page:

| Chip | Meaning |
|---|---|
| `NEW PARK` | Not in your hunter log. Needs your pota.app sign-in; simply absent when signed out. |
| `NEW US-AZ` | A state, province or region you have never hunted. A park spanning several regions is flagged if **any** of them is new to you. |
| `20M` | Band, derived from the spotted frequency. The feed carries no band field. |
| `?` | The frequency falls in **no** amateur allocation — almost always MHz typed where kHz was expected. Flagged rather than guessed at. |
| `12m` | Minutes before the activation drops off. It vanishes 30 minutes after its last spot; underlined when under five. |
| `self` `hunter` `auto` | Who spotted it — the activator announcing themselves, another operator confirming they are audible, or automation. About 40% are self-spots. |
| `23dB 22wpm` | Signal strength and code speed, parsed from Reverse Beacon reports (~21% of spots). |
| *comment* | The **activator's own** most recent words — `QRT`, `3-fer: US-1585 US-4567`, `QSY 20m` — not the last re-spotter's, which is often automated boilerplate. Present on ~63% of spots. |
| `QRZ` | Lookup links for the activator. RBN and PSK Reporter are available too, off by default. |
| `QSY` | Tunes your radio to the spot. Off until configured. |
| `LOG` | Opens a form to log the contact through a local connector. Off until configured. |

Preferences apply to any open spot list immediately, without reloading.

## Sign-in

There is nothing to enter. The extension reads the session cookie pota.app already sets
when you sign in, uses it to fetch your hunted-parks and hunted-regions data, and never
stores, transmits or logs the token.

It is read from `document.cookie` in the content script rather than through the
`chrome.cookies` API, which cannot see it — with that permission and both host origins
granted, `getAll({})` returns nothing while `document.cookie` lists the keys plainly
(partitioned cookies, most likely). So the `cookies` permission is not requested at all:
it would grant access to every cookie on these origins and return nothing usable.

No token refresh is implemented, and that is verified rather than assumed: the token
was observed renewing itself the moment its countdown reached zero. The site has to do
this — its own API calls would fail otherwise — and writes the new one back to the same
cookie, so re-reading picks it up. Renewal is lazy, at expiry rather than before it, so
failures are never cached and a retry a few minutes later succeeds.

When there is no usable session the personal indicators are simply absent — everything
else keeps working, because the spot, park and region data it draws on is public.

Your hunted data is cached for twelve hours, and **projected before storing**: the parks
response alone is about 1 MB of records to answer what is really a set-membership
question, so only the references are kept. Measured on a 5,783-park log, 0.99 MB becomes
58 KB.

This is an independent implementation. It is not derived from, affiliated with, or a
continuation of any earlier POTA browser extension.

## Install (unpacked)

1. `chrome://extensions` → enable **Developer mode**
2. **Load unpacked** → select this directory
3. Open <https://pota.app> and view the spot list

Preferences are at `chrome://extensions` → **Details** → **Extension options**.

## How it works

The site reuses row elements and mutates their content in place. A row that showed one
activation moments ago may now show another — no element replaced, no user action, since
the list sorts by most-recent spot and re-spots arrive continuously. So the presence of
an annotation never proves it is still correct.

It therefore treats the **feed** as the source of truth and the DOM purely as a place to
draw. Rows are matched on `activator + reference`, verified unique across the live feed,
and frequency is deliberately never read from the page — that field is user-entered and
drifts by ±100 Hz on spots re-posted by the Reverse Beacon Network, so it must not carry
structural weight.

### Reading the diagnostics

Content scripts run in an isolated world, so `PHH_STATS` is **not** visible from the
console's default `top` context. Either switch the console's context dropdown to
**Pota Hunter Helper**, or read the copy mirrored onto the DOM, which works anywhere:

```js
JSON.parse(document.documentElement.dataset.phhStats)
// { passes, annotated, skipped, unmatched, mismatched, spots, layout }
```

**The counters are cumulative row-visits, not current state.** Every pass visits every
row and increments exactly one of `annotated` / `skipped` / `unmatched`, so all three
grow without bound. Read them as ratios:

- **`mismatched` — absolute, must be 0.** Anything else means a matched feed record
  disagreed with the callsign its row displays: the matching rule is wrong. Offending
  row/spot pairs are logged as console errors.
- **`annotated + skipped + unmatched` divided by `passes`** should equal the row count —
  confirmation that every row was accounted for on every pass.
- **`unmatched` as a fraction of that total** should be a few percent. The worker caches
  the feed for 20 s and the content script refreshes every 30 s, so our view can trail
  the page by ~50 s; freshly rendered spots land here legitimately. A large fraction
  means extraction is failing, not staleness.
- **`skipped / annotated`** well above 1 means the identity stamp is suppressing
  redundant work.
- **`layout`** is `"table"`, `"card"`, or `null` when unbound. A `null` here with
  counters that have stopped advancing means the extension is not attached.

For the instantaneous picture instead of cumulative totals:

```js
(() => {
  const rows = [...document.querySelectorAll('.v-data-table__wrapper tbody tr')];
  const badged = rows.filter(r => r.querySelector('.phh-badge')).length;
  console.log(`rows ${rows.length} | badged ${badged} | unbadged ${rows.length - badged}`);
})()
```

### Result of the first soak

Ten minutes, tabular layout, live list: **13,970 row-matches, `mismatched: 0`**, 90.7
rows per pass against 89 feed records, 1.2% unmatched, 51× skip ratio. The central
assumption — that rows can be matched to feed records reliably despite in-place content
patching and continuous re-sorting — holds.

## Layout support

Both of the site's layouts are handled by adapters in `src/content/adapters.js`, the
only module that knows anything about page markup. An adapter yields just
`{ activator, reference }` per row; every other field comes from the feed.

Both adapters are verified against captured markup — see Tests.

The layout is **viewport-driven**, not a stored preference: narrowing the window crosses
a responsive breakpoint and the list switches between the two. Binding is therefore
re-checked continuously rather than established once, since the previous layout's
container is torn down at the switch.

## Structure

```
manifest.json              MV3; storage plus two host origins, nothing else
src/background.js          service worker; owns all network access
src/lib/bands.js           frequency -> band name
src/lib/spotinfo.js        derived facts about a spot
src/lib/hunted.js          "have I worked this?" over projected personal data
src/lib/logqso.js          building and interpreting a log submission
src/lib/qsy.js             POTA mode -> radio mode, and the tune request
src/lib/csv.js             RFC 4180 output
src/lib/proxy.js           calling the local connector
src/lib/jwt.js             token expiry only - no verification
src/lib/settings.js        defaults, persistence, change notification
src/content/adapters.js    the only module aware of page markup
src/content/main.js        matching, annotation, mutation handling
src/content/logpanel.js    the log-a-contact form
src/content/styles.css
src/options.html/.js       preferences
```

Everything under `src/lib/` is DOM-free and therefore testable outside a browser, which
is where the band table, the derived-fact helpers, the needed-park logic and the log
request builder are all exercised.

Network requests are issued from the service worker, where host permissions exempt them
from page CORS and responses can actually be read.

## Roadmap

1. ~~Walking skeleton~~ — done
2. **Public-data features** ← here. Feed-derived indicators and lookup links are in;
   filtering and per-spot dismiss/highlight still to come (the latter needs state that
   expires with the activation, or a dismissal will silently suppress the same park's
   *next* activation weeks later)
3. ~~Authentication, needed-park and needed-region indicators~~ — done
4. ~~Logging via a local proxy~~ — single contacts done; park-to-park,
   multi-operator sites and custom log fields still to come
5. **Rig control** ← here. Tuning works; scanning the list is still to come
6. Award progress panel, exports, remaining indicators
7. Rotator

Stages 1–3 constitute a usable tool for a hunter.

## Tests

```bash
node test/run.js
```

No dependencies. `src/lib/` is DOM-free and tested directly; the layout adapters run
against markup captured from the live site through a minimal DOM shim in `test/dom.js`
— just enough of `querySelector`, `textContent`, `.cells` and friends to run the
adapters unmodified.

The adapter tests are the ones that earn their keep: a change to pota.app's page
structure fails a test run rather than silently emptying every annotation.

Fixtures in `test/fixtures/` are trimmed from real page captures and keep the cases
that actually broke things — compound callsigns (`F4NBH/P`), RBN-sourced spots, a
`.v-card` that is *not* a spot, and a header row with no park link. Synthetic cases
cover what captured markup cannot: lowercase input, a malformed park link, and a
missing activator cell.

The suite was validated by mutation: each guard in `adapters.js` was broken in turn
and the run confirmed to fail. Three mutations survived the first attempt and the
tests were strengthened until none did.

## Logging

Contacts are sent to a local connector — [POTAPlus_NodeProxy](https://github.com/khkremer/POTAPlus_NodeProxy)
or anything serving the same endpoint — which forwards them to your logging program.
Off until you configure it in the options, and Chrome asks permission for that one
address when you switch it on. Nothing is sent anywhere else.

Pressing **LOG** on a spot opens a form pre-filled from the spot: reports defaulted by
mode, transmit power remembered from your last contact, and the comment prefixed with
the park — `[POTA US-11613 US-MA Black Brook Wildlife Management Area]`, listing every
region for a park that spans several.

**Frequency and mode are both editable.** Each is chosen by whoever posted the spot
and each is sometimes wrong — an SSB spot that is really CW, a frequency that has
drifted on automatic re-spots — so neither reaches a permanent log entry unseen.
Correcting the mode carries the reports with it, unless you have typed your own.
Some spots arrive with no mode at all; the form is where that gets supplied, and a
contact without one will not be sent.
That last one is deliberate — the spotted frequency is typed by whoever posted the spot
and drifts on automatic re-spots, so it must never reach a permanent log entry without
having been seen.

Two things the form guards against:

- **The row underneath may have changed.** Rows are reused and repopulated continuously,
  so a LOG button drawn for one activation can end up on a row showing another. Identity
  is re-checked against the live feed when the form opens *and* again when you submit;
  if it no longer matches, nothing is sent and the form says what it now shows.
- **Nothing incomplete is sent.** A contact is a permanent record in an awards
  submission, so a malformed callsign, reference, frequency or missing report stops the
  submission rather than producing an entry someone has to chase down later.

The connector's reply is read and reported: logged, already-logged (a duplicate the
connector rejected), a downstream failure with its message, or no answer at all — which
means the connector itself is not running. Those need different fixes, so they are not
collapsed into one message.

## Rig control

`QSY` tunes your radio to a spot through the same connector, which passes the frequency
and mode to hamlib's `rigctl`.

The work is in the mode mapping. POTA records what was *operated* — `SSB`, `FT8`, `CW` —
while a radio needs a demodulator name, and the two vocabularies do not line up:

- **Phone** needs no configuration. The sideband follows the band, lower below 10 MHz and
  upper above it, with 60 m upper as operators expect.
- **CW** and **data modes** are configurable, because rigs and control software disagree.
  One wants `USB` for FT8, another `PKTUSB` or `DATA-U`; CW may need `CWR` depending on
  which sideband the rig uses.
- Anything unrecognised is treated as a data mode, so a digital mode that appears next
  year still tunes correctly.

A frequency in no amateur band is **not** refused — it is your radio and your call — but
the button is marked and says so, rather than tuning there silently.

The result appears on the button itself rather than in a dialog, since tuning is one
click. Failures keep `rigctl`'s own message, which names the actual fault: no such
device, port busy, unsupported mode.

## Exporting the hunter log

The options page downloads your complete hunter QSO log as CSV — one row per contact,
every field the API returns. Needs a pota.app tab open and signed in, since that is where
the session token lives.

It is fetched fresh each time and **never stored**. At roughly 23,000 contacts the log is
about 11.7 MB as JSON and comes 100 rows per request, so caching it is exactly what
DR-3.2 forbids; exporting is not caching. The fetch runs about 230 requests in small
batches — sequential would take minutes, all at once would be inconsiderate to an
undocumented API — and reports progress as it goes.

Your **hunted-parks** and **activated-parks** lists are already downloadable from pota.app
itself, so they are not duplicated here.

Some details that matter for a file you will open in a spreadsheet:

- **Proper RFC 4180 quoting.** The tempting shortcut is `JSON.stringify` per field, which
  agrees with CSV on ordinary text and diverges exactly where it hurts: a value containing
  a double quote becomes `\"` rather than `""`, and a spreadsheet silently splits the
  column. Nothing in the current data triggers this — no quotes, backslashes or newlines
  anywhere — but a park named `The "Big Woods" Preserve` would.
- **Columns are the union of all rows**, not the first row's keys, so a field only later
  contacts carry is not silently dropped.
- **A byte-order mark**, without which Excel and Numbers mangle accented park names.
- **Timestamps written `2026-07-30 12:06:21`** rather than ISO's `T` form, which
  spreadsheets generally fail to recognise as a date.
