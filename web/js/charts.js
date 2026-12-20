/* Train Chart Planner: IRCTC charts: fetch a chart, learn from a recent run, coach berths, vacancy. */
'use strict';

function fetchChart(r) {
  var k = legKey(r);
  if (live.charts[k] === 'loading') return Promise.resolve();
  live.charts[k] = 'loading'; render();
  return api('/api/chart/train', { trainNo: r.t.no, boardingStation: boardCode(r), jDate: jDate(r) }).then(function (res) {
    live.charts[k] = res;
    if (res.ok && res.data && res.data.chartOneDate) autoLog(r, res.data);
    render();
    // Not prepared yet: learn the real chart time and charting station from a recent run.
    if (res.ok && res.data && !res.data.chartOneDate) return fetchRecent(r);
  });
}

// ---------- chart from a recent run ----------
// For a date whose chart isn't out yet, look at the same train from the same boarding
// station on the nearest dates whose chart should already exist: tomorrow (charted
// today, if it's out), then today, then yesterday, only on days the train runs there.
// The first prepared chart is logged as a sighting, so the prediction for your date
// switches from "est." to "seen" with the real charting station.
function recentKey(r) { return r.t.no + '|' + boardCode(r); }
function recentDates(r) {
  var t = r.t, p = r.p, today = dayNo(nowAbs()), out = [];
  [1, 0, -1].forEach(function (k) {
    var dB = today + k, o = dB - Math.floor(t.dep[p] / DAY);   // run leaving its origin on day o boards here on dB
    if (dB !== dayNo(r.depAbs) && runsOn(t, o)) out.push(isoDay(dB));
  });
  return out;
}
function fetchRecent(r) {
  var k = recentKey(r), cur = live.recent[k];
  if (cur && (cur.loading || cur.found)) return Promise.resolve();
  var dates = recentDates(r), board = boardCode(r), tried = [];
  if (!dates.length) { live.recent[k] = { none: true, tried: [], why: 'doesn\'t run from ' + board + ' yesterday, today or tomorrow' }; render(); return Promise.resolve(); }
  live.recent[k] = { loading: true, dates: dates }; render();
  function next(i) {
    if (i >= dates.length) { live.recent[k] = { none: true, tried: tried }; render(); return Promise.resolve(); }
    live.recent[k].at = dates[i]; render();
    return api('/api/chart/train', { trainNo: r.t.no, boardingStation: board, jDate: dates[i] }).then(function (res) {
      tried.push({ jd: dates[i], why: !res.ok ? (res.error || 'no answer') : res.data && res.data.chartOneDate ? 'ok' : 'not prepared' });
      if (res.ok && res.data && res.data.chartOneDate) {
        live.recent[k] = { found: true, jd: dates[i], data: res.data, tried: tried };
        if (logSighting(r.t.no, board, dates[i], res.data)) refreshLog(); else render();
        return;
      }
      return next(i + 1);
    });
  }
  return next(0);
}
function recentHtml(r) {
  var x = live.recent[recentKey(r)];
  if (!x) return '';
  if (x.loading) return '<p class="fine">Looking for a recent run\'s chart from ' + boardCode(r) + ' (' + x.dates.map(function (d) { return shortDay(dayOf(d) * DAY); }).join(', ') + ')… now ' + shortDay(dayOf(x.at || x.dates[0]) * DAY) + '</p>';
  if (x.found) {
    var d = x.data, a = analyse({ train: r.t.no, board: boardCode(r), chartStn: d.remote || boardCode(r), journeyDate: x.jd, chart: d.chartOneDate.slice(0, 16) });
    return '<p class="recent">Latest real chart: the <b>' + shortDay(dayOf(x.jd) * DAY) + '</b> run from ' + boardCode(r) + ' was charted <b>' + esc(d.chartOneDate.slice(0, 16)) +
      '</b> at <span class="cs">' + esc(d.remote || boardCode(r)) + '</span>' + (a.ok ? ', ' + dur(a.gap) + ' before the train reached it' : '') +
      '. Your date\'s prediction now uses this.</p>';
  }
  return '<p class="fine">No prepared chart found for a recent run (' + (x.why || x.tried.map(function (t) { return shortDay(dayOf(t.jd) * DAY) + ': ' + t.why; }).join(', ')) + ').</p>';
}

