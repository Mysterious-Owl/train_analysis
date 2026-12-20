# Architecture: current state and proposed clean design

Reviewed 20 Dec 2026. Data sources and their terms are in [SOURCES.md](SOURCES.md).

## Current state

```
 Browser (web/app.js, ~1,450 lines)              Local server (tools/server.mjs)          Upstream
 ───────────────────────────────────             ───────────────────────────────          ────────
 timetable.js  (static, 3.8 MB)                  /api/health
 chart_log.js  (static, 20 sightings)            /api/stats
 localStorage: sightings, prefs                  /api/seats    ──cache 2 min, pacing──►   trainchartvacancy.com/api/seats.php
 memory: seats, charts, coaches, hunts,          /api/classes  ──cache 12 h (memory)──►   (same, asks for class FC)
         classes, routes, recent, stats          /api/chart/train ──cache 60 s──►         irctc.co.in/online-charts/api/trainComposition
                                                 /api/chart/coach ──cache 60 s──►         irctc.co.in/online-charts/api/coachComposition
                                                 logs/tcv-YYYY-MM-DD.log (append)
```

### Where data lives today

| Data | Where | Survives reload? | Survives server restart? | Shared across browsers? |
|---|---|---|---|---|
| Timetable (trains, stops, stations) | `web/data/timetable.js`, built from GTFS | yes | yes | yes (in repo) |
| Chart sightings, curated | `web/data/chart_log.js` | yes | yes | yes (in repo) |
| Chart sightings, fetched or added in app | browser `localStorage['trainChartPlanner.sightings']` | yes | yes | **no**, until exported by hand |
| Search preferences | `localStorage['trainChartPlanner.prefs']` and the URL hash | yes | yes | no |
| Seat availability answers | browser memory (`live.seats`, `live.routes`) and server memory (2 min) | **no** | **no** | no |
| Full chart answers (vacant berths per coach, 2nd chart, next charting station) | browser memory, server memory (60 s) | **no** | **no** | no |
| Berth-level coach answers | browser memory, server memory (60 s) | **no** | **no** | no |
| Classes a train runs | browser memory, server memory (12 h) | **no** | **no** | no |
| Recent-run chart lookups | browser memory (`live.recent`); the chart time itself goes to sightings | partly | partly | no |
| trainchartvacancy call log | `logs/tcv-*.log` (git-ignored) | yes | yes | no |
| IRCTC call log | none | — | — | — |
| Rate-limit state and pacing | server memory | — | **no** | — |

### API calls

| Our endpoint | Upstream call | Per | Retry / timeout | Cache | Logged |
|---|---|---|---|---|---|
| `GET /api/seats` | trainchartvacancy `seats.php` | train × from × to × date × class × quota | 2 tries, 10 s; pacing 0.6–6 s; cooldown on 429 | 2 min server; browser reuses any answer whose calendar covers the date | yes |
| `GET /api/classes` | trainchartvacancy `seats.php` with class FC | train | as above | 12 h, memory | yes |
| `POST /api/chart/train` | IRCTC `trainComposition` | train × boarding station × date | 8 tries × 2 s | 60 s | no |
| `POST /api/chart/coach` | IRCTC `coachComposition` | train × station × date × coach | 8 tries × 2 s | 60 s | no |
| `GET /api/stats`, `/api/health` | none | — | — | — | — |

What triggers calls in the app:

| Action | Calls |
|---|---|
| Seats on a train | 1 class lookup (once per train) + 1 seat call per ticked class it runs |
| Seat hunt | the above, plus about 6 options × classes not already available |
| Fetch chart | 1 `trainComposition`; if not prepared, up to 3 more for recent runs |
| Coach berths | 1 `coachComposition` per coach |
| Bulk buttons | the same, one train at a time; seat checks only for your date and the next day |

### Problems

