// Aurum XAU Live on Cloudflare. Every request reaches this Worker first (assets.run_worker_first), so nothing
// is served without a valid session:
//
//   pages   GET /         the live chart for signed-in users; the public landing page for everyone else
//           GET /performance  the public performance record;  GET /login  sign-in;  GET /admin  admin page
//           GET /setup    first admin;  /manifest.webmanifest, /sw.js, /icons/*, /img/*, /offline.html  public files
//   auth    POST /api/login, POST /api/logout, GET /api/session, GET /api/session/ws (the page's session socket)
//           POST /api/setup  creates the first admin with the one-time SETUP_TOKEN secret (only while none exists)
//   admin   /api/admin/stats, /api/admin/users[...], /api/admin/settings  (see admin() below)
//   public  GET /api/public/perf   the performance summary (finished trades only)
//   data    GET /api/history?tf=15m&limit=1200  stored candles in biquote's shape, newest first (signed in)
//           GET /api/history/status             per-timeframe range and row counts (admin)
//   cron    every 15 min: biquote -> D1, only new or changed rows (96-candle overlap); the newest 1200 candles of
//           each timeframe are also kept as one ready-made row (snap), so a page visit reads 7 rows, not 8,400.
//           Once a day: a full repair, trimming to KEEP rows, login records older than 90 days removed.
//           After each run the PerfHub Durable Object runs the chart's setup analyzer per mode (perf.mjs).
//
// One device per account: each login stores a new session hash in users.sid, so the older device's cookie stops
// matching at once, and its open page is signed out through the user's SessionHub (session-hub.mjs).
//
// Free-plan budget: a page visit is about 9 Worker requests (page, session socket, 7 history timeframes) and one
// Durable Object request; D1 reads about 16 rows per visit. Keep-alive pings on the socket are free.
import { SYMBOL, TFS, STEP, KEEP, SQL, SNAP_N, parseRows, rowsToWrite, overlapFrom, toBiquote, readQuery, mergeSnapshot } from './history.mjs';
import * as A from './auth.mjs';
import { pageHeaders } from './security.mjs';
import * as P from './perf.mjs';
import { cleanSite, parseSite } from './site.mjs';
export { SessionHub } from './session-hub.mjs';
export { PerfHub } from './perf-hub.mjs';

const FETCH_MS = 8000;        // a stalled biquote answer must not hold the run (or a visitor's backfill) open
const BACKFILL_MS = 300000;   // an empty timeframe is backfilled at most once per 5 minutes per isolate
const backfill = new Map();   // tf -> when its backfill started
const SNAP_MEM_MS = 60000;    // a snapshot row is re-read at most once a minute per isolate
const snapMem = new Map();    // tf -> { at, body }
const LOGIN_DAYS = 90;        // login records kept this long

const now = () => Math.floor(Date.now() / 1000);

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch([SQL.schema, SQL.snapSchema, ...A.SQL.schema, ...P.SQL.schema].map(s => env.DB.prepare(s)));
  // columns added after the first release (an existing table keeps its rows)
  for (const q of A.SQL.migrate) { try { await env.DB.prepare(q).run(); } catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; } }
  schemaReady = true;
}