function fetchCoach(r, coach, cls) {
  var c = live.charts[legKey(r)], d = c && c.data, k = legKey(r) + '|' + coach;
  if (!d || live.coaches[k] === 'loading') return Promise.resolve();
  live.coaches[k] = 'loading'; render();
  return api('/api/chart/coach', { trainNo: r.t.no, boardingStation: boardCode(r),
    remoteStation: d.remote || boardCode(r), trainSourceStation: d.from || stations[r.t.stops[0]].code,
    jDate: jDate(r), coach: coach, cls: cls }).then(function (res) { live.coaches[k] = res; render(); });
}

// A fetched first-chart time is a sighting: keep it so predictions learn from it.
function autoLog(r, d) { if (logSighting(r.t.no, boardCode(r), jDate(r), d)) refreshLog(); }
// Save a fetched first chart as a sighting (once per train, boarding station and date).
function logSighting(no, board, jd, d) {
  if (SERVER_LOG) { loadSightings(); return false; }
  var dup = LOG.some(function (s) { return s.train === no && s.board === board && s.journeyDate === jd; });
  if (dup) return false;
  var list = localLog();
  list.push({ train: no, board: board, chartStn: d.remote || board, journeyDate: jd,
              chart: d.chartOneDate.slice(0, 16), source: 'IRCTC online-charts (fetched in app)' });
  saveLocal(list);
  return true;
}

function liveChart(r) { var c = live.charts[legKey(r)]; return c && c !== 'loading' && c.ok && c.data && c.data.chartOneDate ? c.data : null; }
function chartAbs(r) { var d = liveChart(r); return d ? parseDT(d.chartOneDate.slice(0, 16)) : r.chart.abs; }

function vacancy(d) {
  var by = {}, total = 0;
  (d.cdd || []).forEach(function (c) { if (c.vacantBerths > 0) { by[c.classCode] = (by[c.classCode] || 0) + c.vacantBerths; total += c.vacantBerths; } });
  return { total: total, text: Object.keys(by).map(function (k) { return k + ' ' + by[k]; }).join(' · ') };
}

function avClass(code) {
  code = (code || '').toUpperCase();
  if (/^(AVL|AVAILABLE|CURR_AVBL|CURRENT)/.test(code)) return 'ok';
  if (/REGRET|NOT_AVAILABLE|NOT AVAILABLE|DEPARTED|CANCEL/.test(code)) return 'bad';
  return 'wait';
}

// ---------- full train chart ----------
// Every coach's berths from IRCTC (two coaches at a time), then each berth sorted by
// whether it's free for your whole trip, part of it, or only elsewhere on the route.
// IRCTC lists a berth's stretches with occupancy true/false; free = occupancy false.
var BERTH = { L: 'lower', M: 'middle', U: 'upper', R: 'side lower', P: 'side upper', W: 'window', A: 'aisle', S: 'seat', C: 'coupe' };
function coachOrder(a, b) {
  var ca = CLASS_ORDER.indexOf(a.classCode), cb = CLASS_ORDER.indexOf(b.classCode);
  if (ca !== cb) return (ca < 0 ? 99 : ca) - (cb < 0 ? 99 : cb);
  var na = a.coachName.replace(/\d+$/, ''), nb = b.coachName.replace(/\d+$/, '');
  return na < nb ? -1 : na > nb ? 1 : (parseInt(a.coachName.replace(/^\D+/, ''), 10) || 0) - (parseInt(b.coachName.replace(/^\D+/, ''), 10) || 0);
}
function chartCoaches(r) { var d = liveChart(r); return d && d.cdd ? d.cdd.slice().sort(coachOrder) : []; }

