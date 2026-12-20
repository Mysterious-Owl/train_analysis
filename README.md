# Train Chart Planner

Find every Indian Railways train between two stations on any date, and see when each train's first reservation chart is likely to come out. Use it to book the moment a chart is published.

Run `node tools/server.mjs` and open http://localhost:8787/. That turns on live seat availability and IRCTC charts. Opening `web/index.html` directly also works, but only with timetable search and chart predictions.

## What it does

- **Search** any station pair (by code or name) on a date, over a 6–48 hour window, with an optional "arrive by" time.
- **Nearby stations** on both ends, shown as chips with how many trains in the search stop there (tap one to leave it out):
  - *By road*: any station within the chosen radius (up to 50 km), no train link needed.
  - *By train*: major stations (60+ trains stop there) further away that a direct train links within 1–3 h, e.g. MRA, DHO, VGLJ and AGC for GWL. Up to 8 per end.
- **Via suggestions**: major stations the direct trains pass, about one per 70 km of route (4–12). Picking one keeps only trains through it, changes only there, and splits tickets there.
- **Seat hunt** (live): for each train, checks your ticket plus nearby boarding/alighting stations, a ticket from the train's origin or to its terminus, the whole route, and split tickets at up to three stops in between (your Via first, then suggested vias, then the busiest). Each is a different quota pool; the best one is marked. "Seat hunt all" runs it for every train, one at a time.
- **Classes**: tick the classes you want (all by default). With several ticked, each train is checked in the ticked classes it actually runs, learned from trainchartvacancy.com once per train; with one ticked, only that class is asked for. Trains without any of them say so.
- **Seat checks for your date and the next day**: any date can be searched, but availability is fetched only for trains leaving on that date or the day after (a 36–48 h window shows the rest without seats). One answer covers about two weeks of dates, so another date for the same train, stations and class is shown without a new call.
- **Rate limits**: if trainchartvacancy.com answers HTTP 429, its message is shown with a countdown, and seat checks pause and retry by themselves.
- **Via a change**: journeys with one change of train, with each leg's seats and chart time. Set **Via** to change only at one station, and **Change time** for the allowed wait.
- **Predict the first chart** for each train:
  - **seen**: based on the median gap in charts you've logged for that train, before it reaches its charting station.
  - **est.**: rule of thumb when a train has no sightings yet. If you board where the train starts, the chart comes 8h before departure, or at 21:00 the previous evening for departures between 05:00 and 14:00. Otherwise it's about 9h45m before your boarding station.
- **Learn from a recent run**: when your date's chart isn't prepared yet, the app fetches the same train's chart from the same boarding station for the nearest run that should already be charted (tomorrow, today or yesterday, only on days it runs there). The first prepared chart is logged as a sighting, so the prediction switches from est. to seen with the real charting station. "Learn chart times" does this for every train that only has an estimate.
- **Full chart**: once a train's chart is out, **Load full chart** fetches every coach's berths and draws a berth map. It lists berths free for your whole trip, berths free for part of it (grouped by the stretch they cover), and a **hop plan**: the fewest berth changes that cover the trip from vacant stretches.
- **Watch order**: sort by chart time to see which charts to check next.
- **Chart log**: with the server running, sightings are stored in `data/app.db`, and every fetched chart is added automatically. **Export** writes them to `web/data/chart_log.js` for the static site. Without the server, sightings you add are saved in your browser.
- **Stored data**: the server keeps every answer it fetches (seats, classes, charts, coaches) and logs every call in `data/app.db` and `logs/api-*.log`. Recent answers are reused without calling the sites again, and older ones are shown if a site doesn't answer. See [ARCHITECTURE.md](ARCHITECTURE.md).

The search keeps its settings in the URL, e.g. `index.html#from=GWL&to=BPL&date=2026-12-21&after=16:00&win=12&near=10`.

## Files

| Path | What |
|---|---|
| `web/index.html`, `web/js/*.js`, `web/style.css` | The app (see [ARCHITECTURE.md](ARCHITECTURE.md)) |
| `web/data/timetable.js` | Generated timetable (all trains and stops). Don't edit by hand |
| `web/data/chart_log.js` | First-chart sightings. Add new ones here |
| `tools/build_timetable.py` | Builds `timetable.js` from the GTFS feed |
| `archive/2026-11-gwl-bpl/` | The original 15–16 Nov 2026 GWL → BPL page |
| `SOURCES.md` | Every data source used or evaluated, with licences and limits |

## Updating the timetable

The timetable comes from [Neo2308/indianrailways-gtfs](https://github.com/Neo2308/indianrailways-gtfs):

```sh
git clone --depth 1 https://github.com/Neo2308/indianrailways-gtfs
python tools/build_timetable.py            # reads indianrailways-gtfs/gtfs/gtfs
```

Known limits of the feed (version 2026-08-30):
- It is dated up to 30 Sep 2026. For later dates, regular trains are assumed to keep their schedule and are marked ⚠. Special trains (numbers starting with 0) stop at their end date, and newer specials are missing.
- About 200 trains reference calendar entries missing from `calendar.txt`. The build reads their running days from the service id instead, e.g. `Tue-Fri-Sat_20260722-20270830`.

Confirm timings on NTES before you rely on them.

## Adding chart sightings

Open the train's chart at irctc.co.in/online-charts. Copy these from the blue bar at the top: train number, journey date, boarding station, charting station and first chart creation time. Add them through the app's **Add a sighting** form. With the server running, **Export** writes them to `web/data/chart_log.js`; without it, **Export** gives lines to paste into that file.
