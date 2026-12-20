/* Train Chart Planner: Trains tab: summary, list rows and the train detail. */
'use strict';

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

// Row summary: the best seat-hunt result if a hunt ran, else your ticket per class.
var HUNT_BTN = ' <button type="button" class="btn small hunt-btn" data-act="hunt" title="Check nearby stations, longer tickets and split tickets on this train">Hunt</button>';
function stChip(x, cls, prefix) {
  if (x.state === 'done') {
    var old = x.stale || x.ageMin >= 5;
    return '<span class="av ' + scoreClass(x.score) + (x.stale ? ' stale' : '') + '" title="' + esc((cls ? cls + ' · ' : '') + (x.label || '') + ' · ' + x.status +
      (old ? ' · saved ' + x.ageMin + ' min ago' + (x.stale ? ' (upstream not answering, showing the last saved copy)' : '') : '')) + '">' +
      (prefix ? '<i>' + prefix + '</i> ' : '') + esc(shortSt(x.status)) + (old ? '<small> ' + ageTxt(x.ageMin) + '</small>' : '') + '</span>';
  }
  if (x.state === 'nocls') return '<span class="av bad" title="' + esc(x.error) + '">no ' + esc(cls) + '</span>';
  if (x.state === 'error') return '<span class="av err" title="' + esc(x.error) + '">' + (prefix ? prefix + ' ' : '') + 'failed</span>';
  return busyChip();
}
function seatsBlock(r, noHunt) {
  if (!live.on) return '';
  if (!seatsOpen(r) && seatState(r) === 'none' && !live.hunts[huntKey(r)]) {
    return '<span class="fine" title="Seats are checked only for ' + seatRule() + ' (your date and the next day)">' + seatsClosedText(r) + '</span>';
  }
  var h = !noHunt && huntResult(r);
  var paused = function (n) { return (cooling() ? 'paused ' + countdown() : 'hunting…') + ' ' + n + ' left'; };
  if (h) {
    if (h.best) {
      var b = h.best, direct = b.o.kind === 'direct';
      return '<span class="av ' + scoreClass(b.score) + '" title="Best of ' + h.rows.length + ' options: ' + esc(b.o.label + ' · ' + b.cls) + '"><i>' + b.cls + '</i> ' +
        esc(b.ss.map(function (x) { return shortSt(x.status); }).join(' + ')) + '</span>' +
        (direct ? '' : '<span class="via-note">' + esc(b.o.label) + '</span>') + (h.pending ? '<span class="via-note">' + paused(h.pending) + '</span>' : '');
    }
    if (h.pending) return '<span class="av bad">' + paused(h.pending) + '</span>';
  }
  var st = seatState(r), list = clsFor(r.t.no), c = live.classes[r.t.no];
  if (st === 'none' && !(list && list.some(function (k) { return segStatus(r.t.no, legSeg(r), k).state !== 'none'; }))) {
    return '<button type="button" class="btn small" data-act="seats" title="Check ' + (anyCls() ? 'every class this train runs' : curCls() + ' availability') + '">' +
      (anyCls() ? 'Seats' : curCls() + ' seats') + '</button>' + (noHunt ? '' : HUNT_BTN);
  }
  if (anyCls() && c && c.loading) return busyChip();
  if (anyCls() && c && c.ok === false) return '<button type="button" class="btn small" data-act="seats" title="' + esc(c.error) + '">Retry</button>';
  if (list && !list.length) return '<span class="av bad" title="Runs ' + esc((trainClasses(r.t.no) || []).join(', ')) + '">none of your classes</span>';
  var chips = list.map(function (k) { return stChip(segStatus(r.t.no, legSeg(r), k), k, anyCls() ? k : ''); });
  var retry = list.some(function (k) { return segStatus(r.t.no, legSeg(r), k).state === 'error'; })
    ? ' <button type="button" class="btn small" data-act="seats">Retry</button>' : '';
  return '<span class="chips">' + chips.join('') + '</span>' + retry + (noHunt || st !== 'done' ? '' : HUNT_BTN);
}
function ageTxt(m) { return m < 60 ? m + 'm' : Math.round(m / 60) + 'h'; }
function scoreClass(s) { return s < 1 ? 'ok' : s >= 9 ? 'bad' : 'wait'; }

