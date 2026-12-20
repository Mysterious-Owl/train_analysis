// Local data store for the Train Chart Planner: one SQLite file, data/app.db
// (Node's built-in node:sqlite, so still no dependencies). Everything fetched from
// upstream is kept and reused:
//
//   api_calls        every upstream call: source, endpoint, params, status, time, rate limit
//   seat_answers     latest seat answer per (train, from, to, class, quota, date asked)
//   seat_days        every date of every seat answer, kept as history for trends
//   train_classes    the classes each train runs
//   chart_snapshots  every trainComposition answer (chart times, vacant berths per coach)
//   coach_snapshots  every coachComposition answer (berths)
//   sightings        first-chart times used for predictions (seeded from web/data/chart_log.js)

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function openStore(file, chartLogFile) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    pragma journal_mode = wal;
    pragma busy_timeout = 3000;
    create table if not exists api_calls (
      id integer primary key, at integer not null, source text not null, endpoint text not null, params text,
      status integer, ok integer, ms integer, attempts integer, rate_limited integer default 0, error text);
    create index if not exists api_calls_at on api_calls (source, at);
    create table if not exists seat_answers (
      train text, frm text, to_stn text, cls text, quota text, req_date text, fetched_at integer, body text,
      primary key (train, frm, to_stn, cls, quota, req_date));
    create table if not exists seat_days (
      train text, frm text, to_stn text, cls text, quota text, date text, status text, status_code text, label text, fetched_at integer);
    create index if not exists seat_days_k on seat_days (train, frm, to_stn, cls, quota, date, fetched_at);
    create table if not exists train_classes (train text primary key, classes text, learned_at integer);
    create table if not exists chart_snapshots (
      id integer primary key, train text, board text, jdate text, prepared integer, remote text, next_remote text,
      chart_one text, chart_two text, vacant integer, body text, fetched_at integer);
    create index if not exists chart_k on chart_snapshots (train, board, jdate, fetched_at);
    create table if not exists coach_snapshots (
      id integer primary key, train text, board text, jdate text, coach text, cls text, body text, fetched_at integer);
    create index if not exists coach_k on coach_snapshots (train, board, jdate, coach, fetched_at);
    create table if not exists sightings (
      train text, board text, journey_date text, chart_stn text, chart text, chart_two text,
      source text, origin text, added_at integer, primary key (train, board, journey_date));
  `);

  const q = (sql) => db.prepare(sql);
  const now = () => Date.now();

  // ---------- api calls ----------
  const insCall = q(`insert into api_calls (at, source, endpoint, params, status, ok, ms, attempts, rate_limited, error)
                     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  function logCall(source, endpoint, params, r, rateLimited) {
    insCall.run(now(), source, endpoint, JSON.stringify(params), r.status ?? null, r.ok ? 1 : 0, r.ms ?? null,
                r.attempts ?? null, rateLimited ? 1 : 0, r.error ?? r.data?.message ?? null);
  }
  const countSince = q(`select source, count(*) n, sum(rate_limited) rl, sum(coalesce(attempts, 1)) tries from api_calls where at > ? group by source`);
  function callCounts() {
    const day = new Date(); day.setHours(0, 0, 0, 0);
    const pack = (rows) => Object.fromEntries(rows.map((r) => [r.source, { calls: r.n, tries: r.tries, rateLimited: r.rl }]));
    return { today: pack(countSince.all(day.getTime())), lastMinute: pack(countSince.all(now() - 60e3)) };
  }
  const storedCounts = q(`select (select count(*) from api_calls) calls, (select count(*) from seat_answers) seatAnswers,
    (select count(*) from seat_days) seatDays, (select count(*) from train_classes) trains,
    (select count(*) from chart_snapshots) charts, (select count(*) from coach_snapshots) coaches,
    (select count(*) from sightings) sightings`);

  // ---------- seats ----------
  const upSeat = q(`insert into seat_answers values (?, ?, ?, ?, ?, ?, ?, ?)
    on conflict (train, frm, to_stn, cls, quota, req_date) do update set fetched_at = excluded.fetched_at, body = excluded.body`);
  const insDay = q(`insert into seat_days values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  function saveSeats(p, r) {
    const t = now();
    upSeat.run(p.train, p.from, p.to, p.class, p.quota, p.date, t, JSON.stringify(r));
    for (const c of r.data?.data?.calendar || []) {
      insDay.run(p.train, p.from, p.to, p.class, p.quota, c.date, c.status ?? null, c.statusCode ?? null, c.label ?? null, t);
    }
  }
  // Latest stored answer for this train/stations/class/quota whose calendar includes `date`.
  const findSeat = q(`select body, fetched_at from seat_answers a
    where train = ? and frm = ? and to_stn = ? and cls = ? and quota = ? and fetched_at > ?
      and exists (select 1 from json_each(a.body, '$.data.data.calendar') e where json_extract(e.value, '$.date') = ?)
    order by fetched_at desc limit 1`);
  function seatAnswer(p, maxAgeMs) {
    const row = findSeat.get(p.train, p.from, p.to, p.class, p.quota, now() - maxAgeMs, p.date);
    return row ? { ...JSON.parse(row.body), cached: true, fetchedAt: row.fetched_at } : null;
  }

  // ---------- classes ----------
  const upCls = q(`insert into train_classes values (?, ?, ?) on conflict (train) do update set classes = excluded.classes, learned_at = excluded.learned_at`);
  const getCls = q(`select classes, learned_at from train_classes where train = ?`);
  function saveClasses(train, list) { upCls.run(train, JSON.stringify(list), now()); }
  function classes(train, maxAgeMs) {
    const row = getCls.get(train);
    return row && now() - row.learned_at < maxAgeMs ? JSON.parse(row.classes) : null;
  }

  // ---------- charts ----------
  const insChart = q(`insert into chart_snapshots (train, board, jdate, prepared, remote, next_remote, chart_one, chart_two, vacant, body, fetched_at)
                      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  function saveChart(p, r) {
    const d = r.data || {};
    const vacant = (d.cdd || []).reduce((n, c) => n + (c.vacantBerths > 0 ? c.vacantBerths : 0), 0);
    insChart.run(p.trainNo, p.boardingStation, p.jDate, d.chartOneDate ? 1 : 0, d.remote ?? null, d.nextRemote ?? null,
                 d.chartOneDate ?? null, d.chartTwoDate ?? null, vacant, JSON.stringify(r), now());
    if (d.chartOneDate) {
      addSighting({ train: p.trainNo, board: p.boardingStation, journeyDate: p.jDate, chartStn: d.remote || p.boardingStation,
                    chart: d.chartOneDate.slice(0, 16), chartTwo: d.chartTwoDate ? d.chartTwoDate.slice(0, 16) : null,
                    source: 'IRCTC online-charts (fetched)', origin: 'fetched' });
    }
  }
  const findChart = q(`select body, fetched_at from chart_snapshots where train = ? and board = ? and jdate = ? and fetched_at > ? order by fetched_at desc limit 1`);
  function chart(p, maxAgeMs) {
    const row = findChart.get(p.trainNo, p.boardingStation, p.jDate, now() - maxAgeMs);
    return row ? { ...JSON.parse(row.body), cached: true, fetchedAt: row.fetched_at } : null;
  }

  // ---------- coaches ----------
  const insCoach = q(`insert into coach_snapshots (train, board, jdate, coach, cls, body, fetched_at) values (?, ?, ?, ?, ?, ?, ?)`);
  const findCoach = q(`select body, fetched_at from coach_snapshots where train = ? and board = ? and jdate = ? and coach = ? and fetched_at > ? order by fetched_at desc limit 1`);
  function saveCoach(p, r) { insCoach.run(p.trainNo, p.boardingStation, p.jDate, p.coach, p.cls, JSON.stringify(r), now()); }
  function coach(p, maxAgeMs) {
    const row = findCoach.get(p.trainNo, p.boardingStation, p.jDate, p.coach, now() - maxAgeMs);
    return row ? { ...JSON.parse(row.body), cached: true, fetchedAt: row.fetched_at } : null;
  }

  // ---------- sightings ----------
  const insSight = q(`insert into sightings values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (train, board, journey_date) do nothing`);
  const setTwo = q(`update sightings set chart_two = ? where train = ? and board = ? and journey_date = ? and chart_two is null`);
  function addSighting(s) {
    const r = insSight.run(s.train, s.board, s.journeyDate, s.chartStn, s.chart, s.chartTwo ?? null, s.source ?? '', s.origin ?? 'manual', now());
    if (!r.changes && s.chartTwo) setTwo.run(s.chartTwo, s.train, s.board, s.journeyDate);
    return r.changes > 0;
  }
  const allSight = q(`select train, board, journey_date journeyDate, chart_stn chartStn, chart, chart_two chartTwo, source, origin from sightings order by journey_date, train`);
  const delSight = q(`delete from sightings where train = ? and board = ? and journey_date = ? and origin != 'repo'`);
  function sightings() { return allSight.all(); }
  function deleteSighting(train, board, jd) { return delSight.run(train, board, jd).changes > 0; }

  // Seed from the repo file; entries already there are left alone.
  function importChartLog() {
    let added = 0;
    try {
      const text = readFileSync(chartLogFile, 'utf8');
      const list = JSON.parse(text.slice(text.indexOf('[', text.indexOf('CHART_LOG')), text.lastIndexOf(']') + 1));
      for (const s of list) if (addSighting({ ...s, origin: 'repo' })) added++;
    } catch (e) { console.log('could not read chart log:', e.message); }
    return added;
  }
  // Write every sighting back to the repo file, for the static site and for git.
  function exportChartLog() {
    const text = readFileSync(chartLogFile, 'utf8');
    const head = text.slice(0, text.indexOf('window.CHART_LOG'));
    const rows = sightings().map((s) => '  ' + JSON.stringify({ train: s.train, board: s.board, chartStn: s.chartStn, journeyDate: s.journeyDate,
      chart: s.chart, ...(s.chartTwo ? { chartTwo: s.chartTwo } : {}), source: s.source }));
    writeFileSync(chartLogFile, head + 'window.CHART_LOG = [\n' + rows.join(',\n') + '\n];\n');
    db.exec(`update sightings set origin = 'repo'`);
    return rows.length;
  }

  return { db, logCall, callCounts, storedCounts: () => storedCounts.get(), saveSeats, seatAnswer, saveClasses, classes,
           saveChart, chart, saveCoach, coach, addSighting, sightings, deleteSighting, importChartLog, exportChartLog };
}
