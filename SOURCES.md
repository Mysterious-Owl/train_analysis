# Data sources

Every outside source this project uses or has evaluated: what it gives, how we access it, and its limits. Add new sources here when you start using or testing one.

Last reviewed: 20 Dec 2026.

## In use

| Source | What we take from it | How | Licence / terms |
|---|---|---|---|
| [Neo2308/indianrailways-gtfs](https://github.com/Neo2308/indianrailways-gtfs) | Timetable: all trains, stops, running days, station coordinates | `tools/build_timetable.py` → `web/data/timetable.js` | See repo |
| [IRCTC online charts](https://www.irctc.co.in/online-charts/) | Live chart status, charting station, first/second chart time, coach vacancies | `tools/server.mjs` → `POST /api/chart/train`, `/api/chart/coach` | Official IRCTC site; unofficial use of its internal API |
| [trainchartvacancy.com](https://trainchartvacancy.com) | Seat availability calendar per train, class and quota | `tools/server.mjs` → `GET /api/seats` | Third-party site; unofficial use |
| Our own chart sightings | First-chart times seen on IRCTC (Nov trip + screenshots) | `web/data/chart_log.js`, plus in-browser sightings | Ours |
| [archive/2026-11-gwl-bpl/](archive/2026-11-gwl-bpl/) | Original GWL → BPL analysis, source of the first 16 sightings | Copied into `chart_log.js` | Ours |

### Neo2308/indianrailways-gtfs
- GTFS feed built from the UMANG/NTES API. Clone checked: commit `b340b70`, feed version 2026-08-30, valid to 30 Sep 2026.
- About 10,600 trains and 8,550 stations after our build.
- Gaps: about 154 `service_id`s are missing from `calendar.txt` (we parse running days from the id); specials introduced after August are missing; some trains have calendars that end early (e.g. 12920, 12138).
- Refreshing needs the repo's Go fetcher with an `X_API_KEY` for UMANG and takes about 20 h at its built-in throttle, so we use the published feed.

### IRCTC online charts
- Endpoints: `.../online-charts/api/trainComposition` and `.../api/coachComposition`.
- Akamai protection stalls Python and curl; Node's `fetch` works. Responses often don't arrive, so the server retries with a 2 s timeout, up to 8 tries.
- The chart depends on the boarding station's charting point (`remote`), e.g. 12628 from NDLS charts at NDLS, from GWL at AGC.
- Not callable from a browser (no CORS), so it needs the local server.

### trainchartvacancy.com
- `seats.php` returns `{ok, data:{calendar:[{date,status,statusCode,label}]}}`.
- Not callable from a browser (no CORS), so it needs the local server.

## Evaluated

### [Loko API](https://loko.devh.in/docs) — useful, not wired in yet
- Free public API at `https://lokox.devh.in`, no key, **CORS enabled**, so it works from a static site (GitHub Pages) without our server.
- Has: live running status (`POST /api/v1/train/live/status`), train and station schedules, trains between stations (`POST /api/v1/search/route`), station search and coordinates, delay history (`/api/v1/train/:no/delays`), cancellations/diversions/reschedules (`GET /api/v1/live/exceptions`), PNR status, route GeoJSON.
- Does **not** have seat availability or chart/coach composition.
- Limits: 4 requests/s per IP per path. Terms ask for use only when a person is acting (no scraping, bulk downloads or server-side automation without contacting them).
- Upstream source isn't stated; not affiliated with Indian Railways as far as the docs say. Treat data as unofficial.
- Possible uses: live delay on each result, flag cancelled/diverted runs, fresher timetable than the GTFS feed for trains after Sep 2026.

### [pjay-in/indian-railways-delays](https://huggingface.co/datasets/pjay-in/indian-railways-delays) — useful, not wired in yet
- Hugging Face dataset, **CC BY 4.0** (credit required). Parquet, one row per stop of each run, timestamps in IST.
- Config `2026-10-10_` (default): collected from NTES after each run finishes, one file per day, about 1.5 MB, added daily (latest checked: 2026-12-19, about 162k rows, 8,000 trains). Columns flag whether each actual time was reported or estimated by NTES (`arrival_reported`, `run_quality`).
- Config `2025-02-08_2026-02-07`: converted from a Kaggle dataset (MIT, rxydenxd); upstream unknown, only clean runs kept, cancelled runs absent.
- Checked against our trains on 17–18 Dec: 12628 reached GWL 6 min late and BPL 9 min late; 11058 reached BPL 100 min late.
- Possible uses: typical delay at the boarding and destination stations (median and p90 per train), "usually on time" badges, and checking whether chart time follows actual arrival at the charting station.

### [datameet/railways](https://github.com/datameet/railways) — not useful
- `stations.json` (GeoJSON with state, zone, address), `trains.json` (route lines, classes), `schedules.json` (82 MB). CC0.
- Last updated **Aug 2016**, so the timetable is badly out of date. Only possible use: filling station coordinates or state/zone where the GTFS feed lacks them.
