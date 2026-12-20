/* Train Chart Planner: Other tabs: one-change journeys, chart watch, chart log; coach berth tables. */
'use strict';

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
        (live.on && c.legs.some(seatsOpen) ? '<button type="button" class="btn small" data-act="connseats" data-cid="' + esc(c.id) + '">Seats on both</button>' : '') + '</div>' +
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
      '<td data-l="Journey date">' + esc(s.journeyDate) + '</td><td data-l="First chart">' + esc(s.chart) + sightTag(s) + '</td>' +
      '<td data-l="Gap">' + (a.ok ? dur(a.gap) : '<span class="fine">' + esc(a.why) + '</span>') + '</td>' +
      '<td>' + (s.local ? '<button class="del" data-li="' + s.li + '" title="Delete this sighting" aria-label="Delete">×</button>'
        : s.server && s.origin !== 'repo' ? '<button class="del" data-train="' + esc(s.train) + '" data-board="' + esc(s.board) + '" data-jd="' + esc(s.journeyDate) + '" title="Delete this sighting" aria-label="Delete">×</button>' : '') + '</td></tr>';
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
