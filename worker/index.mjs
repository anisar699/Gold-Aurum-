// Aurum XAU Live on Cloudflare. Every request reaches this Worker first (assets.run_worker_first), so nothing
// is served without a valid session:
//
//   pages   GET /         the live chart for signed-in users; the public landing page for everyone else
//           GET /login  sign-in;  GET /admin  admin page;  GET /setup  first admin
//           /manifest.webmanifest, /sw.js, /icons/*, /img/*, /fonts/*, /offline.html  public files
//   auth    POST /api/login, POST /api/logout, GET /api/session, GET /api/session/ws (the page's session socket)
//           POST /api/login/code  an admin's sign-in finishes with the 6-digit code emailed to the owner (guard.mjs)
//           POST /api/setup  creates the first admin with the one-time SETUP_TOKEN secret (only while none exists)
//           POST /api/account/password  the signed-in customer changes their own password
//           POST /api/trial  a visitor starts their own 1-day trial (GET /trial is its page)
//   demo    GET /demo (the real chart on recorded candles, no live feed/account), GET /api/public/demo (that data)
//   help    GET /help (Help & Support), POST /api/support (its contact form), GET /api/public/status (the provider's and the archive's newest prices),
//           GET /legal (terms, privacy, refunds, risk; /terms, /privacy, /refund, /risk lead there)
//   admin   /api/admin/stats, /api/admin/users[...], /api/admin/settings, /api/admin/export/{users,orders}.csv,
//           /api/admin/tickets[/<id>] (the support inbox), /api/admin/sales (the sales dashboard)
//           GET /api/admin/bars?tf=5m&before=<t>  the stored candle archive, 5000 a page (the chart's Backtest view)
//           GET|POST|DELETE /api/admin/validation  the published backtest result (validation.mjs)
//           GET|POST /api/admin/partners[/<CODE>]  partners: their codes, customers, earnings and payouts (referral.mjs)
//   partner GET /r/<CODE> (or any page with ?ref=<CODE>): keeps an active partner's code in a cookie for the trial and
//           the checkout, which record it on the account and the order (referral.mjs); GET /api/pay/ref/<CODE> tells
//           the checkout the discount a code gives on a first payment
//   refer   GET /refer (the Refer & Earn page); GET /api/refer, POST /api/refer/join, POST /api/refer/withdraw: a
//           customer's own link, bonuses, balance and withdrawals (refer.mjs). An expired account may use them (and
//           the checkout) to renew from its balance. Admin: GET|POST /api/admin/refer[/withdrawals/<id>|/members/<id>]
//   data    GET /api/history?tf=15m&limit=1200  stored candles in biquote's shape, newest first (signed in)
//           GET /api/history/status             per-timeframe range and row counts (admin)
//   push    GET|POST|DELETE /api/push  the device's push alerts (alerts.mjs, webpush.mjs; docs/SETUP_PUSH.md)
//   brief   GET /api/brief  the market brief (brief.mjs; written by DeepSeek or Claude with the secret DEEPSEEK_API_KEY or
//           ANTHROPIC_API_KEY, else by rules);  POST /api/admin/brief  an admin has it written now
//   cot     GET /api/cot  the big funds' weekly gold positions (cot.mjs);  POST /api/admin/cot  asks the CFTC now
//   cron    every 15 min: biquote -> D1, only new or changed rows (96-candle overlap); a forming candle biquote drops
//           before it closes is closed, rebuilt from the timeframe below (history.mjs closeOrphans); the newest 1200
//           candles of each timeframe are also kept as one ready-made row (snap), so a page visit reads 7 rows, not 8,400.
//           Once a day: a full repair, trimming to KEEP rows, login records older than 90 days removed (and the
//           last sign-in IP and browser kept on an account whose last sign-in is older than that).
//           Then the USDT scan: payments that arrived while nobody had the order page open; and the price data
//           watchdog (watch.mjs): an email to the owner when prices stop during market hours, and when they are back.
//           Every minute: push alerts (pushRun) for devices with an alert armed. At minute 7 of each hour the market
//           brief is written again when it is due (every BRIEF_MINUTES, default 120, while the market is open). At
//           minute 37 the CFTC's COT report is fetched when a newer week is out and not yet stored.
//
// One device per account: each login stores a new session hash in users.sid, so the older device's cookie stops
// matching at once, and its open page is signed out through the user's SessionHub (session-hub.mjs).
// Admins are the exception: they may be signed in on several devices at once (admin_sessions, auth.mjs), and a new
// admin sign-in signs nobody out.
//
// Free-plan budget: a page visit is about 9 Worker requests (page, session socket, 7 history timeframes) and one
// Durable Object request; D1 reads about 16 rows per visit. Keep-alive pings on the socket are free.
import { SYMBOL, TFS, STEP, KEEP, SQL, SNAP_N, parseRows, rowsToWrite, overlapFrom, closeOrphans, toBiquote, readQuery, mergeSnapshot, snapBehind, openCol } from './history.mjs';
import * as A from './auth.mjs';
import { pageHeaders, canonicalRedirect, sha256 } from './security.mjs';
import { cleanSite, parseSite, publicSite, validEmail, SETTINGS_SQL } from './site.mjs';
import * as Pay from './pay.mjs';
import * as Ex from './export.mjs';
import * as Tr from './trial.mjs';
import * as Sup from './support.mjs';
import * as Mail from './mail.mjs';
import * as G from './guard.mjs';
import * as Seo from './seo.mjs';
import * as Learn from './learn.mjs';
import * as Plans from './plans.mjs';
import * as W from './watch.mjs';
import * as Sales from './sales.mjs';
import { cleanValidation, parseValidation } from './validation.mjs';
import * as Al from './alerts.mjs';
import * as WP from './webpush.mjs';
import * as Br from './brief.mjs';
import * as Cot from './cot.mjs';
import * as Ref from './referral.mjs';
import * as RE from './refer.mjs';
import * as Lim from './limits.mjs';
import { EmailMessage } from 'cloudflare:email';
export { SessionHub } from './session-hub.mjs';

const FETCH_MS = 8000;        // a stalled biquote answer must not hold the run (or a visitor's backfill) open
const BACKFILL_MS = 300000;   // an empty timeframe is backfilled at most once per 5 minutes per isolate
const backfill = new Map();   // tf -> when its backfill started
const SNAP_MEM_MS = 60000;    // a snapshot row is re-read at most once a minute per isolate
const snapMem = new Map();    // tf -> { at, body }
const LOGIN_DAYS = 90;        // login records kept this long

const now = () => Math.floor(Date.now() / 1000);

// The tables are created (and later columns added) once per schema version: a new Worker instance reads one setting
// row to see the database is up to date, instead of running every CREATE statement. Raise SCHEMA_VERSION whenever a
// table, index or column is added.
const SCHEMA_VERSION = 12;
let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  try { if (+(await env.DB.prepare(SETTINGS_SQL.get).bind('schema').first('v')) >= SCHEMA_VERSION) { schemaReady = true; return; } } catch {}
  await env.DB.batch([SQL.schema, SQL.openIndex, SQL.snapSchema, ...A.SQL.schema, ...SETTINGS_SQL.schema, ...Pay.SQL.schema, ...Tr.SQL.schema, ...Sup.SQL.schema, ...G.SQL.schema, ...Al.SQL.schema, ...Ref.SQL.schema, ...RE.SQL.schema, ...Lim.SQL.schema].map(s => env.DB.prepare(s)));
  // columns added after the first release (an existing table keeps its rows), then the indexes that use them
  for (const q of [...A.SQL.migrate, ...Ref.SQL.migrate, ...RE.SQL.migrate]) { try { await env.DB.prepare(q).run(); } catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; } }
  await env.DB.batch([...Ref.SQL.indexes, ...RE.SQL.indexes].map(s => env.DB.prepare(s)));
  await env.DB.prepare(SETTINGS_SQL.put).bind('schema', String(SCHEMA_VERSION)).run();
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
      // the provider's own newest minute candle: tells the watchdog and the status page whether the provider still
      // sends prices, apart from whether they reach our archive
      if (tf === '1m') report.feed = rows.reduce((m, x) => Math.max(m, x.t), 0) || null;
      const latest = await env.DB.prepare('SELECT MAX(t) AS t FROM bars WHERE tf = ?1').bind(tf).first('t');
      // reconcile from the overlap (or, on the daily repair run, from the start of biquote's window)
      const from = overlapFrom(latest, STEP[tf], trim), stored = new Map();
      if (latest != null && rows.length) {
        const lo = Math.max(from, rows[0].t);
        const { results } = await env.DB.prepare('SELECT t, o, h, l, c, v, open FROM bars WHERE tf = ?1 AND t >= ?2').bind(tf, lo).all();
        results.forEach(r => stored.set(r.t, r));
      }
      // open candles the provider dropped before they closed are closed with this run's writes (their own try: a
      // problem there never holds up the candles themselves)
      let closed = [];
      try { closed = await closeOrphans(env.DB, tf, rows); } catch (e) { report[tf + ' closed'] = 'error: ' + (e && e.message); }
      if (closed.length) report[tf + ' closed'] = closed.map(x => new Date(x.t * 1000).toISOString()).join(' ');
      const write = rowsToWrite(rows, stored, from).concat(closed);
      if (write.length) await env.DB.prepare(SQL.upsert).bind(tf, JSON.stringify(write.map(x => ({ ...x, open: openCol(x) })))).run();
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
// the daily repair run (or when there is none yet). A run with nothing to write still checks the snapshot's newest
// candle against the table's (audit R1): an earlier run that wrote the rows and stopped before its snapshot left it
// behind, and it is rebuilt from the table now.
async function refreshSnap(env, tf, write, full) {
  let prev = full ? null : await env.DB.prepare(SQL.snapGet).bind(tf).first();
  if (prev && !write.length && snapBehind(prev.body, await env.DB.prepare(SQL.newest).bind(tf, 1).first())) prev = null;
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
  const text = await readCapped(request, max);
  try { const v = JSON.parse(text); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch {}
  throw new HttpError(400, 'Bad JSON');
}
// a request body of at most max bytes: a larger one is refused by its declared length before anything is read, or as
// soon as the bytes read pass max, so a huge body never fills the Worker's memory (security review 2026-12-08, #9)
async function readCapped(request, max) {
  const len = request.headers.get('content-length');
  if (len != null && !(+len <= max)) throw new HttpError(413, 'Too large');
  if (!request.body) return '';
  const reader = request.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { try { await reader.cancel(); } catch {} throw new HttpError(413, 'Too large'); }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let o = 0; for (const p of parts) { all.set(p, o); o += p.byteLength; }
  return new TextDecoder().decode(all);
}
// state-changing calls must come from our own pages (with SameSite=Lax cookies this closes cross-site forgery)
// (browsers also say where a request comes from in Sec-Fetch-Site: anything but our own pages is refused)
function sameOrigin(request, url) {
  const o = request.headers.get('Origin'), site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  return !o || o === url.origin;
}

// pages come from the static assets; their security headers are worked out from the page itself (cached per isolate)
const pages = new Map();
// canon: the page's path when it is meant to be found (its canonical link on the main host, site audit F10)
// edit: a change to the page's HTML outside its scripts (the landing page's plans), made after the metas
async function page(env, request, url, file, metas, canon, edit) {
  const key = file + '|' + url.host;
  let p = pages.get(key);
  if (!p) {
    const r = await env.ASSETS.fetch(new Request(new URL('/' + file, url)));
    if (!r.ok) throw new Error('asset ' + file + ' ' + r.status);
    const html = await r.text();
    p = { html, headers: await pageHeaders(html, (url.protocol === 'https:' ? 'wss://' : 'ws://') + url.host) };
    if (pages.size > 40) pages.clear();   // a few pages per host name; never grows without bound
    pages.set(key, p);
  }
  let html = p.html;
  // data for the page's own use (the signed-in account, the landing page's settings) as meta tags: the inline
  // script and its hash stay unchanged
  // (a function, so "$&" or "$'" in the data, e.g. a price "10$", is inserted literally, not as a replace pattern)
  if (metas) html = html.replace('<head>', () => '<head>' + Object.entries(metas).map(([k, v]) => '\n<meta name="' + k + '" content="' + attr(JSON.stringify(v)) + '">').join(''));
  if (edit) html = edit(html);
  if (canon) html = Seo.withCanonical(html, Seo.origin(env.CANONICAL_HOST, url), canon);
  return new Response(request.method === 'HEAD' ? null : html,
    { headers: { 'content-type': 'text/html; charset=utf-8', ...NO_STORE, ...p.headers } });
}
const attr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// IndexNow (worker/seo.mjs): the public pages whose file changed since the last send are sent to the engines, on the
// main host only (a copy without CANONICAL_HOST sends nothing). INDEXNOW_URL (comma-separated) replaces the engines'
// addresses in a test.
async function indexNow(env, t) {
  if (!env.CANONICAL_HOST) return 'off';
  // the off switch: INDEXNOW_OFF = "1" in wrangler.jsonc vars (nothing is sent or saved while it is set)
  if (env.INDEXNOW_OFF === '1' || env.INDEXNOW_OFF === 'true') return 'off (INDEXNOW_OFF)';
  const base = Seo.origin(env.CANONICAL_HOST), hashes = {};
  for (const [p, file] of Object.entries(Seo.PAGE_FILES)) {
    const r = await env.ASSETS.fetch(new Request(base + '/' + file));
    if (r.ok) hashes[p] = await sha256(await r.text(), 'hex');
  }
  let saved = null; try { saved = JSON.parse(await env.DB.prepare(SETTINGS_SQL.get).bind('indexnow').first('v')); } catch {}
  const plan = Seo.indexNowPlan(saved, hashes, t);
  if (!plan.send) return plan.waiting ? 'waiting' : 'up to date';
  const body = JSON.stringify(Seo.indexNowBody(base, plan.send)), answers = [];
  let ok = false;
  for (const api of env.INDEXNOW_URL ? env.INDEXNOW_URL.split(',') : Seo.INDEXNOW_APIS) {
    let st = 0;
    try { st = (await fetch(api, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body, signal: AbortSignal.timeout(10000) })).status; } catch {}
    answers.push(new URL(api).host + ' ' + (st || 'no answer'));
    if (st === 200 || st === 202) { ok = true; break; }
  }
  // sent: remember these files; refused: keep the old ones and wait before trying again
  const next = ok ? { h: hashes, retry: 0 } : { h: (saved && saved.h) || {}, retry: t + Seo.INDEXNOW_RETRY };
  await env.DB.prepare(SETTINGS_SQL.put).bind('indexnow', JSON.stringify(next)).run();
  return (ok ? 'sent (' : 'refused (') + answers.join(', ') + (ok ? '): ' : '), retry later: ') + plan.send.join(' ');
}

