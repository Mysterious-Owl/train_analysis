/* Train Chart Planner: Talking to tools/server.mjs: API calls, the trainchartvacancy rate limit and call stats. */
'use strict';

// ---------- live data (needs tools/server.mjs) ----------
var live = { on: false, seats: {}, charts: {}, coaches: {}, hunts: {}, classes: {}, routes: {}, recent: {}, full: {}, cool: { until: 0, message: '', hits: 0 }, stats: null, calls: null, stored: null };

function boardCode(r) { return stations[r.t.stops[r.p]].code; }
function alightCode(r) { return stations[r.t.stops[r.q]].code; }
function jDate(r) { return isoDay(dayNo(r.depAbs)); }
function legKey(r) { return r.t.no + '|' + boardCode(r) + '|' + jDate(r); }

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
function segKey(no, sg, cls) { return [no, sg.from, sg.date, sg.to, cls, $('quota').value].join('|'); }
// trainchartvacancy.com rate limit (HTTP 429, "retryAfter" seconds). Every seat check
// waits out the cooldown, then retries by itself, so hunts and bulk checks just pause.
function isLimited(res) { return !!res && (res.rateLimited || res.status === 429 || (res.data && res.data.reason === 'rate_limited')); }
// Server-side counts of calls to trainchartvacancy.com (GET /api/stats).
function showStats() {
  var st = live.stats, el = $('apiStats');
  if (!st || !live.on) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = st.total + ' seat calls · ' + st.lastMinute + ' in last min';
  el.title = 'Calls to trainchartvacancy.com by the local server: ' + st.total + ' in total, ' + st.lastMinute + ' in the last 60 s, ' +
    st.sinceLimit + ' since the last rate limit. Calls are spaced ' + (st.gapMs / 1000).toFixed(1) + ' s apart.' +
    (st.limits.length ? ' Rate limits: ' + st.limits.map(function (l) { return l.at.slice(11, 16) + ' after ' + l.afterCalls + ' calls (' + l.lastMinute + '/min)'; }).join('; ') : '');
  var c = live.calls && live.calls.today, sd = live.stored;
  if (c) {
    var tv = c.tcv || { calls: 0 }, ir = c.irctc || { calls: 0, tries: 0 };
    el.textContent = 'Today: ' + tv.calls + ' seat · ' + ir.calls + ' chart calls';
    el.title += '\nToday: trainchartvacancy ' + tv.calls + ' calls' + (tv.rateLimited ? ' (' + tv.rateLimited + ' rate-limited)' : '') +
      ', IRCTC ' + ir.calls + ' calls (' + ir.tries + ' tries).';
  }
  if (sd) el.title += '\nStored in data/app.db: ' + sd.seatAnswers + ' seat answers (' + sd.seatDays + ' date rows), ' + sd.charts + ' charts, ' +
    sd.coaches + ' coach lists, ' + sd.trains + ' trains\' classes, ' + sd.sightings + ' sightings, ' + sd.calls + ' logged calls.';
}
function pollStats() {
  if (!live.on) return;
  fetch('/api/stats').then(function (r) { return r.json(); }).then(function (d) { if (d.ok) { live.stats = d.tcv; live.calls = d.calls; live.stored = d.stored; showStats(); if (cooling()) showRate(); } }).catch(function () {});
}
setInterval(pollStats, 5000);

function setCool(secs, msg) {
  secs = Math.max(1, Math.min(300, +secs || 15));
  live.cool.until = Math.max(live.cool.until, Date.now() + secs * 1000);
  if (msg) live.cool.message = msg;
  live.cool.hits++;
  showRate();
}
function cooling() { return live.cool.until > Date.now(); }
function waitCool() {
  var ms = live.cool.until - Date.now();
  // Small random spread so queued checks don't all fire in the same instant.
  return ms > 0 ? new Promise(function (r) { setTimeout(r, ms + 200 + Math.random() * 1500); }).then(waitCool) : Promise.resolve();
}
function countdown() { return '<span class="cd" data-until="' + live.cool.until + '">' + Math.max(0, Math.ceil((live.cool.until - Date.now()) / 1000)) + 's</span>'; }
// Chip for a ticket being checked: "checking…", or "waiting 9s" during a cooldown.
function busyChip() { return '<span class="av bad">' + (cooling() ? 'waiting ' + countdown() : 'checking…') + '</span>'; }
function showRate() {
  var el = $('rateNote');
  if (!cooling()) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = '<div><b>trainchartvacancy.com is limiting requests</b> <span class="fine">HTTP 429 · hit ' + live.cool.hits + ' time' + (live.cool.hits > 1 ? 's' : '') + ' this session</span></div>' +
    '<blockquote>' + esc(live.cool.message || 'Too many requests.') + '</blockquote>' +
    (function (l) {
      return l ? '<div class="fine">Hit at ' + esc(l.at.slice(11)) + ' after <b>' + l.afterCalls + '</b> call' + (l.afterCalls === 1 ? '' : 's') + ' since the previous limit, <b>' +
        l.lastMinute + '</b> in the last minute. Calls are now spaced ' + (live.stats.gapMs / 1000).toFixed(1) + ' s apart.</div>' : '';
    })(live.stats && live.stats.limits.length ? live.stats.limits[live.stats.limits.length - 1] : null) +
    '<div class="rate-cd">Seat checks are paused and will retry by themselves in ' + countdown() + '</div>';
}
// Tick every visible countdown once a second; re-render when a cooldown ends.
var wasCooling = false;
setInterval(function () {
  var now = Date.now();
  document.querySelectorAll('.cd[data-until]').forEach(function (e) { e.textContent = Math.max(0, Math.ceil((+e.dataset.until - now) / 1000)) + 's'; });
  var c = cooling();
  if (wasCooling && !c) { showRate(); render(); }
  wasCooling = c;
}, 1000);

// One API call that waits out a rate-limit cooldown and retries (up to 6 times).
function apiRetry(path) {
  var tries = 0;
  function go() {
    return waitCool().then(function () { return api(path); }).then(function (res) {
      if (isLimited(res)) {
        if (res.stats) { live.stats = res.stats; showStats(); }
        setCool(res.retryAfter || (res.data && res.data.retryAfter), res.message || (res.data && res.data.message));
        render();
        if (++tries <= 6) return go();
      }
      return res;
    });
  }
  return go();
}