// ---------------------------------------------------------------- candle history (cron) --------------------
export async function collect(env, only, trim) {
  await ensureSchema(env);
  const base = env.BIQUOTE || 'https://biquote.io/api', report = {};
  for (const tf of only || TFS) {
    try {
      const r = await fetch(`${base}/${SYMBOL}/ohlc?interval=${tf}&limit=1000`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_MS) });
      if (r.status === 429 || r.status === 503) { report[tf] = 'biquote asked to wait'; break; }   // try again next run
      if (!r.ok) { report[tf] = 'biquote HTTP ' + r.status; continue; }
      const rows = parseRows(await r.json(), tf);
      const latest = await env.DB.prepare('SELECT MAX(t) AS t FROM bars WHERE tf = ?1').bind(tf).first('t');
      // reconcile from the overlap (or, on the daily repair run, from the start of biquote's window)
      const from = overlapFrom(latest, STEP[tf], trim), stored = new Map();
      if (latest != null && rows.length) {
        const lo = Math.max(from, rows[0].t);
        const { results } = await env.DB.prepare('SELECT t, o, h, l, c, v, open FROM bars WHERE tf = ?1 AND t >= ?2').bind(tf, lo).all();
        results.forEach(r => stored.set(r.t, r));
      }
      const write = rowsToWrite(rows, stored, from);
      if (write.length) await env.DB.prepare(SQL.upsert).bind(tf, JSON.stringify(write.map(x => ({ ...x, open: x.open ? 1 : 0 })))).run();
      if (trim) await env.DB.prepare(SQL.trim).bind(tf, KEEP[tf]).run();
      await refreshSnap(env, tf, write, trim);
      report[tf] = write.length;
    } catch (e) {
      report[tf] = 'error: ' + (e && e.message);
    }
  }
  return report;
}
// the ready-made newest SNAP_N candles: the previous snapshot plus this run's writes, rebuilt from the table on
// the daily repair run (or when there is none yet)
async function refreshSnap(env, tf, write, full) {
  const prev = full ? null : await env.DB.prepare(SQL.snapGet).bind(tf).first();
  let body = null;
  if (!prev) {
    const { results } = await env.DB.prepare(SQL.newest).bind(tf, SNAP_N).all();
    if (results.length) body = JSON.stringify(toBiquote(results, tf));
  } else if (write.length) body = mergeSnapshot(prev.body, write, tf, SNAP_N);
  if (body) { await env.DB.prepare(SQL.snapPut).bind(tf, now(), body).run(); snapMem.delete(tf); }
}

// ---------------------------------------------------------------- responses --------------------------------
const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
function json(body, status = 200, headers = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body),
    { status, headers: { 'content-type': 'application/json; charset=utf-8', ...NO_STORE, ...headers } });
}
const fail = (status, error, extra) => json({ ok: false, error, ...extra }, status);
const redirect = (to, headers = {}) => new Response(null, { status: 302, headers: { location: to, ...NO_STORE, ...headers } });
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function readJson(request, max = 4096) {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) throw new HttpError(415, 'Send JSON');
  const text = await request.text();
  if (text.length > max) throw new HttpError(413, 'Too large');
  try { const v = JSON.parse(text); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch {}
  throw new HttpError(400, 'Bad JSON');
}
// state-changing calls must come from our own pages (with SameSite=Lax cookies this closes cross-site forgery)
function sameOrigin(request, url) {
  const o = request.headers.get('Origin');
  return !o || o === url.origin;
}

// pages come from the static assets; their security headers are worked out from the page itself (cached per isolate)
const pages = new Map();
async function page(env, request, url, file, metas) {
  const key = file + '|' + url.host;
  let p = pages.get(key);
  if (!p) {
    const r = await env.ASSETS.fetch(new Request(new URL('/' + file, url)));
    if (!r.ok) throw new Error('asset ' + file + ' ' + r.status);
    const html = await r.text();
    p = { html, headers: await pageHeaders(html, (url.protocol === 'https:' ? 'wss://' : 'ws://') + url.host) };
    pages.set(key, p);
  }
  let html = p.html;
  // data for the page's own use (the signed-in account, the landing page's settings) as meta tags: the inline
  // script and its hash stay unchanged
  // (a function, so "$&" or "$'" in the data, e.g. a price "10$", is inserted literally, not as a replace pattern)
  if (metas) html = html.replace('<head>', () => '<head>' + Object.entries(metas).map(([k, v]) => '\n<meta name="' + k + '" content="' + attr(JSON.stringify(v)) + '">').join(''));
  return new Response(request.method === 'HEAD' ? null : html,
    { headers: { 'content-type': 'text/html; charset=utf-8', ...NO_STORE, ...p.headers } });
}
const attr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// ---------------------------------------------------------------- sessions ---------------------------------
const hub = (env, id) => env.SESSIONS.get(env.SESSIONS.idFromName('u' + id));
async function kick(env, id, keep, reason) { try { return await hub(env, id).kick(keep, reason); } catch { return 0; } }

