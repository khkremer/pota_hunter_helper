# Design

Why this extension is built the way it is. Most of what follows is the opposite of the
obvious implementation, and each departure was forced by something observed on the live
site rather than reasoned about in advance.

## The feed is the source of truth; the DOM is a place to draw

The site reuses row elements and mutates their content in place. A row that showed one
activation moments ago may now show another — no element replaced, no user action, since
the list sorts by most-recent spot and re-spots arrive continuously.

**So the presence of one of our controls never proves it is still correct.**

Three consequences run through the whole codebase:

- Spot data is fetched from the API, never scraped from the page. The DOM is read only to
  answer "where on screen does this spot go?".
- Rows are matched on `activator + reference`, verified unique across the live feed.
- **Frequency is never read from the page**, and never forms part of any key. It is
  user-entered and drifts by ±100 Hz on spots re-posted by the Reverse Beacon Network, so
  it cannot carry structural weight.

A stamped spot id — not the presence of our controls — is the only safe test for "has
this row already been handled?".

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

**Anything that outlives a single pass must use the stable pair.** The log form is the
clearest case: it sits open while the feed refreshes underneath, and the activation it
refers to is re-spotted every few minutes. Keyed on `spotId` it reported "that spot has
expired from the feed" for a station plainly still on the air — the mistake this section
exists to prevent, made anyway.

## Layout

`src/content/adapters.js` is the only module that knows anything about page markup. It
yields just `{ activator, reference }` per spot, plus where the frequency is shown and
where our controls may be mounted; every other field comes from the feed.

pota.app has been a Vue 3 / Vuetify 3 / Pinia site since 2026-10, first served as the
next.pota.app beta. Its spot list has three views — table, list and cards — and labels
every spot itself: each table row, list row and card column carries
`data-spot-activator`, and the park is the reference chip (`a.ref-pill`). So one adapter
serves all three views, and nothing depends on column order, which differs between the
two table views. Routing is path-based (`/park/US-1234`), and the navigation drawer has a
`/park/new` link, so everything is scoped to `#main-content` and a reference must look
like one.

The view can change at any moment, and the site replaces `#main-content`'s content when
it routes, so the binding is re-checked every second rather than established once.

In the table views our controls get a **cell of their own** at the end of the row; the
park-name cell is truncated with an ellipsis, so there is no room in an existing one. In
the card view they get a strip at the foot of the card.

That cell's position is **re-asserted on every pass**, for every row, including rows whose
content has not changed. A foreign node inside a container the site's framework manages
can be moved when it re-patches: observed on the previous site after a night of refreshes
with the cell at index 1, so the controls rendered in the activator column and every real
column shifted right. The check is a property comparison, and appending a node already in
the tree moves it — so the repair cannot duplicate anything.

**The previous site** (Vue 2 / Vuetify 2 / Vuex, hash routing) had two layouts, a table
and cards, chosen by viewport width, and the extension annotated each spot with chips:
needed park, needed region, band, time remaining, who spotted it, RBN signal strength and
speed, the activator's comment, and QRZ/RBN/PSK Reporter links. The new site shows the
needed park, the comment and the region itself, so the annotations were retired with the
old site rather than ported. Their code, and the measurements behind them (multi-region
parks, absence rather than counts for a new region), are in the git history, tagged `v0.6.0`.

## Band

Band is derived from frequency, because the feed carries no band field. It is what QSY
and LOG warn on — a frequency in no allocation, almost always MHz typed where kHz was
expected — and what a logged contact and a re-spot are filed under. Band names must match
POTA's vocabulary exactly, since comparisons are string equality; note `1.25M` is not an
integer. A frequency in no allocation yields no band at all rather than a guess.

## Authentication

The session token is a cookie, read from `document.cookie` in the content script.

The `chrome.cookies` API cannot see it: with that permission and both host origins
granted, `getAll({})` returns an empty array while `document.cookie` lists the keys
plainly — partitioned cookies, most likely. So the `cookies` permission is not requested
at all; it would grant access to every cookie on those origins and return nothing usable.

**No token refresh is implemented.** The site renews its own session every minute
(`refreshAuthToken` → `userStore.updateAuthToken`), since its own API calls would fail
otherwise, and the extension uses what the site holds.

