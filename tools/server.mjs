// Local server for the Train Chart Planner.
//
//   node tools/server.mjs            -> http://localhost:8787
//   PORT=9000 node tools/server.mjs
//
// Serves web/ and relays two live data sources the browser cannot call directly
// (they don't allow cross-origin requests). Every answer is stored in data/app.db
// (see tools/store.mjs) and reused: a fresh stored copy is served without calling
// upstream, and when upstream is rate-limited or doesn't answer, the last stored
// copy is served instead, marked "stale".
//
//   GET  /api/seats?train=&from=&to=&date=YYYY-MM-DD&class=3A&quota=GN
//        -> trainchartvacancy.com seat availability calendar
//   GET  /api/classes?train=&from=&to=&date=
//        -> the classes a train runs (asks for FC, which almost no train sells, and reads the list)
//   POST /api/chart/train  {trainNo, boardingStation, jDate}
//        -> IRCTC online-charts trainComposition (chart status + vacant berths per coach)
//   POST /api/chart/coach  {trainNo, boardingStation, remoteStation, trainSourceStation, jDate, coach, cls}
//        -> IRCTC online-charts coachComposition (berth-level vacancy)
//   GET  /api/sightings                      -> all first-chart sightings
//   POST /api/sightings  {train, board, chartStn, journeyDate, chart}
//   DELETE /api/sightings?train=&board=&journeyDate=   (not ones from the repo file)
//   POST /api/sightings/export               -> writes web/data/chart_log.js
//   GET  /api/stats  -> calls per source (today, last minute), pacing, rate limits, stored rows
//   GET  /api/health
//
// IRCTC's chart API often doesn't answer at all; a fresh request usually does, so each
// chart attempt gets 2 s and is retried, up to CHART_TRIES. trainchartvacancy rate-limits
// (HTTP 429), so its calls are paced and paused during a cooldown. Each upstream gets at
// most 2 requests at a time. Every call goes to the api_calls table and logs/api-DATE.log.
//
// Listens on 127.0.0.1 only. No dependencies; needs Node 22.5+ (global fetch, node:sqlite).

import { createServer } from 'node:http';
import { readFile, stat, mkdir, appendFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.mjs';

const PORT = Number(process.env.PORT) || 8787;
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const WEB = join(ROOT, 'web');
const LOG_DIR = join(ROOT, 'logs');
const store = openStore(join(ROOT, 'data', 'app.db'), join(WEB, 'data', 'chart_log.js'));
const seeded = store.importChartLog();

const CHART_TIMEOUT_MS = 2000;
const CHART_TRIES = 8;
const SEATS_TIMEOUT_MS = 10000;
// How long a stored answer is served without asking upstream again.
const FRESH = {
  seats: 5 * 60e3,          // availability moves, but not by the second
  classes: 30 * 86400e3,    // a train's classes rarely change
  chartPrepared: 60e3,      // vacant berths change as the TTE allots them
  chartNotYet: 3 * 60e3,    // "not prepared yet": ask again after a few minutes
  coach: 60e3,
};
const STALE_MAX = 24 * 3600e3;   // oldest stored copy we'll fall back to

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const BROWSER = {
  'accept-language': 'en-IN,en;q=0.9',
  'cache-control': 'no-cache',
  pragma: 'no-cache',
  'sec-ch-ua': '"Google Chrome";v="137", "Chromium";v="137", "Not/A)Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'user-agent': UA,
};

// ---------- logging ----------
function stamp(t = Date.now()) { return new Date(t + 330 * 60e3).toISOString().replace('T', ' ').slice(0, 19); } // IST
async function logLine(line) {
  try {
    await mkdir(LOG_DIR, { recursive: true });
    await appendFile(join(LOG_DIR, `api-${stamp().slice(0, 10)}.log`), line + '\n');
  } catch { /* logging must never break a request */ }
}
function record(source, endpoint, params, r, rateLimited, label) {
  try { store.logCall(source, endpoint, params, r, rateLimited); } catch (e) { console.log('db log failed:', e.message); }
  logLine(`${stamp()}\t${source}\t${r.status ?? 'ERR'}\t${label}\t${r.ms ?? '-'}ms\t${r.attempts ?? 1} tr${(r.attempts ?? 1) > 1 ? 'ies' : 'y'}` +
          (rateLimited ? `\tRATE LIMITED retryAfter=${r.data?.retryAfter}` : '') + (r.ok ? '' : `\t${r.error || r.data?.reason || ''}`));
}

// ---------- politeness: per-host concurrency limit ----------
const slots = {};
async function limited(host, fn) {
  const s = (slots[host] ??= { busy: 0, queue: [] });
  if (s.busy >= 2) await new Promise((r) => s.queue.push(r));
  s.busy++;
  try { return await fn(); } finally { s.busy--; s.queue.shift()?.(); }
}

// ---------- upstream calls ----------
async function attempt(url, init, timeoutMs) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw Object.assign(new Error(`HTTP ${res.status}, not JSON`), { status: res.status }); }
  if (res.status >= 500) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return { status: res.status, data };
}