// ---------------------------------------------------------------- notifications ----------------------------
// An email to the owner (NOTIFY_TO, a verified Email Routing address) through the send_email binding NOTIFY, from
// notify@<main domain>. Without the binding (before the address was verified, or in a test) nothing is sent. A failed
// send is logged and never fails the request that caused it.
async function notify(env, msg) {
  if (!env.NOTIFY || !env.NOTIFY_TO) return false;
  try {
    const from = 'notify@' + (env.CANONICAL_HOST || 'xauusdterminal.com');
    await env.NOTIFY.send(new EmailMessage(from, env.NOTIFY_TO, Mail.buildMime({ from, fromName: 'XAUUSD Terminal', to: env.NOTIFY_TO, ...msg })));
    return true;
  } catch (e) { console.log('notify failed', e && e.message); return false; }
}
const siteUrl = env => 'https://' + (env.CANONICAL_HOST || 'xauusdterminal.com');
// a payment applied or sent to the admin: one email (run after the response, with waitUntil)
const onPayment = (env, ctx) => (o, r) => {
  if (r.status !== 'paid' && r.status !== 'review') return;
  ctx.waitUntil(notify(env, Mail.paymentNotice(o, r, siteUrl(env), Pay.NETS[o.net] && Pay.NETS[o.net].explorer)));
};

// ---------------------------------------------------------------- sessions ---------------------------------
const hub = (env, id) => env.SESSIONS.get(env.SESSIONS.idFromName('u' + id));
async function kick(env, id, keep, reason) { try { return await hub(env, id).kick(keep, reason); } catch { return 0; } }

// the signed-in user, or why there is none. renewing: an account whose access has ended still counts (it may renew
// from its Refer & Earn balance and see that balance; nothing else)
async function who(request, env, renewing) {
  const c = A.readSessionCookie(request.headers.get('Cookie'));
  if (!c) return { reason: 'logged-out' };
  const row = await env.DB.prepare(A.SQL.byId).bind(c.id).first();
  const hash = await A.tokenHash(c.token);
  let reason = A.sessionProblem(renewing && row ? { ...row, expires: null } : row, hash, now());
  // an admin's other devices: not the newest sign-in, but listed (disabled and expired are decided above and stay so)
  if ((reason === 'other-device' || reason === 'logged-out') && row && row.role === 'admin') {
    const s = await env.DB.prepare(A.SQL.adminHas).bind(row.id, hash).first();
    if (s && s.at > now() - A.SESSION_DAYS * 86400) reason = null;
  }
  return reason ? { reason } : { user: row, hash };
}
const account = u => ({ u: u.username, role: u.role, exp: u.expires == null ? null : u.expires, ...(u.trial ? { trial: 1 } : {}) });

const client = request => ({ ip: (request.headers.get('CF-Connecting-IP') || '').slice(0, 64), ua: (request.headers.get('User-Agent') || '').slice(0, 200) });

// One password attempt on an account (sign-in, password change, a withdrawal). It is counted, and the account locked at
// the MAX_FAILS-th, before the password is checked, in one statement: parallel attempts cannot all see the same count
// (security review 2026-12-08, #2). A right password clears the count. Returns 'ok', 'wrong', 'lock' (this attempt
// was wrong and locked the account) or 'locked' (it was locked already: the password was not checked).
async function passwordTry(env, id, hash, pw, t) {
  const at = await env.DB.prepare(A.SQL.attempt).bind(id, t, A.MAX_FAILS, A.LOCK_MINUTES * 60).first();
  if (!at) return 'locked';
  if (typeof pw === 'string' && pw && pw.length <= 128 && await A.verifyPassword(pw, hash)) {
    await env.DB.prepare(A.SQL.passOk).bind(id).run();
    return 'ok';
  }
  return at.locked_until > t ? 'lock' : 'wrong';
}
const lockedMsg = (until, t) => `Too many wrong passwords. Try again in ${Math.max(1, Math.ceil(((until || t + A.LOCK_MINUTES * 60) - t) / 60))} min.`;
// wrong passwords and admin codes from one network address (an unknown username has no account to count on): counted
// in D1 before the check, so the limit holds across Worker instances and parallel requests; a right one gives it back
const ipKey = ip => 'login:' + ip;
const ipTake = (env, ip, t) => Lim.take(env.DB, ipKey(ip), t, Lim.IP_WINDOW, Lim.IP_FAILS);
const IP_BUSY = 'Too many attempts from this network. Try again in 15 minutes.';

async function login(request, env, ctx, url) {
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  const body = await readJson(request, 2048), { ip, ua } = client(request), t = now();
  if (!(await ipTake(env, ip, t))) return fail(429, IP_BUSY);
  const name = A.cleanUsername(body.username), pw = typeof body.password === 'string' ? body.password : '';
  const bad = 'Wrong username or password';
  if (!name || !pw || pw.length > 128) { await A.dummyVerify(pw); return fail(401, bad); }
  const row = await env.DB.prepare(A.SQL.byName).bind(name).first();
  if (!row) { await A.dummyVerify(pw); return fail(401, bad); }
  if (row.locked_until && row.locked_until > t) return fail(429, lockedMsg(row.locked_until, t));
  const tried = await passwordTry(env, row.id, row.pass, pw, t);
  if (tried === 'locked') return fail(429, lockedMsg(null, t));
  if (tried !== 'ok') {
    await env.DB.prepare(A.SQL.logLogin).bind(row.id, t, ip, ua, 0, 'wrong password').run();
    return fail(tried === 'lock' ? 429 : 401, tried === 'lock' ? lockedMsg(null, t) : bad);
  }
  await Lim.giveBack(env.DB, ipKey(ip));
  // the right password with an older hash setting: stored again with today's (site audit R2)
  if (A.needsRehash(row.pass)) {
    try { await env.DB.prepare(A.SQL.rehash).bind(row.id, await A.hashPassword(pw), row.pass).run(); } catch (e) { console.log('rehash', e && e.message); }
  }
  const why = row.disabled ? 'disabled' : row.expires != null && row.expires <= t ? 'expired' : null;
  if (why === 'expired' && row.role !== 'admin') {
    // an expired account is still refused, but gets a session for renewing: the checkout (to pay from its Refer & Earn
    // balance) and the Refer & Earn page accept it; the chart and every other page still say it has expired
    const token = A.randomToken(), hash = await A.tokenHash(token);
    await env.DB.batch([env.DB.prepare(A.SQL.signIn).bind(row.id, hash, t, ip, ua), env.DB.prepare(A.SQL.logLogin).bind(row.id, t, ip, ua, 0, why)]);
    ctx.waitUntil(kick(env, row.id, hash, 'other-device'));
    return json({ ok: false, error: A.REASONS[why], reason: why, renew: true }, 403, { 'set-cookie': A.sessionCookie(row.id, token, url.protocol === 'https:') });
  }
  if (why) {
    await env.DB.prepare(A.SQL.logLogin).bind(row.id, t, ip, ua, 0, why).run();
    return fail(403, A.REASONS[why], { reason: why });
  }
  // an admin needs the code emailed to the owner as well; where it is required and the email is not set up, an admin
  // cannot sign in at all (site audit R1), rather than with the password alone
  if (row.role === 'admin') {
    const mode = G.adminCodeMode(env);
    if (mode === 'on') return adminCode(env, row, request);
    if (mode === 'missing') {
      console.log('config: admin code email missing, admin sign-in refused');
      await env.DB.prepare(A.SQL.logLogin).bind(row.id, t, ip, ua, 0, 'no-code-email').run();
      return fail(503, 'Admin sign-in is paused: the sign-in code email is not set up (NOTIFY, NOTIFY_TO).');
    }
  }
  return json({ ok: true, account: account(row) }, 200, { 'set-cookie': await startSession(env, ctx, row.id, request, url, null) });
}
// the admin's second step: a 6-digit code by email (10 minutes, 5 tries, 5 codes an hour)
async function adminCode(env, row, request) {
  const { ip, ua } = client(request), t = now(), busy = 'Too many sign-in codes in the last hour. Try again later.';
  if ((await env.DB.prepare(G.SQL.recent).bind(row.id, t - 3600).first('n')) >= G.CODES_PER_HOUR) return fail(429, busy);
  const id = A.randomToken(16), code = G.newCode();
  // (written only while the hour's count allows it: the count and the write are one statement)
  const w = await env.DB.prepare(G.SQL.add).bind(id, row.id, await G.codeHash(id, code), t + G.CODE_MINUTES * 60, t, ip, t - 3600, G.CODES_PER_HOUR).run();
  if (!(w.meta && w.meta.changes === 1)) return fail(429, busy);
  if (!(await notify(env, G.codeNotice(code, row.username, ip, ua, siteUrl(env))))) {
    await env.DB.prepare(G.SQL.remove).bind(id).run();
    return fail(503, 'The sign-in code could not be sent. Try again in a minute.');
  }
  await env.DB.prepare(A.SQL.logLogin).bind(row.id, t, ip, ua, 0, 'password right, code sent').run();
  return json({ ok: false, code: true, challenge: id, sentTo: G.mask(env.NOTIFY_TO), minutes: G.CODE_MINUTES }, 202);
}
async function loginCode(request, env, ctx, url) {
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  const b = await readJson(request, 512), t = now(), { ip, ua } = client(request);
  const id = String(b.challenge || ''), code = String(b.code || '').replace(/\s/g, '');
  if (!/^[A-Za-z0-9_-]{22}$/.test(id) || !/^\d{6}$/.test(code)) return fail(400, 'Enter the 6-digit code from the email.');
  const expired = () => fail(410, 'This code has expired. Sign in again to get a new one.', { again: true });
  const used = () => fail(429, 'Too many wrong codes. Sign in again to get a new one.', { again: true });
  const c = await env.DB.prepare(G.SQL.get).bind(id).first();
  if (!c || c.expires < t) return expired();
  if (c.tries >= G.CODE_TRIES) return used();   // (kept, so it still counts toward the hour's codes)
  if (!(await ipTake(env, ip, t))) return fail(429, IP_BUSY);
  // one try is used up before the code is compared, in one statement: parallel guesses cannot share a try (security
  // review 2026-12-08, #3)
  if (!(await env.DB.prepare(G.SQL.spend).bind(id, G.CODE_TRIES, t).first())) return used();
  const enc = new TextEncoder();
  if (!A.sameBytes(enc.encode(await G.codeHash(id, code)), enc.encode(c.code_hash))) {
    await env.DB.prepare(A.SQL.logLogin).bind(c.user_id, t, ip, ua, 0, 'wrong admin code').run();
    return fail(401, 'Wrong code. Check the newest email and try again.');
  }
  // a code signs in once
  const d = await env.DB.prepare(G.SQL.remove).bind(id).run();
  if (!(d.meta && d.meta.changes === 1)) return expired();
  await Lim.giveBack(env.DB, ipKey(ip));
  // the account as it is now: still an admin, not disabled, not expired
  const row = await env.DB.prepare(A.SQL.byId).bind(c.user_id).first();
  if (!row || row.disabled) return fail(403, A.REASONS.disabled, { reason: 'disabled' });
  if (row.expires != null && row.expires <= t) return fail(403, A.REASONS.expired, { reason: 'expired' });
  if (row.role !== 'admin') return fail(403, 'This account is no longer an admin. Sign in again.', { again: true });
  return json({ ok: true, account: account(row) }, 200, { 'set-cookie': await startSession(env, ctx, row.id, request, url, 'admin code') });
}
// a new session for the account: its hash replaces the old one (one device at a time), the sign-in is recorded, and
// the account's other device is signed out; returns the cookie
async function startSession(env, ctx, id, request, url, why) {
  const { ip, ua } = client(request), t = now(), token = A.randomToken(), hash = await A.tokenHash(token);
  const admin = await env.DB.prepare(A.SQL.byId).bind(id).first().then(r => !!r && r.role === 'admin');
  await env.DB.batch([env.DB.prepare(A.SQL.signIn).bind(id, hash, t, ip, ua), env.DB.prepare(A.SQL.logLogin).bind(id, t, ip, ua, 1, why),
    ...(admin ? [env.DB.prepare(A.SQL.adminAdd).bind(id, hash, t), env.DB.prepare(A.SQL.adminPrune).bind(id, t - A.SESSION_DAYS * 86400, A.MAX_ADMIN_SESSIONS)] : [])]);
  if (!admin) ctx.waitUntil(kick(env, id, hash, 'other-device'));
  return A.sessionCookie(id, token, url.protocol === 'https:');
}

