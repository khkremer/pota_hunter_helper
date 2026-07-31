# Design

Why this extension is built the way it is. Most of what follows is the opposite of the
obvious implementation, and each departure was forced by something observed on the live
site rather than reasoned about in advance.

## The feed is the source of truth; the DOM is a place to draw

The site reuses row elements and mutates their content in place. A row that showed one
activation moments ago may now show another — no element replaced, no user action, since
the list sorts by most-recent spot and re-spots arrive continuously.

**So the presence of an annotation never proves it is still correct.**

Three consequences run through the whole codebase:

- Spot data is fetched from the API, never scraped from the page. The DOM is read only to
  answer "where on screen does this spot go?".
- Rows are matched on `activator + reference`, verified unique across the live feed.
- **Frequency is never read from the page**, and never forms part of any key. It is
  user-entered and drifts by ±100 Hz on spots re-posted by the Reverse Beacon Network, so
  it cannot carry structural weight.

A stamped spot id — not the presence of a badge — is the only safe test for "has this row
already been handled?".

## Two keys, two jobs

| Job | Key |
|---|---|
| Match feed records to rendered rows within one pass | `spotId` |
| Persist state across polls (dismissals, highlights) | `activator + reference` |

`spotId` reflects the most recent spot for an activation, so it changes when someone
re-spots. It is unique within a fetch but not stable between them. `activator + reference`
survives re-spots, frequency corrections and mode changes.

Any state keyed on the stable pair must expire when the activation does — roughly thirty
minutes after its last spot — or a dismissal will silently suppress the *next* activation
of that park by the same operator, weeks later.

## Layout

Both of the site's layouts are handled by adapters in `src/content/adapters.js`, the only
module that knows anything about page markup. An adapter yields just
`{ activator, reference }` per row, plus where annotations may be mounted; every other
field comes from the feed.

The layout is **viewport-driven**, not a stored preference: narrowing the window crosses a
responsive breakpoint and the list switches. Binding is therefore re-checked continuously
rather than established once, since the previous layout's container is torn down at the
switch.

In the tabular layout, annotations get a **column of their own**. Every cell the site
renders is `no-wrap`, and the park cell adds a fixed width and an ellipsis, so anything
injected into an existing cell is clipped and overlaps the park name.

## Indicators

**Needed park** is a set-membership test against your hunted references.

**Needed region** tests for *absence* from the per-location progress data, not for a
remaining-parks count. Measured live, 113 of 117 touched regions still had parks
outstanding, so a count-based badge would be lit on ~97% of rows and carry nothing. The
absence test fires only on a genuinely new entity.

A park's `locationDesc` may name **several** regions, comma-separated — parks spanning
state lines, such as long trails. It is flagged when *any* of them is new, since the park
counts toward all of them. Matching the whole comma-joined string finds nothing in the
vocabulary and would flag every such park forever; against a live feed that was four
false positives out of eleven flags.

**Band** is derived from frequency, because the feed carries no band field and band — not
frequency — is the dimension awards are counted on. Band names must match POTA's
vocabulary exactly, since comparisons are string equality. Note `1.25M` is not an integer.
A frequency in no allocation yields no band at all rather than a guess.

## Authentication

The session token is a cookie, read from `document.cookie` in the content script.

The `chrome.cookies` API cannot see it: with that permission and both host origins
granted, `getAll({})` returns an empty array while `document.cookie` lists the keys
plainly — partitioned cookies, most likely. So the `cookies` permission is not requested
at all; it would grant access to every cookie on those origins and return nothing usable.

**No token refresh is implemented, and that is verified rather than assumed.** The token
was observed renewing itself the moment its countdown reached zero. The site has to do
this — its own API calls would fail otherwise — and writes the new one back to the same
cookie, so re-reading picks it up. Renewal is lazy, at expiry rather than before it, so
failed fetches are never cached and a retry a few minutes later succeeds.

## Caching, and what is never cached

Personal award data is cached for twelve hours and **projected before storing**. The
parks response is about 1 MB of records to answer what is really a set-membership
question, so only the references are kept: 0.99 MB becomes 58 KB on a 5,783-park log.

