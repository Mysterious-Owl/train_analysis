/* Train Chart Planner: UI state, the search form and URL hash, running a search, nearby chips. */
'use strict';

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
  if (p.cls3 && p.cls3.length) document.querySelectorAll('#clsBox input').forEach(function (i) { i.checked = p.cls3.indexOf(i.value) >= 0; });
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
  localStorage.setItem(PREFS_KEY, JSON.stringify({ from: fromL[0].s.code, to: toL[0].s.code, cls3: [].map.call(document.querySelectorAll('#clsBox input:checked'), function (i) { return i.value; }), quota: $('quota').value }));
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