**But the cookie copy is not kept current.** Measured on the beta of today's site: the
cookie's `idToken` had expired 46 hours earlier while the page's Pinia store
(`user.token`) held one valid for another 53 minutes. The site keeps the fresh token in
that store — it is what the site sends as its own `Authorization` header — but the
renewal never reaches the cookie. So when the cookie copy is dead and the request came
from a tab, the worker reads the store's copy in the page's own world (`storeToken()` in
`background.js`). A live cookie token is used without asking. (The previous site wrote
renewals back to the cookie, so re-reading it was enough there.) Failed fetches are never
cached, so a retry succeeds once a live token is available.

## Caching, and what is never cached

Personal award data is cached for twelve hours and **projected before storing**. The
parks response is about 1 MB of records to answer what is really a set-membership
question, so only the references are kept: 0.99 MB becomes 58 KB on a 5,783-park log.

The **logbook is never cached**. At ~23,000 contacts it is about 11.7 MB and comes 100
rows per request. Exporting it is not caching — fetch, convert, hand over, discard.

## The local connector

The interface is specified in `CONTRACT.md` alongside the connector, deliberately
independent of the language either side is written in.

```
GET  /api/v1/health   what this connector is and can do
POST /api/v1/qso      log one or more contacts
POST /api/v1/qsy      tune the radio
```

Four rules, each replacing something that had gone wrong in the interface this succeeds:

- **Names describe what a thing does.** The old routes were named for Log4OM and OmniRig,
  neither of which was ever involved.
- **One unit for frequency: hertz**, in both directions. The old interface used kilohertz
  in the feed, megahertz for logging and hertz for tuning.
- **One ISO 8601 timestamp**, not a separate date and time with an implied timezone.
- **State-changing operations are POSTs with JSON bodies**, so a park reference need not
  be smuggled through a query string inside a vendor-specific blob.

`contacts` is an array from the outset even though it currently always holds one, and a
park's `regions` is an array because a park may lie in several. Both are shapes that
would otherwise have to change when park-to-park and multi-operator logging arrive.

**Mapping a POTA mode to a radio mode happens here, not in the connector.** Only the
client knows the band and the operator's preferences; the connector passes what it is
given straight to the rig.

`/api/v1/health` reports capabilities, so the tuning control can be hidden entirely when
a connector offers no rig control rather than failing at the moment of use. A 404 on any
v1 route means a connector predating this API, and is reported as "too old" — actionable
where a bare failure is not.

Every call names **its own interpreter** for the reply. Logging and rig control speak to
the same connector but read it differently. This was a bug once — the interpreter was
hardcoded, and a correctly tuned radio was reported as a failure — so the argument is now
required rather than defaulted.

**The connector's availability is polled, not assumed.** It is a separate program on the
operator's machine and can be stopped, crash, or be restarted at any moment, so its health
is checked every half minute and after any failed action. `LOG` and `QSY` are disabled
while it is down — struck through, with the reason in the tooltip — rather than left
looking available and failing when pressed. `QSY` is disabled independently when a
connector is up but reports no radio, which is a normal configuration.

**More than one radio.** The connector owns the list: `/health` names its radios, and a
QSY may carry a `radio` id (its first is the default). The extension owns the choice -
`activeRadio`, set from the RIG panel and read by the worker for every tune, whether from
the chip, the frequency or the scan. One active radio rather than a QSY button per radio:
the rows stay as they were, and the frequency click and the scan, which have no room for a
choice, follow the same selection.

What only the operator knows is kept per radio: the mode names (`radioModes`, each name
falling back to the shared one when empty, since rigs disagree) and the last transmit power
(`radioTxPower` - a QRP rig and a 100 W one). A contact records the selected radio's name as
ADIF `MY_RIG`, sent in `fields`, which needed no change to the API.

The worker re-checks the connector before a tune when its cached status is not good. A
QSY without a radio id tunes the connector's default, so a stale "unreachable" with the
connector in fact back would otherwise send the spot to the wrong rig. A connector from
before multi-radio support lists no radios; it is treated as one unnamed radio, sent no
id, and recorded no `MY_RIG`.

**Compatibility lives in the connector, not here.** It may serve older routes for other
clients; this extension speaks only v1, which halves what has to be tested.

## Logging

