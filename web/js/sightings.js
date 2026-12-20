/* Train Chart Planner: Logged first-chart sightings (server store, or chart_log.js + this browser) and chart time prediction. */
'use strict';

var REPO_LOG = window.CHART_LOG || [];

// ---------- chart log ----------
function localLog() { try { return JSON.parse(localStorage.getItem(LOCAL_KEY) || '[]'); } catch (e) { return []; } }
function saveLocal(list) { localStorage.setItem(LOCAL_KEY, JSON.stringify(list)); }
// With the local server, sightings live in data/app.db (GET /api/sightings), seeded from
// chart_log.js; fetched charts are added there automatically. Without it (static site),
// they come from chart_log.js plus this browser's own additions.
var SERVER_LOG = null;
function allLog() {
  if (SERVER_LOG) return SERVER_LOG.map(function (s) { return Object.assign({ local: false, server: true }, s); });
  return REPO_LOG.map(function (s) { return Object.assign({ local: false }, s); })
    .concat(localLog().map(function (s, i) { return Object.assign({ local: true, li: i }, s); }));
}
function sightTag(s) {
  if (s.local) return '<span class="tag browser" title="Saved only in this browser">BROWSER</span>';
  if (s.server && s.origin !== 'repo') return '<span class="tag browser" title="Stored in data/app.db; Export writes it to web/data/chart_log.js">NEW</span>';
  return '';
}
function loadSightings() {
  return fetch('/api/sightings').then(function (r) { return r.json(); }).then(function (d) {
    if (d.ok) { SERVER_LOG = d.sightings; refreshLog(); }
  }).catch(function () {});
}
// One-time move of sightings saved in this browser into the server's store.
function migrateLocal() {
  var list = localLog();
  if (!list.length) return Promise.resolve();
  return Promise.all(list.map(function (x) {
    return api('/api/sightings', Object.assign({}, x, { origin: /fetched/i.test(x.source || '') ? 'fetched' : 'manual' }));
  })).then(function (res) {
    if (res.every(function (r) { return r.ok; })) localStorage.removeItem(LOCAL_KEY);
  });
}
var LOG = allLog();

// Reference time on the timetable for "reaching" position pos: origin departure, else arrival.
function refMin(t, pos) { return pos === 0 ? t.dep[0] : t.arr[pos]; }

// Work out where a sighting sits on the train's timetable and its gap.
function analyse(s) {
  var t = byNo[s.train];
  if (!t) return { ok: false, why: 'train not in timetable' };
  var bs = byCode[s.board], cs = byCode[s.chartStn];
  var bp = bs ? t.stops.indexOf(bs.i) : -1;
  if (bp < 0) return { ok: false, why: s.board + ' not on this train\'s route' };
  var cp = cs ? t.stops.indexOf(cs.i) : -1;
  var boardAbs = dayOf(s.journeyDate) * DAY + (t.dep[bp] % DAY);
  var o = (boardAbs - t.dep[bp]) / DAY;
  var chartAbs = parseDT(s.chart);
  var ref = cp >= 0 ? o * DAY + refMin(t, cp) : boardAbs;
  return { ok: true, t: t, bp: bp, cp: cp, o: o, chartAbs: chartAbs, gap: ref - chartAbs };
}

function median(xs) {
  var a = xs.slice().sort(function (x, y) { return x - y; }), m = a.length >> 1;
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
}

// Predict the first chart for train t, boarding at position p, on the run leaving its origin on day o.
function predict(t, p, o) {
  var board = stations[t.stops[p]].code;
  var seen = LOG.filter(function (s) { return s.train === t.no; }).map(function (s) {
    return { s: s, a: analyse(s) };
  }).filter(function (x) {
    if (!x.a.ok) return false;
    if (x.a.cp >= 0) return x.a.cp <= p;            // chart made at or before our boarding station
    return x.s.board === board;                     // charting stn unknown on route: same boarding stn only
  });
  if (seen.length) {
    var same = seen.filter(function (x) { return x.s.board === board; });
    if (same.length) seen = same;
    seen.sort(function (x, y) { return x.a.chartAbs - y.a.chartAbs; });
    var stn = seen[seen.length - 1].s.chartStn;     // most recent sighting decides the charting station
    var group = seen.filter(function (x) { return x.s.chartStn === stn; });
    var gaps = group.map(function (x) { return x.a.gap; });
    var cp = group[0].a.cp;
    var ref = cp >= 0 ? o * DAY + refMin(t, cp) : o * DAY + t.dep[p];
    return { abs: ref - median(gaps), basis: 'seen', n: group.length, stn: stn,
             lo: ref - Math.max.apply(null, gaps), hi: ref - Math.min.apply(null, gaps) };
  }
  if (p === 0) {
    var dep = o * DAY + t.dep[0], clk = t.dep[0] % DAY;
    var abs = (clk > 300 && clk <= 840) ? Math.floor(dep / DAY) * DAY - 180 : dep - ORIGIN_GAP;
    return { abs: abs, basis: 'est', stn: board, rule: 'origin' };
  }
  return { abs: o * DAY + t.arr[p] - MIDROUTE_GAP, basis: 'est', stn: board, rule: 'midroute' };
}