// Full seat-hunt table for one train, shown in its detail.
function huntHtml(r) {
  var h = huntResult(r), title = '<h4>Seat hunt · ' + clsLabel() + ' · ' + $('quota').selectedOptions[0].textContent + '</h4>';
  if (!h && !seatsOpen(r)) {
    return '<div class="hunt">' + title + '<p class="fine">Seats are checked only for ' + seatRule() + ', your date and the next day.' + (r.depAbs <= nowAbs() ? ' This train has left.' : '') + '</p></div>';
  }
  if (!h) {
    return '<div class="hunt">' + title + '<p class="fine">Checks this train for your ticket, nearby boarding and alighting stations, a ticket from its origin or to its terminus, and split tickets at stations in between. Each one is a different quota pool, so one may have seats when yours doesn\'t.' +
      (anyCls() ? ' With several classes ticked, the other options are only checked in classes where your ticket isn\'t already available.' : '') + '</p>' +
      '<p><button type="button" class="btn small primary" data-act="hunt">Run seat hunt</button></p></div>';
  }
  if (!h.rows.length) return '<div class="hunt">' + title + '<p class="fine">Finding which classes this train runs…</p></div>';
  var rows = h.rows.slice().sort(function (a, b) {
    return (a.score == null ? 99 : a.score) - (b.score == null ? 99 : b.score);
  });
  var hs = h.h, skipped = anyCls() && hs.huntCls ? hs.classes.filter(function (c) { return hs.huntCls.indexOf(c) < 0; }) : [];
  return '<div class="hunt">' + title + '<div class="scroll"><table class="hunt-t stack"><thead><tr><th>Option</th><th>Class</th><th>Ticket</th><th>Status</th><th>How</th></tr></thead><tbody>' +
    rows.map(function (row) {
      var isBest = h.best === row;
      return '<tr' + (isBest ? ' class="best"' : '') + '><td data-l="Option"><b>' + esc(row.o.label) + '</b>' + (isBest ? ' <span class="tag seen">BEST</span>' : '') + '</td>' +
        '<td data-l="Class"><b>' + row.cls + '</b></td>' +
        '<td data-l="Ticket">' + row.o.segs.map(function (s) {
          return '<span class="tk">' + s.from + ' → ' + s.to + ' <small>' + shortDay(dayOf(s.date) * DAY) + '</small></span>';
        }).join('') + '</td>' +
        '<td data-l="Status">' + row.ss.map(function (x) { return stChip(x, row.cls, ''); }).join(' ') + '</td>' +
        '<td data-l="How" class="fine">' + esc(row.o.note) + '</td></tr>';
    }).join('') + '</tbody></table></div>' +
    (skipped.length ? '<p class="fine">Not hunted in ' + skipped.join(', ') + ': your ticket is already available there (or the class isn\'t sold on this segment).</p>' : '') +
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
    h += '<p><button type="button" class="btn small" data-act="chart">Refresh chart</button> <span class="fine">' + raw.attempts + ' tr' + (raw.attempts > 1 ? 'ies' : 'y') +
      (raw.fetchedAt && (raw.cached || raw.stale) ? ', saved copy from ' + clock(Math.floor(raw.fetchedAt / 60000) + 330) + (raw.stale ? ' (IRCTC didn\'t answer now)' : '') : '') + '</span></p>';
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
        if (raw && raw.ok && raw.data && !raw.data.chartOneDate) h += '<p class="fine">IRCTC says the chart for ' + shortDay(r.depAbs) + ' isn\'t prepared yet.</p>';
        if (raw && !raw.ok) h += '<p class="err">' + esc(raw.error || 'failed') + '</p>';
        h += recentHtml(r);
        var rx = live.recent[recentKey(r)];
        h += '<p><button type="button" class="btn small" data-act="chart">' + (raw ? 'Check again' : 'Fetch chart from IRCTC') + '</button>' +
          (!rx || rx.none ? ' <button type="button" class="btn small" data-act="recent" title="Fetch the chart of this train\'s nearest run (yesterday, today or tomorrow) to learn its real chart time">Learn from a recent run</button>' : '') + '</p>';
      }
    }
  }
  var seen = LOG.filter(function (s) { return s.train === t.no; });
  if (seen.length) {
    h += '<h4>Logged charts</h4><ul class="sight">' + seen.map(function (s) {
      var a = analyse(s);
      return '<li><b>' + dayLabel(parseDT(s.chart)) + ', ' + esc(s.chart.slice(11, 16)) + '</b> at <span class="cs">' + esc(s.chartStn) + '</span> · for ' +
        dayLabel(dayOf(s.journeyDate) * DAY) + ' from ' + esc(s.board) +
        (a.ok ? ' · ' + dur(a.gap) + ' ahead' : ' · ' + esc(a.why)) + sightTag(s) + '</li>';
    }).join('') + '</ul>';
  }
  h += '</div>';

  // Availability column
  if (live.on) {
    h += '<div><h4>Availability · ' + clsLabel() + ' · ' + $('quota').selectedOptions[0].textContent + '</h4>';
    var tc = live.classes[r.t.no], known = live.classes[r.t.no] && live.classes[r.t.no].ok ? live.classes[r.t.no].classes : null;
    if (known && anyCls()) {
      h += '<p class="fine">Runs ' + known.map(function (k) { return '<b>' + k.code + '</b>' + (k.coaches ? ' ×' + k.coaches : ''); }).join(' · ') + ' (coaches)</p>';
    }
    var list = clsFor(r.t.no), any = false;
    if (anyCls() && tc && tc.loading) h += '<p class="fine">Finding which classes this train runs…</p>';
    (list || []).forEach(function (k) {
      var v = live.seats[segKey(r.t.no, legSeg(r), k)];
      if (!v) return;
      any = true;
      var lbl = anyCls() ? '<b class="cal-k">' + k + '</b>' : '';
      if (v === 'loading') {
        h += '<p class="fine">' + lbl + ' ' + (cooling() ? 'Paused by the rate limit, retrying in ' + countdown() : 'Checking…') + '</p>';
      } else if (v.ok && v.data && v.data.ok) {
        h += '<div class="cal">' + lbl + (v.data.data.calendar || []).map(function (c2) {
          return '<span class="av ' + avClass(c2.statusCode || c2.status) + (c2.date === jDate(r) ? ' cur' : '') + '" title="' + esc((c2.label || '') + ' · ' + c2.status) + '">' +
            c2.date.slice(8) + '/' + c2.date.slice(5, 7) + ' · ' + esc(shortSt(c2.status)) + '</span>';
        }).join('') + '</div>';
      } else {
        var s = segStatus(r.t.no, legSeg(r), k);
        h += '<p class="' + (s.state === 'nocls' ? 'fine' : 'err') + '">' + lbl + ' ' + esc(s.error || 'failed') + '</p>';
      }
    });
    if (any) h += '<p class="fine">From trainchartvacancy.com: the next running dates come in the same call. The outlined date is this journey.</p>';
    if (!seatsOpen(r) && !any) h += '<p class="fine">Seats are checked only for ' + seatRule() + ', your date and the next day.' + (r.depAbs <= nowAbs() ? ' This train has left.' : '') + '</p>';
    else if (!any || seatState(r) === 'none') h += '<p><button type="button" class="btn small" data-act="seats">' + (any ? 'Retry' : 'Check availability') + '</button></p>';
    h += '</div>' + huntHtml(r);
  }
  return h + fullChartHtml(r) + '</div>';
}
