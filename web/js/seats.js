/* Train Chart Planner: Seat availability: classes, the seat-check window, ticket status and the seat hunt. */
'use strict';

// ---------- classes ----------
// "ANY" = every class the train runs. trainchartvacancy tells us a train's classes when
// asked for one it doesn't run; the server probes that once per train and caches it.
var CLASS_ORDER = ['1A', 'EA', 'EC', '2A', 'FC', '3A', 'EV', 'VS', '3E', 'CC', 'VC', 'SL', '2S'];
// Ticked classes (none ticked counts as all). With one class we ask for it directly;
// with several we learn the train's classes first and check the ticked ones it runs.
var ALL_CLS = ['1A', '2A', '3A', '3E', 'SL', 'CC', 'EC', '2S', 'EA', 'EV', 'VS', 'VC'];
function selCls() {
  var a = [].map.call(document.querySelectorAll('#clsBox input:checked'), function (i) { return i.value; });
  return a.length ? a : ALL_CLS.slice();
}
function anyCls() { return selCls().length !== 1; }
function curCls() { return selCls()[0]; }
function clsLabel() { var a = selCls(); return a.length === ALL_CLS.length ? 'all classes' : a.join(' · '); }
function learnClasses(no, list) {
  if (!list || !list.length) return;
  list = list.slice().sort(function (a, b) { return CLASS_ORDER.indexOf(a.code) - CLASS_ORDER.indexOf(b.code); });
  live.classes[no] = { ok: true, classes: list };
}
function trainClasses(no) { var c = live.classes[no]; return c && c.ok ? c.classes.map(function (x) { return x.code; }) : null; }
function fetchClasses(no, sg) {
  var c = live.classes[no];
  if (c && c.ok) return Promise.resolve(trainClasses(no));
  if (c && c.p) return c.p;
  var q = new URLSearchParams({ train: no, from: sg.from, to: sg.to, date: sg.date });
  var p = apiRetry('/api/classes?' + q).then(function (res) {
    if (res.ok && res.classes) learnClasses(no, res.classes);
    else live.classes[no] = { ok: false, error: res.error || 'could not get classes' };
    render();
    return trainClasses(no) || [];
  });
  live.classes[no] = { loading: true, p: p };
  render();
  return p;
}
// Classes to check for a train right now (null while unknown in ANY mode).
function clsFor(no) {
  if (!anyCls()) return [curCls()];
  var t = trainClasses(no), a = selCls();
  return t ? t.filter(function (c) { return a.indexOf(c) >= 0; }) : null;
}

// Seat checks only for trains leaving on the searched date or the day after (any date
// can be searched), and not ones that have already left. Keeps calls to trainchartvacancy.com down.
function seatDays() { var d = dayNo(state.query.w0); return [d, d + 1]; }
function seatsOpen(r) {
  var d = dayNo(r.depAbs), w = seatDays();
  return d >= w[0] && d <= w[1] && r.depAbs > nowAbs();
}
function seatRule() { var w = seatDays(); return 'trains leaving ' + shortDay(w[0] * DAY) + ' or ' + shortDay(w[1] * DAY); }
function seatsClosedText(r) { return r.depAbs <= nowAbs() ? 'departed' : 'seats: ' + shortDay(seatDays()[0] * DAY) + '–' + shortDay(seatDays()[1] * DAY) + ' only'; }
// One answer covers about two weeks of dates for the same train, stations and class.
function routeKey(no, sg, cls) { return [no, sg.from, sg.to, cls, $('quota').value].join('|'); }
function routeHit(no, sg, cls) {
  var v = live.routes[routeKey(no, sg, cls)];
  return v && (v.data.data.calendar || []).some(function (c) { return c.date === sg.date; }) ? v : null;
}

// Availability for one ticket in one class.
function fetchSeg(no, sg, cls) {
  var k = segKey(no, sg, cls), cur = live.seats[k];
  if (cur === 'loading' || (cur && cur.ok && cur.data && cur.data.ok)) return Promise.resolve();
  var hit = routeHit(no, sg, cls);
  if (hit) { live.seats[k] = hit; render(); return Promise.resolve(); }
  live.seats[k] = 'loading'; render();
  var q = new URLSearchParams({ train: no, from: sg.from, to: sg.to, date: sg.date, 'class': cls, quota: $('quota').value });
  return apiRetry('/api/seats?' + q).then(function (res) {
    if (res.data && res.data.reason === 'class_not_available') learnClasses(no, res.data.available);
    if (res.ok && res.data && res.data.ok) live.routes[routeKey(no, sg, cls)] = res;
    live.seats[k] = res; render();
  });
}
function legSeg(r) { return { from: boardCode(r), to: alightCode(r), date: jDate(r) }; }
// Your ticket in the chosen class, or in every class the train runs.
function fetchSeats(r) {
  if (!seatsOpen(r)) return Promise.resolve();
  var sg = legSeg(r);
  if (!anyCls()) return fetchSeg(r.t.no, sg, curCls());
  return fetchClasses(r.t.no, sg).then(function () {
    return Promise.all((clsFor(r.t.no) || []).map(function (c) { return fetchSeg(r.t.no, sg, c); }));
  });
}