The **logbook is never cached**. At ~23,000 contacts it is about 11.7 MB and comes 100
rows per request. Exporting it is not caching — fetch, convert, hand over, discard.

## The local connector

Requests go to the endpoints the existing proxy already serves, so logging and tuning work
against a running installation with no proxy changes. The endpoint names are historical
and mean nothing about the software behind them.

Every call names **its own interpreter** for the reply. Logging and rig control speak to
the same connector but read it differently: `OK` means *logged* for one and *tuned* for
the other, and only rig control distinguishes a 400 rejection from a 500 failure. This
was a bug once — the interpreter was hardcoded, and a correctly tuned radio was reported
as a failure — so the argument is now required rather than defaulted.

Four outcomes are always distinguished, because each needs something different from you:
logged/tuned, duplicate, a downstream failure carrying its own message, and no answer at
all — which means the connector is not running.

### Units

The feed carries **kHz**. ADIF wants **MHz**. The tune endpoint takes **Hz**. Three units
across two endpoints, so every conversion is confined to one place per feature and
happens nowhere else. Frequencies are never rounded: legitimate spots carry six decimal
places.

## Logging

A contact is a permanent record in an awards submission, so two things are guarded.

**The row underneath may have changed.** A `LOG` button drawn for one activation can end
up on a row showing another. Identity is re-checked against the live feed when the form
opens *and* again on submit, since the form may sit open for minutes while the list
churns. The panel is parented to the body and holds its own snapshot, because a panel
attached to a row would be destroyed mid-edit.

**Nothing incomplete is sent.** A malformed callsign, reference or frequency, or a missing
report, stops the submission rather than producing an entry someone has to chase down.

Frequency and mode are editable because both are chosen by whoever posted the spot and
both are sometimes wrong — an SSB spot that is really CW, a frequency drifted by an
automatic re-spot. Some spots carry no mode at all; the form is where that is supplied,
and a contact without one is refused.

## Rig control

POTA records what was *operated* — `SSB`, `FT8`, `CW`. A radio needs a demodulator name.
The vocabularies do not line up, and bridging them is the substance of this feature.

- **Phone** needs no configuration: the sideband follows the band, lower below 10 MHz and
  upper above, with 60 m upper as operators expect — which falls out of the rule rather
  than being special-cased.
- **CW and data modes** are configurable, because rigs and control software genuinely
  disagree: `USB` versus `PKTUSB` versus `DATA-U`, and `CW` versus `CWR`.
- Anything unrecognised is treated as a data mode, so a digital mode that appears next
  year still tunes.

A frequency in no amateur band is **not** refused — it is your radio and your call — but
the control is marked and says so rather than tuning there silently.

## Exporting

The CSV output is RFC 4180, not `JSON.stringify` per field. The two agree on ordinary
text and diverge exactly where it hurts: a value containing a double quote becomes `\"`
rather than `""`, and a spreadsheet silently splits the column. Nothing in the current
data triggers it, but a park named `The "Big Woods" Preserve` would.

Columns are the union of all rows rather than the first row's keys, so a field only later
contacts carry is not dropped. A byte-order mark is included, without which Excel and
Numbers mangle accented park names. Timestamps are written `2026-07-30 12:06:21` rather
than ISO's `T` form, which spreadsheets generally fail to recognise as a date.

The fetch runs about 230 requests in batches of ten — sequential would take minutes, all
at once would be inconsiderate to an undocumented API — and re-reads the token before each
batch, so expiry during a long export cannot arise.

## Failure behaviour

Reloading, updating or disabling the extension orphans any content script already injected
into an open tab. It detects this and **removes its own annotations** rather than leaving
them: an orphaned script cannot update them, and rows keep changing identity underneath,
so within seconds every badge would describe a different spot. Showing nothing is the
honest failure.

The same principle applies throughout — unrecognised markup produces nothing visible
rather than a corrupted page, and personal data that fails to load suppresses the
indicators that depend on it rather than guessing.

## Structure

```
manifest.json              MV3; storage plus two host origins, nothing else
src/background.js          service worker; owns all network access and the token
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

Everything under `src/lib/` is DOM-free and therefore testable outside a browser.

Network requests are issued from the service worker, where host permissions exempt them
from page CORS and responses can actually be read — the constraint that shaped the whole
connector design.
