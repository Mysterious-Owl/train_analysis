/* Train Chart Planner: Direct trains, one-change journeys and via suggestions for a query. */
'use strict';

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