A contact is a permanent record in an awards submission, so two things are guarded.

**The row underneath may have changed.** A `LOG` button drawn for one activation can end
up on a row showing another, since rows are reused and repopulated continuously. The row
is therefore checked at the moment the control is *pressed* — which is when the operator
chooses a station.

**A form, once open, is self-contained.** It holds the callsign, park, frequency, mode,
the reports typed into it and the comment: the whole log entry, and what the operator was
looking at when they decided to log it. Submitting consults neither the row nor the feed.

That is not a shortcut. An activation ending mid-form is ordinary — work the last station
of an activation, they spot QRT, the spot leaves the list — and consulting the feed there
would make a contact that genuinely happened impossible to record. It would also be wrong
when it *succeeded*: a station that moved while the form was open would be logged on a
frequency the operator never saw.

**Nothing incomplete is sent.** A malformed callsign, reference or frequency, or a missing
report, stops the submission rather than producing an entry someone has to chase down.

**The form is re-placed whenever its height changes, and can never outgrow the window.**
It is anchored under the control that opened it and clamped into the viewport — but only
against the height it had when it opened. Ticking *Also re-spot* reveals the spot comment
and makes it taller, and on a row near the bottom of the window that pushed *Log contact*
and *Cancel* off the bottom of the screen, unreachable, with a filled-in form on display.
So the toggle re-places it. Placement alone is not enough either: a panel taller than the
window cannot be fitted into it by moving, so the panel also carries a `max-height` of the
viewport and scrolls inside itself. The actions row has to stay reachable in every case —
it is the only way to submit or cancel.

Frequency and mode are editable because both are chosen by whoever posted the spot and
both are sometimes wrong — an SSB spot that is really CW, a frequency drifted by an
automatic re-spot. Some spots carry no mode at all; the form is where that is supplied,
and a contact without one is refused.

**The title line carries the operator's name.** The spot feed does not have it, so
`GET https://api.pota.app/stats/user/{call}` is called — public, no token — and the name
appended to `<call> @ <reference>` when it arrives, which is after the form is already
open. It is keyed on a bare callsign, so a compound spot is reduced to its base first
(the slashed form 404s). The lookup is cached for the life of the worker, a miss (404 →
empty string) included, so an unregistered call is not re-fetched on every open. Nothing
waits on it: no name, or a slow lookup, just leaves the line as it was.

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

### The frequency itself tunes

The frequency tunes as well as the `QSY` chip. It is in the same place on every row, there
is exactly one per spot, and it is already what you are reading when you decide whether to
chase a spot. (On the previous site this mattered more: `QSY` came after a variable set of
annotation chips, so it landed somewhere different on every row.) The chip stays: it
names the action, which a bare number cannot.

Three things this must get right, and only the first is obvious:

- **The cell is the site's, not ours.** Everything else the extension draws is rebuilt
  wholesale when a row changes identity. This is only *decorated*, so it survives that
  change — and rows are reused and repopulated continuously. A handler closing over a spot
  would go stale silently and tune to a station the operator never chose. The **row** is
  what the handler captures, since cells do not migrate between rows, and the activation is
  resolved from the feed at the moment of the click.
- **The number is a target, not a source.** The feed remains the only source of the
  frequency (DR-5.2). The rendered text is not even a bare number on digital spots — it
  reads `14080.0 (FT4)` — which is recorded in a test so nobody is tempted to parse it.
- **The decoration is removed on shutdown.** Our own nodes are deleted when the context is
  invalidated; a class on someone else's cell would otherwise be left behind, still
  inviting a click that can no longer reach a radio.

When tuning is unavailable the cell is left **plain** — no pointer, no underline, no
hover — so the column reads as ordinary data, exactly as it does when rig control is
switched off altogether. The reason is in the tooltip. The class is also what the handler
checks before acting, so a cell decorated while the connector was up cannot act after it
has gone down.

## Antenna switch

A control on pota.app for a Node-RED flow that drives an antenna switch — `GET
/antenna_status` returns `{ant1,ant2,ant3,ok}`, `POST /select_antenna` takes the same
shape. One antenna is on at a time, or none; the switch itself enforces that, so the
control only ever asks for a position and never has to reason about combinations.