// the signed-in user, or why there is none
async function who(request, env) {
  const c = A.readSessionCookie(request.headers.get('Cookie'));
  if (!c) return { reason: 'logged-out' };
  const row = await env.DB.prepare(A.SQL.byId).bind(c.id).first();
  const hash = await A.tokenHash(c.token);
  const reason = A.sessionProblem(row, hash, now());
  return reason ? { reason } : { user: row, hash };
}
const account = u => ({ u: u.username, role: u.role, exp: u.expires == null ? null : u.expires });

// unknown usernames have no row to count failures on: a per-isolate count per address slows guessing down
const ipFails = new Map();
function ipBlocked(ip) { const f = ipFails.get(ip); return !!(f && f.n >= 20 && f.until > Date.now()); }
function noteIpFail(ip) {
  if (ipFails.size > 5000) ipFails.clear();
  const f = ipFails.get(ip) || { n: 0, until: 0 };
  if (f.until < Date.now()) f.n = 0;
  f.n++; f.until = Date.now() + 15 * 60000; ipFails.set(ip, f);
}
const client = request => ({ ip: (request.headers.get('CF-Connecting-IP') || '').slice(0, 64), ua: (request.headers.get('User-Agent') || '').slice(0, 200) });

async function login(request, env, ctx, url) {
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  const body = await readJson(request, 2048), { ip, ua } = client(request), t = now();
  if (ipBlocked(ip)) return fail(429, 'Too many attempts from this network. Try again in 15 minutes.');
  const name = A.cleanUsername(body.username), pw = typeof body.password === 'string' ? body.password : '';
  const bad = 'Wrong username or password';
  if (!name || !pw || pw.length > 128) { await A.dummyVerify(pw); noteIpFail(ip); return fail(401, bad); }
  const row = await env.DB.prepare(A.SQL.byName).bind(name).first();
  if (!row) { await A.dummyVerify(pw); noteIpFail(ip); return fail(401, bad); }
  if (row.locked_until && row.locked_until > t) return fail(429, `Too many wrong passwords. Try again in ${Math.ceil((row.locked_until - t) / 60)} min.`);
  if (!(await A.verifyPassword(pw, row.pass))) {
    const fails = (row.fails || 0) + 1, lock = fails >= A.MAX_FAILS;
    await env.DB.batch([env.DB.prepare(A.SQL.failed).bind(row.id, lock ? 0 : fails, lock ? t + A.LOCK_MINUTES * 60 : null),
      env.DB.prepare(A.SQL.logLogin).bind(row.id, t, ip, ua, 0, 'wrong password')]);
    noteIpFail(ip);
    return fail(lock ? 429 : 401, lock ? `Too many wrong passwords. Try again in ${A.LOCK_MINUTES} min.` : bad);
  }
  const why = row.disabled ? 'disabled' : row.expires != null && row.expires <= t ? 'expired' : null;
  if (why) {
    await env.DB.prepare(A.SQL.logLogin).bind(row.id, t, ip, ua, 0, why).run();
    return fail(403, A.REASONS[why], { reason: why });
  }
  const token = A.randomToken(), hash = await A.tokenHash(token);
  await env.DB.batch([env.DB.prepare(A.SQL.signIn).bind(row.id, hash, t, ip, ua), env.DB.prepare(A.SQL.logLogin).bind(row.id, t, ip, ua, 1, null)]);
  // the account's other device (if any) is signed out now
  ctx.waitUntil(kick(env, row.id, hash, 'other-device'));
  return json({ ok: true, account: account(row) }, 200, { 'set-cookie': A.sessionCookie(row.id, token, url.protocol === 'https:') });
}

async function logout(request, env, url) {
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  const w = await who(request, env);
  if (w.user) { await env.DB.prepare(A.SQL.signOutIf).bind(w.user.id, w.hash).run(); await kick(env, w.user.id, null, 'logged-out'); }
  return json({ ok: true }, 200, { 'set-cookie': A.clearCookie(url.protocol === 'https:') });
}

