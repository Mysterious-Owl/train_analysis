// Local server for the Train Chart Planner.
//
//   node tools/server.mjs            -> http://localhost:8787
//   PORT=9000 node tools/server.mjs
//
// Serves web/ and relays two live data sources the browser cannot call
// directly (they don't allow cross-origin requests):
//
//   GET  /api/seats?train=&from=&to=&date=YYYY-MM-DD&class=3A&quota=GN
//        -> trainchartvacancy.com seat availability calendar
//   POST /api/chart/train  {trainNo, boardingStation, jDate}
//        -> IRCTC online-charts trainComposition (chart status + vacant berths per coach)
//   POST /api/chart/coach  {trainNo, boardingStation, remoteStation, trainSourceStation, jDate, coach, cls}
//        -> IRCTC online-charts coachComposition (berth-level vacancy)
//
// IRCTC's chart API often doesn't answer at all; a fresh request usually
// does. So each chart attempt gets 2 s and is retried, up to CHART_TRIES.
// Responses are cached briefly and each upstream gets at most 2 requests at
// a time, so the app never floods either service.
//
// Listens on 127.0.0.1 only. No dependencies; needs Node 18+ (global fetch).

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT) || 8787;
const WEB = resolve(fileURLToPath(new URL('../web/', import.meta.url)));
const CHART_TIMEOUT_MS = 2000;
const CHART_TRIES = 8;
const SEATS_TIMEOUT_MS = 10000;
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

// ---------- politeness: per-host concurrency limit + short cache ----------
const slots = {};
async function limited(host, fn) {
  const s = (slots[host] ??= { busy: 0, queue: [] });
  if (s.busy >= 2) await new Promise((r) => s.queue.push(r));
  s.busy++;
  try { return await fn(); } finally { s.busy--; s.queue.shift()?.(); }
}
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return { ...hit.v, cached: true };
  const v = await fn();
  if (v.ok) cache.set(key, { t: Date.now(), v });
  return v;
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

function irctc(path, body) {
  return limited('irctc', () => withRetry(`https://www.irctc.co.in/online-charts/api/${path}`, {
    method: 'POST',
    headers: { ...BROWSER, accept: 'application/json, text/plain, */*', 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
    body: JSON.stringify(body),
  }, { timeoutMs: CHART_TIMEOUT_MS, tries: CHART_TRIES }));
}

function seats(q) {
  const url = 'https://trainchartvacancy.com/api/seats.php?' + new URLSearchParams(q);
  return limited('tcv', () => withRetry(url, {
    headers: { ...BROWSER, accept: 'application/json', 'sec-fetch-site': 'same-origin', Referer: 'https://trainchartvacancy.com/' },
  }, { timeoutMs: SEATS_TIMEOUT_MS, tries: 2 }));
}

// ---------- validation ----------
const STN = /^[A-Z]{1,5}$/, TRAIN = /^\d{5}$/, DATE = /^\d{4}-\d{2}-\d{2}$/, CLS = /^(1A|2A|3A|3E|SL|CC|EC|2S|EA|FC|EV|VS|VC)$/, QUOTA = /^[A-Z]{2}$/, COACH = /^[A-Z0-9]{1,5}$/;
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

async function handleApi(req, res, url) {
  if (url.pathname === '/api/health') return send(res, 200, { ok: true });

  if (url.pathname === '/api/seats' && req.method === 'GET') {
    const q = Object.fromEntries(url.searchParams);
    q.quota ??= 'GN';
    const err = check(q, { train: TRAIN, from: STN, to: STN, date: DATE, class: CLS, quota: QUOTA });
    if (err) return send(res, 400, { ok: false, error: err });
    const key = `seats|${q.train}|${q.from}|${q.to}|${q.date}|${q.class}|${q.quota}`;
    const r = await cached(key, 2 * 60e3, () => seats({ train: q.train, from: q.from, to: q.to, date: q.date, class: q.class, quota: q.quota }));
    return send(res, 200, r);
  }

  if (url.pathname === '/api/chart/train' && req.method === 'POST') {
    const b = await readJson(req);
    const err = check(b, { trainNo: TRAIN, boardingStation: STN, jDate: DATE });
    if (err) return send(res, 400, { ok: false, error: err });
    const key = `train|${b.trainNo}|${b.boardingStation}|${b.jDate}`;
    const r = await cached(key, 60e3, () => irctc('trainComposition', { trainNo: b.trainNo, boardingStation: b.boardingStation, jDate: b.jDate }));
    return send(res, 200, r);
  }

  if (url.pathname === '/api/chart/coach' && req.method === 'POST') {
    const b = await readJson(req);
    const err = check(b, { trainNo: TRAIN, boardingStation: STN, remoteStation: STN, trainSourceStation: STN, jDate: DATE, coach: COACH, cls: CLS });
    if (err) return send(res, 400, { ok: false, error: err });
    const body = { trainNo: b.trainNo, boardingStation: b.boardingStation, remoteStation: b.remoteStation,
                   trainSourceStation: b.trainSourceStation, jDate: b.jDate, coach: b.coach, cls: b.cls };
    const r = await cached('coach|' + JSON.stringify(body), 60e3, () => irctc('coachComposition', body));
    return send(res, 200, r);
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
  console.log(`Train Chart Planner: http://localhost:${PORT}/`);
});