**It is a floating control, not part of any row.** Every other thing the extension draws
belongs to a spot; this belongs to the operator's station. It lives in its own module
(`src/content/antennabar.js`) with its own small lifecycle rather than woven into the
per-row matching in `main.js` — the two have nothing to say to each other, and keeping
them apart means the control's placement can change without disturbing the row code.

**It sits below the site, not above it.** `position: fixed`, bottom-right by default, and
`z-index: 1000` — deliberately under the site's menus and dialogs. On the previous site a
higher value put the panel on top of an account menu that opens over that corner, and
every time the pointer crossed the panel on its way to a menu item the menu treated it as
an outside interaction and closed. Today's site draws its top app bar above 1000 as well,
so a panel dragged up there disappears under it (see the scan panel below). The panel is dragged by its `ANT` handle to anywhere
the operator prefers; the position is kept in its own `chrome.storage.local` key (not a
setting, so writing it does not re-enter the settings-change path) and clamped back into
view if the window later shrinks.

**The reply to the write is not the new state.** Node-RED answers `POST /select_antenna`
straight off the http-in node, before the serial command reaches the switch, so a `200`
means only "accepted". The selected antenna comes from a follow-up `GET /antenna_status`,
read twice after a set — once almost immediately, once after the serial round-trip has
had time to settle — and on a plain timer otherwise, because someone may throw the switch
by other means. The highlight moves optimistically on click so the press feels answered,
then the confirming read corrects it if the switch disagrees.

**Two failures, told apart.** Node-RED unreachable disables the buttons and strikes them
through, the same vocabulary as `LOG`/`QSY` when the connector is down. Node-RED
answering while the switch stays silent — which the flow reports as `ok:false` — is a
different fault with a different fix, so it keeps the buttons live but marks the control
and says so in the tooltip.

**It routes through the worker** like everything else: host permissions there exempt the
request from page CORS, and the Node-RED flow sends none. The control never fetches. The
address is requested as an optional host permission when the feature is switched on, and
again if it changes — the same flow as the connector.

Labels for the three positions are a setting (defaulting to the generic `Ant 1`–`Ant 3`,
since what is on each port is particular to each station), and so is the poll interval, clamped to a sane range. `All Off` is fixed.

## Scanning the list

Stepping the radio down the spot list, dwelling on each. It rides on rig control — no
connector, no radio, no scan — and reuses the QSY path exactly.

**The order and the arithmetic are pure; the DOM, the timer and the radio are not.**
`src/lib/scan.js` builds the queue, wraps the cursor, resolves a pair to a live record,
and decides what is tunable — all tested outside a browser. `src/content/scanner.js`
owns the parts that cannot be: the panel, the timer, when to fire the next tune.
`main.js` tells it only the rendered spots in order, which one shows a pair, and which
element carries the marker (the row, or the `.spot-card` in the card view).

**The queue is frozen at Start, in on-screen row order, as `{activator, reference}`
pairs.** Row order — not the feed's — is what "down the list" means to the operator, so
it is read by walking the rendered rows. The pair is the only key that survives what this
codebase is built around: the list re-sorts on every re-spot, rows are reused, `spotId`
changes constantly. Each step **re-resolves its pair against the current feed**, so a
frequency corrected mid-scan is the one tuned.

**It loops.** The cursor wraps at both ends — Back from the first entry lands on the
last — and completing a lap re-takes the snapshot, so spots added since the last lap join
and dead ones drop. An entry whose pair has left the feed, or whose spot has no mode
(the connector would refuse it), is **skipped, not stalled on** — `seek()` walks past it
within the same tick. If nothing in the whole queue is tunable, the scan pauses rather
than spinning.

**The current row is marked the way everything else is: re-asserted every pass.** The
current pair changes as the scan steps, rows change identity underneath it, and
rebuilding our controls (`annotate()`) is skipped by the identity stamp — so a one-time
class add would drift onto the wrong row within seconds. `pass()` toggles `phh-scanning` on whichever row matches
the current pair, every pass, and it is stripped on Stop and on shutdown like the
frequency-cell decoration. The marker is an inset box-shadow with `!important`: the
site's own row backgrounds are more specific than a plain rule here.

**Manual tuning wins.** Clicking a frequency or the `QSY` chip while the scan runs pauses
it — the operator has chosen a station, and the scan stepping off it a few seconds later
would be wrong. Rig control going away mid-scan pauses it too, with the reason on the
panel.

