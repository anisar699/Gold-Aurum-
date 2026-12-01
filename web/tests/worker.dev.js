// End-to-end check of the Cloudflare Worker under `wrangler dev` (local D1, local Durable Objects, local cron
// trigger) against a mock biquote. Downloads Wrangler through npx, so it is run on its own: npm run worker-dev
//  - nothing private without a session: / is the landing page, the chart and data need a session (401), unknown
//    paths 404; the landing and performance pages, the app manifest, service worker, icons and pictures are public
//  - the first admin is created once with the setup code; sign-in, wrong passwords lock the account for a while
//  - a scheduled run stores every timeframe; the API returns it newest first in biquote's shape, from the
//    ready-made snapshot row; the next run writes the new candle, closes the one before, and picks up a late
//    correction 10 candles back (in the table and in the snapshot); status is for admins
//  - accounts: created by the admin with an access date; one device at a time (the first device's session
//    socket is told to sign out, its cookie stops working); expired and disabled accounts cannot sign in;
//    a user cannot reach the admin API; cross-site posts are refused
//  - in a browser: the first device's open chart goes to the sign-in page when the account signs in elsewhere
//  - 1-day trials, the landing page's settings (WhatsApp, plans), the performance record after a cron run
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const env = require('./lib/env.js'), { ok, done } = require('./lib/check.js');
const root = path.resolve(__dirname, '../..'), snap = JSON.parse(fs.readFileSync(env.snapshot, 'utf8'));
const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
const wait = ms => new Promise(r => setTimeout(r, ms));
const SETUP = 'setup-' + Math.random().toString(36).slice(2);
(async () => {
  execFileSync(process.execPath, [path.join(root, 'web/tools/build_site.mjs')]);
  let extra = null, fix = null;   // a new forming 15m candle and a late correction to an older one, on the second run
  const mock = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x'), k = KEYS[u.searchParams.get('interval')];
    if (!k) { r.statusCode = 404; return r.end('{}'); }
    const bars = snap.candles[k].slice();
    if (k === '15m' && fix) bars[fix.k] = { ...bars[fix.k], close: fix.close, high: Math.max(bars[fix.k].high, fix.close) };
    if (k === '15m' && extra) { bars[0] = { ...bars[0], isOpen: false }; bars.unshift(extra); }
    r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ symbol: 'XAUUSD', interval: u.searchParams.get('interval'), bars }));
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  const port = 8790 + Math.floor(Math.random() * 100), base = 'http://127.0.0.1:' + port;
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'aurum-d1-'));
  const dev = spawn('npx', ['-y', 'wrangler@4', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--test-scheduled', '--persist-to', state,
    '--var', 'BIQUOTE:http://127.0.0.1:' + mock.address().port + '/api', '--var', 'SETUP_TOKEN:' + SETUP], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = ''; dev.stdout.on('data', d => log += d); dev.stderr.on('data', d => log += d);
  // requests as a browser on the site would send them (same Origin), with an optional session cookie
  const get = async (p, cookie, opts = {}) => {
    const r = await fetch(base + p, { redirect: 'manual', ...opts, headers: { origin: base, ...(cookie ? { cookie } : {}), ...(opts.headers || {}) } });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, headers: r.headers, text, json, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  const post = (p, body, cookie, headers) => get(p, cookie, { method: 'POST', headers: { 'content-type': 'application/json', ...(headers || {}) }, body: JSON.stringify(body) });
  const now = () => Math.floor(Date.now() / 1000);
  let browser = null;
  try {
    for (let i = 0; i < 90; i++) { try { await fetch(base + '/login'); break; } catch { await wait(1000); } }

    // ---- nothing without a session ----
    const home = await get('/');
    ok('a visitor without a session gets the landing page at / (not the chart)', home.status === 200 && /Read gold like a/.test(home.text) && !/id="chart"/.test(home.text) &&
      /<meta name="aurum-site"/.test(home.text) && /script-src 'sha256-/.test(home.headers.get('content-security-policy') || ''), home.status);
    const pub = {};
    for (const [u, type] of [['/performance', 'text/html'], ['/manifest.webmanifest', 'application/manifest+json'], ['/sw.js', ''], ['/icons/icon-192.png', 'image/png'],
      ['/img/chart-desktop.jpg', 'image/jpeg'], ['/offline.html', 'text/html']]) { const r = await fetch(base + u); pub[u] = r.status + ' ' + (r.headers.get('content-type') || ''); await r.arrayBuffer(); if (!(r.status === 200 && (r.headers.get('content-type') || '').startsWith(type))) pub.bad = true; }
    ok('the performance page and the installable app\'s files are public, with the right types', !pub.bad && /javascript/.test(pub['/sw.js']), pub);
    ok('other files are not reachable by name', (await get('/img/../app.html')).status === 404 && (await get('/icons/x.svg')).status === 404 && (await get('/home.html')).status === 404);
    const login = await get('/login');
    ok('the sign-in page is served with its CSP and frame protection', login.status === 200 && /Sign in/.test(login.text) &&
      /script-src 'sha256-/.test(login.headers.get('content-security-policy') || '') && login.headers.get('x-frame-options') === 'DENY');
    ok('the API answers 401 without a session; unknown paths are 404', (await get('/api/history?tf=15m')).status === 401 && (await get('/api/admin/users')).status === 401 &&
      (await get('/api/admin/settings')).status === 401 && (await get('/nope')).status === 404 && (await get('/app.html')).status === 404);

    // ---- the first admin ----
    ok('/setup is open while there is no admin', (await get('/setup')).status === 200);
    ok('setup refuses a wrong code', (await post('/api/setup', { token: 'nope', username: 'boss', password: 'boss-password-1' })).status === 403);
    ok('setup creates the first admin with the code', (await post('/api/setup', { token: SETUP, username: 'boss', password: 'boss-password-1' })).json.ok === true);
    ok('setup is closed once an admin exists', (await post('/api/setup', { token: SETUP, username: 'boss2', password: 'boss-password-1' })).status === 409 &&
      (await get('/setup')).headers.get('location') === '/login');
    const adm = await post('/api/login', { username: 'boss', password: 'boss-password-1' }), A = adm.cookie;
    ok('the admin signs in: an HttpOnly session cookie', adm.status === 200 && /^aurum_session=1\./.test(A) && /HttpOnly/.test(adm.headers.get('set-cookie') || ''), adm.json);
    ok('a bad timeframe is a 400; near-miss API paths are 404', (await get('/api/history?tf=2h', A)).status === 400 &&
      (await get('/api/historyX?tf=15m', A)).status === 404 && (await get('/api/history/other', A)).status === 404);

    // ---- candle history ----
    await get('/__scheduled?cron=*/15+*+*+*+*');
    let h; for (let i = 0; i < 30; i++) { h = (await get('/api/history?tf=15m', A)).json; if (h && h.bars && h.bars.length) break; await wait(500); }
    ok('a scheduled run stores the 15m window, newest first (served from the snapshot row)', h.bars.length === snap.candles['15m'].length && Date.parse(h.bars[0].openTime) > Date.parse(h.bars[1].openTime), h.bars.length);
    const st = (await get('/api/history/status', A)).json;
    ok('every timeframe is stored, status shows the range and the row count', ['1m', '5m', '15m', '30m', '1h', '4h', '1d'].every(k => st[k] && st[k].first < st[k].last &&
      st[k].rows > 30 && st[k].open >= 0 && st[k].open <= 1), st);

    const last = snap.candles['15m'][0], t = new Date(Date.parse(last.openTime) + 900000).toISOString();
    extra = { openTime: t, open: last.close, high: last.close + 2, low: last.close - 1, close: last.close + 1, tickVolume: 10, isOpen: true };
    fix = { k: 10, close: +(snap.candles['15m'][10].close + 0.5).toFixed(4) };   // a correction 10 candles back
    await get('/__scheduled?cron=*/15+*+*+*+*');
    let h2; for (let i = 0; i < 30; i++) { h2 = (await get('/api/history?tf=15m&limit=5000', A)).json; if (h2.bars.length > h.bars.length) break; await wait(500); }
    ok('the next run adds the new candle, marked as forming', h2.bars.length === h.bars.length + 1 && h2.bars[0].openTime === t && h2.bars[0].isOpen === true, h2.bars.slice(0, 2));
    ok('the previous candle is updated to closed', h2.bars[1].isOpen === false);
    const fixedT = new Date(Date.parse(snap.candles['15m'][10].openTime)).toISOString(), fixedRow = h2.bars.find(b => b.openTime === fixedT);
    ok('a late correction to an older candle reaches the store (overlap reconciliation)', fixedRow && Math.abs(fixedRow.close - fix.close) < 1e-9, fixedRow);
    await wait(61000);   // the snapshot row is cached for a minute per isolate
    const s2 = (await get('/api/history?tf=15m', A)).json, fs2 = s2.bars.find(b => b.openTime === fixedT);
    ok('the snapshot row follows the run: new candle, closed one, correction', s2.bars[0].openTime === t && s2.bars[0].isOpen && !s2.bars[1].isOpen && fs2 && Math.abs(fs2.close - fix.close) < 1e-9);
    const pf = (await get('/api/public/perf')).json;
    ok('the cron run starts the performance record (public summary, no session needed)', pf && typeof pf.start === 'number' && pf.all && pf.modes && pf.modes.scalp && Array.isArray(pf.recent), pf && pf.start);
    const lim = (await get('/api/history?tf=1m&limit=50', A)).json;
    ok('limit is honoured', lim.bars.length === 50);
    const hh = (await get('/api/history?tf=1d&limit=1', A)).headers;
    ok('API answers are JSON, private and short-cached', /json/.test(hh.get('content-type')) && /private, max-age=60/.test(hh.get('cache-control')) && !hh.get('access-control-allow-origin'));

    // ---- accounts ----
    const exp = now() + 30 * 86400;
    const made = await post('/api/admin/users', { username: 'sara', password: 'sara-password', expires: exp, note: 'Sara 0300' }, A);
    ok('the admin creates an account with an access date', made.json.ok === true && made.json.id > 1, made.json);
    ok('a taken username (any case) is refused', (await post('/api/admin/users', { username: 'SARA', password: 'sara-password' }, A)).status === 409);
    const id = made.json.id;
    const d1 = await post('/api/login', { username: 'sara', password: 'sara-password' }), S1 = d1.cookie;
    ok('the user signs in and gets the chart with the account in it', d1.status === 200 && /"exp":/.test(JSON.stringify(d1.json)) &&
      /<meta name="aurum-account" content="\{&quot;u&quot;:&quot;sara&quot;/.test((await get('/', S1)).text));
    ok('a user cannot reach the admin API or page, nor the store status', (await get('/api/admin/users', S1)).status === 403 && (await get('/api/history/status', S1)).status === 403 &&
      (await get('/admin', S1)).headers.get('location') === '/');
    // device 1's page holds the session socket
    const ws = new WebSocket(base.replace('http', 'ws') + '/api/session/ws', { headers: { cookie: S1, origin: base } });
    const got = []; let closed = null;
    ws.onmessage = e => got.push(String(e.data)); ws.onclose = e => { closed = e.code; };
    await new Promise(r => { ws.onopen = r; ws.onerror = r; });
    ws.send('ping'); await wait(400);
    ok('the session socket answers the keep-alive ping', got.includes('pong'), got);
    const d2 = await post('/api/login', { username: 'sara', password: 'sara-password' }), S2 = d2.cookie;
    for (let i = 0; i < 20 && closed == null; i++) await wait(150);
    ok('signing in on a second device signs the first one out at once (socket told and closed)',
      got.some(m => /"type":"logout","reason":"other-device"/.test(m)) && closed === 4001, { got, closed });
    const s1 = await get('/api/session', S1);
    ok('the first device\'s cookie stops working, with the reason; the second works', s1.status === 401 && s1.json.reason === 'other-device' &&
      (await get('/api/session', S2)).status === 200 && (await get('/', S1)).headers.get('location') === '/login?r=other-device');
    ok('a socket from another site is refused', (await new Promise(r => { const w = new WebSocket(base.replace('http', 'ws') + '/api/session/ws', { headers: { cookie: S2, origin: 'https://evil.example' } }); w.onopen = () => { w.close(); r(false); }; w.onerror = () => r(true); })));
    ok('a sign-in posted from another site is refused', (await post('/api/login', { username: 'sara', password: 'sara-password' }, null, { origin: 'https://evil.example' })).status === 403);
    for (let i = 0; i < 5; i++) await post('/api/login', { username: 'sara', password: 'wrong-password' });
    const locked = await post('/api/login', { username: 'sara', password: 'sara-password' });
    ok('five wrong passwords lock the account for a while, even with the right one', locked.status === 429, locked.json);
    ok('the admin sets a new password: the lock is lifted and every session ends', (await post('/api/admin/users/' + id, { password: 'sara-new-pass' }, A)).json.ok &&
      (await get('/api/session', S2)).status === 401 && (await post('/api/login', { username: 'sara', password: 'sara-new-pass' })).status === 200);
    await post('/api/admin/users/' + id, { expires: now() - 5 }, A);
    const ex = await post('/api/login', { username: 'sara', password: 'sara-new-pass' });
    ok('an expired account cannot sign in, and is told why', ex.status === 403 && ex.json.reason === 'expired', ex.json);
    await post('/api/admin/users/' + id, { expires: exp, disabled: true }, A);
    ok('a disabled account cannot sign in', (await post('/api/login', { username: 'sara', password: 'sara-new-pass' })).json.reason === 'disabled');
    await post('/api/admin/users/' + id, { disabled: false }, A);
    const ls = (await get('/api/admin/users/' + id + '/logins', A)).json.logins;
    ok('the sign-in history records successes and failures with the reason', ls.filter(l => l.ok).length >= 3 && ls.some(l => l.why === 'wrong password') && ls.some(l => l.why === 'expired'), ls.length);
    // a 1-day trial: generated name, 24 hours, marked as a trial; it can sign in
    const tr = (await post('/api/admin/users', { trial: true, password: 'trial-password-1' }, A)).json;
    ok('a 1-day trial gets a generated name and 24 hours of access', tr.ok && /^trial-\d{4}$/.test(tr.username) && Math.abs(tr.expires - now() - 86400) < 30 && tr.trial === true, tr);
    const tl = (await get('/api/admin/users?status=trial', A)).json;
    ok('trials have their own filter and count', tl.total === 1 && tl.users[0].trial === 1 && (await get('/api/admin/stats', A)).json.stats.trials === 1, tl.total);
    const tin = await post('/api/login', { username: tr.username, password: 'trial-password-1' }), T1 = tin.cookie;
    ok('the trial account signs in', tin.status === 200);
    ok('a trial becomes a paid account by unticking trial and extending it', (await post('/api/admin/users/' + tr.id, { trial: false, expires: now() + 30 * 86400 }, A)).json.ok &&
      (await get('/api/admin/users?status=trial', A)).json.total === 0);
    // the landing page's settings
    const bad = await post('/api/admin/settings', { whatsapp: 'abc' }, A);
    const site = await post('/api/admin/settings', { whatsapp: '+92 300 1234567', trial: true, plans: [{ name: 'Monthly', price: "Rs 3,000 $& $' $1", period: 'per month', features: ['Live chart'] }] }, A);
    ok('the admin sets the WhatsApp number and plans (a bad number is refused); a user cannot', bad.status === 400 && site.json.ok && site.json.site.whatsapp === '923001234567' &&
      (await get('/api/admin/settings', A)).json.site.plans[0].name === 'Monthly' && (await get('/api/admin/settings', T1)).status === 403);
    await wait(61000);   // the landing page's settings are cached for a minute per isolate
    const land = (await get('/')).text, meta = /<meta name="aurum-site" content="([^"]*)">/.exec(land);
    const siteMeta = meta && JSON.parse(meta[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&'));
    ok('the landing page carries the settings intact, "$" in a price included', siteMeta && siteMeta.whatsapp === '923001234567' && siteMeta.plans[0].price === "Rs 3,000 $& $' $1" &&
      (land.match(/<head>/g) || []).length === 1, siteMeta);
    const stats = (await get('/api/admin/stats', A)).json.stats;
    ok('admin stats count the accounts', stats.total === 3 && stats.active === 3, stats);
    ok('the admin cannot delete, disable or demote their own account', (await get('/api/admin/users/1', A, { method: 'DELETE' })).status === 400 &&
      (await post('/api/admin/users/1', { disabled: true }, A)).status === 400 && (await post('/api/admin/users/1', { role: 'user' }, A)).status === 400);

    // ---- in a browser: the open chart of the first device goes to sign-in ----
    const { chromium } = require('playwright');
    browser = await chromium.launch();
    const page = async () => {
      const c = await browser.newContext();
      await c.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: env.lw(), contentType: 'application/javascript' }));
      await c.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
      await c.route(/biquote\.io\/api\//, r => { const k = KEYS[new URL(r.request().url()).searchParams.get('interval')]; return r.fulfill({ json: k ? { bars: snap.candles[k] } : snap.quote, headers: { 'Access-Control-Allow-Origin': '*' } }); });
      await c.routeWebSocket(/biquote\.io/, () => {});
      const p = await c.newPage(); await p.goto(base + '/login');
      await p.fill('#user', 'sara'); await p.fill('#pass', 'sara-new-pass'); await p.click('#go'); await p.waitForURL(base + '/');
      return p;
    };
    const P1 = await page();
    await P1.waitForFunction(() => !document.getElementById('acct').hidden, null, { timeout: 15000 });
    await wait(500);
    const t0 = Date.now(); await page();
    const moved = await P1.waitForURL(/\/login\?r=other-device$/, { timeout: 10000 }).then(() => true, () => false);
    ok('in a browser: the first device\'s open chart goes to sign-in when the account signs in elsewhere', moved && /another device/.test(await P1.textContent('#msg')), { ms: Date.now() - t0, url: P1.url() });
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-dev.pid); } catch {}
    mock.close(); fs.rmSync(state, { recursive: true, force: true });
  }
  done();
  if (process.exitCode) console.log(log.slice(-2000));
})().catch(e => { console.error(e); process.exit(1); });