// ---------------------------------------------------------------- help and support ---------------------------
// the contact form: a ticket for the admin's Support inbox
async function supportMessage(request, env, ctx, url) {
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  const b = await readJson(request, 12288), { ip, ua } = client(request), t = now(), site = await siteSettings(env);
  const mail = site.support ? ' You can also email ' + site.support + '.' : '';
  if ((await env.DB.prepare(Sup.SQL.byIp).bind(ip, t - 3600).first('n')) >= Sup.PER_IP_HOUR) return fail(429, 'You sent several messages in the last hour. We will answer them; please wait for our reply.' + mail);
  if ((await env.DB.prepare(Sup.SQL.today).bind(t - 86400).first('n')) >= Sup.PER_DAY) return fail(503, 'Too many messages today. Please try again tomorrow.' + mail);
  const c = Sup.cleanTicket(b, validEmail, A.cleanUsername); if (c.error) return fail(400, c.error);
  const hc = await humanCheck(env, b.turnstile, ip, url.hostname, 'support');
  if (hc) return hc;
  const w = await who(request, env), v = c.value;
  const r = await env.DB.prepare(Sup.SQL.add).bind(t, v.topic, v.email, w.user ? w.user.username : v.username, v.order, v.message, w.user ? w.user.id : null, ip, ua).run();
  const no = Sup.ticketNo(r.meta && r.meta.last_row_id);
  ctx.waitUntil(notify(env, Mail.supportNotice({ no, topicLabel: Sup.TOPICS[v.topic], email: v.email, username: w.user ? w.user.username : v.username, order: v.order, message: v.message }, siteUrl(env))));
  return json({ ok: true, ticket: no });
}
// the public demo's recorded candles: the stored snapshot rows (what the chart already serves per timeframe) in one
// JSON the demo page reads. No live feed is involved. Cached an hour. Named apart (audit C5):
//   builtAt   when this JSON was put together (not market data)
//   last      per timeframe, the open time of its newest recorded candle (seconds)
//   captured  per timeframe, when its candles were recorded (ms): a candle still open then is partial (chart audit TA2)
//   quote     the close of the newest recorded minute candle, timed at that candle's close or, if it was still open
//             when recorded, at the recording; marked estimated: no bid, ask or spread (none was recorded), the
//             day's range from the newest daily candle
const DEMO_TF = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1H': '1h', '4H': '4h', '1D': '1d' };
const DEMO_N = 600;   // candles per timeframe (plenty for the chart, keeps the payload small)
let demoMem = null;
async function demoData(env) {
  if (demoMem && Date.now() - demoMem.at < 3600000) return demoMem.body;
  const rows = await env.DB.batch(TFS.map(tf => env.DB.prepare(SQL.snapGet).bind(tf)));
  const bySnap = {}, snapAt = {};
  TFS.forEach((tf, i) => { const r = rows[i].results[0]; if (r) { try { bySnap[tf] = JSON.parse(r.body).bars || []; snapAt[tf] = +r.at; } catch {} } });
  const candles = {}, last = {}, captured = {};
  for (const [key, tf] of Object.entries(DEMO_TF)) {
    const bars = bySnap[tf]; if (!bars || !bars.length) continue;
    candles[key] = bars.slice(0, DEMO_N);
    const t = Date.parse(candles[key][0].openTime) / 1000; if (Number.isFinite(t)) last[key] = t;
    if (Number.isFinite(snapAt[tf]) && snapAt[tf] > 0) captured[key] = snapAt[tf] * 1000;
  }
  // the newest recorded price: the smallest timeframe there is (its close is the latest price on record)
  const key = ['1m', '5m', '15m', '30m', '1H'].find(k => candles[k] && last[k] != null), day = candles['1D'] && candles['1D'][0];
  let quote = null;
  if (key) {
    const c = candles[key][0], mid = +c.close, end = (last[key] + STEP[DEMO_TF[key]]) * 1000;
    const closeAt = c.isOpen === true && captured[key] && captured[key] < end ? captured[key] : end;
    const pct = day && +day.open ? (mid - +day.open) / +day.open * 100 : 0;
    quote = { mid, timestamp: new Date(closeAt).toISOString(), from: key, estimated: true, high: day ? Math.max(+day.high, mid) : mid, low: day ? Math.min(+day.low, mid) : mid,
      dayDiffPercent: +pct.toFixed(3), marketState: 'closed' };
  }
  const body = JSON.stringify({ builtAt: now() * 1000, source: 'demo', last, captured, candles, quote });
  demoMem = { at: Date.now(), body };
  return body;
}

// how fresh the prices are, cached a minute per isolate: two separate things (audit D07): the stored archive (the newest minute candle in D1, written by the 15-minute
// cron) and the price provider (its newest minute candle when the last cron run asked it, settings "feed"); and the
// market's own hours, so a page does not call the hour after the daily break "delayed"
let statusMem = null;
async function publicStatus(env) {
  if (statusMem && Date.now() - statusMem.at < 60000) return statusMem.body;
  const [lr, fr] = await env.DB.batch([env.DB.prepare("SELECT MAX(t) AS t FROM bars WHERE tf = '1m'"), env.DB.prepare(SETTINGS_SQL.get).bind('feed')]);
  const last = lr.results[0] && lr.results[0].t, t = now();
  let feed = null; try { const f = JSON.parse(fr.results[0] && fr.results[0].v); if (f && Number.isInteger(f.at)) feed = { at: f.at, t: Number.isInteger(f.t) ? f.t : null }; } catch {}
  statusMem = { at: Date.now(), body: JSON.stringify({ ok: true, now: t, last: last == null ? null : last, every: 15, feed, market: W.market(t) }) };
  return statusMem.body;
}
async function adminTickets(request, env, url) {
  const t = now(), m = request.method, path = url.pathname;
  if (path === '/api/admin/tickets' && m === 'GET') {
    const st = ['all', 'new', 'done'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'new';
    const offset = Math.max(0, Math.floor(+url.searchParams.get('offset') || 0));
    const [list, counts] = await env.DB.batch([env.DB.prepare(Sup.SQL.list).bind(st, 50, offset), env.DB.prepare(Sup.SQL.counts)]);
    return json({ ok: true, now: t, counts: counts.results[0], tickets: list.results.map(x => ({ ...x, no: Sup.ticketNo(x.id), topicLabel: Sup.TOPICS[x.topic] || x.topic })) });
  }
  const mt = /^\/api\/admin\/tickets\/(\d{1,9})$/.exec(path);
  if (!mt || m !== 'POST') return fail(404, 'Not found');
  const b = await readJson(request, 256);
  const q = b.action === 'done' ? env.DB.prepare(Sup.SQL.done).bind(+mt[1], t) : b.action === 'reopen' ? env.DB.prepare(Sup.SQL.reopen).bind(+mt[1])
    : b.action === 'delete' ? env.DB.prepare(Sup.SQL.remove).bind(+mt[1]) : null;
  if (!q) return fail(400, 'Unknown action');
  const r = await q.run();
  return r.meta && r.meta.changes === 1 ? json({ ok: true }) : fail(404, 'No such message');
}

// ---------------------------------------------------------------- the visitor's own free trial --------------
async function trialStart(request, env, ctx, url) {
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  const b = await readJson(request, 6144), { ip } = client(request), t = now(), site = await siteSettings(env, true);
  if (!site.trial) return fail(403, 'Free trials are not available right now.');
  const mail = site.support ? ' Email ' + site.support + ' if this is a mistake.' : '';
  // a retry of a trial that was already made (the account exists, the sign-in did not finish, audit D09): not a
  // refusal, but the account's own state with the way to sign in; no second trial is used up
  const name0 = A.cleanUsername(b.username), email0 = String(b.email || '').trim().toLowerCase();
  if (name0 && validEmail(email0) && await env.DB.prepare(Tr.SQL.mine).bind(Tr.normEmail(email0), name0).first()) {
    return fail(409, 'Your free trial account "' + name0 + '" already exists. Sign in with its username and password.', { created: true, signIn: '/login' });
  }
  // the cheap limits first: per network address, and all visitors together
  if ((await env.DB.prepare(Tr.SQL.byIp).bind(ip, t - 86400).first('n')) >= Tr.TRIALS_PER_IP_DAY) return fail(429, 'A free trial was already started from this network in the last 24 hours.' + mail);
  if ((await env.DB.prepare(Tr.SQL.today).bind(t - 86400).first('n')) >= Tr.TRIALS_PER_DAY) return fail(503, 'Too many free trials today. Please try again tomorrow.' + mail);
  const name = A.cleanUsername(b.username);
  if (!name) return fail(400, 'Username: 3–32 letters, digits, dot, dash or underscore (no spaces)');
  const pp = A.passwordProblem(b.password); if (pp) return fail(400, pp);
  const email = String(b.email || '').trim().toLowerCase();
  if (!validEmail(email)) return fail(400, 'Enter your email address (we send nothing but answers to your questions).');
  const hc = await humanCheck(env, b.turnstile, ip, url.hostname, 'trial');
  if (hc) return hc;
  const key = Tr.normEmail(email);
  if (await env.DB.prepare(Tr.SQL.byEmail).bind(key).first()) return fail(409, 'This email already had its free trial. Choose a plan to keep using the terminal.' + mail, { used: true });
  if (await env.DB.prepare('SELECT id FROM users WHERE username = ?1').bind(name).first() ||
    await env.DB.prepare(Pay.SQL.reserved).bind(name, t - (Pay.ORDER_MINUTES + Pay.GRACE_MINUTES) * 60).first()) return fail(409, 'That username is taken. Choose another one.');
  // the account and the trial record together; the note shows the admin how to reach the visitor. A visitor who came
  // by a partner's link (or sent a partner's code) becomes that partner's customer (referral.mjs)
  const exp = t + Tr.TRIAL_SECONDS, ref = await activeRef(env, b.ref) || await activeRef(env, Ref.fromCookie(request.headers.get('cookie')));
  // (the trial row first, written only while the limits allow it, then the account only if that row was: parallel
  // requests cannot get around the limits checked above, security review 2026-12-08, #6)
  try {
    await env.DB.batch([env.DB.prepare(Tr.SQL.addIf).bind(key, ip, name, t, Tr.TRIALS_PER_IP_DAY, Tr.TRIALS_PER_DAY),
      env.DB.prepare(Tr.SQL.user).bind(name, await A.hashPassword(b.password), exp, ('free trial (self-serve) · ' + email).slice(0, 200), t, key),
      ...(ref ? [env.DB.prepare(Ref.SQL.trialRef).bind(name, ref)] : [])]);
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) return fail(409, 'That username is taken. Choose another one.');
    throw e;
  }
  if (!(await env.DB.prepare(Tr.SQL.made).bind(name, t).first())) {
    // a parallel request used the limit up meanwhile: the same answers as above
    if (await env.DB.prepare(Tr.SQL.byEmail).bind(key).first()) return fail(409, 'This email already had its free trial. Choose a plan to keep using the terminal.' + mail, { used: true });
    if ((await env.DB.prepare(Tr.SQL.byIp).bind(ip, t - 86400).first('n')) >= Tr.TRIALS_PER_IP_DAY) return fail(429, 'A free trial was already started from this network in the last 24 hours.' + mail);
    return fail(503, 'Too many free trials today. Please try again tomorrow.' + mail);
  }
  // the account exists from here: a failure to sign it in says so, with the way to sign in (audit D09)
  try {
    const row = await env.DB.prepare(A.SQL.byName).bind(name).first();
    return json({ ok: true, account: account({ ...row, trial: 1 }), expires: exp }, 200, { 'set-cookie': await startSession(env, ctx, row.id, request, url, 'started a free trial') });
  } catch (e) {
    console.log('trial sign-in', e && e.message);
    return fail(503, 'Your free trial account "' + name + '" was created, but signing in did not finish. Sign in with its username and password.', { created: true, signIn: '/login' });
  }
}

async function logout(request, env, url) {
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  await readJson(request, 256);   // JSON only, like every other post (no cross-site form can send it)
  const w = await who(request, env, true);   // an expired account's session (for renewing) ends too
  if (w.user) {
    await env.DB.batch([env.DB.prepare(A.SQL.signOutIf).bind(w.user.id, w.hash), env.DB.prepare(A.SQL.adminDel).bind(w.user.id, w.hash), env.DB.prepare(Al.SQL.del).bind(w.user.id)]);
    // an admin's other devices stay signed in: only the pages of the session that signed out are closed
    if (w.user.role === 'admin') { try { await hub(env, w.user.id).end(w.hash, 'logged-out'); } catch {} }
    else await kick(env, w.user.id, null, 'logged-out');
  }
  return json({ ok: true }, 200, { 'set-cookie': A.clearCookie(url.protocol === 'https:') });
}