async function withRetry(url, init, { timeoutMs, tries }) {
  const started = Date.now();
  let last;
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await attempt(url, init, timeoutMs);
      return { ok: r.status < 400, status: r.status, attempts: i, ms: Date.now() - started, data: r.data };
    } catch (e) {
      last = e.name === 'TimeoutError' ? `no response within ${timeoutMs / 1000}s` : e.message;
      if (i < tries) await new Promise((r) => setTimeout(r, 150 + Math.random() * 250));
    }
  }
  return { ok: false, attempts: tries, ms: Date.now() - started, error: `${last} (gave up after ${tries} tries)` };
}

async function irctc(path, body) {
  const r = await limited('irctc', () => withRetry(`https://www.irctc.co.in/online-charts/api/${path}`, {
    method: 'POST',
    headers: { ...BROWSER, accept: 'application/json, text/plain, */*', 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
    body: JSON.stringify(body),
  }, { timeoutMs: CHART_TIMEOUT_MS, tries: CHART_TRIES }));
  record('irctc', path, body, r, false, `${body.trainNo} ${body.boardingStation} ${body.jDate}${body.coach ? ' ' + body.coach : ''}`);
  return r;
}

// trainchartvacancy answers 429 {reason:"rate_limited", message, retryAfter} when it's busy.
// Until retryAfter has passed we don't call it at all and answer the same way ourselves,
// with the seconds left, so the app can count down and retry.
//
// Pacing: calls are started at least `gap` ms apart. Each 429 widens the gap (x1.6, up to
// 6 s); each success narrows it again (x0.95, down to 600 ms). So after a cooldown the
// queued checks trickle out instead of all firing at once and tripping the limit again.
let tcvCooldown = { until: 0, message: '' };
const tcv = { gap: 600, lastStart: 0, total: 0, sinceLimit: 0, times: [], limits: [] };
function lastMinute() { const t = Date.now() - 60e3; tcv.times = tcv.times.filter((x) => x > t); return tcv.times.length; }
function tcvStats() {
  return { total: tcv.total, lastMinute: lastMinute(), sinceLimit: tcv.sinceLimit, gapMs: Math.round(tcv.gap),
           cooldownLeft: Math.max(0, Math.ceil((tcvCooldown.until - Date.now()) / 1000)), limits: tcv.limits.slice(-10) };
}
function rateLimited() {
  const left = Math.max(1, Math.ceil((tcvCooldown.until - Date.now()) / 1000));
  return { ok: false, status: 429, attempts: 0, ms: 0, rateLimited: true, retryAfter: left, message: tcvCooldown.message,
           error: `rate limited by trainchartvacancy.com, retry in ${left}s`, stats: tcvStats() };
}
async function paced() {
  const wait = tcv.lastStart + tcv.gap - Date.now();
  tcv.lastStart = Math.max(Date.now(), tcv.lastStart + tcv.gap);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}
async function seats(q) {
  if (Date.now() < tcvCooldown.until) return rateLimited();
  const url = 'https://trainchartvacancy.com/api/seats.php?' + new URLSearchParams(q);
  const r = await limited('tcv', async () => {
    await paced();
    if (Date.now() < tcvCooldown.until) return rateLimited();
    return withRetry(url, {
      headers: { ...BROWSER, accept: 'application/json', 'sec-fetch-site': 'same-origin', Referer: 'https://trainchartvacancy.com/' },
    }, { timeoutMs: SEATS_TIMEOUT_MS, tries: 2 });
  });
  if (r.rateLimited && !r.attempts) return r;                 // refused locally during a cooldown: no call made
  const n = r.attempts || 1;
  tcv.total += n; tcv.sinceLimit += n;
  for (let i = 0; i < n; i++) tcv.times.push(Date.now());
  const limitedNow = r.status === 429 || r.data?.reason === 'rate_limited';
  record('tcv', 'seats', q, r, limitedNow, `${q.train} ${q.from}-${q.to} ${q.date} ${q.class} ${q.quota}\tcall #${tcv.total}, ${lastMinute()} in last 60s`);
  if (limitedNow) {
    const ra = Number(r.data?.retryAfter);
    const secs = Math.max(5, Math.min(300, ra > 0 ? ra : 15));
    const ev = { at: stamp(), afterCalls: tcv.sinceLimit, lastMinute: lastMinute(), retryAfter: ra, pausedS: secs };
    tcv.limits.push(ev); tcv.sinceLimit = 0;
    tcv.gap = Math.min(6000, tcv.gap * 1.6);
    tcvCooldown = { until: Date.now() + secs * 1000, message: r.data?.message || 'Too many requests.' };
    console.log(`[${ev.at}] trainchartvacancy rate limit after ${ev.afterCalls} calls (${ev.lastMinute} in the last 60s); ` +
                `retryAfter=${ra}, pausing ${secs}s, gap now ${Math.round(tcv.gap)}ms`);
    return rateLimited();
  }
  if (r.ok || r.data?.reason === 'class_not_available') tcv.gap = Math.max(600, tcv.gap * 0.95);
  // "This train does not run that class" carries the classes it does run: remember them.
  if (r.data?.reason === 'class_not_available' && Array.isArray(r.data.available) && r.data.available.length) {
    store.saveClasses(q.train, r.data.available);
  }
  return r;
}

// ---------- validation ----------
const STN = /^[A-Z]{1,5}$/, TRAIN = /^\d{5}$/, DATE = /^\d{4}-\d{2}-\d{2}$/, CLS = /^(1A|2A|3A|3E|SL|CC|EC|2S|EA|FC|EV|VS|VC)$/,
      QUOTA = /^[A-Z]{2}$/, COACH = /^[A-Z0-9]{1,5}$/, DT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
function check(obj, rules) {
  for (const [k, re] of Object.entries(rules)) {
    if (typeof obj[k] !== 'string' || !re.test(obj[k])) return `bad or missing "${k}"`;
  }
  return null;
}

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 10000) throw new Error('body too large'); }
  return JSON.parse(raw || '{}');
}