async function sessionSocket(request, env, url) {
  if (request.headers.get('Upgrade') !== 'websocket') return fail(426, 'Expected a WebSocket');
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  const w = await who(request, env);
  if (!w.user) return fail(401, A.REASONS[w.reason], { reason: w.reason });
  const h = new Headers(request.headers); h.set('x-session', w.hash);
  return hub(env, w.user.id).fetch(new Request(url.toString(), { headers: h }));
}

async function setup(request, env, url) {
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  if (!env.SETUP_TOKEN) return fail(404, 'Setup is not enabled');
  if ((await env.DB.prepare(A.SQL.admins).first('n')) > 0) return fail(409, 'An admin already exists. Sign in instead.');
  const b = await readJson(request);
  const enc = new TextEncoder();
  if (typeof b.token !== 'string' || !A.sameBytes(enc.encode(b.token), enc.encode(env.SETUP_TOKEN))) return fail(403, 'Wrong setup code');
  const name = A.cleanUsername(b.username);
  if (!name) return fail(400, 'Username: 3–32 letters, digits, dot, dash or underscore');
  const pp = A.passwordProblem(b.password); if (pp) return fail(400, pp);
  await env.DB.prepare(A.SQL.create).bind(name, await A.hashPassword(b.password), 'admin', null, 'first admin', now(), 0).run();
  return json({ ok: true });
}