**Back means pause and step back one.** The operator heard something and was too slow;
Back parks the radio on the previous entry and stops the clock. Resume carries on forward
from there. Dwell time is a setting, clamped 2–60 s.

**There is no new-parks toggle.** The site filters its own list (Filter & Sort →
Need/ATNO → Hunt Needed: signed in, park not in the hunter log), and the scan walks the
list as shown, so a second filter in the panel could only disagree with the screen. The
site's filter is also current the moment a park is logged, where the worker's copy of the
hunter log is refreshed every five minutes. (The previous site had no such filter, so the
panel had a toggle there; the old `scanNewParksOnly` setting is now ignored.) The page
still fetches the hunter log, which keeps the worker's copy current for the options
page.

The panel is a second floating control, built on the shared `src/content/floatpanel.js`
(drag by a handle, position remembered in its own storage key, clamped on resize) — the
antenna panel still carries its own copy of that until it is migrated.

Both panels remember their position under the keys the beta used (`…PosNext`). The
previous site's keys hold positions from a different layout: on the beta a scan panel
dragged to the top of the window on the old site came back under the new site's app bar,
which draws above our panels — present, but impossible to see or drag out.

## Re-spotting — the one write to POTA

Everything else in this extension reads. A re-spot is published: other hunters act on it
and it lands on the activator's record. That shapes every decision here.

**It is never a side effect of logging.** A checkbox in the log form, off until enabled,
ticked per contact, with the exact comment that will be sent shown and editable. Nothing
is composed invisibly and published on the operator's behalf.

**It sends the frequency and mode from the form**, which is the entire point. An activator
who mistypes their frequency — `70433` for `7043.3` — is invisible until someone who
worked them corrects it. That correction is worth more to the community than the log entry
is to the operator.

**The extension names itself.** `source` is sent as `POTA Hunter Helper`, not `Web` as the
site sends. Third-party tools name themselves in the live feed, and `source` is what
distinguishes a human spot from an automatic one. Claiming to be the website would be a small lie with visible consequences.

**The spotter comes from the session token**, not a setting, so a spot cannot be
attributed to a callsign that is not the operator's.

**The same activation cannot be re-spotted twice within five minutes.** The second adds
nothing and pushes other activations down the list.

**A bandless frequency is refused.** This is a backstop for gross errors, not a typo
detector: `14195.0` mistyped as `141950` lands in no band, but `7043.3` as `70433` lands
in 4 m, a real allocation in parts of Europe. The actual guard is that the operator sees
and can edit the value before it goes out.

**Logging and spotting succeed or fail independently** and are reported separately. A
failed spot must never suggest the contact was not logged; a contact already in the log
is still worth spotting.

**An unanswered POST is reported as unknown, never as failure — and then resolved by
looking.** A service worker can be shut down with the request still in flight, because a
`fetch` is not an extension API call and so does not reset the worker's idle timer. The
page sees `The message port closed before a response was received` and has no idea
whether the spot went out. Reported in Vivaldi, and it lands on re-spotting rather than
logging because `POST /spot` is the heaviest call the extension makes — POTA answers it
with the whole refreshed spot list — while the connector is on localhost and replies at
once.

Three things follow, and they are load-bearing together:

- The worker is held up by touching an extension API on an interval while the request is
  in flight, and the request is bounded so it settles rather than hanging.
- The repeat guard is recorded **before** the request goes out, not after it succeeds. If
  the outcome is unknown the spot may well have landed, and stopping a second one is
  exactly what that guard is for. It is rolled back on a definite refusal so a spot POTA
  actually rejected can be retried at once.
- An unresolved attempt is **confirmed against the public feed** rather than guessed at.
  This is a fresh worker call, which is what makes it work: the previous worker may be
  gone, and the new message starts another.

**Confirmation reads past the HTTP cache, and looks twice.** `/v1/spots` is served
`cache-control: public, immutable, max-age=60`. `immutable` means the browser answers from
its own cache for a minute *without revalidating*, and the extension polls that very URL
every 20 seconds, so a warm entry is essentially always there. A confirmation running a
second after the POST therefore got a copy of the feed from *before* the spot was sent, and
reported every spot as not visible — matching that was provably correct against the live
feed. The confirmation fetch passes `cache: 'no-store'`; ordinary polling still uses the
cache, which is a courtesy to the API.

