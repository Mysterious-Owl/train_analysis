/* Train Chart Planner: search any station pair and date in the GTFS timetable,
   predict when each train's first reservation chart comes out, and (with
   tools/server.mjs running) fetch live availability and charts.

   Time model: an "abs" time is minutes since 1970-01-01 00:00 IST. Timetable
   times are minutes after midnight of the train's origin date, so a run that
   leaves its origin on day `o` is at `o * 1440 + t` for any timetable time t. */
(function () {
  'use strict';

  var TT = window.TIMETABLE;
  var REPO_LOG = window.CHART_LOG || [];
  var LOCAL_KEY = 'trainChartPlanner.sightings';
  var PREFS_KEY = 'trainChartPlanner.prefs';
  var DAY = 1440;
  var WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  var WDL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // Median gap of logged mid-route charts (charting station is not the origin).
  var MIDROUTE_GAP = 585; // 9h45m
  var ORIGIN_GAP = 480;   // 8h rule

  var $ = function (id) { return document.getElementById(id); };

  // ---------- data ----------
  var stations = TT.stations.map(function (s, i) {
    return { i: i, code: s[0], name: s[1], lat: s[2], lon: s[3] };
  });
  var byCode = {};
  stations.forEach(function (s) { byCode[s.code] = s; });

  var trains = TT.trains.map(function (t, i) {
    return { i: i, no: t[0], name: t[1], mask: t[2], start: t[3], end: t[4], calMissing: t[5],
             stops: t[6], arr: t[7], dep: t[8], special: t[0].charAt(0) === '0' };
  });
  var byNo = {};
  trains.forEach(function (t) { byNo[t.no] = t; });

  // station index -> [[trainIdx, position], ...]
  var atStation = stations.map(function () { return []; });
  trains.forEach(function (t) {
    t.stops.forEach(function (s, p) { atStation[s].push([t.i, p]); });
  });

  // ---------- text & time helpers ----------
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  // "NZM JBP SF EXP" -> "NZM JBP SF Exp"; "BHOPAL EXPRESS" -> "Bhopal Express". Short words are codes.
  var WORDS = { EXP: 'Exp', SPL: 'Spl', EX: 'Ex', JN: 'Jn', 'JN.': 'Jn.', MAIL: 'Mail', CANTT: 'Cantt' };
  function nice(name) {
    return String(name).toLowerCase().split(/(\s+|-|\(|\))/).map(function (w) {
      var up = w.toUpperCase();
      if (WORDS[up]) return WORDS[up];
      if (/^(of|the|and|ki|ka|se|new|old)$/.test(w)) return w.charAt(0).toUpperCase() + w.slice(1);
      if (/^[a-z]{1,3}\.?$/.test(w) || /^[^aeiou\W\d]{2,5}$/.test(w)) return up;   // short words and vowel-less words are codes
      return w.charAt(0).toUpperCase() + w.slice(1);
    }).join('');
  }
  function dayOf(iso) { var a = iso.split('-'); return Date.UTC(+a[0], a[1] - 1, +a[2]) / 864e5; }
  function hm(str) { var a = str.split(':'); return (+a[0]) * 60 + (+a[1]); }
  function absOf(dateIso, timeStr) { return dayOf(dateIso) * DAY + hm(timeStr || '00:00'); }
  function parseDT(s) { var p = s.replace('T', ' ').split(' '); return absOf(p[0], p[1]); }
  function weekday(day) { return (((day + 3) % 7) + 7) % 7; } // 0 = Mon
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function isoDay(day) { var d = new Date(day * 864e5); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function ymd(day) { return isoDay(day).replace(/-/g, ''); }
  function dayNo(abs) { return Math.floor(abs / DAY); }
  function clock(abs) { var m = ((abs % DAY) + DAY) % DAY; return pad(Math.floor(m / 60)) + ':' + pad(m % 60); }
  function dayLabel(abs) { var day = dayNo(abs), d = new Date(day * 864e5); return WD[weekday(day)] + ' ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; }
  function longDay(abs) { var day = dayNo(abs), d = new Date(day * 864e5); return WDL[weekday(day)] + ' ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; }
  function shortDay(abs) { var day = dayNo(abs), d = new Date(day * 864e5); return WD[weekday(day)] + ' ' + d.getUTCDate(); }
  function dur(m) { var s = m < 0 ? '−' : ''; m = Math.abs(Math.round(m)); return s + Math.floor(m / 60) + 'h ' + pad(m % 60) + 'm'; }
  function shortDur(m) { return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h' + (m % 60 ? pad(m % 60) : ''); }
  function nowAbs() { return Math.floor(Date.now() / 60000) + 330; } // IST = UTC+5:30
  function rel(abs) {
    var d = abs - nowAbs(), a = Math.abs(d);
    if (a < 1) return 'now';
    var s = a < 60 ? a + 'm' : a < DAY ? Math.floor(a / 60) + 'h ' + pad(a % 60) + 'm' : Math.floor(a / DAY) + 'd ' + Math.floor(a % DAY / 60) + 'h';
    return d > 0 ? 'in ' + s : s + ' ago';
  }

  // ---------- running days ----------
  // Does train t leave its origin on day `o`? Returns null, or {stale: bool}.
  function runsOn(t, o) {
    if (!(t.mask >> weekday(o) & 1)) return null;
    var d = ymd(o);
    if (d < t.start) return null;
    if (d > t.end) {
      if (t.special) return null;     // special trains really do stop running
      return { stale: true };          // regular trains: entry not refreshed in the feed
    }
    return { stale: false };
  }
  function runsLabel(t, p) {
    if (t.mask === 127) return 'Daily';
    var shift = Math.floor(t.dep[p] / DAY), out = [];
    for (var i = 0; i < 7; i++) if (t.mask >> i & 1) out.push((i + shift) % 7);
    out.sort();
    return out.map(function (i) { return WD[i]; }).join(' ');
  }

  // ---------- stations ----------
  function findStation(v) {
    v = (v || '').trim();
    if (!v) return null;
    var code = v.split(' — ')[0].trim().toUpperCase();
    if (byCode[code]) return byCode[code];
    var up = v.toUpperCase();
    var exact = stations.filter(function (s) { return s.name.toUpperCase() === up; });
    if (exact.length === 1) return exact[0];
    var part = stations.filter(function (s) { return s.name.toUpperCase().indexOf(up) >= 0; });
    return part.length === 1 ? part[0] : null;
  }
  function km(a, b) {
    var r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 12742 * Math.asin(Math.sqrt(h));
  }
  // A "major" station has at least this many trains stopping (about the top 9%):
  // MRA 70, DHO 65, GUNA 88 make it; Datia 57 and small halts don't.
  var MAJOR = 60;
  function isMajor(s) { return atStation[s.i].length >= MAJOR; }

  // Fastest direct train between s and each station it reaches within maxMin, either direction.
  function railLinks(s, maxMin) {
    var best = {};
    function upd(i, d) { if (!(i in best) || d < best[i]) best[i] = d; }
    atStation[s.i].forEach(function (tp) {
      var t = trains[tp[0]], p = tp[1], j, d;
      for (j = p + 1; j < t.stops.length; j++) { d = t.arr[j] - t.dep[p]; if (d > maxMin) break; upd(t.stops[j], d); }
      if (p > 0) for (j = p - 1; j >= 0; j--) { d = t.arr[p] - t.dep[j]; if (d > maxMin) break; upd(t.stops[j], d); }
    });
    return best;
  }

  // Alternatives to station s, nearest first: [{s, km, kind, rail}].
  //   road: any served station within `radius` km (get there by road; no train link needed)
  //   rail: a major station further away that a direct train links to s within `reach` minutes
  function nearbyList(s, radius, reach) {
    var out = [{ s: s, km: 0, kind: 'main' }];
    if (s.lat == null) return out;
    var links = reach ? railLinks(s, reach) : {};
    var railOnes = [];
    stations.forEach(function (o) {
      if (o === s || o.lat == null || !atStation[o.i].length) return;
      var d = km(s, o), rail = o.i in links ? links[o.i] : null;
      if (radius && d <= radius) out.push({ s: o, km: d, kind: 'road', rail: rail });
      else if (rail != null && isMajor(o) && d <= 300) railOnes.push({ s: o, km: d, kind: 'rail', rail: rail });
    });
    // Big cities have dozens of rail links: keep the 8 quickest to reach.
    railOnes.sort(function (a, b) { return a.rail - b.rail; });
    return out.concat(railOnes.slice(0, 8)).sort(function (a, b) { return a.km - b.km; });
  }
  function stationValue(s) { return s.code + ' — ' + nice(s.name); }

  // ---------- chart log ----------
  function localLog() { try { return JSON.parse(localStorage.getItem(LOCAL_KEY) || '[]'); } catch (e) { return []; } }
  function saveLocal(list) { localStorage.setItem(LOCAL_KEY, JSON.stringify(list)); }
  function allLog() {
    return REPO_LOG.map(function (s) { return Object.assign({ local: false }, s); })
      .concat(localLog().map(function (s, i) { return Object.assign({ local: true, li: i }, s); }));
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

  // ---------- search ----------
  // One train run between two positions on its route.
  function mkLeg(t, p, q, o, stale) {
    var depAbs = o * DAY + t.dep[p], arrAbs = o * DAY + t.arr[q];
    return { id: t.no + '@' + depAbs + ':' + p + '-' + q, t: t, p: p, q: q, o: o, depAbs: depAbs, arrAbs: arrAbs,
             travel: arrAbs - depAbs, stale: !!stale, chart: predict(t, p, o) };
  }
  function idxSet(list) { var o = {}; list.forEach(function (s) { o[s.i] = true; }); return o; }

  // Direct trains. When a train stops at several of the from/to stations, board and
  // alight at the preferred ones: your own station first, then the nearest.
  function search(q) {
    var rankF = {}, rankT = {}, cand = {}, viaSet = q.via ? idxSet(q.via) : null;
    q.from.forEach(function (s, i) { rankF[s.i] = i; });
    q.to.forEach(function (s, i) { rankT[s.i] = i; });
    q.from.forEach(function (s) { atStation[s.i].forEach(function (tp) { (cand[tp[0]] = cand[tp[0]] || []).push(tp[1]); }); });
    var out = [];
    Object.keys(cand).forEach(function (k) {
      var t = trains[k], p = -1, q2 = -1;
      cand[k].sort(function (a, b) { return rankF[t.stops[a]] - rankF[t.stops[b]]; });
      for (var c = 0; c < cand[k].length && q2 < 0; c++) {
        p = cand[k][c];
        for (var j = p + 1; j < t.stops.length; j++) {
          if (t.stops[j] in rankT && (q2 < 0 || rankT[t.stops[j]] < rankT[t.stops[q2]])) q2 = j;
        }
      }
      if (q2 < 0) return;
      if (viaSet) {                                   // "via X": only trains running through X
        var through = false;
        for (var v = p + 1; v < q2; v++) if (viaSet[t.stops[v]]) { through = true; break; }
        if (!through) return;
      }
      var dep = t.dep[p], arr = t.arr[q2];
      for (var o = Math.floor((q.w0 - dep) / DAY); o <= Math.floor((q.w1 - 1 - dep) / DAY); o++) {
        var depAbs = o * DAY + dep;
        if (depAbs < q.w0 || depAbs >= q.w1) continue;
        var r = runsOn(t, o);
        if (!r) continue;
        if (q.by && o * DAY + arr > q.by) continue;
        out.push(mkLeg(t, p, q2, o, r.stale));
      }
    });
    return out;
  }

  // Journeys with one change: a train from the "from" area to a middle station M,
  // then another train from M to the "to" area, leaving M within [minConn, maxConn]
  // after arriving. Trains that already run through are left to the direct list.
  // Uses only your stations and their road-nearby ones: rail-linked stations are
  // themselves a train ride away, so a change from them would be two changes.
  function connections(q, direct) {
    var F = q.fromCore || q.from, T = q.toCore || q.to;
    var fromSet = idxSet(F), viaSet = q.via ? idxSet(q.via) : null;
    var fromPos = {}, fromAll = {}, toPos = {};
    F.forEach(function (s) {
      atStation[s.i].forEach(function (tp) {
        if (!(tp[0] in fromPos) || tp[1] < fromPos[tp[0]]) fromPos[tp[0]] = tp[1];
        (fromAll[tp[0]] = fromAll[tp[0]] || []).push(tp[1]);
      });
    });
    // Does train k pass the start area anywhere in (a, b)? Then changing onto it means going back.
    function passesFrom(k, a, b) {
      var l = fromAll[k];
      if (l) for (var i = 0; i < l.length; i++) if (l[i] > a && l[i] < b) return true;
      return false;
    }
    T.forEach(function (s) {
      atStation[s.i].forEach(function (tp) { (toPos[tp[0]] = toPos[tp[0]] || []).push(tp[1]); });
    });
    function firstAfter(k, p) {
      var l = toPos[k], best = -1;
      if (l) for (var i = 0; i < l.length; i++) if (l[i] > p && (best < 0 || l[i] < best)) best = l[i];
      return best;
    }
    var best = {};
    Object.keys(fromPos).forEach(function (k1) {
      var t1 = trains[k1], p = fromPos[k1];
      if (firstAfter(k1, p) >= 0) return;                         // runs through: it's a direct train
      var dep = t1.dep[p];
      for (var o = Math.floor((q.w0 - dep) / DAY); o <= Math.floor((q.w1 - 1 - dep) / DAY); o++) {
        var depAbs = o * DAY + dep;
        if (depAbs < q.w0 || depAbs >= q.w1) continue;
        var r1 = runsOn(t1, o);
        if (!r1) continue;
        for (var j = p + 1; j < t1.stops.length; j++) {
          var m = t1.stops[j];
          if (fromSet[m] || (viaSet && !viaSet[m])) continue;
          var a1 = o * DAY + t1.arr[j], lo = a1 + q.minConn, hi = a1 + q.maxConn;
          var list = atStation[m];
          for (var x = 0; x < list.length; x++) {
            var k2 = list[x][0], pm = list[x][1];
            if (k2 == k1 || !toPos[k2]) continue;
            if (k2 in fromPos && fromPos[k2] < pm) continue;      // second train is itself direct
            var q2 = firstAfter(k2, pm);
            if (q2 < 0 || passesFrom(k2, pm, q2)) continue;      // ...or doubles back through the start
            var t2 = trains[k2], d2 = t2.dep[pm];
            for (var o2 = Math.floor((lo - d2) / DAY); o2 <= Math.floor((hi - d2) / DAY); o2++) {
              var dep2 = o2 * DAY + d2;
              if (dep2 < lo || dep2 > hi) continue;
              var r2 = runsOn(t2, o2);
              if (!r2) continue;
              var arrAbs = o2 * DAY + t2.arr[q2];
              if (q.by && arrAbs > q.by) continue;
              var key = t1.no + '@' + o + '>' + t2.no + '@' + o2;
              var size = atStation[m].length, cur = best[key];
              // Same pair of runs meeting at several stations: change at the busiest one.
              if (!cur || size > cur.size) {
                best[key] = { key: key, k1: +k1, p: p, j: j, o: o, k2: +k2, pm: pm, q2: q2, o2: o2, m: m, size: size,
                              depAbs: depAbs, arrAbs: arrAbs, stale: r1.stale || r2.stale, alts: cur ? cur.alts + 1 : 1 };
              } else cur.alts++;
            }
          }
        }
      }
    });
    var all = Object.keys(best).map(function (k) { return best[k]; });
    if (!all.length) return [];
    // Keep options that aren't hugely slower than the best way to get there.
    var base = Math.min.apply(null, all.map(function (c) { return c.arrAbs - c.depAbs; }).concat(direct.map(function (r) { return r.travel; })));
    var limit = Math.max(base * 1.6, base + 240);
    all = all.filter(function (c) { return c.arrAbs - c.depAbs <= limit; });
    // At most 3 onward options per first train, earliest arrivals first.
    all.sort(function (a, b) { return a.arrAbs - b.arrAbs || b.depAbs - a.depAbs; });
    var per = {};
    all = all.filter(function (c) { var k = c.k1 + '@' + c.o; per[k] = (per[k] || 0) + 1; return per[k] <= 3; }).slice(0, 80);
    return all.map(function (c) {
      var l1 = mkLeg(trains[c.k1], c.p, c.j, c.o, c.stale), l2 = mkLeg(trains[c.k2], c.pm, c.q2, c.o2, c.stale);
      return { id: 'c:' + c.key, legs: [l1, l2], via: stations[c.m], wait: l2.depAbs - l1.arrAbs, alts: c.alts,
               depAbs: l1.depAbs, arrAbs: l2.arrAbs, travel: l2.arrAbs - l1.depAbs };
    });
  }

  // ---------- live data (needs tools/server.mjs) ----------
  var live = { on: false, seats: {}, charts: {}, coaches: {}, hunts: {} };

  function boardCode(r) { return stations[r.t.stops[r.p]].code; }
  function alightCode(r) { return stations[r.t.stops[r.q]].code; }
  function jDate(r) { return isoDay(dayNo(r.depAbs)); }
  function legKey(r) { return r.t.no + '|' + boardCode(r) + '|' + jDate(r); }
  function seatKey(r) { return legKey(r) + '|' + alightCode(r) + '|' + $('cls').value + '|' + $('quota').value; }

  function api(path, body) {
    var init = body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {};
    return fetch(path, init).then(function (r) { return r.json(); })
      .catch(function (e) { return { ok: false, error: 'local server not reachable (' + e.message + ')' }; });
  }

  function checkLive() {
    if (!/^https?:/.test(location.protocol)) return Promise.resolve(false);
    return fetch('/api/health').then(function (r) { return r.ok; }).catch(function () { return false; });
  }

  // Availability for one ticket: train, from, to, and the date the train leaves `from`.
  function segKey(no, sg) { return [no, sg.from, sg.date, sg.to, $('cls').value, $('quota').value].join('|'); }
  function fetchSeg(no, sg) {
    var k = segKey(no, sg), cur = live.seats[k];
    if (cur === 'loading' || (cur && cur.ok && cur.data && cur.data.ok)) return Promise.resolve();
    live.seats[k] = 'loading'; render();
    var q = new URLSearchParams({ train: no, from: sg.from, to: sg.to, date: sg.date, 'class': $('cls').value, quota: $('quota').value });
    return api('/api/seats?' + q).then(function (res) { live.seats[k] = res; render(); });
  }
  function fetchSeats(r) { return fetchSeg(r.t.no, { from: boardCode(r), to: alightCode(r), date: jDate(r) }); }

  // Status of one ticket from the cache: {state: 'none'|'loading'|'error'|'done', status, label, score}.
  function segStatus(no, sg) {
    var v = live.seats[segKey(no, sg)];
    if (!v) return { state: 'none' };
    if (v === 'loading') return { state: 'loading' };
    if (!v.ok || !v.data || !v.data.ok) return { state: 'error', error: v.error || (v.data && v.data.error) || 'failed' };
    var day = (v.data.data.calendar || []).filter(function (c) { return c.date === sg.date; })[0];
    if (!day) return { state: 'error', error: 'no data for ' + sg.date };
    return { state: 'done', status: day.status, code: day.statusCode, label: day.label, score: avScore(day.status) };
  }

  // Lower is better: available < RAC < waiting list (by number) < unknown < regret.
  function avScore(st) {
    var s = String(st || '').toUpperCase().split('/')[0], m;
    if (/AVAILABLE|^AVL|CURR/.test(s)) { m = s.match(/(\d+)/); return 0.5 - Math.min(m ? +m[1] : 0, 400) / 1000; }
    if (/RAC/.test(s)) { m = s.match(/(\d+)/); return 1 + (m ? +m[1] : 0) / 10000; }
    if ((m = s.match(/WL\s*(\d+)/))) return 2 + (+m[1]) / 10000;
    if (/REGRET|NOT|CANCEL|DEPART|CLOSED/.test(s)) return 9;
    return 5;
  }

  // ---------- seat hunt ----------
  // Ways to hold a seat on this run besides the plain ticket. Each option is one or
  // two tickets ("segs"); a split's status is its worse ticket.
  function huntOptions(r) {
    var t = r.t, q = state.query, last = t.stops.length - 1, out = [];
    var fromSet = idxSet(q.from), toSet = idxSet(q.to), code = function (i) { return stations[t.stops[i]].code; };
    function seg(a, b) { return { from: code(a), to: code(b), date: isoDay(dayNo(r.o * DAY + t.dep[a])) }; }
    function add(kind, label, segs, note) {
      var id = segs.map(function (s) { return s.from + '-' + s.to; }).join('+');
      if (!out.some(function (v) { return v.id === id; })) out.push({ id: id, kind: kind, label: label, segs: segs, note: note || '' });
    }
    var B = code(r.p), A = code(r.q);
    add('direct', 'Your ticket', [seg(r.p, r.q)]);
    var i, n = 0;
    function how(c, verb) {
      var x = state.nearInfo[c];
      if (!x) return 'Nearby station on the same train.';
      return x.kind === 'rail' ? verb + ' ' + c + ': ' + Math.round(x.km) + ' km away, ' + dur(x.rail) + ' by the fastest direct train.'
                               : verb + ' ' + c + ': ' + x.km.toFixed(1) + ' km away by road.';
    }
    for (i = 0; i < r.q && n < 4; i++) if (i !== r.p && fromSet[t.stops[i]]) { n++; add('near', 'Board at ' + code(i), [seg(i, r.q)], how(code(i), 'Get to')); }
    for (n = 0, i = r.p + 1; i <= last && n < 4; i++) if (i !== r.q && toSet[t.stops[i]]) { n++; add('near', 'Get off at ' + code(i), [seg(r.p, i)], how(code(i), 'Get off at')); }
    if (r.p > 0) add('longer', 'From origin ' + code(0), [seg(0, r.q)],
      'Book from ' + code(0) + ', then change the boarding point to ' + B + ' on IRCTC. You pay the fare from ' + code(0) + '.');
    if (r.q < last) add('longer', 'To terminus ' + code(last), [seg(r.p, last)],
      'Book to ' + code(last) + ' and get off at ' + A + '. You pay the fare to ' + code(last) + '.');
    if (r.p > 0 && r.q < last) add('longer', 'Whole route', [seg(0, last)],
      'Book ' + code(0) + ' → ' + code(last) + ', change the boarding point to ' + B + ' and get off at ' + A + '.');
    // Split tickets: the via station if it's on the way, then the two busiest stops in between.
    var mids = [];
    for (i = r.p + 1; i < r.q; i++) if (!fromSet[t.stops[i]] && !toSet[t.stops[i]]) mids.push(i);
    // Chosen via first, then suggested vias, then the busiest stops.
    var viaSet = q.via ? idxSet(q.via) : {}, sugg = idxSet(state.vias.map(function (v) { return v.s; }));
    function w(m) { var s = t.stops[m]; return (viaSet[s] ? 1e7 : 0) + (sugg[s] ? 1e5 : 0) + atStation[s].length; }
    mids.sort(function (a, b) { return w(b) - w(a); });
    mids.slice(0, 3).forEach(function (m) {
      add('split', 'Split at ' + code(m), [seg(r.p, m), seg(m, r.q)],
        'Two tickets: ' + B + ' → ' + code(m) + ' and ' + code(m) + ' → ' + A + '. Your berth may change at ' + code(m) + '.');
    });
    return out;
  }
  function huntKey(r) { return r.id + '|' + $('cls').value + '|' + $('quota').value; }
  function hunt(r) {
    var again = !!live.hunts[huntKey(r)];
    var opts = live.hunts[huntKey(r)] = huntOptions(r);
    var segs = [];
    opts.forEach(function (o) { o.segs.forEach(function (s) { segs.push(s); }); });
    if (again) segs.forEach(function (s) { var k = segKey(r.t.no, s); if (live.seats[k] !== 'loading') delete live.seats[k]; });
    render();
    return Promise.all(segs.map(function (s) { return fetchSeg(r.t.no, s); }));
  }
  // Each option's combined status, plus the best finished option.
  function huntResult(r) {
    var opts = live.hunts[huntKey(r)];
    if (!opts) return null;
    var best = null, pending = 0;
    var rows = opts.map(function (o) {
      var ss = o.segs.map(function (s) { return segStatus(r.t.no, s); });
      var st = ss.some(function (x) { return x.state === 'loading' || x.state === 'none'; }) ? 'loading'
        : ss.some(function (x) { return x.state === 'error'; }) ? 'error' : 'done';
      var score = st === 'done' ? Math.max.apply(null, ss.map(function (x) { return x.score; })) : null;
      if (st === 'loading') pending++;
      var row = { o: o, ss: ss, state: st, score: score };
      if (st === 'done' && (!best || score < best.score - 1e-9)) best = row;
      return row;
    });
    return { rows: rows, best: best, pending: pending };
  }

  function fetchChart(r) {
    var k = legKey(r);
    if (live.charts[k] === 'loading') return Promise.resolve();
    live.charts[k] = 'loading'; render();
    return api('/api/chart/train', { trainNo: r.t.no, boardingStation: boardCode(r), jDate: jDate(r) }).then(function (res) {
      live.charts[k] = res;
      if (res.ok && res.data && res.data.chartOneDate) autoLog(r, res.data);
      render();
    });
  }

  function fetchCoach(r, coach, cls) {
    var c = live.charts[legKey(r)], d = c && c.data, k = legKey(r) + '|' + coach;
    if (!d || live.coaches[k] === 'loading') return;
    live.coaches[k] = 'loading'; render();
    api('/api/chart/coach', { trainNo: r.t.no, boardingStation: boardCode(r),
      remoteStation: d.remote || boardCode(r), trainSourceStation: d.from || stations[r.t.stops[0]].code,
      jDate: jDate(r), coach: coach, cls: cls }).then(function (res) { live.coaches[k] = res; render(); });
  }

  // A fetched first-chart time is a sighting: keep it so predictions learn from it.
  function autoLog(r, d) {
    var board = boardCode(r), jd = jDate(r);
    var dup = LOG.some(function (s) { return s.train === r.t.no && s.board === board && s.journeyDate === jd; });
    if (dup) return;
    var list = localLog();
    list.push({ train: r.t.no, board: board, chartStn: d.remote || board, journeyDate: jd,
                chart: d.chartOneDate.slice(0, 16), source: 'IRCTC online-charts (fetched in app)' });
    saveLocal(list);
    LOG = allLog();
    renderLog();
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

  // ---------- UI state ----------
  var state = { results: [], conns: [], legs: {}, sort: 'dep', tab: 'trains', open: {}, query: null, skip: {}, near: null,
                nearInfo: {}, vias: [] };

  function readHash() {
    var h = {};
    location.hash.replace(/^#/, '').split('&').forEach(function (kv) {
      var a = kv.split('='); if (a[0]) h[a[0]] = decodeURIComponent(a[1] || '');
    });
    return h;
  }
  function prefs() { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); } catch (e) { return {}; } }

  function fillForm() {
    var h = readHash(), p = prefs();
    var from = byCode[h.from || p.from || 'GWL'], to = byCode[h.to || p.to || 'BPL'];
    if (from) $('from').value = stationValue(from);
    if (to) $('to').value = stationValue(to);
    $('date').value = h.date || isoDay(dayNo(nowAbs()));
    $('after').value = h.after || '00:00';
    $('win').value = h.win || '24';
    $('by').value = h.by || '';
    $('near').value = h.near != null ? h.near : '20';
    if (h.via && byCode[h.via]) $('via').value = stationValue(byCode[h.via]);
    if (h.conn) $('conn').value = h.conn;
    if (h.reach != null) $('reach').value = h.reach;
    state.skip = {};
    (h.skip || '').split(',').forEach(function (c) { if (c) state.skip[c] = true; });
    if (p.cls) $('cls').value = p.cls;
    if (p.quota) $('quota').value = p.quota;
  }

  // Validate a station box; returns its nearby list (station first) or null.
  function hintFor(inputId, hintId, radius, reach) {
    var s = findStation($(inputId).value), hint = $(hintId);
    if (!s) { hint.textContent = $(inputId).value ? 'Station not found: pick one from the list' : ''; hint.className = 'hint bad'; return null; }
    hint.className = 'hint';
    hint.textContent = nice(s.name);
    return nearbyList(s, radius, reach);
  }
  function included(list, core) {
    return list.filter(function (x, i) { return i === 0 || (!state.skip[x.s.code] && (!core || x.kind !== 'rail')); }).map(function (x) { return x.s; });
  }

  // Major stations the direct trains pass between the two ends, more for longer routes
  // (about one per 70 km, 4 to 12). Ranked by size and how many trains pass, shown in route order.
  function suggestVias(q, direct) {
    var ends = idxSet(q.fromCore.concat(q.toCore)), freq = {};
    direct.forEach(function (r) {
      for (var j = r.p + 1; j < r.q; j++) {
        var m = r.t.stops[j];
        if (ends[m] || !isMajor(stations[m])) continue;
        freq[m] = (freq[m] || 0) + 1;
      }
    });
    state.conns.forEach(function (c) { var m = c.via.i; if (!ends[m] && isMajor(c.via)) freq[m] = (freq[m] || 0) + 1; });
    var a = q.from[0], b = q.to[0], span = a.lat != null && b.lat != null ? km(a, b) : 400;
    var k = Math.max(4, Math.min(12, Math.round(span / 70)));
    var list = Object.keys(freq).map(function (m) { return { s: stations[m], n: freq[m] }; });
    list.sort(function (x, y) { return atStation[y.s.i].length * Math.sqrt(y.n) - atStation[x.s.i].length * Math.sqrt(x.n); });
    list = list.slice(0, k);
    list.forEach(function (v) { v.d = v.s.lat != null && a.lat != null ? km(a, v.s) : 0; });
    return list.sort(function (x, y) { return x.d - y.d; });
  }

  function run() {
    var radius = +$('near').value, reach = +$('reach').value;
    var fromL = hintFor('from', 'fromHint', radius, reach), toL = hintFor('to', 'toHint', radius, reach);
    var date = $('date').value, viaS = $('via').value.trim() ? findStation($('via').value) : null;
    $('dateHint').textContent = date ? longDay(dayOf(date) * DAY) : '';
    $('viaHint').textContent = $('via').value.trim() && !viaS ? 'not found' : '';
    if (!fromL || !toL || !date) return;
    var from = included(fromL), to = included(toL);
    var w0 = absOf(date, $('after').value || '00:00'), conn = $('conn').value.split('-');
    var q = { from: from, to: to, w0: w0, w1: w0 + (+$('win').value) * 60,
              by: $('by').value ? parseDT($('by').value) : null,
              via: viaS ? [viaS] : null, minConn: +conn[0], maxConn: +conn[1],
              fromCore: included(fromL, true), toCore: included(toL, true) };
    state.query = q;
    state.near = { from: fromL, to: toL };
    state.nearInfo = {};
    fromL.concat(toL).forEach(function (x) { if (x.kind !== 'main') state.nearInfo[x.s.code] = x; });
    state.results = search(q);
    state.conns = connections(q, state.results);
    state.vias = suggestVias(q, viaS ? search(Object.assign({}, q, { via: null })) : state.results);
    if (viaS && !state.vias.some(function (v) { return v.s === viaS; })) state.vias.push({ s: viaS, n: 0 });
    state.legs = {};
    state.results.forEach(function (r) { state.legs[r.id] = r; });
    state.conns.forEach(function (c) { c.legs.forEach(function (l) { state.legs[l.id] = l; }); });
    state.open = {};
    var skip = Object.keys(state.skip).filter(function (c) {
      return fromL.concat(toL).some(function (x) { return x.s.code === c; });
    });
    var hash = 'from=' + fromL[0].s.code + '&to=' + toL[0].s.code + '&date=' + date +
      '&after=' + ($('after').value || '00:00') + '&win=' + $('win').value + '&near=' + radius + '&reach=' + reach +
      ($('by').value ? '&by=' + $('by').value : '') + (viaS ? '&via=' + viaS.code : '') +
      '&conn=' + $('conn').value + (skip.length ? '&skip=' + skip.join(',') : '');
    history.replaceState(null, '', '#' + hash);
    localStorage.setItem(PREFS_KEY, JSON.stringify({ from: fromL[0].s.code, to: toL[0].s.code, cls: $('cls').value, quota: $('quota').value }));
    banner(q);
    renderNearby();
    render();
  }

  // Chips for the nearby stations on each side: tap to leave one out. The count is
  // how many trains in this search use it (direct, or first/last leg of a change).
  function renderNearby() {
    var n = state.near, box = $('nearbyBox');
    if (!n) { box.hidden = true; return; }
    var used = {};
    function bump(c) { used[c] = (used[c] || 0) + 1; }
    // Count trains that stop there: before you get off (start side) or after you board (end side).
    function stops(t, a, b, side) {
      var seen = {};
      for (var j = Math.max(a, 0); j <= Math.min(b, t.stops.length - 1); j++) {
        var c = stations[t.stops[j]].code;
        if (!seen[c]) { seen[c] = true; bump(side + c); }
      }
    }
    state.results.forEach(function (r) { stops(r.t, 0, r.q - 1, 'f'); stops(r.t, r.p + 1, r.t.stops.length - 1, 't'); });
    state.conns.forEach(function (c) { stops(c.legs[0].t, 0, c.legs[0].q - 1, 'f'); stops(c.legs[1].t, c.legs[1].p + 1, c.legs[1].t.stops.length - 1, 't'); });
    function kmTxt(d) { return d < 10 ? d.toFixed(1) : Math.round(d); }
    function row(list, side, label) {
      // Small halts that no train in this search uses are hidden; they're still searched.
      var shown = list.filter(function (x) {
        return x.kind !== 'road' || isMajor(x.s) || used[side + x.s.code] || state.skip[x.s.code];
      });
      var hidden = list.length - shown.length;
      return '<div class="near-row"><span class="near-k">' + label + '</span>' + shown.map(function (x) {
        var main = x.kind === 'main', on = main || !state.skip[x.s.code], cnt = used[side + x.s.code] || 0;
        var where = main ? '' : x.kind === 'rail'
          ? Math.round(x.km) + ' km · ' + dur(x.rail) + ' by train'
          : kmTxt(x.km) + ' km by road' + (x.rail != null ? ', ' + dur(x.rail) + ' by train' : '');
        return '<button type="button" class="chip ' + x.kind + (on ? ' on' : '') + (cnt ? '' : ' idle') + '" data-code="' + x.s.code + '"' +
          (main ? ' disabled' : '') + ' aria-pressed="' + on + '" title="' + esc(nice(x.s.name)) + (where ? ', ' + where : '') +
          ' · ' + cnt + ' train' + (cnt === 1 ? '' : 's') + ' in this search' + (main ? '' : '. Tap to ' + (on ? 'leave out' : 'include')) + '">' +
          x.s.code +
          (main ? '' : ' <small>' + (x.kind === 'rail' ? shortDur(x.rail) : kmTxt(x.km) + ' km') + '</small>') +
          '<b>' + cnt + '</b></button>';
      }).join('') + (hidden ? '<span class="fine">+' + hidden + ' small station' + (hidden > 1 ? 's' : '') + ' with no trains here</span>' : '') + '</div>';
    }
    function viaRow() {
      if (!state.vias.length) return '';
      var cur = state.query.via ? state.query.via[0].code : null;
      return '<div class="near-row"><span class="near-k">Via</span>' + state.vias.map(function (v) {
        var on = v.s.code === cur;
        return '<button type="button" class="chip via' + (on ? ' on sel' : ' on') + '" data-via="' + v.s.code + '" aria-pressed="' + on + '" title="' +
          esc(nice(v.s.name)) + ' · on ' + v.n + ' of the routes found. Tap to ' + (on ? 'show every change point' : 'change trains / split tickets only here') + '">' +
          v.s.code + '<b>' + v.n + '</b></button>';
      }).join('') + (cur ? '<button type="button" class="chip clear" data-via="">Any</button>' : '') + '</div>';
    }
    box.hidden = false;
    box.innerHTML = row(n.from, 'f', 'Near ' + n.from[0].s.code) + row(n.to, 't', 'Near ' + n.to[0].s.code) + viaRow() +
      '<p class="fine near-legend">Solid: within road distance. Dashed: a major station further away, with the fastest direct train time. Numbers are trains in this search that stop there. Tap a station to leave it out; tap a Via to keep only routes through it.</p>';
  }

  function banner(q) {
    var feedEnd = TT.meta.feed_end, msgs = [];
    if (ymd(dayNo(q.w1)) > feedEnd) {
      msgs.push('Timetable data runs to ' + feedEnd.slice(6) + ' ' + MON[+feedEnd.slice(4, 6) - 1] + ' ' + feedEnd.slice(0, 4) +
        ', so later dates assume the schedule hasn\'t changed. Special trains added since then won\'t show.');
    }
    if (state.results.some(function (r) { return r.stale; })) {
      msgs.push('⚠ marks trains whose timetable entry has passed its end date. They\'re shown in case they still run.');
    }
    $('banner').hidden = !msgs.length;
    $('banner').innerHTML = msgs.join('<br>');
  }

  function sorted() {
    var key = { dep: 'depAbs', arr: 'arrAbs', travel: 'travel' }[state.sort];
    var f = $('filterText').value.trim().toUpperCase();
    var list = state.results.filter(function (r) {
      return !f || r.t.no.indexOf(f) >= 0 || r.t.name.toUpperCase().indexOf(f) >= 0;
    });
    return list.sort(function (a, b) {
      var x = key ? a[key] - b[key] : chartAbs(a) - chartAbs(b);
      return x || a.depAbs - b.depAbs;
    });
  }
  function byId(id) { return state.legs[id]; }

  // ---------- render ----------
  function render() {
    if (!state.query) return;
    renderSummary();
    renderList();
    renderVia();
    renderWatch();
  }

  function renderSummary() {
    var q = state.query, res = state.results, now = nowAbs();
    var title = esc(nice(q.from[0].name)) + ' → ' + esc(nice(q.to[0].name));
    var sub = dayLabel(q.w0) + ', ' + clock(q.w0) + ' – ' + (dayNo(q.w1) !== dayNo(q.w0) ? dayLabel(q.w1) + ', ' : '') + clock(q.w1);
    var html = '<h2>' + title + '<small>' + sub + (q.by ? ' · arriving by ' + dayLabel(q.by) + ' ' + clock(q.by) : '') + '</small></h2>';
    if (res.length) {
      var fastest = res.reduce(function (a, b) { return b.travel < a.travel ? b : a; });
      var next = res.filter(function (r) { return chartAbs(r) >= now && !liveChart(r); })
        .sort(function (a, b) { return chartAbs(a) - chartAbs(b); })[0];
      var seen = res.filter(function (r) { return r.chart.basis === 'seen' || liveChart(r); }).length;
      html += fig(res.length, res.length === 1 ? 'train' : 'trains') +
        fig(dur(fastest.travel), 'fastest · ' + fastest.t.no) +
        (next ? fig(clock(chartAbs(next)), 'next chart ' + rel(chartAbs(next)) + ' · ' + next.t.no, true) : fig('—', 'no charts still to come')) +
        fig(seen + '/' + res.length, 'with chart history');
    }
    if (state.conns.length) {
      var fc = state.conns.reduce(function (a, b) { return b.travel < a.travel ? b : a; });
      html += fig(state.conns.length, 'with one change · fastest ' + dur(fc.travel));
    }
    $('summary').innerHTML = html;
    $('viaPill').textContent = state.conns.length || '';
  }
  function fig(v, s, accent) { return '<div class="fig' + (accent ? ' accent' : '') + '"><b>' + v + '</b><span>' + esc(s) + '</span></div>'; }

  function renderList() {
    var list = sorted(), q = state.query;
    var travels = state.results.map(function (r) { return r.travel; }).sort(function (a, b) { return a - b; });
    var fastCut = travels.length ? travels[Math.floor(travels.length * 0.1)] : 0;
    var html = '', lastDay = null;
    list.forEach(function (r) {
      if (state.sort === 'dep' && dayNo(r.depAbs) !== lastDay) {
        lastDay = dayNo(r.depAbs);
        html += '<div class="day-head">' + longDay(r.depAbs) + '</div>';
      }
      html += tripHtml(r, q, r.travel <= fastCut);
    });
    if (!list.length) {
      html = '<div class="empty">' + (state.results.length ? 'No trains match the filter.' :
        'No trains in this window. Try a longer window, an earlier start time, or include nearby stations.') + '</div>';
    }
    $('list').innerHTML = html;
    $('liveStatus').textContent = $('liveStatus').dataset.busy ? $('liveStatus').textContent : list.length + ' of ' + state.results.length + ' trains';
  }

  function tripHtml(r, q, fast) {
    var t = r.t, from = boardCode(r), to = alightCode(r);
    var plus = dayNo(r.arrAbs) - dayNo(r.depAbs);
    var html = '<article class="trip' + (state.open[r.id] ? ' open' : '') + '" data-id="' + r.id + '">' +
      '<div class="trip-row" role="button" tabindex="0" aria-expanded="' + !!state.open[r.id] + '">' +
        '<div class="leg">' +
          '<div class="end"><b class="t">' + clock(r.depAbs) + '</b><span class="stn' + (from !== q.from[0].code ? ' alt' : '') + '">' + from + '</span></div>' +
          '<div class="mid">' +
            '<div class="tname"><span class="no">' + t.no + '</span>' + esc(nice(t.name)) +
              (r.stale ? ' <span class="warn" title="Timetable entry ended ' + t.end + '; assumed still running">⚠</span>' : '') + '</div>' +
            '<div class="line"><span' + (fast ? ' class="fast"' : '') + '>' + dur(r.travel) + '</span></div>' +
            '<div class="meta">' + runsLabel(t, r.p) + ' · ' + (r.q - r.p - 1 ? (r.q - r.p - 1) + (r.q - r.p - 1 === 1 ? ' stop' : ' stops') : 'non-stop') +
              altNote(from, q.from[0].code, 'from') + altNote(to, q.to[0].code, 'from') + '</div>' +
          '</div>' +
          '<div class="end r"><b class="t">' + clock(r.arrAbs) + (plus ? '<span class="plus">+' + plus + '</span>' : '') + '</b>' +
            '<span class="stn' + (to !== q.to[0].code ? ' alt' : '') + '">' + to + '</span></div>' +
        '</div>' +
        '<div class="side">' + chartBlock(r) + '<div class="avail">' + seatsBlock(r) + '</div></div>' +
      '</div>';
    if (state.open[r.id]) html += detailHtml(r);
    return html + '</article>';
  }

  // "· AGC is 1h20 by train from GWL" for trips using a rail-linked station.
  function altNote(code, mainCode, dir) {
    var x = state.nearInfo[code];
    if (!x || x.kind !== 'rail') return '';
    return '<span class="alt-note"> · ' + code + ' is ' + shortDur(x.rail) + ' by train ' + dir + ' ' + mainCode + '</span>';
  }

  function chartBlock(r) {
    var d = liveChart(r), raw = live.charts[legKey(r)], c = r.chart, now = nowAbs();
    var abs = chartAbs(r), tag, extra = '';
    if (d) {
      var v = vacancy(d);
      tag = '<span class="tag live" title="First chart ' + esc(d.chartOneDate) + '">LIVE</span>';
      extra = '<span class="vac' + (v.total ? '' : ' none') + '">' + (v.total ? v.total + ' vacant · ' + v.text : 'No vacant berths') + '</span>';
    } else {
      tag = c.basis === 'seen' ? '<span class="tag seen" title="Predicted from ' + c.n + ' logged chart(s)">SEEN</span>'
                               : '<span class="tag est" title="Rule of thumb: no logged charts yet">EST.</span>';
      var status = '';
      if (raw === 'loading') status = 'fetching chart…';
      else if (raw && raw.ok && raw.data && !raw.data.chartOneDate) status = 'not prepared yet';
      else if (raw && !raw.ok) status = 'IRCTC didn\'t respond';
      var soon = abs > now && abs - now <= 60;
      extra = '<span class="rel' + (soon ? ' soon' : '') + '">' + (status || rel(abs)) + '</span>';
    }
    return '<div class="chart"><span class="k">First chart</span><span class="v">' + clock(abs) + '</span> <span class="day">' + shortDay(abs) + '</span>' + tag + extra + '</div>';
  }

  // Row summary: the best seat-hunt result if a hunt ran, else the plain availability.
  function seatsBlock(r, noHunt) {
    if (!live.on) return '';
    var h = !noHunt && huntResult(r);
    if (h) {
      if (h.best) {
        var b = h.best, direct = b.o.kind === 'direct';
        return '<span class="av ' + scoreClass(b.score) + '" title="Best of ' + h.rows.length + ' options: ' + esc(b.o.label) + '">' +
          esc(b.ss.length > 1 ? b.ss.map(function (x) { return x.status.split('/')[0]; }).join(' + ') : b.ss[0].status) + '</span>' +
          (direct ? '' : '<span class="via-note">' + esc(b.o.label) + '</span>') + (h.pending ? '<span class="via-note">hunting… ' + h.pending + ' left</span>' : '');
      }
      if (h.pending) return '<span class="av bad">hunting… ' + h.pending + ' left</span>';
    }
    var v = live.seats[seatKey(r)];
    if (v === 'loading') return '<span class="av bad">checking…</span>';
    if (!v) return '<button type="button" class="btn small" data-act="seats" title="Check ' + $('cls').value + ' availability">' + $('cls').value + ' seats</button>' +
      (noHunt ? '' : ' <button type="button" class="btn small hunt-btn" data-act="hunt" title="Check nearby stations, longer tickets and split tickets on this train">Hunt</button>');
    if (!v.ok || !v.data || !v.data.ok) return '<button type="button" class="btn small" data-act="seats" title="' + esc(v.error || (v.data && v.data.error) || 'failed') + '">Retry</button>';
    var day = (v.data.data.calendar || []).filter(function (c) { return c.date === jDate(r); })[0];
    if (!day) return '<span class="av bad">no data</span>';
    return '<span class="av ' + avClass(day.statusCode || day.status) + '" title="' + esc($('cls').value + ' ' + (day.label || '')) + '">' + esc(day.status) + '</span>' +
      (noHunt ? '' : ' <button type="button" class="btn small hunt-btn" data-act="hunt" title="Check nearby stations, longer tickets and split tickets on this train">Hunt</button>');
  }
  function scoreClass(s) { return s < 1 ? 'ok' : s >= 9 ? 'bad' : 'wait'; }

  // Full seat-hunt table for one train, shown in its detail.
  function huntHtml(r) {
    var h = huntResult(r), title = '<h4>Seat hunt · ' + $('cls').value + ' · ' + $('quota').selectedOptions[0].textContent + '</h4>';
    if (!h) {
      return '<div class="hunt">' + title + '<p class="fine">Checks this train for your ticket, nearby boarding and alighting stations, a ticket from its origin or to its terminus, and split tickets at stations in between. Each one is a different quota pool, so one may have seats when yours doesn\'t.</p>' +
        '<p><button type="button" class="btn small primary" data-act="hunt">Run seat hunt</button></p></div>';
    }
    var rows = h.rows.slice().sort(function (a, b) {
      return (a.score == null ? 99 : a.score) - (b.score == null ? 99 : b.score);
    });
    return '<div class="hunt">' + title + '<div class="scroll"><table class="hunt-t stack"><thead><tr><th>Option</th><th>Ticket</th><th>Status</th><th>How</th></tr></thead><tbody>' +
      rows.map(function (row) {
        var isBest = h.best === row;
        return '<tr' + (isBest ? ' class="best"' : '') + '><td data-l="Option"><b>' + esc(row.o.label) + '</b>' + (isBest ? ' <span class="tag seen">BEST</span>' : '') + '</td>' +
          '<td data-l="Ticket">' + row.o.segs.map(function (s) {
            return '<span class="tk">' + s.from + ' → ' + s.to + ' <small>' + shortDay(dayOf(s.date) * DAY) + '</small></span>';
          }).join('') + '</td>' +
          '<td data-l="Status">' + row.ss.map(function (x) {
            if (x.state === 'done') return '<span class="av ' + scoreClass(x.score) + '" title="' + esc(x.label || '') + '">' + esc(x.status) + '</span>';
            if (x.state === 'error') return '<span class="av err" title="' + esc(x.error) + '">failed</span>';
            return '<span class="av bad">checking…</span>';
          }).join(' ') + '</td>' +
          '<td data-l="How" class="fine">' + esc(row.o.note) + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<p class="fine">Status is for the date the train leaves the ticket\'s first station. Book the best option quickly: availability changes by the minute. ' +
      '<button type="button" class="btn small" data-act="hunt">Hunt again</button></p></div>';
  }

  function stopsHtml(r) {
    var t = r.t, idx = [];
    for (var i = r.p; i <= r.q; i++) idx.push(i);
    if (idx.length > 9) idx = idx.slice(0, 4).concat([-1], idx.slice(-3));
    var hidden = (r.q - r.p + 1) - 7;
    return '<ul class="stops">' + idx.map(function (i) {
      if (i < 0) return '<li class="more">' + hidden + ' more stops</li>';
      var s = stations[t.stops[i]], key = i === r.p || i === r.q;
      var abs = r.o * DAY + (i === r.p ? t.dep[i] : t.arr[i]);
      return '<li' + (key ? ' class="key"' : '') + '><span>' + clock(abs) + '</span><i></i><span>' + esc(nice(s.name)) + '</span><span class="c">' + s.code + '</span></li>';
    }).join('') + '</ul>';
  }

  function detailHtml(r) {
    var t = r.t, c = r.chart;
    var origin = stations[t.stops[0]], dest = stations[t.stops[t.stops.length - 1]];
    // Journey column
    var h = '<div class="detail"><div><h4>Your journey</h4>' + stopsHtml(r) +
      '<p class="fine">' + t.no + ' runs ' + esc(nice(origin.name)) + ' → ' + esc(nice(dest.name)) + '. Timetable entry valid ' +
      t.start.slice(6) + '/' + t.start.slice(4, 6) + '/' + t.start.slice(0, 4) + ' – ' + t.end.slice(6) + '/' + t.end.slice(4, 6) + '/' + t.end.slice(0, 4) +
      (t.calMissing ? '; its running days come from its service id, because the feed\'s calendar entry is missing' : '') + '.</p></div>';

    // Chart column
    h += '<div><h4>First chart</h4>';
    var d = liveChart(r), raw = live.charts[legKey(r)];
    if (d) {
      h += '<p>Chart came out <b>' + esc(d.chartOneDate) + '</b>' + (d.remote ? ' at <span class="cs">' + esc(d.remote) + '</span>' : '') +
        (d.chartTwoDate ? '. 2nd chart <b>' + esc(d.chartTwoDate) + '</b>' : '') + (d.nextRemote ? '. Next charting station <span class="cs">' + esc(d.nextRemote) + '</span>' : '') + '.</p>';
      if (d.error) h += '<p class="err">' + esc(d.error) + '</p>';
      if (d.cdd && d.cdd.length) {
        h += '<p class="fine">Coaches with vacant berths are highlighted. Tap one to see its berths.</p><div class="coaches">' + d.cdd.map(function (co) {
          var has = co.vacantBerths > 0;
          return '<button type="button" class="coach' + (has ? ' has' : '') + '" data-act="coach" data-coach="' + esc(co.coachName) +
            '" data-cls="' + esc(co.classCode) + '"' + (has ? '' : ' disabled') + '>' + esc(co.coachName) + ' <small>' + esc(co.classCode) + '</small>' +
            (has ? ' · ' + co.vacantBerths : '') + '</button>';
        }).join('') + '</div>';
        d.cdd.forEach(function (co) { h += coachHtml(r, co); });
      }
      h += '<p><button type="button" class="btn small" data-act="chart">Refresh chart</button> <span class="fine">' + raw.attempts + ' tr' + (raw.attempts > 1 ? 'ies' : 'y') + (raw.cached ? ', cached' : '') + '</span></p>';
    } else {
      if (c.basis === 'seen') {
        h += '<p>Expected <b>' + dayLabel(c.abs) + ', ' + clock(c.abs) + '</b> (' + rel(c.abs) + ') at <span class="cs">' + esc(c.stn) + '</span>, from ' + c.n + ' logged chart' + (c.n > 1 ? 's' : '') +
          (c.hi - c.lo > 0 ? '. Seen between ' + clock(c.lo) + ' and ' + clock(c.hi) : '') + '.</p>';
      } else if (c.rule === 'origin') {
        h += '<p>Roughly <b>' + dayLabel(c.abs) + ', ' + clock(c.abs) + '</b> (' + rel(c.abs) + '). You board where the train starts, so this uses the 8-hour rule.</p>';
      } else {
        h += '<p>Roughly <b>' + dayLabel(c.abs) + ', ' + clock(c.abs) + '</b> (' + rel(c.abs) + '). This assumes <span class="cs">' + esc(c.stn) +
          '</span> is the charting station. If the train is charted earlier on its route, the chart comes earlier.</p>';
      }
      if (live.on) {
        if (raw === 'loading') h += '<p class="fine">Asking IRCTC… (2s per try, up to 8 tries)</p>';
        else {
          if (raw && raw.ok && raw.data && !raw.data.chartOneDate) h += '<p class="fine">IRCTC says the chart isn\'t prepared yet.</p>';
          if (raw && !raw.ok) h += '<p class="err">' + esc(raw.error || 'failed') + '</p>';
          h += '<p><button type="button" class="btn small" data-act="chart">' + (raw ? 'Check again' : 'Fetch chart from IRCTC') + '</button></p>';
        }
      }
    }
    var seen = LOG.filter(function (s) { return s.train === t.no; });
    if (seen.length) {
      h += '<h4>Logged charts</h4><ul class="sight">' + seen.map(function (s) {
        var a = analyse(s);
        return '<li><b>' + dayLabel(parseDT(s.chart)) + ', ' + esc(s.chart.slice(11, 16)) + '</b> at <span class="cs">' + esc(s.chartStn) + '</span> · for ' +
          dayLabel(dayOf(s.journeyDate) * DAY) + ' from ' + esc(s.board) +
          (a.ok ? ' · ' + dur(a.gap) + ' ahead' : ' · ' + esc(a.why)) + (s.local ? '<span class="tag browser">BROWSER</span>' : '') + '</li>';
      }).join('') + '</ul>';
    }
    h += '</div>';

    // Availability column
    if (live.on) {
      h += '<div><h4>Availability · ' + $('cls').value + ' · ' + $('quota').selectedOptions[0].textContent + '</h4>';
      var v = live.seats[seatKey(r)];
      if (v && v !== 'loading' && v.ok && v.data && v.data.ok) {
        h += '<div class="cal">' + (v.data.data.calendar || []).map(function (c2) {
          return '<span class="av ' + avClass(c2.statusCode || c2.status) + (c2.date === jDate(r) ? ' cur' : '') + '" title="' + esc(c2.label || '') + '">' +
            c2.date.slice(8) + '/' + c2.date.slice(5, 7) + ' · ' + esc(c2.status) + '</span>';
        }).join('') + '</div><p class="fine">From trainchartvacancy.com. The outlined date is this journey.</p>';
      } else if (v === 'loading') {
        h += '<p class="fine">Checking…</p>';
      } else {
        if (v) h += '<p class="err">' + esc(v.error || (v.data && v.data.error) || 'failed') + '</p>';
        h += '<p><button type="button" class="btn small" data-act="seats">Check availability</button></p>';
      }
      h += '</div>' + huntHtml(r);
    }
    return h + '</div>';
  }

  // ---------- one-change journeys ----------
  function legHtml(l) {
    var plus = dayNo(l.arrAbs) - dayNo(l.depAbs);
    return '<div class="c-leg" data-id="' + l.id + '">' +
      '<div class="c-times"><b>' + clock(l.depAbs) + '</b> <span class="cs">' + boardCode(l) + '</span> → <b>' + clock(l.arrAbs) + '</b>' +
        (plus ? '<span class="plus">+' + plus + '</span>' : '') + ' <span class="cs">' + alightCode(l) + '</span></div>' +
      '<div class="tname"><span class="no">' + l.t.no + '</span>' + esc(nice(l.t.name)) + (l.stale ? ' <span class="warn" title="Timetable entry ended ' + l.t.end + '; assumed still running">⚠</span>' : '') + '</div>' +
      '<div class="meta">' + dur(l.travel) + ' · ' + shortDay(l.depAbs) + ' · ' + runsLabel(l.t, l.p) + '</div>' +
      '<div class="c-side">' + chartBlock(l) + '<div class="avail">' + seatsBlock(l, true) +
        (live.on && !liveChart(l) && l.chart.abs <= nowAbs() + 30 && l.depAbs > nowAbs() && live.charts[legKey(l)] !== 'loading'
          ? ' <button type="button" class="btn small" data-act="chart">Chart</button>' : '') + '</div></div>' +
    '</div>';
  }

  function renderVia() {
    var q = state.query, list = state.conns.slice();
    var key = { dep: 'depAbs', arr: 'arrAbs', travel: 'travel' }[state.viaSort] || 'arrAbs';
    list.sort(function (a, b) { return a[key] - b[key] || a.arrAbs - b.arrAbs; });
    $('viaList').innerHTML = list.length ? list.map(function (c) {
      var plus = dayNo(c.arrAbs) - dayNo(c.depAbs);
      return '<article class="conn">' +
        '<div class="conn-head"><b>' + clock(c.depAbs) + ' → ' + clock(c.arrAbs) + (plus ? '<span class="plus">+' + plus + '</span>' : '') + '</b>' +
          '<span>' + dur(c.travel) + ' · change at <span class="cs">' + c.via.code + '</span> ' + esc(nice(c.via.name)) + ' · ' + dur(c.wait) + ' wait' +
          (c.alts > 1 ? ' · <span class="fine" title="These two trains also meet at other stations">' + c.alts + ' places to change</span>' : '') + '</span>' +
          (live.on ? '<button type="button" class="btn small" data-act="connseats" data-cid="' + esc(c.id) + '">Seats on both</button>' : '') + '</div>' +
        legHtml(c.legs[0]) + '<div class="c-change">Change at ' + esc(nice(c.via.name)) + ' · ' + dur(c.wait) + '</div>' + legHtml(c.legs[1]) +
      '</article>';
    }).join('') : '<div class="empty">' + (q && q.via ? 'No one-change journeys via ' + q.via[0].code + ' in this window. Try a longer change time, or clear the Via box.'
      : 'No one-change journeys in this window. Try a longer change time or window.') + '</div>';
    $('viaStatus').textContent = $('viaStatus').dataset.busy ? $('viaStatus').textContent : list.length + ' journeys with one change';
  }
  function connById(id) { return state.conns.filter(function (c) { return c.id === id; })[0]; }

  function coachHtml(r, co) {
    var cc = live.coaches[legKey(r) + '|' + co.coachName];
    if (!cc) return '';
    var h = '<p><b>' + esc(co.coachName) + '</b> ';
    if (cc === 'loading') return h + '<span class="fine">loading berths…</span></p>';
    if (!cc.ok) return h + '<span class="err">' + esc(cc.error || 'failed') + '</span></p>';
    var rows = cc.data.bdd || [];
    if (!rows.length) return h + '<span class="fine">' + esc(cc.data.error || 'no berth details') + '</span></p>';
    return h + '</p>' + berthTable(rows);
  }

  // Berth rows: show every field IRCTC returns, nested segments flattened to text.
  function berthTable(rows) {
    var cols = [];
    rows.forEach(function (b) { Object.keys(b).forEach(function (k) { if (cols.indexOf(k) < 0) cols.push(k); }); });
    function cell(v) {
      if (v == null) return '';
      if (Array.isArray(v)) return v.map(function (x) { return typeof x === 'object' ? Object.keys(x).map(function (k) { return x[k]; }).join(' ') : x; }).join('; ');
      if (typeof v === 'object') return Object.keys(v).map(function (k) { return k + ': ' + v[k]; }).join(', ');
      return v;
    }
    return '<div class="scroll"><table><thead><tr>' + cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (b) { return '<tr>' + cols.map(function (c) { return '<td>' + esc(cell(b[c])) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
  }

  function renderWatch() {
    var now = nowAbs(), list = state.results.slice().sort(function (a, b) { return chartAbs(a) - chartAbs(b); });
    var html = '', placedNow = false;
    function nowLine() { placedNow = true; return '<div class="now"><span>Now ' + clock(now) + '</span><span></span></div>'; }
    list.forEach(function (r) {
      var abs = chartAbs(r), d = liveChart(r), raw = live.charts[legKey(r)];
      if (!placedNow && abs > now) html += nowLine();
      var cls = d ? 'live' : abs <= now ? 'past' : '';
      var tag = d ? '<span class="tag live">LIVE</span>' : r.chart.basis === 'seen' ? '<span class="tag seen">SEEN</span>' : '<span class="tag est">EST.</span>';
      var info = d ? (function (v) { return '<span class="vac' + (v.total ? '' : ' none') + '">' + (v.total ? v.total + ' vacant · ' + v.text : 'No vacant berths') + '</span>'; })(vacancy(d))
        : raw === 'loading' ? '<span class="rel">fetching…</span>'
        : raw && raw.ok && raw.data && !raw.data.chartOneDate ? '<span class="rel">not prepared yet</span>'
        : '<span class="rel' + (abs > now && abs - now <= 60 ? ' soon' : '') + '">' + rel(abs) + '</span>';
      var act = live.on && !d && abs <= now + 30 && r.depAbs > now
        ? '<button type="button" class="btn small" data-act="chart"' + (raw === 'loading' ? ' disabled' : '') + '>Fetch</button>' : '';
      html += '<div class="w-row ' + cls + '" data-id="' + r.id + '">' +
        '<div class="w-time"><b>' + clock(abs) + '</b><span>' + shortDay(abs) + '</span></div><span class="dot"></span>' +
        '<div class="w-main"><div class="tname"><span class="no">' + r.t.no + '</span>' + esc(nice(r.t.name)) + tag + '</div>' +
        '<div class="meta">Leaves ' + boardCode(r) + ' ' + shortDay(r.depAbs) + ' ' + clock(r.depAbs) + ' · ' + dur(r.travel) +
        ' · charted at ' + esc(d ? d.remote || r.chart.stn : r.chart.stn) + '</div>' + info + '</div>' +
        '<div class="w-act">' + act + '</div></div>';
    });
    if (!placedNow && list.length) html += nowLine();
    $('watch').innerHTML = list.length ? html : '<div class="empty">Search for trains to see when their charts come out.</div>';
  }

  // ---------- chart log table ----------
  function renderLog() {
    var f = $('logFilter').value.trim().toUpperCase();
    var list = LOG.filter(function (s) {
      return !f || s.train.indexOf(f) >= 0 || s.board.indexOf(f) >= 0 || s.chartStn.indexOf(f) >= 0 ||
        ((byNo[s.train] || {}).name || '').toUpperCase().indexOf(f) >= 0;
    }).sort(function (a, b) { return b.journeyDate.localeCompare(a.journeyDate) || a.train.localeCompare(b.train); });
    $('logRows').innerHTML = list.map(function (s) {
      var a = analyse(s), t = byNo[s.train];
      return '<tr><td data-l="Train"><span class="no">' + esc(s.train) + '</span> ' + esc(t ? nice(t.name) : '') + '</td>' +
        '<td data-l="Boarding"><span class="cs">' + esc(s.board) + '</span></td><td data-l="Charted at"><span class="cs">' + esc(s.chartStn) + '</span></td>' +
        '<td data-l="Journey date">' + esc(s.journeyDate) + '</td><td data-l="First chart">' + esc(s.chart) + (s.local ? '<span class="tag browser">BROWSER</span>' : '') + '</td>' +
        '<td data-l="Gap">' + (a.ok ? dur(a.gap) : '<span class="fine">' + esc(a.why) + '</span>') + '</td>' +
        '<td>' + (s.local ? '<button class="del" data-li="' + s.li + '" title="Delete this sighting" aria-label="Delete">×</button>' : '') + '</td></tr>';
    }).join('') || '<tr><td colspan="7" class="empty">No sightings match.</td></tr>';
    $('logCount').textContent = list.length + ' sightings';
    $('logPill').textContent = LOG.length;
  }

  function refreshLog() {
    LOG = allLog();
    renderLog();
    if (state.query) {
      Object.keys(state.legs).forEach(function (k) { var r = state.legs[k]; r.chart = predict(r.t, r.p, r.o); });
      render();
    }
  }

  // Run tasks one after another so bulk checks stay gentle on both services.
  // Only one bulk job runs at a time; the Stop button ends it after the current task.
  var job = null;
  function sequence(list, fn, label, statusId) {
    var st = $(statusId || 'liveStatus'), i = 0;
    if (job) job.stop = true;
    var me = job = { stop: false };
    function finish(msg) {
      delete st.dataset.busy; st.textContent = msg;
      if (job === me) { job = null; $('stopJob').hidden = true; $('viaStop').hidden = true; }
    }
    function next() {
      if (me.stop) return finish(label + ': stopped after ' + i + ' of ' + list.length);
      if (i >= list.length) return finish(label + ': done (' + list.length + ')');
      st.dataset.busy = '1';
      st.textContent = label + ' ' + (i + 1) + ' of ' + list.length + '…';
      fn(list[i++]).then(next);
    }
    if (!list.length) { st.textContent = label + ': nothing to fetch'; job = null; return; }
    $('stopJob').hidden = false; $('viaStop').hidden = false;
    next();
  }

  function setTab(name) {
    state.tab = name;
    document.querySelectorAll('.tab').forEach(function (b) { b.setAttribute('aria-selected', b.dataset.tab === name ? 'true' : 'false'); });
    document.querySelectorAll('.panel').forEach(function (p) { p.hidden = p.dataset.panel !== name; });
    $('summary').hidden = name === 'log' || name === 'help';
  }

  // ---------- events ----------
  function connSeats(c) { return Promise.all(c.legs.map(fetchSeats)); }

  function onAction(e) {
    var btn = e.target.closest('button[data-act]');
    if (btn && btn.dataset.act === 'connseats') { var c = connById(btn.dataset.cid); if (c) connSeats(c); return; }
    var host = e.target.closest('[data-id]');
    if (!host) return;
    var r = byId(host.dataset.id);
    if (!r) return;
    if (btn) {
      if (btn.dataset.act === 'seats') fetchSeats(r);
      else if (btn.dataset.act === 'hunt') hunt(r);
      else if (btn.dataset.act === 'chart') fetchChart(r);
      else if (btn.dataset.act === 'coach') fetchCoach(r, btn.dataset.coach, btn.dataset.cls);
      return;
    }
    if (e.target.closest('.trip-row')) { state.open[r.id] = !state.open[r.id]; renderList(); }
  }

  function bind() {
    $('stationList').innerHTML = stations.filter(function (s) { return atStation[s.i].length; })
      .map(function (s) { return '<option value="' + esc(stationValue(s)) + '">'; }).join('');

    $('search').addEventListener('submit', function (e) { e.preventDefault(); run(); });
    ['near', 'reach', 'win', 'date', 'after', 'by', 'from', 'to', 'via', 'conn'].forEach(function (id) { $(id).addEventListener('change', run); });
    ['cls', 'quota'].forEach(function (id) { $(id).addEventListener('change', function () { run(); }); });
    $('swap').addEventListener('click', function () {
      var a = $('from').value; $('from').value = $('to').value; $('to').value = a; run();
    });
    document.querySelectorAll('[data-sort]').forEach(function (c) {
      c.addEventListener('click', function () {
        state.sort = c.dataset.sort;
        document.querySelectorAll('[data-sort]').forEach(function (x) { x.setAttribute('aria-pressed', x === c ? 'true' : 'false'); });
        renderList();
      });
    });
    document.querySelectorAll('.tab').forEach(function (b) { b.addEventListener('click', function () { setTab(b.dataset.tab); }); });
    $('filterText').addEventListener('input', renderList);
    $('list').addEventListener('click', onAction);
    $('list').addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('trip-row')) { e.preventDefault(); onAction(e); }
    });
    $('watch').addEventListener('click', onAction);
    $('viaList').addEventListener('click', onAction);
    $('nearbyBox').addEventListener('click', function (e) {
      var b = e.target.closest('.chip');
      if (!b || b.disabled) return;
      if (b.dataset.via != null) {
        var cur = findStation($('via').value);
        $('via').value = b.dataset.via && (!cur || cur.code !== b.dataset.via) ? stationValue(byCode[b.dataset.via]) : '';
        return run();
      }
      var c = b.dataset.code;
      if (state.skip[c]) delete state.skip[c]; else state.skip[c] = true;
      run();
    });
    document.querySelectorAll('[data-vsort]').forEach(function (c) {
      c.addEventListener('click', function () {
        state.viaSort = c.dataset.vsort;
        document.querySelectorAll('[data-vsort]').forEach(function (x) { x.setAttribute('aria-pressed', x === c ? 'true' : 'false'); });
        renderVia();
      });
    });

    $('seatsAll').addEventListener('click', function () {
      sequence(sorted().filter(function (r) { var v = live.seats[seatKey(r)]; return !v || (v !== 'loading' && !v.ok); }), fetchSeats, 'Availability');
    });
    $('huntAll').addEventListener('click', function () {
      sequence(sorted().filter(function (r) { return !live.hunts[huntKey(r)]; }), hunt, 'Seat hunt');
    });
    $('viaSeats').addEventListener('click', function () {
      sequence(state.conns.slice().sort(function (a, b) { return a.arrAbs - b.arrAbs; }), connSeats, 'Seats', 'viaStatus');
    });
    function stop() { if (job) job.stop = true; }
    $('stopJob').addEventListener('click', stop);
    $('viaStop').addEventListener('click', stop);
    $('chartsAll').addEventListener('click', function () {
      var now = nowAbs();
      sequence(sorted().filter(function (r) { return r.chart.abs <= now + 30 && r.depAbs > now && !liveChart(r); }), fetchChart, 'Charts');
    });

    $('logFilter').addEventListener('input', renderLog);
    $('logRows').addEventListener('click', function (e) {
      var b = e.target.closest('.del');
      if (!b) return;
      var list = localLog(); list.splice(+b.dataset.li, 1); saveLocal(list); refreshLog();
    });
    $('addForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var board = findStation($('aBoard').value), cs = findStation($('aChartStn').value);
      var s = { train: $('aTrain').value.trim(), board: board && board.code, chartStn: cs && cs.code,
                journeyDate: $('aJd').value, chart: $('aChart').value.replace('T', ' '), source: 'added in app' };
      var err = !board ? 'Boarding station not found.' : !cs ? 'Charting station not found.' : null;
      if (!err) { var a = analyse(s); if (!a.ok) err = 'Check the sighting: ' + a.why + '.'; }
      $('addErr').hidden = !err; $('addErr').textContent = err || '';
      if (err) return;
      var list = localLog(); list.push(s); saveLocal(list);
      $('aTrain').value = ''; $('aChart').value = '';
      refreshLog();
    });
    $('exportBtn').addEventListener('click', function () {
      var list = localLog(), box = $('exportBox');
      box.hidden = false;
      box.value = list.length
        ? list.map(function (s) { return '  ' + JSON.stringify(s) + ','; }).join('\n')
        : '// No sightings saved in this browser yet.';
      box.select();
      if (list.length && navigator.clipboard) navigator.clipboard.writeText(box.value).catch(function () {});
    });

    $('feedTag').textContent = trains.length.toLocaleString('en-IN') + ' trains · ' + stations.length.toLocaleString('en-IN') +
      ' stations · timetable ' + TT.meta.feed_version.slice(0, 10);
    $('feedVer').textContent = 'version ' + TT.meta.feed_version + ', built ' + TT.meta.built;

    // A pasted or bookmarked link: load its search. (run() itself uses replaceState, which doesn't fire this.)
    window.addEventListener('hashchange', function () { fillForm(); run(); });

    // Keep countdowns fresh without disturbing typing.
    setInterval(function () { if (!document.activeElement || !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) render(); }, 30000);
  }

  bind();
  fillForm();
  renderLog();
  run();
  checkLive().then(function (on) {
    live.on = on;
    $('liveDot').hidden = !on;
    $('liveActions').hidden = !on;
    $('viaActions').hidden = !on;
    $('offlineNote').hidden = on;
    render();
  });
})();
