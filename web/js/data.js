/* Train Chart Planner: Timetable indexes (window.TIMETABLE), running days, stations and what counts as nearby. */
'use strict';

var TT = window.TIMETABLE;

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