// ---------------------------------------------------------------- admin ------------------------------------
const ROLES = ['user', 'admin'];
const STATUSES = ['all', 'active', 'expiring', 'expired', 'disabled', 'trial'];
const TRIAL_SECONDS = 86400;   // a trial account: 24 hours from its creation
async function admin(request, env, url, me) {
  const path = url.pathname, m = request.method, t = now(), cut = t - A.SESSION_DAYS * 86400;
  if (m !== 'GET' && !sameOrigin(request, url)) return fail(403, 'Wrong origin');
  if (path === '/api/admin/stats' && m === 'GET') return json({ ok: true, now: t, stats: await env.DB.prepare(A.SQL.stats).bind(t, cut).first() });
  if (path === '/api/admin/users' && m === 'GET') {
    const q = A.likePattern(url.searchParams.get('q')), st = STATUSES.includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'all';
    const limit = Math.min(100, Math.max(1, +url.searchParams.get('limit') || 50)), offset = Math.max(0, Math.floor(+url.searchParams.get('offset') || 0));
    const [list, count] = await env.DB.batch([env.DB.prepare(A.SQL.list).bind(q, st, t, cut, limit, offset), env.DB.prepare(A.SQL.count).bind(q, st, t)]);
    return json({ ok: true, now: t, users: list.results, total: count.results[0].n, limit, offset });
  }
  if (path === '/api/admin/settings') {
    if (m === 'GET') return json({ ok: true, site: await siteSettings(env, true) });
    if (m !== 'POST') return fail(405, 'Method not allowed');
    const c = cleanSite(await readJson(request, 16384)); if (c.error) return fail(400, c.error);
    await env.DB.prepare(P.SQL.putSetting).bind('site', JSON.stringify(c.value)).run();
    siteMem = null;
    return json({ ok: true, site: c.value });
  }
  if (path === '/api/admin/users' && m === 'POST') {
    const b = await readJson(request);
    const trial = b.trial === true;
    // a trial: 24 hours, a user, and a generated name unless one is given
    const name = A.cleanUsername(trial && !b.username ? 'trial-' + String(Math.floor(1000 + Math.random() * 9000)) : b.username);
    if (!name) return fail(400, 'Username: 3–32 letters, digits, dot, dash or underscore');
    const pp = A.passwordProblem(b.password); if (pp) return fail(400, pp);
    const ex = trial ? { ok: true, value: t + TRIAL_SECONDS } : A.cleanExpiry(b.expires, t); if (!ex.ok) return fail(400, 'Bad expiry date');
    const role = !trial && ROLES.includes(b.role) ? b.role : 'user', note = String(b.note || (trial ? '1-day trial' : '')).slice(0, 200);
    if (await env.DB.prepare('SELECT id FROM users WHERE username = ?1').bind(name).first()) return fail(409, 'That username is taken');
    const r = await env.DB.prepare(A.SQL.create).bind(name, await A.hashPassword(b.password), role, ex.value, note, t, trial ? 1 : 0).run();
    return json({ ok: true, id: r.meta && r.meta.last_row_id, username: name, expires: ex.value, trial });
  }
  const mm = /^\/api\/admin\/users\/(\d{1,9})(\/logins|\/logout)?$/.exec(path);
  if (!mm) return fail(404, 'Not found');
  const id = +mm[1], self = id === me.id;
  const row = await env.DB.prepare('SELECT id, username, role, expires, disabled FROM users WHERE id = ?1').bind(id).first();
  if (!row) return fail(404, 'No such user');
  if (mm[2] === '/logins' && m === 'GET') return json({ ok: true, logins: (await env.DB.prepare(A.SQL.logins).bind(id).all()).results });
  if (mm[2] === '/logout' && m === 'POST') {
    await env.DB.prepare(A.SQL.signOut).bind(id).run();
    return json({ ok: true, closed: await kick(env, id, null, 'admin') });
  }
  if (mm[2]) return fail(404, 'Not found');
  if (m === 'DELETE') {
    if (self) return fail(400, 'You cannot delete your own account');
    await env.DB.batch(A.SQL.remove.map(s => env.DB.prepare(s).bind(id)));
    await kick(env, id, null, 'disabled');
    return json({ ok: true });
  }
  if (m !== 'POST') return fail(405, 'Method not allowed');
  // an update: any of expires, disabled, note, role, password
  const b = await readJson(request), set = [], vals = [];
  let reason = null, signOut = false;
  if ('expires' in b) {
    const ex = A.cleanExpiry(b.expires, t); if (!ex.ok) return fail(400, 'Bad expiry date');
    if (self && ex.value != null && ex.value <= t) return fail(400, 'You cannot expire your own account');
    set.push('expires'); vals.push(ex.value);
    if (ex.value != null && ex.value <= t) reason = 'expired';
  }
  if ('disabled' in b) {
    const d = b.disabled === true ? 1 : 0;
    if (self && d) return fail(400, 'You cannot disable your own account');
    set.push('disabled'); vals.push(d);
    if (d) { reason = 'disabled'; signOut = true; }
  }
  if ('note' in b) { set.push('note'); vals.push(String(b.note || '').slice(0, 200)); }
  if ('trial' in b) { set.push('trial'); vals.push(b.trial === true ? 1 : 0); }
  if ('role' in b) {
    if (!ROLES.includes(b.role)) return fail(400, 'Bad role');
    if (self && b.role !== 'admin') return fail(400, 'You cannot remove your own admin role');
    set.push('role'); vals.push(b.role);
  }
  if ('password' in b) {
    const pp = A.passwordProblem(b.password); if (pp) return fail(400, pp);
    set.push('pass'); vals.push(await A.hashPassword(b.password));
    set.push('fails'); vals.push(0); set.push('locked_until'); vals.push(null);
    if (!self) { reason = reason || 'password'; signOut = true; }
  }
  if (!set.length) return fail(400, 'Nothing to change');
  if (signOut) { set.push('sid'); vals.push(null); }
  await env.DB.prepare(`UPDATE users SET ${set.map((k, i) => `${k} = ?${i + 2}`).join(', ')} WHERE id = ?1`).bind(id, ...vals).run();
  if (reason) await kick(env, id, null, reason);
  return json({ ok: true });
}

