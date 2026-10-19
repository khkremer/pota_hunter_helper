# POTA Hunter Helper

A Chrome extension for [POTA.app](https://pota.app) that shows, at a glance, which spots
are worth chasing — and then tunes your radio to one and logs the contact.

This is an independent implementation. It is not derived from, affiliated with, or a
continuation of any earlier POTA browser extension.

## What it shows

Each spot gains a row of chips. Every one can be switched off individually.

| Chip | Meaning |
|---|---|
| `NEW PARK` | Not in your hunter log. |
| `NEW US-AZ` | A state, province or region you have never hunted. A park spanning several regions is flagged if **any** of them is new to you. |
| `20M` | Band, derived from the spotted frequency. |
| `?` | The frequency falls in no amateur band — almost always MHz typed where kHz was expected. |
| `12m` | Minutes before the activation drops off the list. Underlined when under five. |
| `self` `hunter` `auto` | Who spotted it: the activator, another operator, or automation. |
| `23dB 22wpm` | Signal strength and code speed, from Reverse Beacon reports. |
| *comment* | The activator's own most recent words — `QRT`, `3-fer: US-1585 US-4567`, `QSY 20m`. |
| `QSY` | Tunes your radio to the spot — or click the frequency itself, which stays put while the chips before it come and go. |
| `LOG` | Logs the contact. |
| `QRZ` `RBN` `PSK` | Look the activator up. |

Preferences take effect immediately, without reloading the page.

Click a spot's row to highlight it while you work it — tuning to it with `QSY` (or the
frequency) highlights it too. The highlight follows the activation as the list re-sorts,
and clears when you click the row again or log the contact.

## next.pota.app (beta)

pota.app's rewrite, in beta at <https://next.pota.app>, already shows much of what this
extension adds — never-hunted parks, the activator's comment, regions, hiding a spot once
re-spotted. There the extension adds only `QSY` (or click the frequency), `LOG`, the
row highlight, the scan and the antenna switch, in all three of its views (table, list
and cards), using the same options, connector and Node-RED address. The scan steps down
the spots in whichever view is showing; to scan only parks you still need, use the
site's own **Filter & Sort → Need/ATNO → Hunt Needed** (the panel's "new parks" box is
pota.app only).

## Install

1. `chrome://extensions` → enable **Developer mode**
2. **Load unpacked** → select this directory
3. Open <https://pota.app> and view the spot list

Preferences are at `chrome://extensions` → **Details** → **Extension options**.

## Signing in

There is nothing to enter. The extension reads the session pota.app already holds when
you are signed in, and uses it to fetch which parks and regions you have worked. The
token is never stored, transmitted anywhere, or logged.

Signed out, the `NEW PARK` and `NEW US-XX` chips simply do not appear. Everything else
keeps working — spot, park and region information is public.

Your hunted data is cached for twelve hours. After working a new park, press **Refresh now**
in the options, or the indicators will lag behind your log for the rest of the day.

## Logging and rig control

Both talk to a local connector — **pota-connector**, or anything serving the same
endpoints — which forwards contacts to your logging program and tunes your radio via
hamlib's `rigctl`.

Both are **off until you configure them**, and Chrome asks permission for that one
address when you switch either on.

If the connector is not running, `LOG` and `QSY` appear struck through and do nothing,
with the reason in their tooltip — they do not look available and then fail. `QSY` is
disabled on its own when the connector is running but has no radio configured.

**LOG** opens a form pre-filled from the spot: reports defaulted by mode, transmit power
remembered from your last contact, and the comment prefixed with the park. The frequency
and mode are editable, because both are chosen by whoever posted the spot and both are
sometimes wrong. The title line shows the activator's name, looked up from their POTA
profile, so you can address them when you reply.

**QSY** tunes in one click. Phone needs no configuration — the sideband follows the band.
CW and the data modes are configurable, since rigs disagree on names: one wants `USB` for
FT8, another `PKTUSB` or `DATA-U`, and CW may need `CWR`.