// Serve a stored copy when upstream failed or is rate-limited.
function stale(copy, r) { return { ...copy, stale: true, upstreamError: r.error || r.data?.message || 'no answer' }; }

async function handleApi(req, res, url) {
  const p = url.pathname;
  if (p === '/api/health') return send(res, 200, { ok: true });
  if (p === '/api/stats') return send(res, 200, { ok: true, tcv: tcvStats(), calls: store.callCounts(), stored: store.storedCounts() });

  if (p === '/api/seats' && req.method === 'GET') {
    const q = Object.fromEntries(url.searchParams);
    q.quota ??= 'GN';
    const err = check(q, { train: TRAIN, from: STN, to: STN, date: DATE, class: CLS, quota: QUOTA });
    if (err) return send(res, 400, { ok: false, error: err });
    const params = { train: q.train, from: q.from, to: q.to, date: q.date, class: q.class, quota: q.quota };
    const fresh = store.seatAnswer(params, FRESH.seats);
    if (fresh) return send(res, 200, fresh);
    const r = await seats(params);
    if (r.ok && r.data?.ok) { store.saveSeats(params, r); return send(res, 200, { ...r, fetchedAt: Date.now() }); }
    if (r.data?.reason !== 'class_not_available') {
      const old = store.seatAnswer(params, STALE_MAX);
      if (old) return send(res, 200, stale(old, r));
    }
    return send(res, 200, r);
  }

  // Which classes a train runs. trainchartvacancy lists them when asked for a class the
  // train doesn't run, so we ask for FC (first class, almost never sold) and read the list.
  if (p === '/api/classes' && req.method === 'GET') {
    const q = Object.fromEntries(url.searchParams);
    const err = check(q, { train: TRAIN, from: STN, to: STN, date: DATE });
    if (err) return send(res, 400, { ok: false, error: err });
    const known = store.classes(q.train, FRESH.classes);
    if (known) return send(res, 200, { ok: true, classes: known, cached: true });
    const r = await seats({ train: q.train, from: q.from, to: q.to, date: q.date, class: 'FC', quota: 'GN' });
    if (r.rateLimited) return send(res, 200, r);
    if (r.data?.reason === 'class_not_available' && Array.isArray(r.data.available)) {
      return send(res, 200, { ok: true, classes: r.data.available });   // seats() stored it
    }
    if (r.ok && r.data?.ok) return send(res, 200, { ok: true, classes: [{ code: 'FC', name: 'First Class' }], partial: true });
    return send(res, 200, { ok: false, status: r.status, error: r.data?.message || r.error || 'could not read the train\'s classes' });
  }

  if (p === '/api/chart/train' && req.method === 'POST') {
    const b = await readJson(req);
    const err = check(b, { trainNo: TRAIN, boardingStation: STN, jDate: DATE });
    if (err) return send(res, 400, { ok: false, error: err });
    const params = { trainNo: b.trainNo, boardingStation: b.boardingStation, jDate: b.jDate };
    const last = store.chart(params, STALE_MAX);
    const maxAge = last?.data?.chartOneDate ? FRESH.chartPrepared : FRESH.chartNotYet;
    if (last && Date.now() - last.fetchedAt < maxAge) return send(res, 200, last);
    const r = await irctc('trainComposition', params);
    if (r.ok && r.data) { store.saveChart(params, r); return send(res, 200, { ...r, fetchedAt: Date.now() }); }
    if (last) return send(res, 200, stale(last, r));
    return send(res, 200, r);
  }

  if (p === '/api/chart/coach' && req.method === 'POST') {
    const b = await readJson(req);
    const err = check(b, { trainNo: TRAIN, boardingStation: STN, remoteStation: STN, trainSourceStation: STN, jDate: DATE, coach: COACH, cls: CLS });
    if (err) return send(res, 400, { ok: false, error: err });
    const body = { trainNo: b.trainNo, boardingStation: b.boardingStation, remoteStation: b.remoteStation,
                   trainSourceStation: b.trainSourceStation, jDate: b.jDate, coach: b.coach, cls: b.cls };
    const fresh = store.coach(body, FRESH.coach);
    if (fresh) return send(res, 200, fresh);
    const r = await irctc('coachComposition', body);
    if (r.ok && r.data) { store.saveCoach(body, r); return send(res, 200, { ...r, fetchedAt: Date.now() }); }
    const old = store.coach(body, STALE_MAX);
    return send(res, 200, old ? stale(old, r) : r);
  }

  if (p === '/api/sightings' && req.method === 'GET') return send(res, 200, { ok: true, sightings: store.sightings() });
  if (p === '/api/sightings' && req.method === 'POST') {
    const b = await readJson(req);
    const err = check(b, { train: TRAIN, board: STN, chartStn: STN, journeyDate: DATE, chart: DT });
    if (err) return send(res, 400, { ok: false, error: err });
    const added = store.addSighting({ train: b.train, board: b.board, chartStn: b.chartStn, journeyDate: b.journeyDate, chart: b.chart,
      source: typeof b.source === 'string' ? b.source.slice(0, 80) : 'added in app', origin: b.origin === 'fetched' ? 'fetched' : 'manual' });
    return send(res, 200, { ok: true, added });
  }
  if (p === '/api/sightings' && req.method === 'DELETE') {
    const q = Object.fromEntries(url.searchParams);
    const err = check(q, { train: TRAIN, board: STN, journeyDate: DATE });
    if (err) return send(res, 400, { ok: false, error: err });
    return send(res, 200, { ok: true, deleted: store.deleteSighting(q.train, q.board, q.journeyDate) });
  }
  if (p === '/api/sightings/export' && req.method === 'POST') {
    return send(res, 200, { ok: true, written: store.exportChartLog(), file: 'web/data/chart_log.js' });
  }

  return send(res, 404, { ok: false, error: 'unknown endpoint' });
}

async function handleStatic(req, res, url) {
  let path = decodeURIComponent(url.pathname);
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(WEB, path));
  if (!file.startsWith(WEB + sep)) return send(res, 403, 'forbidden', 'text/plain');
  try {
    if (!(await stat(file)).isFile()) throw new Error();
    send(res, 200, await readFile(file), MIME[extname(file)] || 'application/octet-stream');
  } catch {
    send(res, 404, 'not found', 'text/plain');
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else if (req.method === 'GET') await handleStatic(req, res, url);
    else send(res, 405, 'method not allowed', 'text/plain');
  } catch (e) {
    send(res, 500, { ok: false, error: e.message });
  }
}).listen(PORT, '127.0.0.1', () => {
  const s = store.storedCounts();
  console.log(`Train Chart Planner: http://localhost:${PORT}/`);
  console.log(`data/app.db: ${s.sightings} sightings (${seeded} new from chart_log.js), ${s.charts} charts, ${s.seatAnswers} seat answers, ${s.calls} logged calls`);
});