// ---------------------------------------------------------------- candle API -------------------------------
async function history(url, env, ctx) {
  const q = readQuery(url.searchParams);
  if (!q) return fail(400, 'use ?tf=1m|5m|15m|30m|1h|4h|1d&limit=1..5000');
  const cache = { 'cache-control': 'private, max-age=60' };
  if (q.limit <= SNAP_N) {
    let s = snapMem.get(q.tf);
    if (!s || Date.now() - s.at > SNAP_MEM_MS) {
      const r = await env.DB.prepare(SQL.snapGet).bind(q.tf).first();
      s = r ? { at: Date.now(), body: r.body } : null;
      if (s) snapMem.set(q.tf, s);
    }
    if (s) {
      if (q.limit === SNAP_N) return json(s.body, 200, cache);
      const o = JSON.parse(s.body); o.bars = o.bars.slice(0, q.limit);
      return json(o, 200, cache);
    }
  }
  const { results } = await env.DB.prepare(SQL.newest).bind(q.tf, q.limit).all();
  // first request on an empty store: fill it in the background so the next visit has data (once at a time,
  // so a burst of visits does not start a burst of biquote requests)
  if (!results.length && !(Date.now() - (backfill.get(q.tf) || 0) < BACKFILL_MS)) {
    backfill.set(q.tf, Date.now());
    ctx.waitUntil(collect(env, [q.tf], false).catch(() => {}));
  }
  return json(toBiquote(results, q.tf), 200, cache);
}
async function historyStatus(env) {
  const out = {}, { results } = await env.DB.prepare(SQL.status).all();
  for (const tf of TFS) {
    const r = results.find(x => x.tf === tf);
    out[tf] = r && r.last != null ? { first: new Date(r.first * 1000).toISOString(), last: new Date(r.last * 1000).toISOString(),
      rows: r.rows, open: r.open || 0 } : null;
  }
  return json(out);
}

// ---------------------------------------------------------------- public ------------------------------------
// the landing page's settings (admin page), cached a minute per isolate
let siteMem = null;
async function siteSettings(env, fresh) {
  if (!fresh && siteMem && Date.now() - siteMem.at < 60000) return siteMem.v;
  const v = parseSite(await env.DB.prepare(P.SQL.getSetting).bind('site').first('v'));
  siteMem = { at: Date.now(), v };
  return v;
}
// the performance summary, cached two minutes per isolate
let perfMem = null;
async function perfSummary(env) {
  if (perfMem && Date.now() - perfMem.at < 120000) return perfMem.body;
  const start = await env.DB.prepare(P.SQL.getSetting).bind('perf_start').first('v');
  const rows = start == null ? [] : (await env.DB.prepare(P.SQL.list).bind(+start).all()).results;
  const body = JSON.stringify(P.summary(rows, start == null ? null : +start, now()));
  perfMem = { at: Date.now(), body };
  return body;
}
// the installable app's files and the landing page's pictures: public, cached
async function publicFile(env, url, path) {
  const r = await env.ASSETS.fetch(new Request(new URL(path, url)));
  if (!r.ok) return new Response('Not found', { status: 404, headers: NO_STORE });
  const h = new Headers(r.headers);
  h.set('cache-control', path === '/sw.js' || path === '/manifest.webmanifest' ? 'no-cache' : 'public, max-age=86400');
  h.set('x-content-type-options', 'nosniff');
  if (path === '/manifest.webmanifest') h.set('content-type', 'application/manifest+json');
  if (path === '/sw.js') h.set('content-type', 'text/javascript; charset=utf-8');
  return new Response(r.body, { status: 200, headers: h });
}

