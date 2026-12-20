# Architecture

How the app is put together: where data comes from, where it is stored and how it is reused. Data sources and their terms are in [SOURCES.md](SOURCES.md).

```
 Browser (web/)                                Local server (tools/)                         Upstream
 ──────────────                                ─────────────────────                         ────────
 data/timetable.js  (static, GTFS build)       server.mjs  /api/* routes
 data/chart_log.js  (static sightings)           │
 js/*.js            (the app, plain scripts)     ├─ seats()  pacing, cooldown on 429 ──────►  trainchartvacancy.com/api/seats.php
                                                 ├─ irctc()  2 s timeout × 8 tries ───────►  irctc.co.in/online-charts/api/…
                                                 │
                                                 └─ store.mjs ──► data/app.db (SQLite, git-ignored)
                                                                  logs/api-YYYY-MM-DD.log
                                                 export ──► web/data/chart_log.js
```

Without the server (opening `web/index.html` directly, or GitHub Pages) the app still searches the timetable and predicts charts from `chart_log.js`; sightings added there are kept in the browser's localStorage.

## Browser: `web/js/`

Plain scripts loaded in order by `index.html` (no build step; they also work from `file://`). They share one global scope, so later files use what earlier ones define.

| File | What it does |
|---|---|
| `util.js` | Constants, `$`, text and time helpers. Time model: an "abs" time is minutes since 1970-01-01 00:00 IST; a run leaving its origin on day `o` is at `o * 1440 + t`. |
| `data.js` | Indexes over `window.TIMETABLE`, running days, station lookup, nearby stations (by road and by train). |
| `sightings.js` | Logged chart sightings (server store, or `chart_log.js` + localStorage) and the chart time prediction. |
| `search.js` | Direct trains, one-change journeys, via suggestions. |
| `live.js` | Calls to the local server, the rate-limit countdown, call stats. |
| `seats.js` | Classes, the seat-check window (search date and the next day), ticket status, the seat hunt. |
| `charts.js` | IRCTC charts, learning from a recent run, coach berths, vacancy, the full chart (berth fit and hop plan). |
| `form.js` | UI state, the search form and URL hash, running a search, nearby chips. |
| `render.js` | Trains tab: summary, rows, train detail. |
| `views.js` | Via, Chart watch and Chart log tabs; berth tables and the full chart view. |
| `main.js` | Bulk jobs, tabs, event wiring, startup. |

The browser keeps answers in memory for the session (`live.*`), and one seat answer covers every date in its calendar (`live.routes`). Everything durable is on the server.

## Server: `tools/server.mjs` and `tools/store.mjs`

Node 22.5+ (uses the built-in `node:sqlite`), no dependencies.

| Endpoint | Reuse rule | Upstream |
|---|---|---|
| `GET /api/seats` | A stored answer younger than 5 min whose calendar includes the date is returned without a call. If upstream fails, an answer up to 24 h old is returned marked `stale`. | trainchartvacancy |
| `GET /api/classes` | Stored per train for 30 days. Learned from any "class not available" answer. | trainchartvacancy (asks for class FC) |
| `POST /api/chart/train` | Latest stored chart: 60 s if prepared, 3 min if not yet; up to 24 h as a stale fallback. A prepared chart is also saved as a sighting. | IRCTC trainComposition |
| `POST /api/chart/coach` | 60 s; 24 h stale fallback. | IRCTC coachComposition |
| `GET/POST/DELETE /api/sightings` | The sightings table (seeded from `chart_log.js` at start). | none |
| `POST /api/sightings/export` | Writes all sightings to `web/data/chart_log.js` for the static site. | none |
| `GET /api/stats` | Calls today and in the last minute per source, rate-limit hits, pacing gap, stored row counts. | none |

trainchartvacancy calls are paced (0.6 s gap, growing ×1.6 after each 429 up to 6 s, easing back on success) and wait out the `retryAfter` cooldown.

### `data/app.db`

| Table | One row per | Used for |
|---|---|---|
| `api_calls` | upstream call (both sources) | stats, rate-limit analysis; also appended to `logs/api-*.log` |
| `seat_answers` | train × from × to × class × quota × asked date (latest body) | serving seats again |
| `seat_days` | each date in each seat answer, every time it is fetched | availability history |
| `train_classes` | train | which classes to check |
| `chart_snapshots` | each trainComposition answer | serving charts again, vacancy history |
| `coach_snapshots` | each coachComposition answer | serving berths again |
| `sightings` | train × boarding station × journey date | predictions; `origin` is `repo`, `fetched` or `manual` |

## Not yet done

- Charting stations beyond `remote` / `nextRemote` from IRCTC: indiarailinfo.com refuses automated requests (403) and RailYatri doesn't show charting data, so there is no second source.
