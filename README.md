# Pota Hunter Helper

A Chrome extension that annotates the [POTA.app](https://pota.app) spot list with the
information a hunter needs at a glance — which parks, locations and bands are still
needed, and which contacts would not count.

**Status: stage 1, walking skeleton.** It matches live spot-feed records to rendered
rows and shows a diagnostic badge. No authentication, no logging, no rig control yet.

This is an independent implementation. It is not derived from, affiliated with, or a
continuation of any earlier POTA browser extension.

## Install (unpacked)

1. `chrome://extensions` → enable **Developer mode**
2. **Load unpacked** → select this directory
3. Open <https://pota.app> and view the spot list

Each row gains a badge reading `#<spotId> ×<spots> <minutes>m`, with the matched feed
record in its tooltip.

## What stage 1 is for

To retire the riskiest assumption in the design before anything is built on it.

The site reuses row elements and mutates their content in place. A row that showed one
activation moments ago may now show another — no element replaced, no user action, since
the list sorts by most-recent spot and re-spots arrive continuously. So the presence of
an annotation never proves it is still correct.

The skeleton therefore treats the **feed** as the source of truth and the DOM purely as
a place to draw. It matches on `activator + reference`, verified unique across the live
feed, and deliberately never reads frequency from the page — that field is user-entered
and drifts by ±100 Hz on RBN-fed spots.

### Soak test

Leave the spot list open for twenty minutes, doing nothing, then in the page console:

```js
PHH_STATS()
// { passes, annotated, skipped, unmatched, mismatched, spots, layout }
```

- **`mismatched` must stay 0.** Anything else means a matched feed record disagreed with
  the callsign the row displays — the matching rule is wrong. Details are logged as
  errors.
- **`unmatched`** counts rows with no feed record. A small number is expected (the feed
  is cached for 20 s, so the page can render a spot before the extension sees it).
  A large or growing number means extraction is failing.
- **`skipped`** should dominate `annotated` once warm — that is the identity-stamp
  optimization working rather than re-annotating unchanged rows.

## Layout support

Both of the site's layouts are handled by adapters in `src/content/adapters.js`, the
only module that knows anything about page markup. An adapter yields just
`{ activator, reference }` per row; every other field comes from the feed.

The tabular layout is the one being built against; the card adapter needs verification.

## Structure

```
manifest.json              MV3, minimal permissions - pota.app and its API only
src/background.js          service worker; owns all network access
src/content/adapters.js    the only module aware of page markup
src/content/main.js        matching, annotation, mutation handling
src/content/styles.css
```

Network requests are issued from the service worker, where host permissions exempt them
from page CORS and responses can actually be read.

## Roadmap

1. **Walking skeleton** ← here
2. Public-data features — display controls, filtering, external links
3. Authentication, then needed-park and needed-location indicators
4. Logging via a local proxy
5. Rig control
6. Award progress panel, exports, remaining indicators
7. Rotator

Stages 1–3 constitute a usable tool for a hunter.