// ---------------------------------------------------------------- router -----------------------------------
async function route(request, env, ctx) {
  const url = new URL(request.url), path = url.pathname, m = request.method, get = m === 'GET' || m === 'HEAD';
  await ensureSchema(env);
  if (path.startsWith('/api/')) {
    if (path === '/api/login' && m === 'POST') return login(request, env, ctx, url);
    if (path === '/api/logout' && m === 'POST') return logout(request, env, url);
    if (path === '/api/setup' && m === 'POST') return setup(request, env, url);
    if (path === '/api/session/ws' && m === 'GET') return sessionSocket(request, env, url);
    if (path === '/api/public/perf' && m === 'GET') return json(await perfSummary(env), 200, { 'cache-control': 'public, max-age=120' });
    const w = await who(request, env);
    if (path === '/api/session' && m === 'GET') return w.user ? json({ ok: true, account: account(w.user) }) : fail(401, A.REASONS[w.reason], { reason: w.reason });
    if (!w.user) return fail(401, A.REASONS[w.reason], { reason: w.reason });
    if (path === '/api/history' && m === 'GET') return history(url, env, ctx);
    const isAdmin = w.user.role === 'admin';
    if (path === '/api/history/status' && m === 'GET') return isAdmin ? historyStatus(env) : fail(403, 'Admins only');
    if (path.startsWith('/api/admin/')) return isAdmin ? admin(request, env, url, w.user) : fail(403, 'Admins only');
    return fail(404, 'Not found');
  }
  if (!get) return new Response('Method not allowed', { status: 405, headers: NO_STORE });

  if (path === '/' || path === '/index.html') {
    const w = await who(request, env);
    if (w.user) return page(env, request, url, 'app.html', { 'aurum-account': account(w.user) });
    // a session that just ended (another device, expiry…) is told why on the sign-in page; visitors get the landing page
    if (w.reason !== 'logged-out') return redirect('/login?r=' + w.reason);
    return page(env, request, url, 'home.html', { 'aurum-site': await siteSettings(env) });
  }
  if (path === '/performance') return page(env, request, url, 'perf.html', { 'aurum-site': await siteSettings(env) });
  if (path === '/offline.html') return page(env, request, url, 'offline.html');
  if (path === '/manifest.webmanifest' || path === '/sw.js' || /^\/icons\/[a-z0-9-]{1,40}\.png$/.test(path) || /^\/img\/[a-z0-9-]{1,40}\.(jpg|png|webp)$/.test(path)) return publicFile(env, url, path);
  if (path === '/login') {
    const w = await who(request, env);
    if (w.user) return redirect(url.searchParams.get('next') === '/admin' && w.user.role === 'admin' ? '/admin' : '/');
    return page(env, request, url, 'login.html');
  }
  if (path === '/admin') {
    const w = await who(request, env);
    if (!w.user) return redirect('/login?next=/admin');
    if (w.user.role !== 'admin') return redirect('/');
    return page(env, request, url, 'admin.html');
  }
  if (path === '/setup') {
    if (!env.SETUP_TOKEN || (await env.DB.prepare(A.SQL.admins).first('n')) > 0) return redirect('/login');
    return page(env, request, url, 'login.html');
  }
  if (path === '/favicon.ico') return new Response(null, { status: 204, headers: { 'cache-control': 'public, max-age=86400' } });
  return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', ...NO_STORE } });
}

export default {
  async fetch(request, env, ctx) {
    try { return await route(request, env, ctx); }
    catch (e) {
      if (e instanceof HttpError) return fail(e.status, e.message);
      console.log('error', e && e.stack || e);
      return new URL(request.url).pathname.startsWith('/api/') ? fail(503, 'Temporarily unavailable') :
        new Response('Temporarily unavailable. Please reload in a moment.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', ...NO_STORE } });
    }
  },
  async scheduled(event, env, ctx) {
    // the run in the first quarter hour of each UTC day also repairs, trims old rows and old login records
    const d = new Date(event.scheduledTime), daily = d.getUTCHours() === 0 && d.getUTCMinutes() < 15;
    ctx.waitUntil((async () => {
      const report = await collect(env, null, daily);
      if (daily) await env.DB.prepare(A.SQL.trimLogins).bind(now() - LOGIN_DAYS * 86400).run();
      // the performance record, one mode per call (each call is its own invocation with its own CPU budget)
      for (const mode of ['scalp', 'intraday']) {
        try { report['perf-' + mode] = await env.PERF.get(env.PERF.idFromName('perf')).track(mode); }
        catch (e) { report['perf-' + mode] = 'error: ' + (e && e.message); }
      }
      console.log('history', JSON.stringify(report));
    })());
  }
};
