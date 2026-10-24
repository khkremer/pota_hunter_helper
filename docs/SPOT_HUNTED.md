# A second "hunted" signal, and how respotting actually clears it

Found while building `pota_proxy` (a separate mobile viewer for this same spot list). The part
that matters is now implemented here — see **What this extension does** below. The working
reference implementation is `pota_proxy/lib/potaApi.js` (`markSessionHunted`,
`getSessionOptimistic`, `fetchSpotHunted`), `lib/spot.js`, and the `/api/spots` / `/api/respot`
handlers in `pota_proxy/server.js`. Revised once already: the first version of this document
recommended re-fetching `GET /spot/hunted/{callsign}` right after a respot as the mechanism —
that turned out to be wrong. Read on for what actually makes a row disappear.

## Today's site: the same action on a Pinia store

Since 2026-10 pota.app is a Vue 3 / Pinia site (first served as the next.pota.app beta),
and the mechanism carried over: its spot form calls `addHunted` on its Pinia `spots`
store after a successful `POST /spot`, with the same `{activator, reference, mode,
frequency}` payload. The action derives the band from the frequency against the site's
own band table, and adds `{activator, reference, band, mode}` to the store's `hunted`
list unless it is already there (checked in the bundle, 2026-10-24):

```js
addHunted(e) {
  const band = /* e.frequency / 1e3 against the site's band table, upper-cased; "Other" if none */;
  const r = Array.from(this.hunted);
  r.some(d => d.activator === e.activator && d.reference === e.reference
            && d.band === band && d.mode === e.mode)
    || (r.push({ activator: e.activator, reference: e.reference, band, mode: e.mode }),
        this.setHunted(r));
}
```

The rest of this document describes how it was found, on the previous site, where the
same action lived in a Vuex store.

## The two things the previous pota.app did after a successful respot

Its spot-dialog `save()` method (`js/app.<hash>.js`, search for `"/spot"`):

```js
save() {
  const e = { activator, spotter, frequency, reference, mode, source: "Web", comments };
  axios.post("https://api.pota.app/spot", e).then((o) => {
    this.$store.commit("SET_SPOTS", o.data);      // refresh the list from the POST's own reply
    this.$store.dispatch("addHunted", e);          // mark it hunted LOCALLY, right now
  });
}
```

**`addHunted` is a pure client-side, in-memory Vuex mutation** — it derives the band from the
posted frequency and pushes `{activator, reference, band, mode}` straight into the store's own
`hunted` array, synchronously, before any network round trip could possibly confirm it server
side:

```js
addHunted(t, e) {
  const band = /* derived from e.frequency against the adif band table */;
  if (!hunted.some(h => h.activator == e.activator && h.reference == e.reference
                      && h.band == band && h.mode == e.mode)) {
    hunted.push({ activator: e.activator, reference: e.reference, band, mode: e.mode });
  }
}
```

**This is what makes the row disappear instantly** — not a fast follow-up fetch of anything.
There is a real endpoint that carries the same information server-side —

```
GET https://api.pota.app/spot/hunted/{callsign}
```

— public, no `authorization` header, confirmed live (`curl -s
https://api.pota.app/spot/hunted/N0CALL` → `[{"activator":"W1AW","reference":"US-0001",
"mode":"CW","band":"40m"}, ...]`, note `band` comes back **lower-case**, unlike
`src/lib/bands.js`'s output) — but pota.app's own client only polls it every **600 seconds**
(its `refreshHuntedCountdown` timer; `GET /v1/spots` itself is polled every **60 seconds**, both
read directly out of the bundle rather than assumed). If the disappearing behavior depended on
that endpoint, it would take up to ten minutes, not be instant. **The endpoint is evidence the
mark exists server-side too; it is not the mechanism the UI relies on.** The first version of
this document got that backwards.

## How this differs from what the extension already uses

`src/lib/hunted.js` and `background.js` already fetch two endpoints, both **authenticated** and
both **slow-moving**: `/user/stats/hunter/park` and `/user/award/progress/hunter/allrefs`, cached
for `HUNTED_TTL_MS` (12 hours) because they reflect the full career award pipeline.

This is a third, different thing: a **local, optimistic, session-scoped** mark keyed on
`activator + reference + band + mode` (not just the park), set the instant your own respot
succeeds, with no server round trip needed to confirm it. **Respotting is the trigger, not a
confirmed QSO** — this reflects "I interacted with this spot," matching pota.app's own semantics
exactly, but worth surfacing wherever it's used so it doesn't read as equivalent to the
award-tracked hunter log the extension downloads.

## What this extension does

The smallest version that works: after `respot()` in `background.js` gets `state ===
'spotted'`, `markHuntedOnPage()` injects into the tab the request came from (`world: 'MAIN'`,
via the `scripting` permission) and calls pota.app's **own** `addHunted` action with the
posted `{activator, reference, mode, frequency}`. pota.app's store then derives the band and
hides the row exactly as its own spot form would.

- It reaches into pota.app's internals
  (`#app.__vue_app__.config.globalProperties.$pinia._s.get('spots')`), which are not an
  API. Both sides swallow failure: if the site changes, rows simply stop disappearing and
  the respot result is unaffected. (On the previous site it dispatched the Vuex action on
  `#app.__vue__.$store` instead.)
- Not every time, observed in use. Known gaps: a respot whose reply was lost and was only
  confirmed afterwards from the feed (`confirmSpot`) is not marked, and the options-page
  self-test has no tab to mark.
- The mark lives in the page's memory, so it resets on reload — the same as pota.app's own.

## Fuller integration (not done)

The design originally proposed — kept for if the in-page dispatch stops being good enough:

- A new pure module (`src/lib/sessionHunted.js`, DOM-free like the rest of `src/lib/`): a
  matcher `isSessionHunted({activator, reference, band, mode}, sessionHuntedSet)` and a key
  builder, keying on the same four upper-cased fields pota.app itself uses.
- `background.js`: a plain in-memory `Map`/`Set` (not `chrome.storage` — this should reset when
  the worker does, the same way pota.app's own copy resets on a page reload) holding marks for
  the signed-in callsign.
- `respot()` in `background.js`: on `state === 'spotted'`, call the mark function with the
  posted `{activator, reference, mode}` and the band derived via `PHH_BANDS.bandFor(frequency)` —
  **before** worrying about anything server-side. This is the whole fix; everything else here is
  secondary.
- Optionally, also fetch `GET /spot/hunted/{callsign}` (public, no token) on the existing
  `requestHunted()` cadence, purely as a backstop that survives a worker restart — pota_proxy
  does this too (`fetchSpotHunted`, cached 600s to match the site's own polling), but it is not
  load-bearing for the instant-disappear behavior.

## Reproducing this if pota.app's bundle changes

The hashes in the script names change on every deploy. To relocate this logic: fetch
`https://pota.app/`, take the `assets/index-<hash>.js` URL from its `<script>` tag, and
search it for `addHunted(` (the store action) and `"spots"` (the store's definition). The
spot form itself is in a lazily loaded chunk (`assets/SpotForm-<hash>.js`), named in the
index bundle's import map.

On the previous site the bundle was `js/app.<hash>.js`; the search terms were `"/spot"`
(the dialog's `save()`), `addHunted:` (the mutation) and
`refreshCountdown`/`refreshHuntedCountdown` (the polling cadence).
