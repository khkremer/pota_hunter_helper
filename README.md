# POTA Hunter Helper

An extension for Chromium-based browsers (Chrome, Vivaldi, Edge, Brave) for
[POTA.app](https://pota.app) that tunes your radio to a spot, logs the contact, re-spots
it, scans down the list, and switches your antenna.

This is an independent implementation. It is not derived from, affiliated with, or a
continuation of any earlier POTA browser extension.

## What it adds

pota.app already shows most of what a hunter wants at a glance: parks you have never
hunted, the activator's own comment, regions, and it hides a spot once you re-spot it.
The extension adds what it lacks, in all three views of the spot list (table, list and
cards):

| Control | What it does |
|---|---|
| `QSY` | Tunes your radio to the spot — or click the frequency itself, which stays in the same place on every row. |
| `LOG` | Logs the contact, and optionally re-spots it. |
| Row highlight | Click a spot to highlight it while you work it; tuning to it with `QSY` highlights it too. It follows the activation as the list re-sorts, and clears when you click it again or log the contact. |
| Scan | A floating panel that steps the radio down the list. |
| Antenna switch | A floating panel for a Node-RED antenna switch. |

Preferences take effect immediately, without reloading the page.

Before 2026-10, pota.app was a different site, and the extension also annotated each spot
with chips — new park, new region, band, time remaining, who spotted it, RBN signal
strength, lookup links. The new site covers most of that itself, so those were retired
with the old site; they remain in the git history, tagged `v0.6.0`.

## Install

1. Open the browser's extensions page (`chrome://extensions`; in Vivaldi
   `vivaldi://extensions`, in Edge `edge://extensions`) → enable **Developer mode**
2. **Load unpacked** → select this directory
3. Open <https://pota.app> and view the spot list

Preferences are on the extensions page → **Details** → **Extension options**.

## Signing in

There is nothing to enter. The extension reads the session pota.app already holds when
you are signed in, and uses it to re-spot and to fetch your hunter data (which parks and
regions you have worked, and the log export). The token is never stored, sent anywhere
but the POTA API, or logged.

Signed out, `QSY`, `LOG` and the scan keep working — the spot list is public — but
re-spotting does not.

## Logging and rig control

Both talk to a local connector — [**pota-connector**](https://github.com/khkremer/pota_connector), or anything serving the same
endpoints — which forwards contacts to your logging program and tunes your radio via
hamlib's `rigctl`.

Both are **off until you configure them**, and the browser asks permission for that one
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

The frequency itself does the same thing. It is in the same place on every row, and it is
what you are reading when you decide to tune, so it is the faster target once you're
working down the list.

**Two or more radios.** If your connector has more than one radio, a small **RIG** panel
on the spot list picks which one `QSY`, the frequency and the scan tune. Each radio can
have its own CW and data mode names in the options, the log form remembers transmit power
per radio, and a logged contact records the radio as ADIF `MY_RIG`.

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

A floating control on the spot list for a [Node-RED](https://nodered.org) flow that drives an
antenna switch — it reads `GET /antenna_status` and sets `POST /select_antenna`. Four
buttons: `All Off` and one per position, labelled and polled at an interval you set. One
position is on at a time. It sits bottom-right by default; drag the `ANT` handle to move
it, and the spot is remembered.

Off until you configure it, with the browser asking permission for the Node-RED address when
you switch it on. It polls for the real position rather than trusting its last write, so
throwing the switch elsewhere is reflected within one interval. If Node-RED is
unreachable the buttons strike through; if Node-RED answers but the switch itself does
not, they stay live but the control is marked.

## Scanning the list

A floating control that steps the radio down the spot list — tune, dwell, move on —
and loops at the end. It needs rig control (QSY) switched on.

**Start / Stop**, **Pause / Resume**, and **◀** which pauses and steps back one (wrapping
to the end from the first spot), so you can go back to a station you were too slow to
work. Dwell time is configurable, 2–60 seconds. The spot currently being tuned is marked
in the list and scrolled into view.

The scan follows the list as pota.app shows it, in whichever view, so pota.app's own
filters decide what is scanned: to scan only parks you still need, set **Filter & Sort →
Need/ATNO → Hunt Needed**.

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
- Permissions: `storage` and `scripting`, plus the POTA origins — `pota.app`, its API,
  and `next.pota.app`, where pota.app previews its next version (the extension runs on
  both). `scripting` is how it reads your current session from pota.app's own page and
  hides a spot you re-spotted, the way the site's own form does. The connector and
  Node-RED addresses are optional permissions, each requested when you enable a feature
  that needs it.

## Roadmap

Working today: logging single contacts, re-spotting, rig control, the row highlight,
scanning the list, the antenna switch, and the log export.

Still to come: park-to-park and multi-operator logging, custom log fields, an award
progress panel, and rotator control.

## Documentation

- [docs/DESIGN.md](docs/DESIGN.md) — how it works and why it is built this way
- [docs/TESTING.md](docs/TESTING.md) — running the tests, and diagnosing a misbehaving install
- [docs/SPOT_HUNTED.md](docs/SPOT_HUNTED.md) — how a re-spot from the log form hides the spot
  on pota.app's own list, the way a re-spot through the site does

## Licence

[MIT](LICENSE) — use it, change it, redistribute it, keep the copyright notice.

The `src/lib/` modules are deliberately DOM-free and reusable on their own: the band
table, the POTA-mode-to-radio-mode mapping, the connector and spot request builders. Lifting any
of them into other amateur radio software is expressly fine.

## Credits

Developed with agentic coding assistance from Claude (Anthropic).