// ---------------------------------------------------------------- push alerts (alerts.mjs, webpush.mjs) ----------
// GET: the site's public push key and this device's subscription and recent pushes; POST {sub, alerts}: subscribe or
// update the armed alerts ({sub, renew: true} from the service worker keeps the alerts); DELETE: stop.
// Without the VAPID_PRIVATE secret push is off (GET says key: null, POST answers 503).
async function pushApi(request, env, url, w) {
  const m = request.method, vapid = WP.readVapid(env.VAPID_PRIVATE), uid = w.user.id;
  if (m === 'GET') {
    const row = await env.DB.prepare(Al.SQL.get).bind(uid, w.hash).first();
    let fired = [], alerts = null;
    try { fired = JSON.parse(row.fired); alerts = JSON.parse(row.alerts); } catch {}
    return json({ ok: true, key: vapid ? vapid.publicKey : null, endpoint: row ? row.endpoint : null, alerts: row ? alerts : null, fired: Array.isArray(fired) ? fired : [] });
  }
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  if (m === 'DELETE') { await env.DB.prepare(Al.SQL.del).bind(uid).run(); return json({ ok: true }); }
  if (m !== 'POST') return fail(405, 'Method not allowed');
  if (!vapid) return fail(503, 'Push alerts are not set up on this site yet');
  const b = await readJson(request, 8192), sub = WP.cleanSubscription(b.sub, env.PUSH_TEST_ORIGIN);
  if (!sub) return fail(400, 'This browser\'s push subscription was not accepted');
  if (b.renew === true) {
    await env.DB.prepare(Al.SQL.renew).bind(uid, w.hash, sub.endpoint, sub.p256dh, sub.auth).run();
    return json({ ok: true });
  }
  const alerts = Al.cleanAlerts(b.alerts);
  if (!alerts) return fail(400, 'Bad alerts');
  await env.DB.prepare(Al.SQL.put).bind(uid, w.hash, sub.endpoint, sub.p256dh, sub.auth, JSON.stringify(alerts), now()).run();
  return json({ ok: true, armed: Al.armed(alerts) });
}
// the minute's run: nothing is fetched unless some device has an alert armed
async function ohlc(env, tf, limit) {
  const base = env.BIQUOTE || 'https://biquote.io/api';
  try {
    const r = await fetch(`${base}/${SYMBOL}/ohlc?interval=${Al.TF_BQ[tf]}&limit=${limit}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_MS) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
export async function pushRun(env, t = now(), send = WP.send) {
  const vapid = WP.readVapid(env.VAPID_PRIVATE);
  if (!vapid) return 'no key';
  await ensureSchema(env);
  const { results: rows } = await env.DB.prepare(Al.SQL.all).all();
  if (!rows.length) return 'none';
  const ok = r => !A.sessionProblem({ sid: r.usid, sid_at: r.sid_at, disabled: r.disabled, expires: r.expires }, r.sid, t);
  let M = null;
  if (rows.some(r => { let a = null; try { a = Al.cleanAlerts(JSON.parse(r.alerts)); } catch {} return ok(r) && Al.armed(a); })) {
    const p = await ohlc(env, '1m', 10);
    M = p ? Al.prepBars('1m', p) : null;
  }
  const tfs = {};
  for (const tf of Al.tfsNeeded(rows, M, t, ok)) { const p = await ohlc(env, tf, 500); if (p) tfs[tf] = Al.structureOf(tf, Al.prepBars(tf, p)); }
  const report = { rows: rows.length, sent: 0, dropped: 0, gone: 0, errors: 0 }, subject = siteUrl(env);
  for (const p of Al.plan(rows, M, tfs, t, ok)) {
    if (p.drop) { await env.DB.prepare(Al.SQL.del).bind(p.uid).run(); report.dropped++; continue; }
    if (p.idle) continue;
    let fails = p.fails, sent = null, gone = false;
    for (const m of p.msgs) {
      const r = await send(p.sub, m, vapid, subject);
      if (r === 'gone') { gone = true; break; }
      if (r === 'sent') { sent = t; fails = 0; report.sent++; } else { fails++; report.errors++; }
    }
    if (gone || fails >= 60) { await env.DB.prepare(Al.SQL.gone).bind(p.uid, p.endpoint).run(); report.gone++; continue; }
    const row = rows.find(r => r.uid === p.uid), state = JSON.stringify(p.state);
    const writes = [];
    if (p.alerts) writes.push(env.DB.prepare(Al.SQL.saveAlerts).bind(p.uid, JSON.stringify(p.alerts), p.at));
    if (p.msgs.length || state !== row.state || fails !== p.fails) writes.push(env.DB.prepare(Al.SQL.saveState).bind(p.uid, state, JSON.stringify(p.fired), sent, fails));
    if (writes.length) await env.DB.batch(writes);
  }
  return report;
}

// ---------------------------------------------------------------- market brief (brief.mjs) --------------------
// Written from the stored candles (the snapshot rows) and the newest minute candles; kept as one settings row that
// every chart reads (re-read at most once a minute per isolate). The reason Claude's text was not used is shown to admins.
let briefMem = null;
async function briefApi(env, me, ran) {
  if (!briefMem || Date.now() - briefMem.at > 60000 || ran) {
    let b = null; try { b = JSON.parse(await env.DB.prepare(SETTINGS_SQL.get).bind('brief').first('v')); } catch {}
    briefMem = { at: Date.now(), b };
  }
  const b = briefMem.b;
  if (!b) return json({ ok: true, brief: null, ...(ran ? { ran } : {}) });
  const { note, model, ...pub } = b;
  return json({ ok: true, brief: me.role === 'admin' ? b : pub, ...(ran ? { ran } : {}) });
}
export async function briefRun(env, t = now(), force = false) {
  await ensureSchema(env);
  let cur = null; try { cur = JSON.parse(await env.DB.prepare(SETTINGS_SQL.get).bind('brief').first('v')); } catch {}
  const every = Math.max(30, +env.BRIEF_MINUTES || 120) * 60;
  if (!force && (!W.market(t).open || (cur && t - cur.at < every - 300))) return 'not due';
  const bars = {};
  for (const [tf, key] of [['15m', '15m'], ['1H', '1h'], ['4H', '4h'], ['1D', '1d']]) {
    const row = await env.DB.prepare(SQL.snapGet).bind(key).first();
    if (row) { try { bars[tf] = Al.prepBars(tf, JSON.parse(row.body)); } catch {} }
  }
  const m1 = await ohlc(env, '1m', 5);
  if (m1) bars['1m'] = Al.prepBars('1m', m1);
  const newest = Math.max(...['1m', '15m'].map(k => bars[k] && bars[k].length ? bars[k][bars[k].length - 1].t : 0));
  if (!force && t - newest > 1800) return 'stale data';
  const f = Br.facts(bars, t);
  if (!f) return 'no data';
  // DeepSeek first, then Claude; the rules when neither text can be used (DEEPSEEK_URL: the wrangler dev test only)
  const writers = [];
  if (env.DEEPSEEK_API_KEY) writers.push(() => Br.writeDeepSeek(f, env.DEEPSEEK_API_KEY, { url: env.DEEPSEEK_URL || Br.DEEPSEEK_URL }));
  if (env.ANTHROPIC_API_KEY) writers.push(() => Br.write(f, env.ANTHROPIC_API_KEY));
  let text = null, src = 'rules', model = null;
  const why = [];
  for (const go of writers) {
    const w = await go();
    if (w.brief) { text = w.brief; src = 'ai'; model = w.model; break; }
    why.push(w.why);
  }
  const note = text ? null : writers.length ? why.join('; ') : 'no AI key (DEEPSEEK_API_KEY or ANTHROPIC_API_KEY secret)';
  await env.DB.prepare(SETTINGS_SQL.put).bind('brief', JSON.stringify(Br.stored(f, text || Br.template(f), src, t, note, model))).run();
  briefMem = null;
  return src + (model ? ' ' + model : '') + (note ? ' (' + note + ')' : '');
}

// ---- COT: the big funds' weekly positions in gold (cot.mjs) ----
let cotMem = null;
async function cotApi(env, ran) {
  if (!cotMem || Date.now() - cotMem.at > 600000 || ran) {
    let st = null; try { st = JSON.parse(await env.DB.prepare(SETTINGS_SQL.get).bind('cot').first('v')); } catch {}
    cotMem = { at: Date.now(), s: Cot.summary(st) };
  }
  return json({ ok: true, cot: cotMem.s, ...(ran ? { ran } : {}) });
}
// COT_SOURCE stands in for the CFTC's address in the wrangler dev test only
export async function cotRun(env, t = now(), force = false) {
  await ensureSchema(env);
  let st = null; try { st = JSON.parse(await env.DB.prepare(SETTINGS_SQL.get).bind('cot').first('v')); } catch {}
  if (!force && !Cot.due(st, t)) return 'not due';
  const r = await Cot.fetchWeeks(st, t, { source: env.COT_SOURCE || Cot.SOURCE });
  await env.DB.prepare(SETTINGS_SQL.put).bind('cot', JSON.stringify(r.st)).run();
  cotMem = null;
  return r.said;
}

// An admin who changes their own password (here or on the admin page) is signed out on every other device, and this
// device gets a new session (site audit 12 Dec 2026 #8: the other devices stayed signed in). Returns the statements to
// run with the password change and what to do after them: { stmts, cookie, after() }. A customer has one session at a
// time anyway, so nothing changes for them.
async function ownPasswordSessions(env, url, me, meHash, t) {
  if (me.role !== 'admin') return { stmts: [], cookie: null, after: async () => {} };
  const token = A.randomToken(), hash = await A.tokenHash(token);
  return {
    stmts: [env.DB.prepare(A.SQL.adminClear).bind(me.id), env.DB.prepare(A.SQL.adminAdd).bind(me.id, hash, t), env.DB.prepare(A.SQL.rotate).bind(me.id, hash, t)],
    cookie: A.sessionCookie(me.id, token, url.protocol === 'https:'),
    // the pages open on the other devices are told at once; this device's page (on the old session) stays open and
    // carries on with the new cookie
    after: () => kick(env, me.id, meHash || null, 'password')
  };
}

// the signed-in customer's own password: the current one is checked first (wrong tries count towards the same lock as
// sign-in); the session stays signed in (an admin's: see ownPasswordSessions)
async function changePassword(request, env, url, me, meHash) {
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  const b = await readJson(request, 1024), { ip, ua } = client(request), t = now();
  const row = await env.DB.prepare(A.SQL.passCheck).bind(me.id).first();
  if (!row) return fail(401, A.REASONS['logged-out'], { reason: 'logged-out' });
  if (row.locked_until && row.locked_until > t) return fail(429, lockedMsg(row.locked_until, t));
  const cur = typeof b.current === 'string' ? b.current : '';
  const tried = await passwordTry(env, me.id, row.pass, cur, t);
  if (tried === 'locked') return fail(429, lockedMsg(null, t));
  if (tried !== 'ok') {
    await env.DB.prepare(A.SQL.logLogin).bind(me.id, t, ip, ua, 0, 'wrong current password').run();
    return fail(tried === 'lock' ? 429 : 403, tried === 'lock' ? lockedMsg(null, t) : 'Your current password is not right');
  }
  const pp = A.passwordProblem(b.password); if (pp) return fail(400, pp);
  if (b.password === cur) return fail(400, 'Choose a password different from the current one');
  // (an admin sign-in code sent for the old password stops working)
  const own = await ownPasswordSessions(env, url, me, meHash, t);
  await env.DB.batch([env.DB.prepare(A.SQL.setPassword).bind(me.id, await A.hashPassword(b.password)), env.DB.prepare(G.SQL.forget).bind(me.id),
    env.DB.prepare(A.SQL.logLogin).bind(me.id, t, ip, ua, 1, 'changed the password'), ...own.stmts]);
  await own.after();
  return json({ ok: true }, 200, own.cookie ? { 'set-cookie': own.cookie } : {});
}

async function sessionSocket(request, env, url) {
  if (request.headers.get('Upgrade') !== 'websocket') return fail(426, 'Expected a WebSocket');
  // browsers always send Origin with a WebSocket: it must be our own page
  if (request.headers.get('Origin') !== url.origin) return fail(403, 'Wrong origin');
  const w = await who(request, env);
  if (!w.user) return fail(401, A.REASONS[w.reason], { reason: w.reason });
  const h = new Headers(request.headers); h.set('x-session', w.hash);
  if (w.user.role === 'admin') h.set('x-multi', '1'); else h.delete('x-multi');   // never taken from the browser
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
async function admin(request, env, ctx, url, me, meHash) {
  const path = url.pathname, m = request.method, t = now(), cut = t - A.SESSION_DAYS * 86400;
  if (m !== 'GET' && !sameOrigin(request, url)) return fail(403, 'Wrong origin');
  if (path === '/api/admin/sales' && m === 'GET') {
    const since = Date.UTC(new Date(t * 1000).getUTCFullYear(), new Date(t * 1000).getUTCMonth() - 5, 1) / 1000;
    const [mo, tot, cu, tr, op] = await env.DB.batch([env.DB.prepare(Sales.SQL.months).bind(since), env.DB.prepare(Sales.SQL.total),
      env.DB.prepare(Sales.SQL.customers).bind(t), env.DB.prepare(Sales.SQL.trials).bind(t - 30 * 86400), env.DB.prepare(Sales.SQL.open)]);
    return json({ ok: true, sales: Sales.summary(t, mo.results, tot.results[0], cu.results[0], tr.results[0], op.results[0]) });
  }
  if (path === '/api/admin/stats' && m === 'GET') return json({ ok: true, now: t, stats: await env.DB.prepare(A.SQL.stats).bind(t, cut).first() });
  if (path === '/api/admin/users' && m === 'GET') {
    const q = A.likePattern(url.searchParams.get('q')), st = STATUSES.includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'all';
    const limit = Math.min(100, Math.max(1, +url.searchParams.get('limit') || 50)), offset = Math.max(0, Math.floor(+url.searchParams.get('offset') || 0));
    const [list, count] = await env.DB.batch([env.DB.prepare(A.SQL.list).bind(q, st, t, cut, limit, offset), env.DB.prepare(A.SQL.count).bind(q, st, t)]);
    return json({ ok: true, now: t, users: list.results, total: count.results[0].n, limit, offset });
  }
  // the backup: accounts and USDT orders as CSV (no password hashes, no sessions)
  const ex = /^\/api\/admin\/export\/(users|orders)\.csv$/.exec(path);
  if (ex && m === 'GET') {
    const { results } = await env.DB.prepare(Ex.SQL[ex[1]]).all();
    const day = new Date(t * 1000).toISOString().slice(0, 10), name = ex[1] === 'users' ? 'accounts' : 'usdt-orders';
    return new Response(ex[1] === 'users' ? Ex.usersCsv(results, t) : Ex.ordersCsv(results), { headers: { 'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="xauusd-terminal-${name}-${day}.csv"`, ...NO_STORE } });
  }
  // the candle archive for the Backtest view, newest first, a page at a time (closed candles only)
  if (path === '/api/admin/bars' && m === 'GET') {
    const tf = String(url.searchParams.get('tf') || ''), before = Math.floor(+url.searchParams.get('before') || 0);
    if (!TFS.includes(tf)) return fail(400, 'Unknown timeframe');
    const { results } = await env.DB.prepare('SELECT t, o, h, l, c FROM bars WHERE tf = ?1 AND open = 0 AND t < ?2 ORDER BY t DESC LIMIT 5000')
      .bind(tf, before > 0 ? before : 4e9).all();
    return json({ ok: true, tf, rows: results.map(r => [r.t, r.o, r.h, r.l, r.c]) });
  }
  // the backtest result the admin publishes: signed-in charts tag each setup type Validated or Unvalidated from it
  if (path === '/api/admin/validation') {
    if (m === 'GET') return json({ ok: true, validation: await validation(env, true) });
    if (m === 'DELETE') { await env.DB.prepare('DELETE FROM settings WHERE k = ?1').bind('validation').run(); valMem = null; return json({ ok: true, validation: null }); }
    if (m !== 'POST') return fail(405, 'Method not allowed');
    const c = cleanValidation(await readJson(request, 8192), t); if (c.error) return fail(400, c.error);
    await env.DB.prepare(SETTINGS_SQL.put).bind('validation', JSON.stringify(c.value)).run();
    valMem = null;
    return json({ ok: true, validation: c.value });
  }
  if (path === '/api/admin/settings') {
    if (m === 'GET') return json({ ok: true, site: await siteSettings(env, true) });
    if (m !== 'POST') return fail(405, 'Method not allowed');
    const c = cleanSite(await readJson(request, 16384)); if (c.error) return fail(400, c.error);
    if (c.value.pay.trc20 && !(await Pay.tronChecksumOk(c.value.pay.trc20))) return fail(400, 'That TRC20 address fails its checksum: copy it again from the wallet');
    const before = (await siteSettings(env, true)).pay || {};
    await env.DB.prepare(SETTINGS_SQL.put).bind('site', JSON.stringify(c.value)).run();
    // a changed receiving address is emailed to the owner (it decides where the money goes)
    if ((before.trc20 || '') !== c.value.pay.trc20 || (before.bep20 || '') !== c.value.pay.bep20) {
      const { ip, ua } = client(request);
      ctx.waitUntil(notify(env, G.addressNotice({ trc20: before.trc20 || '', bep20: before.bep20 || '' }, c.value.pay, ip, ua, siteUrl(env))));
    }
    siteMem = null;
    return json({ ok: true, site: c.value });
  }
  if (path === '/api/admin/users' && m === 'POST') {
    const b = await readJson(request);
    const trial = b.trial === true, taken = n => env.DB.prepare('SELECT id FROM users WHERE username = ?1').bind(n).first();
    // a trial: 24 hours, a user, and a generated name unless one is given (another one if the first is taken)
    let name = A.cleanUsername(b.username);
    if (trial && !b.username) for (let i = 0; i < 5 && !name; i++) { const n = 'trial-' + (1000 + A.randomInt(9000)); if (!(await taken(n))) name = n; }
    if (!name) return fail(400, 'Username: 3–32 letters, digits, dot, dash or underscore');
    const pp = A.passwordProblem(b.password); if (pp) return fail(400, pp);
    const ex = trial ? { ok: true, value: t + TRIAL_SECONDS } : A.cleanExpiry(b.expires, t); if (!ex.ok) return fail(400, 'Bad expiry date');
    const role = !trial && ROLES.includes(b.role) ? b.role : 'user', note = String(b.note || (trial ? '1-day trial' : '')).slice(0, 200);
    if (await taken(name)) return fail(409, 'That username is taken');
    const r = await env.DB.prepare(A.SQL.create).bind(name, await A.hashPassword(b.password), role, ex.value, note, t, trial ? 1 : 0).run();
    if (role === 'admin') { const { ip, ua } = client(request); ctx.waitUntil(notify(env, G.adminNotice(name, me.username, ip, ua, siteUrl(env)))); }
    return json({ ok: true, id: r.meta && r.meta.last_row_id, username: name, expires: ex.value, trial });
  }
  const mm = /^\/api\/admin\/users\/(\d{1,9})(\/logins|\/logout)?$/.exec(path);
  if (!mm) return fail(404, 'Not found');
  const id = +mm[1], self = id === me.id;
  const row = await env.DB.prepare('SELECT id, username, role, expires, disabled FROM users WHERE id = ?1').bind(id).first();
  if (!row) return fail(404, 'No such user');
  if (mm[2] === '/logins' && m === 'GET') return json({ ok: true, logins: (await env.DB.prepare(A.SQL.logins).bind(id).all()).results });
  if (mm[2] === '/logout' && m === 'POST') {
    await readJson(request, 256);
    await env.DB.batch([env.DB.prepare(A.SQL.signOut).bind(id), env.DB.prepare(A.SQL.adminClear).bind(id)]);
    return json({ ok: true, closed: await kick(env, id, null, 'admin') });
  }
  if (mm[2]) return fail(404, 'Not found');
  if (m === 'DELETE') {
    if (self) return fail(400, 'You cannot delete your own account');
    // a Refer & Earn member's code stops working with the account (their records stay for the owner)
    await env.DB.batch([...A.SQL.remove.map(s => env.DB.prepare(s).bind(id)), env.DB.prepare(RE.SQL.setActive).bind(id, 0)]);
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
    // ended by the admin (not by time running out): the session goes too, so extending the account later does not
    // bring a lost device's cookie back (security review 2026-12-08, #10). A customer whose time simply ran out keeps
    // theirs for renewing.
    if (ex.value != null && ex.value <= t) { reason = 'expired'; signOut = true; }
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
    if (b.role === 'admin' && row.role !== 'admin') { const { ip, ua } = client(request); ctx.waitUntil(notify(env, G.adminNotice(row.username, me.username, ip, ua, siteUrl(env)))); }
  }
  if ('password' in b) {
    const pp = A.passwordProblem(b.password); if (pp) return fail(400, pp);
    set.push('pass'); vals.push(await A.hashPassword(b.password));
    set.push('fails'); vals.push(0); set.push('locked_until'); vals.push(null);
    if (!self) { reason = reason || 'password'; signOut = true; }
  }
  if (!set.length) return fail(400, 'Nothing to change');
  // the admin's own new password: their other devices are signed out, this one gets a new session
  const own = self && 'password' in b ? await ownPasswordSessions(env, url, me, meHash, t) : null;
  if (signOut) { set.push('sid'); vals.push(null); }
  const endAdmin = signOut || ('role' in b && b.role !== 'admin');   // every device of an admin ends with it
  // (a new password also ends any admin sign-in code sent for the old one)
  await env.DB.batch([env.DB.prepare(`UPDATE users SET ${set.map((k, i) => `${k} = ?${i + 2}`).join(', ')} WHERE id = ?1`).bind(id, ...vals),
    ...('password' in b ? [env.DB.prepare(G.SQL.forget).bind(id)] : []), ...(endAdmin ? [env.DB.prepare(A.SQL.adminClear).bind(id)] : []), ...(own ? own.stmts : [])]);
  if (reason) await kick(env, id, null, reason);
  if (own) await own.after();
  return json({ ok: true }, 200, own && own.cookie ? { 'set-cookie': own.cookie } : {});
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
      rows: r.rows, open: r.open || 0, partial: r.partial || 0 } : null;
  }
  return json(out);
}

