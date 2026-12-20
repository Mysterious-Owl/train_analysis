/* Train Chart Planner: Bulk jobs, tabs, event wiring and startup. */
'use strict';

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
function connSeats(c) { return Promise.all(c.legs.map(fetchSeats)); }   // fetchSeats skips legs outside the window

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
    else if (btn.dataset.act === 'recent') fetchRecent(r);
    else if (btn.dataset.act === 'chart') fetchChart(r);
    else if (btn.dataset.act === 'fullchart') fetchFullChart(r);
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
  $('quota').addEventListener('change', function () { run(); });
  $('clsBox').addEventListener('change', function () { run(); });
  $('clsAll').addEventListener('click', function () {
    document.querySelectorAll('#clsBox input').forEach(function (i) { i.checked = true; });
    run();
  });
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
    sequence(sorted().filter(function (r) { return seatsOpen(r) && seatState(r) === 'none'; }), fetchSeats, 'Availability');
  });
  $('huntAll').addEventListener('click', function () {
    sequence(sorted().filter(function (r) { return seatsOpen(r) && !live.hunts[huntKey(r)]; }), hunt, 'Seat hunt');
  });
  $('viaSeats').addEventListener('click', function () {
    sequence(state.conns.filter(function (c) { return c.legs.some(seatsOpen); }).sort(function (a, b) { return a.arrAbs - b.arrAbs; }), connSeats, 'Seats', 'viaStatus');
  });
  function stop() { if (job) job.stop = true; }
  $('stopJob').addEventListener('click', stop);
  $('viaStop').addEventListener('click', stop);
  $('recentAll').addEventListener('click', function () {
    var seen = {};
    sequence(sorted().filter(function (r) {
      var k = recentKey(r);
      if (r.chart.basis !== 'est' || live.recent[k] || seen[k]) return false;
      return (seen[k] = true);
    }), fetchRecent, 'Recent charts');
  });
  $('chartsAll').addEventListener('click', function () {
    var now = nowAbs();
    sequence(sorted().filter(function (r) { return r.chart.abs <= now + 30 && r.depAbs > now && !liveChart(r); }), fetchChart, 'Charts');
  });

  $('logFilter').addEventListener('input', renderLog);
  $('logRows').addEventListener('click', function (e) {
    var b = e.target.closest('.del');
    if (!b) return;
    if (b.dataset.li != null) { var list = localLog(); list.splice(+b.dataset.li, 1); saveLocal(list); refreshLog(); return; }
    fetch('/api/sightings?' + new URLSearchParams({ train: b.dataset.train, board: b.dataset.board, journeyDate: b.dataset.jd }), { method: 'DELETE' })
      .then(loadSightings);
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
    $('aTrain').value = ''; $('aChart').value = '';
    if (live.on) { api('/api/sightings', s).then(loadSightings); return; }
    var list = localLog(); list.push(s); saveLocal(list);
    refreshLog();
  });
  $('exportBtn').addEventListener('click', function () {
    var list = localLog(), box = $('exportBox');
    if (live.on) {
      api('/api/sightings/export', {}).then(function (d) {
        box.hidden = false;
        box.value = d.ok ? 'Wrote ' + d.written + ' sightings to ' + d.file + '. Commit that file to share them and to use them on the static site.'
                         : 'Export failed: ' + (d.error || 'unknown error');
        loadSightings();
      });
      return;
    }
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
  pollStats();
  if (on) migrateLocal().then(loadSightings);
  $('offlineNote').hidden = on;
  render();
});