The frequency cell itself does the same thing. The chip's position drifts row to row —
it comes after whichever of `NEW PARK`, the region chip and the RBN detail chip happen to
be present — so the frequency, which never moves, is the faster target once you're
working down the list rather than clicking one spot.

## Re-spotting

The log form can also re-spot the activation — **using the frequency and mode you
corrected**, which is the point: an activator who mistypes their frequency is invisible
until someone who worked them fixes it.

It is off until you enable it, ticked per contact rather than following automatically from
logging, and the comment that will be posted is shown and editable first. You configure
what it says: `{rst} in {qth}` gives `599 in WNY`, `[{rst} in {grid}]` gives `[599 in FN13]`.

This is the only thing the extension writes to POTA. Spots are attributed to your callsign
from your existing session, identified as coming from this extension rather than from the
website, and the same activation will not be spotted twice within a few minutes.

## Antenna switch

A floating control on pota.app for a [Node-RED](https://nodered.org) flow that drives an
antenna switch — it reads `GET /antenna_status` and sets `POST /select_antenna`. Four
buttons: `All Off` and one per position, labelled and polled at an interval you set. One
position is on at a time. It sits bottom-right by default; drag the `ANT` handle to move
it, and the spot is remembered.

Off until you configure it, with Chrome asking permission for the Node-RED address when
you switch it on. It polls for the real position rather than trusting its last write, so
throwing the switch elsewhere is reflected within one interval. If Node-RED is
unreachable the buttons strike through; if Node-RED answers but the switch itself does
not, they stay live but the control is marked.

## Scanning the list

A floating control that steps the radio down the spot list — tune, dwell, move on —
and loops at the end. It needs rig control (QSY) switched on.

**Start / Stop**, **Pause / Resume**, and **◀** which pauses and steps back one (wrapping
to the end from the first spot), so you can go back to a station you were too slow to
work. A **New parks** toggle scans only references not in your hunter log. Dwell time is
configurable, 2–60 seconds. The row currently being tuned is marked in the list and
scrolled into view.

Scanning stops stepping the moment you tune something yourself, or if the connector goes
away. It scans in the list's current on-screen order and re-reads the list each lap, so
new spots join. Drag the panel by its `SCAN` handle.

## Exporting your log

The options page downloads your complete hunter QSO log as a CSV file, one row per
contact. It needs a pota.app tab open and signed in, and is fetched fresh each time
rather than stored.

Your hunted-parks and activated-parks lists are already downloadable from pota.app
itself, so they are not duplicated here.

## Privacy

- No telemetry, no analytics, nothing reported to the author.
- Requests go to `pota.app` and its API, and — only if you turn on logging, rig control
  or the antenna switch — to the connector or Node-RED address you configure. Nowhere else.
- Permissions: `storage`, plus the two POTA origins. The connector and Node-RED addresses
  are optional permissions, each requested when you enable a feature that needs it.

## Roadmap

Working today: the indicators, lookup links, logging single contacts, rig control, the
antenna switch, scanning the list, and the log export.

Still to come: filtering the list to new parks only, park-to-park and multi-operator
logging, custom log fields, an award progress panel, and rotator control.

## Documentation

- [docs/DESIGN.md](docs/DESIGN.md) — how it works and why it is built this way
- [docs/TESTING.md](docs/TESTING.md) — running the tests, and diagnosing a misbehaving install
- [docs/SPOT_HUNTED.md](docs/SPOT_HUNTED.md) — how a re-spot from the log form hides the spot
  on pota.app's own list, the way a re-spot through the site does

## Licence

[MIT](LICENSE) — use it, change it, redistribute it, keep the copyright notice.

The `src/lib/` modules are deliberately DOM-free and reusable on their own: the band
table, the POTA-mode-to-radio-mode mapping, the callsign and region parsing. Lifting any
of them into other amateur radio software is expressly fine.

## Credits

Developed with agentic coding assistance from Claude (Anthropic).