// ---------------------------------------------------------------- public ------------------------------------
// the landing page's settings (admin page), cached a minute per isolate
let siteMem = null;
async function siteSettings(env, fresh) {
  if (!fresh && siteMem && Date.now() - siteMem.at < 60000) return siteMem.v;
  const v = parseSite(await env.DB.prepare(SETTINGS_SQL.get).bind('site').first('v'));
  siteMem = { at: Date.now(), v };
  return v;
}
// the published backtest result (or null), cached a minute per isolate like the site settings
let valMem = null;
async function validation(env, fresh) {
  if (!fresh && valMem && Date.now() - valMem.at < 60000) return valMem.v;
  const v = parseValidation(await env.DB.prepare(SETTINGS_SQL.get).bind('validation').first('v'));
  valMem = { at: Date.now(), v };
  return v;
}
// the chart's page data: the support email, and the published backtest result when there is one
async function chartSite(env) {
  const v = await validation(env);
  return { support: (await siteSettings(env)).support, refer: (await referSettings(env)).on, ...(v ? { validation: v } : {}) };
}
// the Refer & Earn settings (refer.mjs), cached a minute per isolate like the site settings
let referMem = null;
async function referSettings(env, fresh) {
  if (!fresh && referMem && Date.now() - referMem.at < 60000) return referMem.v;
  const v = RE.parseSettings(await env.DB.prepare(SETTINGS_SQL.get).bind('refer').first('v'));
  referMem = { at: Date.now(), v };
  return v;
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

// ---------------------------------------------------------------- USDT payments ----------------------------
const lastScan = new Map();   // net -> when this isolate last asked the chain
const SCAN_MS = 15000;
// Cloudflare Turnstile on the checkout (when TURNSTILE_SITEKEY and the TURNSTILE_SECRET secret are set): a token
// from the widget on /pay is checked with Cloudflare before an order is made
const turnstileKey = env => env.TURNSTILE_SITEKEY && env.TURNSTILE_SECRET ? env.TURNSTILE_SITEKEY : '';
// null when the visitor passed the check (or it is off outside the live site); otherwise the answer to send. Required
// but not set up (site audit R1): the form is refused with a maintenance message, never accepted unchecked.
async function humanCheck(env, token, ip, host, action) {
  const mode = G.turnstileMode(env);
  if (mode === 'missing') { console.log('config: Turnstile keys missing, refused ' + action); return fail(503, 'This form is paused for maintenance. Try again later, or email us.'); }
  if (mode === 'off' || await turnstileOk(env, token, ip, host, action)) return null;
  return fail(403, 'The security check did not pass. Wait for it to finish (or reload the page) and try again.', { turnstile: true });
}
async function turnstileOk(env, token, ip, host, action) {
  if (typeof token !== 'string' || !token || token.length > 4096) return false;
  try {
    const r = await fetch(env.TURNSTILE_VERIFY || 'https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST',
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, ...(ip ? { remoteip: ip } : {}) }), signal: AbortSignal.timeout(FETCH_MS) });
    const j = await r.json();
    return !!(j && j.success && (!j.hostname || !host || j.hostname === host) && (!j.action || !action || j.action === action));
  } catch { return false; }
}
const ORDERS_PER_HOUR = 10, OPEN_PER_IP = 3, OPEN_MAX = 300;
const ORDER_BUSY = {
  open: 'You already have open orders. Pay one of them, or wait until they close (60 minutes).',
  hour: 'Too many orders from this network. Try again in an hour.',
  all: 'Too many open orders right now. Try again in a few minutes.',
  first: 'This account already has an open order. Pay it (this page links to it on the device that made it), or wait until it closes (60 minutes).'
};
// which limit stops a new order (the same limits are checked again by the order's write itself: Pay.SQL.create)
async function orderStop(env, ip, t, name, first) {
  const mine = await env.DB.prepare(Pay.SQL.byIp).bind(ip, t - 3600).first();
  if (mine && mine.open >= OPEN_PER_IP) return fail(429, ORDER_BUSY.open);
  if (mine && mine.n >= ORDERS_PER_HOUR) return fail(429, ORDER_BUSY.hour);
  if ((await env.DB.prepare(Pay.SQL.pendingCount).first('n')) >= OPEN_MAX) return fail(503, ORDER_BUSY.all);
  if (first && await env.DB.prepare(Pay.SQL.firstOpen).bind(name, t - (Pay.ORDER_MINUTES + Pay.GRACE_MINUTES) * 60).first()) return fail(409, ORDER_BUSY.first);
  return null;
}
// an active partner ({ code, pct, discount }), or null; activeRef: just the code, or '' (referral.mjs)
async function activePartner(env, c) {
  const code = Ref.cleanCode(c);
  return code ? await env.DB.prepare(Ref.SQL.active).bind(code).first() : null;
}
async function activeRef(env, c) { const p = await activePartner(env, c); return p ? p.code : ''; }
async function payCreate(request, env, url) {
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  const b = await readJson(request, 6144), { ip } = client(request), t = now();
  // per address, counted in the database: 10 orders an hour, 3 open at a time
  const mine = await env.DB.prepare(Pay.SQL.byIp).bind(ip, t - 3600).first();
  if (mine && mine.open >= OPEN_PER_IP) return fail(429, ORDER_BUSY.open);
  if (mine && mine.n >= ORDERS_PER_HOUR) return fail(429, ORDER_BUSY.hour);
  const site = await siteSettings(env, true), pub = publicSite(site);
  if (!pub.pay.enabled) return fail(404, 'Payments are not available right now');
  const plan = site.plans[Number.isInteger(b.plan) ? b.plan : -1];
  if (!plan || !plan.usd || !plan.days) return fail(400, 'Choose a plan');
  // (a renewal paid in full from the Refer & Earn balance needs no network: checked below, once the part is known)
  const net = pub.pay.nets.includes(b.net) ? b.net : null;
  if (!net && b.useBalance !== true) return fail(400, 'Choose a network');
  const kind = b.kind === 'renew' ? 'renew' : 'new', name = A.cleanUsername(b.username);
  if (!name) return fail(400, 'Username: 3–32 letters, digits, dot, dash or underscore (no spaces)');
  if (kind === 'new') { const pp = A.passwordProblem(b.password); if (pp) return fail(400, pp); }
  const refTyped = String(b.ref == null ? '' : b.ref).trim(), refCode = Ref.cleanCode(refTyped);
  if (refTyped && !refCode) return fail(400, 'A referral code has 3–20 letters or digits. Check it, or leave the box empty.', { field: 'ref' });
  const hc = await humanCheck(env, b.turnstile, ip, url.hostname, 'order');
  if (hc) return hc;
  // the checks that cost nothing come before the password's hashing
  if ((await env.DB.prepare(Pay.SQL.pendingCount).first('n')) >= OPEN_MAX) return fail(503, ORDER_BUSY.all);
  let pass = null;
  const user = await env.DB.prepare('SELECT id, expires, disabled, ref, trial FROM users WHERE username = ?1').bind(name).first();
  if (kind === 'new') {
    if (user || await env.DB.prepare(Pay.SQL.reserved).bind(name, t - (Pay.ORDER_MINUTES + Pay.GRACE_MINUTES) * 60).first()) return fail(409, 'That username is taken. Choose another one (or renew it if it is yours).');
  } else if (!user || user.disabled || user.expires == null) {
    // one answer for "no such account", "disabled" and "no end date", so the checkout does not tell strangers which
    // accounts exist or which are the admin's
    return fail(404, 'That account cannot be renewed online. Check the spelling of the username' + (site.support ? ', or email ' + site.support + '.' : '.'));
  }
  // the partner the order counts for (the account's own, or the active partner whose code was given) and the price:
  // the plan's, less the partner's discount on an account's first payment (referral.mjs)
  const ref = await Ref.forOrder(env.DB, user, refCode);
  if (ref.error) return fail(400, ref.error, { field: 'ref' });
  // a trial account's first payment is one order at a time (its discount and partner go to one order only)
  const first = kind === 'renew' && !!user.trial, cut = t - (Pay.ORDER_MINUTES + Pay.GRACE_MINUTES) * 60;
  if (first && await env.DB.prepare(Pay.SQL.firstOpen).bind(name, cut).first()) return fail(409, ORDER_BUSY.first);
  const price = Ref.price(plan.usd, ref.disc), ready = t - RE.HOLD_HOURS * 3600;
  // a signed-in member renewing their own account can pay from their Refer & Earn balance: all of the price when it
  // covers it (applied at once, no USDT), or part of it (the rest in USDT). It is taken when the order is written.
  let credit = 0, uid = null;
  if (b.useBalance === true) {
    if (kind !== 'renew') return fail(400, 'The referral balance pays for renewing your own account.', { field: 'balance' });
    const w = await who(request, env, true);
    if (!w.user || w.user.id !== user.id) return fail(401, 'Sign in to pay from your referral balance.', { field: 'balance' });
    const mem = await env.DB.prepare(RE.SQL.member).bind(user.id).first();
    if (!mem) return fail(400, 'Join Refer & Earn first: your balance is there.', { field: 'balance' });
    if (!mem.active) return fail(403, 'Your Refer & Earn balance is on hold. Contact support.', { field: 'balance' });
    credit = RE.creditFor(price, (await env.DB.prepare(RE.SQL.avail).bind(user.id, ready).first('c')) / 100);
    if (!credit) return fail(400, 'Your referral balance is empty. A bonus can be used ' + RE.HOLD_HOURS + ' hours after the payment that earned it.', { field: 'balance' });
    uid = user.id;
    if (credit >= price) {
      // paid in full from the balance: written as being applied (only if the balance still covers it), then applied
      const id = A.randomToken(16);
      const w2 = await env.DB.prepare(RE.SQL.creditOrder).bind(id, name, plan.name, plan.days, t, ip, credit, uid, ready).run();
      if (!(w2.meta && w2.meta.changes === 1)) return fail(409, 'Your balance just changed. Reload the page and try again.', { field: 'balance' });
      const r = await Pay.fulfilCredit(env.DB, A, await env.DB.prepare(Pay.SQL.get).bind(id).first(), t);
      return json({ ok: true, id, paid: r.status === 'paid' });
    }
  }
  if (!net) return fail(400, 'Choose a network for the rest of the price', { field: 'net' });
  const since = t - 25 * 3600, taken = new Set((await env.DB.prepare(Pay.SQL.amounts).bind(net, since).all()).results.map(r => r.amount));
  const usd = Math.round((price - credit) * 100) / 100;
  if (!Pay.pickAmount(usd, taken)) return fail(503, 'Try again in a few minutes');
  if (kind === 'new') pass = await A.hashPassword(b.password);
  let block = null;
  if (net === 'bep20') {
    try { block = await Pay.bscBlock(Pay.chainConfig(env)); }
    catch { return fail(503, 'BNB Smart Chain cannot be reached right now. Try TRC20, or again in a few minutes.'); }
  }
  const id = A.randomToken(16);
  // the amount is reserved by the write itself (Pay.SQL.create writes nothing when another order took it a moment
  // ago): then another free amount is tried, up to five times (site audit F2)
  for (let k = 0; k < 5; k++) {
    const amount = Pay.pickAmount(usd, taken);
    if (!amount) break;
    const w = await env.DB.prepare(Pay.SQL.create).bind(id, kind, name, pass, String(b.contact || '').trim().slice(0, 100), plan.name, usd, plan.days, net,
      site.pay[net], amount, block, t, ip, since, ref.ref, ref.pct, ref.disc || null, credit || null, uid, ready,
      OPEN_PER_IP, ORDERS_PER_HOUR, OPEN_MAX, first ? 1 : 0, cut).run();
    if (w.meta && w.meta.changes === 1) return json({ ok: true, id });
    // not written: a limit was reached meanwhile (a parallel checkout), the balance no longer covers its part, or the
    // amount was just taken (try another)
    const stop = await orderStop(env, ip, t, name, first);
    if (stop) return stop;
    if (credit) {
      const mem = await env.DB.prepare(RE.SQL.member).bind(uid).first(), left = await env.DB.prepare(RE.SQL.avail).bind(uid, ready).first('c');
      if (!(mem && mem.active) || left < Math.round(credit * 100)) return fail(409, 'Your balance just changed. Reload the page and try again.', { field: 'balance' });
    }
    taken.add(amount);
  }
  return fail(503, 'Too many orders at this moment. Try again in a minute.');
}
async function scanNet(env, ctx, net) {
  if (Date.now() - (lastScan.get(net) || 0) < SCAN_MS) return;
  lastScan.set(net, Date.now());
  try { await Pay.scan(env.DB, A, Pay.chainConfig(env), net, now(), onPayment(env, ctx)); } catch (e) { console.log('pay scan', net, e && e.message); }
}
async function payStatus(env, ctx, id) {
  let o = await env.DB.prepare(Pay.SQL.get).bind(id).first();
  if (!o) return fail(404, 'No such order');
  const t = now();
  if (o.status === 'pending') {
    await scanNet(env, ctx, o.net);
    o = await env.DB.prepare(Pay.SQL.get).bind(id).first();
    if (o.status === 'pending' && t - o.created > (Pay.ORDER_MINUTES + Pay.GRACE_MINUTES) * 60) {
      await env.DB.prepare("UPDATE orders SET status = 'expired' WHERE id = ?1 AND status = 'pending'").bind(id).run();
      o.status = 'expired';
    }
  }
  return json({ ok: true, order: Pay.publicOrder(o, t) });
}
async function payTxid(request, env, ctx, url, id) {
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  const b = await readJson(request, 1024), t = now();
  const o = await env.DB.prepare(Pay.SQL.get).bind(id).first();
  if (!o) return fail(404, 'No such order');
  if (!['pending', 'expired'].includes(o.status)) return fail(409, 'This order is already ' + (o.status === 'paid' ? 'paid' : 'being checked by us'));
  if (t - o.created > Pay.TXID_HOURS * 3600) return fail(400, 'This order is too old to check automatically. Contact us with the transaction ID.');
  const txid = String(b.txid || '').trim();
  if (!Pay.validTxid(o.net, txid)) return fail(400, o.net === 'trc20' ? 'A Tron transaction ID has 64 letters and digits' : 'A BNB Smart Chain transaction ID starts with 0x and has 66 characters');
  const norm = txid.toLowerCase(), current = async () => Pay.publicOrder(await env.DB.prepare(Pay.SQL.get).bind(id).first(), t);
  const holder = await env.DB.prepare('SELECT id, status FROM orders WHERE txid = ?1').bind(norm).first();
  if (holder) {
    if (holder.status !== 'review') return fail(409, 'That transaction was already used for an order');
    // another order claims the same transfer and waits for the admin's check: this order joins that check, so the
    // admin sees both claims (the transfer is public on the chain; only the admin can tell whose it is)
    const note = `claims the same transaction as order ${holder.id} (${norm}): check which customer paid`;
    await env.DB.prepare(Pay.SQL.dispute).bind(o.id, note).run();
    onPayment(env, ctx)(o, { status: 'review', note, txid: norm });
    return json({ ok: true, order: await current() });
  }
  let p;
  // Tron: only transfers made after the order (two minutes for clocks) can pay it
  try { p = await Pay.txPayment(Pay.chainConfig(env), o.net, o.address, norm, o.created - 120); }
  catch { return fail(503, 'The network cannot be reached right now. Try again in a minute.'); }
  if (!p.found) return fail(404, 'No USDT payment to our ' + Pay.NETS[o.net].short + ' address in that transaction (yet). Check the ID and the network, or wait a minute for it to confirm.');
  if (p.failed) return fail(400, 'That transaction failed on the network');
  if (!p.final) return json({ ok: false, wait: true, error: 'Found it: waiting for confirmations. Check again in a minute.' }, 202);
  if (o.net === 'bep20' ? p.block < (o.block || 0) - 5 : p.ts < o.created - 120) return fail(400, 'That payment was made before this order. Contact us with the transaction ID.');
  const others = (await env.DB.prepare(Pay.SQL.others).bind(o.net, o.address, o.id, t - 25 * 3600).all()).results;
  // exactly another order's unique amount: that order's payment (seen on the chain by anyone), applied there
  if (p.units !== Pay.toUnits(o.amount, Pay.NETS[o.net].decimals)) {
    const owner = Pay.exactOwner(others, p);
    if (owner) {
      const r = await Pay.fulfil(env.DB, A, owner, { txid: norm, units: p.units }, t, { onResult: onPayment(env, ctx) });
      const mine = owner.username.toLowerCase() === o.username.toLowerCase() && r.status === 'paid';
      return fail(409, mine ? 'That payment matches your earlier order for ' + owner.username + ' exactly, so it was applied there: that order is now paid.'
        : 'That payment matches another order\'s amount exactly, so it belongs to that order. Check the transaction ID.');
    }
  }
  // the exact amount pays the order; any other amount goes to the admin's check (Pay.fulfil). So does an amount another
  // order on the address shares (from before amounts were reserved atomically): the transfer cannot tell them apart
  const twins = others.filter(x => x.amount === o.amount).map(x => x.id);
  const r = await Pay.fulfil(env.DB, A, o, { txid: norm, units: p.units }, t, { onResult: onPayment(env, ctx),
    hold: twins.length ? `order ${twins.join(', ')} has the same amount (${o.amount} USDT): check which customer paid` : null });
  if (r.status === 'txid_used') return fail(409, 'That transaction was already used for an order');
  return json({ ok: true, order: await current() });
}
async function adminOrders(request, env, url) {
  const t = now(), m = request.method, path = url.pathname;
  if (path === '/api/admin/orders' && m === 'GET') {
    const st = ['all', 'pending', 'paid', 'review', 'expired', 'cancelled'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'all';
    const offset = Math.max(0, Math.floor(+url.searchParams.get('offset') || 0));
    return json({ ok: true, now: t, orders: (await env.DB.prepare(Pay.SQL.list).bind(st, 50, offset).all()).results.map(o => ({ ...o, explorer: o.txid ? Pay.NETS[o.net].explorer + o.txid : null })) });
  }
  const mo = /^\/api\/admin\/orders\/([A-Za-z0-9_-]{22})$/.exec(path);
  if (!mo || m !== 'POST') return fail(404, 'Not found');
  let o = await env.DB.prepare(Pay.SQL.get).bind(mo[1]).first();
  if (!o) return fail(404, 'No such order');
  const b = await readJson(request, 512);
  if (o.status === 'paying') {
    const u = await env.DB.prepare(Pay.SQL.unstick).bind(o.id, t - 600).run();
    if (!(u.meta && u.meta.changes === 1)) return fail(409, 'This order is being applied right now. Reload in a minute.');
    o = await env.DB.prepare(Pay.SQL.get).bind(o.id).first();
  }
  if (b.action === 'cancel') {
    // only while it is still open: a payment applied a moment ago is never overwritten
    const c = await env.DB.prepare(Pay.SQL.cancel).bind(o.id).run();
    if (!(c.meta && c.meta.changes === 1)) return fail(409, 'Only an open, expired or review order can be cancelled (reload: it may have just been paid)');
    return json({ ok: true });
  }
  if (b.action === 'approve') {
    if (!['pending', 'expired', 'review'].includes(o.status)) return fail(409, 'Only an open, expired or review order can be approved');
    // a renewal paid from a Refer & Earn balance that waited for the check: applied again (if the balance still covers it)
    if (o.net === 'balance') {
      const c = await env.DB.prepare(Pay.SQL.claimCredit).bind(o.id).run();
      if (!(c.meta && c.meta.changes === 1)) return fail(409, 'This order is not waiting for a check (reload)');
      const r = await Pay.fulfilCredit(env.DB, A, { ...o, status: 'paying' }, t);
      return r.status === 'paid' ? json({ ok: true, order: r }) : fail(409, 'Could not complete: ' + (r.note || r.status));
    }
    const n = Pay.NETS[o.net], units = o.received ? Pay.toUnits(o.received, n.decimals) : Pay.toUnits(o.amount, n.decimals);
    const r = await Pay.fulfil(env.DB, A, o, { txid: o.txid, units }, t, { approved: true });
    return r.status === 'paid' ? json({ ok: true, order: r }) : fail(409, 'Could not complete: ' + (r.note || r.status));
  }
  return fail(400, 'Unknown action');
}

// ---------------------------------------------------------------- partners (referral.mjs) ----------------
// GET /api/admin/partners: every partner with what they brought and are owed, and the start of their link.
// GET /api/admin/partners/CODE: that partner's paid orders and payouts. POST /api/admin/partners { code, name, pct,
// discount, note } adds one; POST /api/admin/partners/CODE { action: 'edit', name, pct, discount, active, note } changes
// one (a new share or discount counts from the next order: each order keeps what it was made with), { action: 'payout', usd, note } records
// money sent to them, { action: 'unpay', id } removes a payout recorded by mistake.
async function adminPartners(request, env, url) {
  const t = now(), m = request.method, path = url.pathname;
  const fields = b => {
    const name = String(b.name == null ? '' : b.name).trim().slice(0, 80), pct = Ref.cleanPct(b.pct), note = String(b.note == null ? '' : b.note).trim().slice(0, 300);
    const discount = Ref.cleanDisc(b.discount);
    if (!name) return { error: 'Enter the partner\'s name' };
    if (pct == null) return { error: 'Share: a percent above 0 and up to ' + Ref.PCT_MAX };
    if (discount == null) return { error: 'Customer discount: a percent from 0 to ' + Ref.PCT_MAX };
    return { name, pct, note, discount };
  };
  if (path === '/api/admin/partners') {
    if (m === 'GET') return json({ ok: true, link: siteUrl(env) + '/r/', partners: (await env.DB.prepare(Ref.SQL.list).all()).results.map(Ref.partnerRow) });
    if (m !== 'POST') return fail(404, 'Not found');
    const b = await readJson(request, 2048), code = Ref.cleanCode(b.code), f = fields(b);
    if (!code) return fail(400, 'Code: 3–20 letters, digits, dash or underscore, starting with a letter or digit');
    if (f.error) return fail(400, f.error);
    try { await env.DB.prepare(Ref.SQL.add).bind(code, f.name, f.pct, f.note, t, f.discount).run(); }
    catch (e) { if (/UNIQUE|PRIMARY KEY|constraint/i.test(String(e && e.message))) return fail(409, 'The code ' + code + ' is taken. Choose another one.'); throw e; }
    return json({ ok: true, code });
  }
  const mp = /^\/api\/admin\/partners\/([A-Za-z0-9_-]{3,20})$/.exec(path), code = mp && Ref.cleanCode(mp[1]);
  if (!code) return fail(404, 'Not found');
  const p = await env.DB.prepare(Ref.SQL.get).bind(code).first();
  if (!p) return fail(404, 'No such partner');
  if (m === 'GET') {
    const [o, y] = await env.DB.batch([env.DB.prepare(Ref.SQL.orders).bind(code), env.DB.prepare(Ref.SQL.payouts).bind(code)]);
    return json({ ok: true, partner: p, orders: o.results, payouts: y.results });
  }
  if (m !== 'POST') return fail(404, 'Not found');
  const b = await readJson(request, 2048);
  if (b.action === 'edit') {
    const f = fields(b);
    if (f.error) return fail(400, f.error);
    await env.DB.prepare(Ref.SQL.edit).bind(code, f.name, f.pct, b.active === false ? 0 : 1, f.note, f.discount).run();
    return json({ ok: true });
  }
  if (b.action === 'payout') {
    const usd = Ref.cleanUsd(b.usd);
    if (usd == null) return fail(400, 'Enter the amount paid in USD');
    await env.DB.prepare(Ref.SQL.payout).bind(code, usd, t, String(b.note == null ? '' : b.note).trim().slice(0, 300)).run();
    return json({ ok: true });
  }
  if (b.action === 'unpay') {
    const r = await env.DB.prepare(Ref.SQL.unpay).bind(Math.floor(+b.id) || 0, code).run();
    return r.meta && r.meta.changes === 1 ? json({ ok: true }) : fail(404, 'No such payout');
  }
  return fail(400, 'Unknown action');
}

// ---------------------------------------------------------------- Refer & Earn (refer.mjs) ----------------
// GET /api/refer: the program, and the signed-in account's membership (link, numbers, bonuses, withdrawals, what the
// balance paid for). POST /api/refer/join { agree: true }: joins (a code made from the username). POST
// /api/refer/withdraw { usd, net, address, password }: asks for a withdrawal. An account whose access ended may use all
// three (it may still have a balance to withdraw or to renew with).
async function referApi(request, env, ctx, url, me) {
  const t = now(), path = url.pathname, m = request.method, rs = await referSettings(env, true), ready = t - RE.HOLD_HOURS * 3600;
  const program = { on: rs.on, pct: rs.pct, min: rs.min, holdHours: RE.HOLD_HOURS };
  if (path === '/api/refer' && m === 'GET') {
    const r = await env.DB.prepare(RE.SQL.me).bind(me.id, ready).first();
    if (!r) return json({ ok: true, program, member: null, canJoin: rs.on && me.role === 'user' });
    const [bo, wd, sp] = await env.DB.batch([env.DB.prepare(RE.SQL.bonuses).bind(me.id), env.DB.prepare(RE.SQL.withdrawals).bind(me.id), env.DB.prepare(RE.SQL.spends).bind(me.id)]);
    return json({ ok: true, program, link: siteUrl(env) + '/r/' + r.code, member: RE.summary(r, rs, t),
      bonuses: bo.results.map(o => ({ who: RE.shortName(o.username), kind: o.kind, plan: o.plan, usd: o.usd, pct: o.ref_pct || 0,
        bonus: Math.round(o.usd * (o.ref_pct || 0)) / 100, paidAt: o.paid_at, readyAt: o.paid_at + RE.HOLD_HOURS * 3600 })),
      withdrawals: wd.results, spends: sp.results.map(o => ({ plan: o.plan, credit: o.credit, status: o.status, at: o.created })) });
  }
  if (m !== 'POST') return fail(404, 'Not found');
  if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
  const b = await readJson(request, 1024);
  if (path === '/api/refer/join') {
    if (me.role !== 'user') return fail(403, 'Admin accounts cannot join Refer & Earn');
    if (await env.DB.prepare(RE.SQL.member).bind(me.id).first()) return json({ ok: true });
    if (!rs.on) return fail(403, 'Refer & Earn is paused. Try again later.');
    if (b.agree !== true) return fail(400, 'Tick the box to agree to the Refer & Earn terms.', { field: 'agree' });
    // the code from the username; when taken (another member or a partner), the same with a number
    for (let k = 0; k < 6; k++) {
      const code = RE.codeFor(me.username, k ? (k < 3 ? 10 + Math.floor(Math.random() * 90) : 100 + Math.floor(Math.random() * 9900)) : 0);
      if (await env.DB.prepare(RE.SQL.codeTaken).bind(code).first()) continue;
      try { await env.DB.prepare(RE.SQL.join).bind(code, me.username, rs.pct, t, me.id).run(); return json({ ok: true, code }); }
      catch (e) {
        if (!/UNIQUE|PRIMARY KEY|constraint/i.test(String(e && e.message))) throw e;
        if (await env.DB.prepare(RE.SQL.member).bind(me.id).first()) return json({ ok: true });   // joined a moment ago
      }
    }
    return fail(503, 'Could not make your code. Try again.');
  }
  if (path === '/api/refer/withdraw') {
    const mem = await env.DB.prepare(RE.SQL.member).bind(me.id).first();
    if (!mem) return fail(400, 'Join Refer & Earn first.');
    if (!mem.active) return fail(403, 'Your Refer & Earn balance is on hold. Contact support.');
    const amt = RE.cleanAmount(b.usd), net = b.net === 'trc20' || b.net === 'bep20' ? b.net : null, addr = String(b.address == null ? '' : b.address).trim();
    if (amt == null || amt < rs.min) return fail(400, 'The least you can withdraw is ' + rs.min + ' USDT.', { field: 'usd' });
    if (!net) return fail(400, 'Choose the network of your USDT address.', { field: 'net' });
    if (!Pay.validAddress(net, addr) || (net === 'trc20' && !(await Pay.tronChecksumOk(addr)))) {
      return fail(400, net === 'trc20' ? 'That is not a Tron (TRC20) address: it starts with T and has 34 characters. Copy it from your wallet.'
        : 'That is not a BEP20 address: it starts with 0x and has 42 characters. Copy it from your wallet.', { field: 'address' });
    }
    // the account's password again: a session left open on someone else's device cannot send the money away
    const pc = await passwordAgain(env, request, me, b.password, 'wrong password (withdrawal)');
    if (pc) return pc;
    const w = await env.DB.prepare(RE.SQL.withdraw).bind(me.id, amt, net, addr, t, ready).run();
    if (!(w.meta && w.meta.changes === 1)) {
      const waiting = await env.DB.prepare("SELECT 1 FROM withdrawals WHERE user_id = ?1 AND status = 'pending'").bind(me.id).first();
      return fail(409, waiting ? 'You already have a withdrawal waiting. You can ask again once it is paid.' : 'Your available balance is less than that.', { field: 'usd' });
    }
    ctx.waitUntil(notify(env, Mail.withdrawalNotice({ username: me.username, code: mem.code, usd: amt, net, address: addr }, siteUrl(env))));
    return json({ ok: true });
  }
  return fail(404, 'Not found');
}
// the signed-in account's password typed again (wrong ones count toward the lock, like at sign-in): null when right
async function passwordAgain(env, request, me, pw, why) {
  const { ip, ua } = client(request), t = now(), row = await env.DB.prepare(A.SQL.passCheck).bind(me.id).first();
  if (!row) return fail(401, A.REASONS['logged-out'], { reason: 'logged-out' });
  if (row.locked_until && row.locked_until > t) return fail(429, lockedMsg(row.locked_until, t), { field: 'password' });
  const tried = await passwordTry(env, me.id, row.pass, pw, t);
  if (tried === 'ok') return null;
  if (tried === 'locked') return fail(429, lockedMsg(null, t), { field: 'password' });
  await env.DB.prepare(A.SQL.logLogin).bind(me.id, t, ip, ua, 0, why).run();
  return fail(tried === 'lock' ? 429 : 403, tried === 'lock' ? lockedMsg(null, t) : 'Your password is not right.', { field: 'password' });
}
// GET /api/admin/refer: the settings, every member with their numbers, and the withdrawal requests (waiting first).
// POST /api/admin/refer { on, pct, min }: the settings (a new bonus rate counts from the next order).
// POST /api/admin/refer/withdrawals/<id> { action: 'paid' | 'reject', note }: after sending the USDT (note: the
// transaction), or with the reason the member sees. GET /api/admin/refer/members/<account id>: a member's bonuses
// (with the orders), withdrawals and what the balance paid; POST { action: 'active', active } switches them on or off,
// { action: 'unbonus', order } takes back the bonus of one order (a refund, a payment found wrong).
async function adminRefer(request, env, url) {
  const t = now(), path = url.pathname, m = request.method, ready = t - RE.HOLD_HOURS * 3600;
  if (path === '/api/admin/refer') {
    if (m === 'GET') {
      const [mm, rq] = await env.DB.batch([env.DB.prepare(RE.SQL.list).bind(ready), env.DB.prepare(RE.SQL.requests)]);
      return json({ ok: true, settings: await referSettings(env, true), holdHours: RE.HOLD_HOURS, link: siteUrl(env) + '/r/', members: mm.results.map(RE.memberRow), requests: rq.results });
    }
    if (m !== 'POST') return fail(404, 'Not found');
    const c = RE.cleanSettings(await readJson(request, 512));
    if (c.error) return fail(400, c.error);
    const before = await referSettings(env, true);
    await env.DB.batch([env.DB.prepare(SETTINGS_SQL.put).bind('refer', JSON.stringify(c.value)), ...(c.value.pct !== before.pct ? [env.DB.prepare(RE.SQL.setPct).bind(c.value.pct)] : [])]);
    referMem = null;
    return json({ ok: true, settings: c.value });
  }
  const mw = /^\/api\/admin\/refer\/withdrawals\/(\d{1,12})$/.exec(path);
  if (mw && m === 'POST') {
    const b = await readJson(request, 1024), note = String(b.note == null ? '' : b.note).trim().slice(0, 300);
    if (b.action !== 'paid' && b.action !== 'reject') return fail(400, 'Unknown action');
    if (b.action === 'reject' && !note) return fail(400, 'Write the reason: the member sees it.');
    const r = await env.DB.prepare(b.action === 'paid' ? RE.SQL.markPaid : RE.SQL.reject).bind(+mw[1], t, note).run();
    return r.meta && r.meta.changes === 1 ? json({ ok: true }) : fail(409, 'Only a waiting withdrawal can be marked (reload the page)');
  }
  const mm = /^\/api\/admin\/refer\/members\/(\d{1,12})$/.exec(path);
  if (!mm) return fail(404, 'Not found');
  const id = +mm[1], mem = await env.DB.prepare(RE.SQL.member).bind(id).first();
  if (!mem) return fail(404, 'No such member');
  if (m === 'GET') {
    const [bo, wd, sp] = await env.DB.batch([env.DB.prepare(RE.SQL.bonuses).bind(id), env.DB.prepare(RE.SQL.withdrawals).bind(id), env.DB.prepare(RE.SQL.spends).bind(id)]);
    return json({ ok: true, member: { ...mem, active: !!mem.active }, holdHours: RE.HOLD_HOURS, bonuses: bo.results, withdrawals: wd.results, spends: sp.results });
  }
  if (m !== 'POST') return fail(404, 'Not found');
  const b = await readJson(request, 512);
  if (b.action === 'active') { await env.DB.prepare(RE.SQL.setActive).bind(id, b.active === false ? 0 : 1).run(); return json({ ok: true }); }
  if (b.action === 'unbonus') {
    const r = await env.DB.prepare(RE.SQL.unbonus).bind(String(b.order == null ? '' : b.order), id).run();
    return r.meta && r.meta.changes === 1 ? json({ ok: true }) : fail(404, 'No such order of this member');
  }
  return fail(400, 'Unknown action');
}

// ---------------------------------------------------------------- router -----------------------------------
async function route(request, env, ctx) {
  const url = new URL(request.url), path = url.pathname, m = request.method, get = m === 'GET' || m === 'HEAD';
  // plain http is never served (security review 2026-12-08, #5): a page visit moves to https, anything else is refused,
  // so no password or session cookie travels in the clear. Local development (wrangler dev) stays on http.
  if (url.protocol === 'http:' && !LOCAL_HOST.test(url.hostname)) {
    if (get) return new Response(null, { status: 301, headers: { location: 'https://' + url.host + url.pathname + url.search, 'cache-control': 'public, max-age=86400' } });
    return fail(400, 'Use https');
  }
  const main = canonicalRedirect(url, m, env.CANONICAL_HOST);
  if (main) return new Response(null, { status: 301, headers: { location: main, 'cache-control': 'public, max-age=86400' } });
  await ensureSchema(env);
  if (path.startsWith('/api/')) {
    if (path === '/api/login' && m === 'POST') return login(request, env, ctx, url);
    if (path === '/api/login/code' && m === 'POST') return loginCode(request, env, ctx, url);
    if (path === '/api/logout' && m === 'POST') return logout(request, env, url);
    if (path === '/api/setup' && m === 'POST') return setup(request, env, url);
    if (path === '/api/session/ws' && m === 'GET') return sessionSocket(request, env, url);
    if (path === '/api/pay/order' && m === 'POST') return payCreate(request, env, url);
    if (path === '/api/trial' && m === 'POST') return trialStart(request, env, ctx, url);
    if (path === '/api/support' && m === 'POST') return supportMessage(request, env, ctx, url);
    if (path === '/api/public/status' && m === 'GET') return json(await publicStatus(env), 200, { 'cache-control': 'public, max-age=60' });
    if (path === '/api/public/demo' && m === 'GET') return json(await demoData(env), 200, { 'cache-control': 'public, max-age=1800' });
    // the checkout asks what a typed code gives: the discount on a first payment (the partner's share is not shown)
    const pr = /^\/api\/pay\/ref\/([A-Za-z0-9_-]{1,40})$/.exec(path);
    if (pr && m === 'GET') {
      const p = await activePartner(env, pr[1]);
      return p ? json({ ok: true, code: p.code, discount: p.discount || 0 }) : fail(404, 'That referral code is not recognised. Check it, or leave the box empty.');
    }
    const po = /^\/api\/pay\/order\/([A-Za-z0-9_-]{22})(\/txid)?$/.exec(path);
    if (po && !po[2] && m === 'GET') return payStatus(env, ctx, po[1]);
    if (po && po[2] && m === 'POST') return payTxid(request, env, ctx, url, po[1]);
    // Refer & Earn: also for an account whose access ended (its balance may renew it)
    if (path === '/api/refer' || path.startsWith('/api/refer/')) {
      const wr = await who(request, env, true);
      return wr.user ? referApi(request, env, ctx, url, wr.user) : fail(401, A.REASONS[wr.reason], { reason: wr.reason });
    }
    const w = await who(request, env);
    if (path === '/api/session' && m === 'GET') return w.user ? json({ ok: true, account: account(w.user), now: now() }) : fail(401, A.REASONS[w.reason], { reason: w.reason });
    if (!w.user) return fail(401, A.REASONS[w.reason], { reason: w.reason });
    if (path === '/api/history' && m === 'GET') return history(url, env, ctx);
    if (path === '/api/account/password' && m === 'POST') return changePassword(request, env, url, w.user, w.hash);
    if (path === '/api/push') return pushApi(request, env, url, w);
    if (path === '/api/brief' && m === 'GET') return briefApi(env, w.user);
    if (path === '/api/cot' && m === 'GET') return cotApi(env);
    const isAdmin = w.user.role === 'admin';
    if (path === '/api/history/status' && m === 'GET') return isAdmin ? historyStatus(env) : fail(403, 'Admins only');
    if (path.startsWith('/api/admin/tickets')) return isAdmin ? (m !== 'GET' && !sameOrigin(request, url) ? fail(403, 'Wrong origin') : adminTickets(request, env, url)) : fail(403, 'Admins only');
    if (path.startsWith('/api/admin/orders')) return isAdmin ? (m !== 'GET' && !sameOrigin(request, url) ? fail(403, 'Wrong origin') : adminOrders(request, env, url)) : fail(403, 'Admins only');
    if (path.startsWith('/api/admin/partners')) return isAdmin ? (m !== 'GET' && !sameOrigin(request, url) ? fail(403, 'Wrong origin') : adminPartners(request, env, url)) : fail(403, 'Admins only');
    if (path.startsWith('/api/admin/refer')) return isAdmin ? (m !== 'GET' && !sameOrigin(request, url) ? fail(403, 'Wrong origin') : adminRefer(request, env, url)) : fail(403, 'Admins only');
    if (path === '/api/admin/brief' && m === 'POST') {
      if (!isAdmin) return fail(403, 'Admins only');
      if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
      const r = await briefRun(env, now(), true);
      return briefApi(env, w.user, r);
    }
    if (path === '/api/admin/cot' && m === 'POST') {
      if (!isAdmin) return fail(403, 'Admins only');
      if (!sameOrigin(request, url)) return fail(403, 'Wrong origin');
      const r = await cotRun(env, now(), true);
      return cotApi(env, r);
    }
    if (path.startsWith('/api/admin/')) return isAdmin ? admin(request, env, ctx, url, w.user, w.hash) : fail(403, 'Admins only');
    return fail(404, 'Not found');
  }
  if (!get) return new Response('Method not allowed', { status: 405, headers: NO_STORE });
  // a partner's link (referral.mjs): /r/CODE keeps an active partner's code in a cookie and opens the home page; any
  // page opened with ?ref=CODE keeps it too. An unknown or inactive code is ignored.
  const https = url.protocol === 'https:';
  if (path.startsWith('/r/')) {
    const code = await activeRef(env, (/^\/r\/([A-Za-z0-9_-]{3,20})\/?$/.exec(path) || [])[1]);
    return redirect('/', code ? { 'set-cookie': Ref.cookie(code, https) } : {});
  }
  const res = await sitePage(request, env, url, path, m), code = url.searchParams.has('ref') ? await activeRef(env, url.searchParams.get('ref')) : '';
  if (!code || res.status >= 400) return res;
  const h = new Headers(res.headers);
  h.append('set-cookie', Ref.cookie(code, https));
  return new Response(res.body, { status: res.status, headers: h });
}

// the site's pages (GET and HEAD)
async function sitePage(request, env, url, path, m) {
  // one address per page: /index.html and a public page with a trailing slash lead to the page itself
  if (path === '/index.html') return new Response(null, { status: 301, headers: { location: '/' + url.search, 'cache-control': 'public, max-age=86400' } });
  if (path.length > 1 && path.endsWith('/') && Seo.PUBLIC_PAGES.includes(path.slice(0, -1)))
    return new Response(null, { status: 301, headers: { location: path.slice(0, -1) + url.search, 'cache-control': 'public, max-age=86400' } });
  if (path === '/') {
    const w = await who(request, env);
    if (w.user) return page(env, request, url, 'app.html', { 'aurum-account': account(w.user), 'aurum-site': await chartSite(env) });
    // a session that just ended (another device, expiry…) is told why on the sign-in page; visitors get the landing page
    if (w.reason !== 'logged-out') return redirect('/login?r=' + w.reason);
    // (Refer & Earn: a link and a short note, only while the program takes new members, with its current share)
    const rs = await referSettings(env), pub = publicSite(await siteSettings(env)), base = Seo.origin(env.CANONICAL_HOST, url);
    // the plans and prices are written into the page too (worker/plans.mjs), with the product's structured data
    return page(env, request, url, 'home.html', { 'aurum-site': { ...pub, refer: { on: rs.on, pct: rs.pct } } }, '/',
      h => Plans.fillHome(h, pub).replace('</head>', () => Seo.ldScript(Seo.appData(base, pub, Plans.planPrice)) + '\n</head>'));
  }
  // the old public performance page (removed): its links lead to the home page
  if (path === '/performance') return new Response(null, { status: 301, headers: { location: '/', 'cache-control': 'public, max-age=86400' } });
  // the USDT checkout (public; a signed-in customer renews their own account)
  if (path === '/pay' || /^\/pay\/[A-Za-z0-9_-]{22}$/.test(path)) {
    // (an account whose access ended is signed in here too: it renews, from its Refer & Earn balance if it has one)
    const w = await who(request, env, true), metas = { 'aurum-site': { ...publicSite(await siteSettings(env)), turnstile: turnstileKey(env) } };
    if (w.user) {
      metas['aurum-account'] = account(w.user);
      const mem = await env.DB.prepare(RE.SQL.member).bind(w.user.id).first();
      if (mem) metas['aurum-wallet'] = { code: mem.code, active: !!mem.active,
        available: Math.max(0, await env.DB.prepare(RE.SQL.avail).bind(w.user.id, now() - RE.HOLD_HOURS * 3600).first('c')) / 100 };
    }
    // the partner whose link the visitor followed: the code filled in on the form (they can change or clear it) and
    // the discount it gives on a first payment (never the signed-in member's own code)
    const ref = await activePartner(env, url.searchParams.get('ref')) || await activePartner(env, Ref.fromCookie(request.headers.get('cookie')));
    if (ref && !(w.user && ref.user_id === w.user.id)) metas['aurum-ref'] = { code: ref.code, discount: ref.discount || 0 };
    return page(env, request, url, 'pay.html', metas);
  }
  // Refer & Earn: what it is (for anyone), and the signed-in customer's link, bonuses, balance and withdrawals
  if (path === '/refer') {
    const w = await who(request, env, true), rs = await referSettings(env), site = await siteSettings(env);
    const metas = { 'aurum-site': { support: site.support, trial: site.trial, pay: publicSite(site).pay, refer: { on: rs.on, pct: rs.pct, min: rs.min, holdHours: RE.HOLD_HOURS } } };
    if (w.user) metas['aurum-account'] = account(w.user);
    return page(env, request, url, 'refer.html', metas);
  }
  // the visitor's own free trial (a signed-in visitor goes to the chart, or back to Refer & Earn when they came from there)
  if (path === '/trial') {
    const w = await who(request, env);
    if (w.user) return redirect(url.searchParams.get('next') === '/refer' ? '/refer' : '/');
    const site = await siteSettings(env);
    return page(env, request, url, 'trial.html', { 'aurum-site': { trial: site.trial, support: site.support, turnstile: turnstileKey(env) } });
  }
  // the public demo: the real chart on recorded candles (no live feed, no account); the page fetches /api/public/demo
  if (path === '/demo') return page(env, request, url, 'demo.html', null, '/demo');
  // Help & Support (public; a signed-in customer's username is filled in for them)
  if (path === '/help') {
    const w = await who(request, env), site = await siteSettings(env);
    const metas = { 'aurum-site': { support: site.support, trial: site.trial, pay: publicSite(site).pay, turnstile: turnstileKey(env) } };
    if (w.user) metas['aurum-account'] = account(w.user);
    return page(env, request, url, 'help.html', metas, '/help');
  }
  // terms, privacy, refunds and risk on one page
  if (path === '/legal') return page(env, request, url, 'legal.html', null, '/legal');
  // Learn: guides to reading the gold chart (worker/learn.mjs), public; an unknown guide is not found
  if (path === '/learn') return page(env, request, url, 'learn.html', null, '/learn');
  if (path.startsWith('/learn/')) { const g = Learn.bySlug(path.slice(7)); if (g) return page(env, request, url, 'learn-' + g.slug + '.html', null, '/learn/' + g.slug); }
  // reference pages in the Learn layout at their own address (the methodology)
  const doc = Learn.docByPath(path);
  if (doc) return page(env, request, url, doc.slug + '.html', null, doc.path);
  const lg = { '/terms': 'terms', '/privacy': 'privacy', '/refund': 'refunds', '/refunds': 'refunds', '/risk': 'risk' }[path];
  if (lg) return new Response(null, { status: 301, headers: { location: '/legal#' + lg, 'cache-control': 'public, max-age=86400' } });
  if (path === '/offline.html') return page(env, request, url, 'offline.html');
  if (path === '/manifest.webmanifest' || path === '/sw.js' || /^\/icons\/[a-z0-9-]{1,40}\.png$/.test(path) || /^\/img\/[a-z0-9-]{1,40}\.(jpg|png|webp)$/.test(path)) return publicFile(env, url, path);
  if (path === '/login') {
    const w = await who(request, env);
    if (w.user) return redirect(url.searchParams.get('next') === '/admin' && w.user.role === 'admin' ? '/admin' : url.searchParams.get('next') === '/refer' ? '/refer' : '/');
    // the support email for "Forgot password?"
    return page(env, request, url, 'login.html', { 'aurum-site': { support: (await siteSettings(env)).support } });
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
  // for search engines: the public pages, and where the sitemap is (site audit F10)
  if (path === '/sitemap.xml') return new Response(m === 'HEAD' ? null : Seo.sitemap(Seo.origin(env.CANONICAL_HOST, url)), { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
  if (path === '/robots.txt') return new Response(m === 'HEAD' ? null : Seo.robots(Seo.origin(env.CANONICAL_HOST, url)), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
  // IndexNow: the engines read the key here to check that this site sent its list of changed pages (worker/seo.mjs)
  if (path === '/' + Seo.INDEXNOW_KEY + '.txt') return new Response(m === 'HEAD' ? null : Seo.INDEXNOW_KEY, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' } });
  // a short plain-text guide to the site for AI assistants (llmstxt.org): the same pages as the sitemap, and the prices
  if (path === '/llms.txt') return new Response(m === 'HEAD' ? null : Seo.llms(Seo.origin(env.CANONICAL_HOST, url), Plans.priceAnswer(publicSite(await siteSettings(env)))),
    { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
  if (path === '/favicon.ico') return new Response(null, { status: 204, headers: { 'cache-control': 'public, max-age=86400' } });
  // an address the site does not have: a visitor's browser gets a page with the way back (web/notfound.html, status 404,
  // noindex); anything else (a script, a crawler's probe) gets the plain line
  if (/\btext\/html\b/.test(request.headers.get('accept') || '')) {
    const r = await page(env, request, url, 'notfound.html');
    return new Response(r.body, { status: 404, headers: r.headers });
  }
  return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', ...NO_STORE } });
}

// local development addresses (wrangler dev): the only ones served over plain http
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/;
// browsers keep to https for a year once they have seen the site over it (security review 2026-12-08, #5)
const HSTS = 'max-age=31536000; includeSubDomains';
// API answers (JSON) are kept out of search results; robots.txt lets crawlers read the public ones a page needs
const NOT_A_PAGE = p => p.startsWith('/api/') || p === '/llms.txt' || p === '/' + Seo.INDEXNOW_KEY + '.txt';
function withHsts(res, request) {
  if (res.status === 101 || res.webSocket) return res;
  const set = {};
  if (request.url.startsWith('https:')) set['Strict-Transport-Security'] = HSTS;
  if (NOT_A_PAGE(new URL(request.url).pathname)) set['X-Robots-Tag'] = 'noindex';
  if (!Object.keys(set).length) return res;
  try { for (const [k, v] of Object.entries(set)) res.headers.set(k, v); return res; }
  catch { const h = new Headers(res.headers); for (const [k, v] of Object.entries(set)) h.set(k, v); return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h }); }
}

export default {
  async fetch(request, env, ctx) {
    A.setCost(env.PBKDF2_ITERATIONS);   // the password hashing cost (worker/auth.mjs)
    try { return withHsts(await route(request, env, ctx), request); }
    catch (e) {
      if (e instanceof HttpError) return withHsts(fail(e.status, e.message), request);
      console.log('error', e && e.stack || e);
      return withHsts(new URL(request.url).pathname.startsWith('/api/') ? fail(503, 'Temporarily unavailable') :
        new Response('Temporarily unavailable. Please reload in a moment.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', ...NO_STORE } }), request);
    }
  },
  async scheduled(event, env, ctx) {
    // every minute: push alerts (the quarter-hourly run below is the other cron)
    if (event.cron === '* * * * *') {
      const t = Math.floor(event.scheduledTime / 1000);
      ctx.waitUntil(pushRun(env, t).then(r => { if (r && typeof r === 'object' && (r.sent || r.errors || r.gone || r.dropped)) console.log('push', JSON.stringify(r)); },
        e => console.log('push error', e && e.message)));
      const min = new Date(event.scheduledTime).getUTCMinutes();
      if (min === 7) ctx.waitUntil(briefRun(env, t).then(r => { if (r !== 'not due') console.log('brief', r); }, e => console.log('brief error', e && e.message)));
      if (min === 37) ctx.waitUntil(cotRun(env, t).then(r => { if (r !== 'not due') console.log('cot', r); }, e => console.log('cot error', e && e.message)));
      return;
    }
    // the run in the first quarter hour of each UTC day also repairs, trims old rows and old login records
    const d = new Date(event.scheduledTime), daily = d.getUTCHours() === 0 && d.getUTCMinutes() < 15;
    ctx.waitUntil((async () => {
      const report = await collect(env, null, daily);
      // a required check that is not set up refuses its forms (site audit R1): say so in every run's log
      const gaps = G.missingChecks(env); if (gaps.length) report.config = 'missing: ' + gaps.join('; ');
      if (daily) await env.DB.batch([env.DB.prepare(A.SQL.trimLogins).bind(now() - LOGIN_DAYS * 86400), env.DB.prepare(A.SQL.trimLastSeen).bind(now() - LOGIN_DAYS * 86400),
        env.DB.prepare(G.SQL.trim).bind(now() - 86400), env.DB.prepare(Lim.SQL.trim).bind(now())]);
      // USDT orders: payments that arrived while nobody had the order page open; orders past their time close
      for (const net of ['trc20', 'bep20']) {
        try { report['pay-' + net] = await Pay.scan(env.DB, A, Pay.chainConfig(env), net, now(), onPayment(env, ctx)); }
        catch (e) { report['pay-' + net] = 'error: ' + (e && e.message); }
      }
      await env.DB.prepare(Pay.SQL.expire).bind(now() - (Pay.ORDER_MINUTES + Pay.GRACE_MINUTES) * 60).run();
      // password hashes of orders that can no longer be applied are not kept (site audit F9)
      await env.DB.prepare(Pay.SQL.forget).bind(now() - Pay.FORGET_DAYS * 86400).run();
      // the price data watchdog: told once when prices stop in market hours, once when they are back (the state is
      // saved only after the email went out, so a failed send is tried again on the next run)
      // (the provider's newest candle on this run is kept for the status page: null when it could not be read)
      const feed = typeof report.feed === 'number' ? report.feed : null;
      try { await env.DB.prepare(SETTINGS_SQL.put).bind('feed', JSON.stringify({ at: now(), t: feed })).run(); } catch {}
      try {
        const last = await env.DB.prepare("SELECT MAX(t) AS t FROM bars WHERE tf = '1m'").first('t');
        let st = null; try { st = JSON.parse(await env.DB.prepare(SETTINGS_SQL.get).bind('watchdog').first('v')); } catch {}
        const w = W.check(st, now(), last, feed);
        report.watchdog = w.tell ? 'tell ' + w.tell : w.state.down ? 'down' : 'ok';
        if (w.tell && await notify(env, W.notice(w, siteUrl(env)))) await env.DB.prepare(SETTINGS_SQL.put).bind('watchdog', JSON.stringify(w.state)).run();
      } catch (e) { report.watchdog = 'error: ' + (e && e.message); }
      try { report.indexnow = await indexNow(env, now()); } catch (e) { report.indexnow = 'error: ' + (e && e.message); }
      console.log('history', JSON.stringify(report));
    })());
  }
};