// Status of one ticket from the cache: {state: 'none'|'loading'|'nocls'|'error'|'done', status, label, score}.
function segStatus(no, sg, cls) {
  var v = live.seats[segKey(no, sg, cls)] || routeHit(no, sg, cls);
  if (!v) return { state: 'none' };
  if (v === 'loading') return { state: 'loading' };
  if (v.data && v.data.reason === 'class_not_available') return { state: 'nocls', error: v.data.message || ('Train does not run ' + cls) };
  if (!v.ok || !v.data || !v.data.ok) return { state: 'error', error: v.error || (v.data && (v.data.message || v.data.error)) || 'failed' };
  var day = (v.data.data.calendar || []).filter(function (c) { return c.date === sg.date; })[0];
  if (!day) return { state: 'error', error: 'no data for ' + sg.date };
  return { state: 'done', status: day.status, code: day.statusCode, label: day.label, score: avScore(day.status),
           stale: !!v.stale, ageMin: v.fetchedAt ? Math.max(0, Math.round((Date.now() - v.fetchedAt) / 60000)) : 0 };
}
// Your ticket's state across the classes in play: 'none' | 'loading' | 'done'.
function seatState(r) {
  var no = r.t.no, c = live.classes[no];
  if (anyCls() && c && c.loading) return 'loading';
  var list = clsFor(no);
  if (!list) return c && c.ok === false ? 'done' : 'none';
  var ss = list.map(function (k) { return segStatus(no, legSeg(r), k).state; });
  if (ss.some(function (s) { return s === 'loading'; })) return 'loading';
  if (ss.some(function (s) { return s === 'none' || s === 'error'; })) return 'none';
  return 'done';
}
// "AVAILABLE-0002/..." -> "AVL 2", "RLWL41/WL33" -> "RLWL41".
function shortSt(s) {
  s = String(s || '').split('/')[0];
  var m = s.match(/^(?:AVAILABLE|CURR_AVBL|AVL)\W*0*(\d+)/i);
  return m ? 'AVL ' + m[1] : s;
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
function huntKey(r) { return r.id + '|' + selCls().join(',') + '|' + $('quota').value; }
// In ANY mode: first your ticket in every class, then the other options only in the
// classes where your ticket isn't already available.
function hunt(r) {
  if (!seatsOpen(r)) return Promise.resolve();
  var key = huntKey(r), no = r.t.no, again = !!live.hunts[key];
  var opts = huntOptions(r), direct = opts[0].segs[0];
  var h = live.hunts[key] = { opts: opts, classes: null, huntCls: null };
  function allSegs(classes) {
    var out = [];
    opts.forEach(function (o) { o.segs.forEach(function (s) { classes.forEach(function (c) { out.push([s, c]); }); }); });
    return out;
  }
  render();
  var getCls = anyCls() ? fetchClasses(no, direct).then(function () { return clsFor(no) || []; }) : Promise.resolve([curCls()]);
  return getCls.then(function (classes) {
    h.classes = classes;
    if (again) allSegs(classes).forEach(function (x) { var k = segKey(no, x[0], x[1]); if (live.seats[k] !== 'loading') { delete live.seats[k]; delete live.routes[routeKey(no, x[0], x[1])]; } });
    return Promise.all(classes.map(function (c) { return fetchSeg(no, direct, c); })).then(function () {
      h.huntCls = !anyCls() ? classes : classes.filter(function (c) {
        var s = segStatus(no, direct, c);
        return s.state !== 'nocls' && !(s.state === 'done' && s.score < 1);
      });
      render();
      var todo = [];
      opts.slice(1).forEach(function (o) { o.segs.forEach(function (s) { h.huntCls.forEach(function (c) { todo.push(fetchSeg(no, s, c)); }); }); });
      return Promise.all(todo);
    });
  });
}
// Rows of option x class with combined status, plus the best finished one.
function huntResult(r) {
  var h = live.hunts[huntKey(r)];
  if (!h) return null;
  if (!h.classes) return { rows: [], best: null, pending: 1, h: h };
  var best = null, pending = 0, rows = [];
  h.opts.forEach(function (o, i) {
    var classes = i === 0 ? h.classes : (h.huntCls || []);
    classes.forEach(function (c) {
      var ss = o.segs.map(function (s) { return segStatus(r.t.no, s, c); });
      if (ss.some(function (x) { return x.state === 'nocls'; })) return;
      var st = ss.some(function (x) { return x.state === 'loading' || x.state === 'none'; }) ? 'loading'
        : ss.some(function (x) { return x.state === 'error'; }) ? 'error' : 'done';
      var score = st === 'done' ? Math.max.apply(null, ss.map(function (x) { return x.score; })) : null;
      if (st === 'loading') pending++;
      var row = { o: o, cls: c, ss: ss, state: st, score: score };
      if (st === 'done' && (!best || score < best.score - 1e-9)) best = row;
      rows.push(row);
    });
  });
  if (!h.huntCls) pending++;
  return { rows: rows, best: best, pending: pending, h: h };
}