1. **Fetched data is thrown away.** Every chart and availability answer is lost on reload, apart from the first-chart time. We can't look back at how availability changed or what a chart had, and we pay for the same calls again.
2. **Sightings are split three ways**: the repo file, each browser's storage, and manual Export/paste. A sighting found in one browser doesn't help another.
3. **Two caches for the same thing.** The browser and the server both cache seat answers, with different rules.
4. **Uneven treatment of the two sources.** trainchartvacancy has pacing, stats and a log; IRCTC has none.
5. **One 1,450-line `app.js`** mixes timetable loading, search, prediction, the live API client, state and rendering.

## Proposed design

```
 Browser                                   Local server                                    Upstream
 ───────                                   ────────────                                    ────────
 timetable.js (static)                     /api/* routes (thin)
 app split into modules:                     │
   data.js     timetable + stations          ├─ services/seats.js    ─┐
   search.js   direct, nearby, via, change   ├─ services/charts.js   ─┼─ upstream.js ──►  trainchartvacancy
   predict.js  chart prediction              ├─ services/classes.js  ─┤   one wrapper:     IRCTC online-charts
   api.js      calls /api, rate-limit UI     └─ services/sightings.js │   pacing, retry,
   ui/*.js     rendering per tab                       │              │   cooldown, cache,
                                                       ▼              │   log, stats
                                              data/app.db (SQLite) ◄──┘
                                              tables: sightings, seat_snapshots,
                                                      chart_snapshots, coach_snapshots,
                                                      train_classes, api_calls
                                              export → web/data/chart_log.js (for the static site)
```

### One local database: `data/app.db`

SQLite through Node's built-in `node:sqlite`, so there are still no dependencies. The file is git-ignored.

| Table | One row per | Main columns | Used for |
|---|---|---|---|
| `sightings` | train × boarding station × journey date | chart_station, first_chart_at, second_chart_at, source (repo / fetched / manual / recent-run) | predictions (replaces localStorage and the export step) |
| `chart_snapshots` | each successful `trainComposition` | train, board, jdate, remote, next_remote, chart_one, chart_two, vacant_by_class (JSON), raw (JSON), fetched_at | history of vacancies after charting |
| `coach_snapshots` | each `coachComposition` | train, board, jdate, coach, berths (JSON), fetched_at | berth detail later |
| `seat_snapshots` | each date in each seat answer | train, from, to, class, quota, date, status, status_code, fetched_at | availability trends; reused instead of re-calling while fresh |
| `train_classes` | train | classes (JSON), coaches, learned_at | no repeated class lookups after a restart |
| `api_calls` | each upstream call | source, endpoint, params, http_status, ms, attempt, rate_limited, at | the counter, rate-limit analysis (replaces `logs/*.log`) |

### Server

- **`upstream.js`**: one wrapper used for both sources, with per-source settings (pacing gap, concurrency, timeout, tries, cooldown on 429) and logging every attempt to `api_calls`. IRCTC gets the same stats and logging as trainchartvacancy.
- **Caching happens only on the server**, from the database: a seat answer is fresh for 2 minutes, and any stored calendar row for the same train, stations and class answers other dates. The browser cache goes away.
- **Sightings move to the server:** `GET/POST/DELETE /api/sightings`. Every fetched chart (including recent-run lookups) is written there automatically.
- **Export:** `GET /api/sightings/export` writes `web/data/chart_log.js`, so the static GitHub Pages version still gets the sightings.
- **`/api/stats`** covers both sources: calls today, in the last minute, rate-limit hits, and the current pacing gap.

### Browser

- Split `app.js` into the modules above. Same features, same look.
- With the server running, sightings come from `/api/sightings`. Without it (static site), from `chart_log.js` plus localStorage, as today.
- Keep only UI state in memory (open rows, tab, sort). Data comes from the server.

### Migration order

1. Add `data/app.db`, the `upstream.js` wrapper and the `api_calls` table, and log IRCTC calls too.
2. Store chart, coach and seat snapshots and train classes, and serve the caches from them.
3. Move sightings to the server, with a one-time import of this browser's localStorage and `chart_log.js`, and add the export.
4. Split `app.js` into modules.

Each step works on its own and can be committed separately.