function fetchFullChart(r) {
  var list = chartCoaches(r), k = legKey(r), f = live.full[k];
  if (!list.length || (f && f.loading)) return Promise.resolve();
  f = live.full[k] = { loading: true, total: list.length, done: 0 };
  render();
  var i = 0;
  function worker() {
    if (i >= list.length) return Promise.resolve();
    var co = list[i++];
    return fetchCoach(r, co.coachName, co.classCode).then(function () { f.done++; render(); return worker(); });
  }
  return Promise.all([worker(), worker()]).then(function () { f.loading = false; f.at = Date.now(); render(); });
}

// Route position of each station code on this train.
function routePos(t) { var m = {}; t.stops.forEach(function (si, i) { m[stations[si].code] = i; }); return m; }
// One berth against your trip [p, q]: kind 'trip' | 'part' | 'other' | 'none', plus its free stretches.
function berthFit(b, pos, p, q) {
  var free = (b.bsd || []).filter(function (s) { return s.occupancy === false; });
  var segs = free.map(function (s) { return [pos[s.from], pos[s.to]]; })
    .filter(function (x) { return x[0] != null && x[1] != null && x[1] > x[0]; })
    .sort(function (a, c) { return a[0] - c[0]; });
  var reach = p, cover = [];   // cover: free stretches clipped to your trip, merged
  segs.forEach(function (x) {
    var a = Math.max(x[0], p), b = Math.min(x[1], q);
    if (b > a) {
      var last = cover[cover.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b); else cover.push([a, b]);
    }
    if (x[0] <= reach && x[1] > reach) reach = x[1];
  });
  var kind = reach >= q ? 'trip' : cover.length ? 'part' : free.length ? 'other' : 'none';
  return { kind: kind, cover: cover, free: free.map(function (s) { return s.from + '→' + s.to + (s.quota && s.quota !== 'GN' ? ' (' + s.quota + ')' : ''); }) };
}
function berthName(b) { return b.berthNo + (b.berthCode ? ' ' + (BERTH[b.berthCode] ? BERTH[b.berthCode] : b.berthCode) : ''); }

// Everything loaded so far: per coach its berths with fit, and the trip / part lists.
function fullChart(r) {
  var pos = routePos(r.t), p = r.p, q = r.q, coaches = [], trip = [], part = [], counts = { trip: 0, part: 0, other: 0, none: 0 };
  chartCoaches(r).forEach(function (co) {
    var cc = live.coaches[legKey(r) + '|' + co.coachName];
    var row = { co: co, state: !cc ? 'none' : cc === 'loading' ? 'loading' : cc.ok && cc.data && cc.data.bdd ? 'done' : 'error', berths: [] };
    if (row.state === 'error') row.error = (cc.data && cc.data.error) || cc.error || 'failed';
    if (row.state === 'done') {
      row.berths = cc.data.bdd.map(function (b) {
        var f = berthFit(b, pos, p, q);
        counts[f.kind]++;
        var x = { b: b, fit: f, coach: co.coachName, cls: co.classCode };
        if (f.kind === 'trip') trip.push(x); else if (f.kind === 'part') part.push(x);
        return x;
      });
    }
    coaches.push(row);
  });
  return { coaches: coaches, trip: trip, part: part, counts: counts, hops: trip.length ? null : hopPlan(part, p, q) };
}

// Fewest berth changes that cover the whole trip, from berths free for part of it:
// from where you are, take the berth that stays free furthest (same class first on ties).
function hopPlan(part, p, q) {
  var cur = p, plan = [];
  while (cur < q) {
    var best = null;
    part.forEach(function (x) {
      x.fit.cover.forEach(function (c) {
        if (c[0] > cur || c[1] <= cur) return;
        var sameCls = plan.length && plan[plan.length - 1].x.cls === x.cls;
        if (!best || c[1] > best.to || (c[1] === best.to && sameCls && !best.same)) best = { x: x, from: cur, to: c[1], same: sameCls };
      });
    });
    if (!best) return null;
    plan.push(best);
    cur = best.to;
  }
  return plan;
}