The lesson generalises. This code already knew not to trust a cached list — it deliberately
called `fetchSpots()` rather than `getSpots()`, with a comment saying why. It then walked
into the identical failure one layer down, in a cache it did not own. **When you bypass a
cache, ask what else is caching.**

It also looks a second time, three seconds later, because the feed is aggregated rather
than written through and can trail a write, and an edge cache can still hold a stale copy.

Saying "not re-spotted" when the truth is unknown is the one outcome to avoid: it invites
a second spot on top of one that already went out, and the duplicate is public.

### `/v1/spots` is not a list of spots

It is **one aggregated row per activation**. The top-level `source`, `spotter` and
`spotTime` describe whichever spot currently *heads* that activation — not necessarily
yours. The row separately carries `hunterLastSpotter`, `hunterLastSpotTime` and
`hunterLastComments` for the last hunter spot, and `activatorLast*` for the activator's.

This matters more than it sounds. On CW the RBN re-spots within seconds and takes the top
slot: in a captured feed **42 of 59 rows** already had a top-level spotter different from
the last hunter's. A confirmation that matched only the top-level fields therefore failed
for most spots a hunter sends — it reported a spot that was plainly in the list as never
received. So confirmation matches `hunterLastSpotter` as well, on callsign and time alone
since no `source` travels with those fields, which is why that window is kept tight.

Two consequences elsewhere:

- **Not finding a spot is never reported as absence.** The feed aggregates, it can lag
  behind a write, and an activation can drop off it. The outcome is *unconfirmed*, and the
  repeat guard stays set — if the spot did go out, a second adds nothing, and the guard
  lapses by itself.
- **The `POST /spot` reply must not seed the feed cache.** It returns the *unaggregated*
  shape, with no `hunterLast*` or `activatorLast*` fields. Using it as the cached feed
  silently dropped `activatorLastComments` from every row until the cache expired.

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
into an open tab. It detects this and **removes its own controls** rather than leaving
them: an orphaned script cannot update them, and rows keep changing identity underneath,
so within seconds every control would act on a different spot than the one it sits on.
Showing nothing is the honest failure.

The same principle applies throughout — unrecognised markup produces nothing visible
rather than a corrupted page.

## Structure

```
manifest.json              MV3; storage, scripting, three host origins (pota.app,
                           next.pota.app, api.pota.app), and an optional origin
                           requested at runtime for the connector / Node-RED address
src/background.js          service worker; owns all network access and the token
src/lib/bands.js           frequency -> band name
src/lib/parks.js           what counts as a park reference
src/lib/spotinfo.js        the base callsign, for the activator-name lookup
src/lib/hunted.js          projecting the hunter log before it is cached
src/lib/logqso.js          building and interpreting a log submission
src/lib/qsy.js             POTA mode -> radio mode, and the tune request
src/lib/radios.js          which radio is selected; its mode names, power and MY_RIG
src/lib/connector.js       speaking the local connector's v1 API
src/lib/spot.js            building and reading a re-spot
src/lib/csv.js             RFC 4180 output
src/lib/proxy.js           the GET/POST plumbing the connector and antenna calls share
src/lib/antenna.js         building and reading the Node-RED antenna-switch calls
src/lib/scan.js            scan queue, cursor arithmetic, what is tunable
src/lib/jwt.js             token expiry only - no verification
src/lib/settings.js        defaults, persistence, change notification
src/content/adapters.js    the only module aware of page markup
src/content/actions.js     what QSY and LOG do
src/content/scanner.js     the scan control
src/content/main.js        matching spots to the feed, the controls, the highlight
src/content/logpanel.js    the log-a-contact form
src/content/floatpanel.js  draggable position-remembered panel, shared
src/content/antennabar.js  the floating antenna-switch control
src/content/rigbar.js      the floating radio selector, shown with two or more radios
src/content/styles.css
src/options.html/.js       preferences
```

Everything under `src/lib/` is DOM-free and therefore testable outside a browser.

Network requests are issued from the service worker, where host permissions exempt them
from page CORS and responses can actually be read — the constraint that shaped the whole
connector design.
