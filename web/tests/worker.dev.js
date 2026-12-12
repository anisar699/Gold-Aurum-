// End-to-end check of the Cloudflare Worker under `wrangler dev` (local D1, local Durable Objects, local cron
// trigger) against a mock biquote. Downloads Wrangler through npx, so it is run on its own: npm run worker-dev
//  - nothing private without a session: / is the landing page, the chart and data need a session (401), unknown
//    paths 404; the landing page, the app manifest, service worker, icons and pictures are public
//  - the first admin is created once with the setup code; sign-in, wrong passwords lock the account for a while
//  - a scheduled run stores every timeframe; the API returns it newest first in biquote's shape, from the
//    ready-made snapshot row; the next run writes the new candle, closes the one before, and picks up a late
//    correction 10 candles back (in the table and in the snapshot); a forming candle the provider then drops is
//    closed, rebuilt from the 5m candles of its quarter hour; status is for admins
//  - the public demo: /demo (no provider address, same-origin framing) and /api/public/demo (recorded candles)
//  - accounts: created by the admin with an access date; one device at a time (the first device's session
//    socket is told to sign out, its cookie stops working); expired and disabled accounts cannot sign in;
//    a user cannot reach the admin API; cross-site posts are refused
//  - in a browser: the first device's open chart goes to the sign-in page when the account signs in elsewhere
//  - 1-day trials, the landing page's settings (support email, plans)
//  - USDT payments against stand-in Tron and BNB Smart Chain APIs: a new account by an exact TRC20 payment, a
//    renewal by an exact BEP20 payment, an underpaid transaction ID checked and approved by the admin, a used
//    transaction refused, a payment found by the cron run, and the whole checkout in a browser
//  - a customer changes their own password; the support email on the sign-in and chart pages; the admin's CSV backup
//  - a visitor's own free trial: Turnstile, email, one per network a day, signed in at once
//  - Help & Support: the page, the public status, the contact form, the admin's inbox, the legal page
//  - an admin's sign-in code by email; alerts (payment address changed, new admin); the sales dashboard; the watchdog
//  - partners (codes, links, discount, earnings); Refer & Earn: joining, the own-code refusal, the bonus counted once
//    the payment is confirmed and held 24 hours, withdrawal checks, the checkout's balance option, the admin's settings
//    and member tools, and the renewal-only session of an expired account
//  - push alerts: a device subscribes with its armed alerts, the minute's cron run finds the level reached in a fresh
//    minute candle and posts an encrypted, VAPID-signed message to a stand-in push service; the device decrypts it;
//    a subscription stops when the account signs in elsewhere
//  - the market brief: an admin has it written by a stand-in DeepSeek (by rules when DeepSeek fails); a customer
//    reads it without the admin note
//  - COT: the admin has the CFTC report fetched from a stand-in (three years, then the last weeks); a customer reads it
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
  let drop = null;   // on the third run: that forming candle gone from the answer, newer candles instead (per interval)
  // stand-ins for TronGrid and a BNB Smart Chain RPC: the test adds "payments" to these lists
  const TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', BEP = '0x' + 'ab'.repeat(20), USDT_BSC = '0x55d398326f99059ff775485246999027b3197955';
  const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const chain = { tron: [], logs: [], block: 1000 };
  // the CFTC report: 160 weeks to Tuesday 1 Dec 2026, newest first, in the API's own shape (strings)
  const dsCalls = [], cftcAsked = [], cftcWeeks = Array.from({ length: 160 }, (_, k) => ({ report_date_as_yyyy_mm_dd: new Date(Date.parse('2026-12-01T00:00:00Z') - k * 7 * 86400000).toISOString().slice(0, 10) + 'T00:00:00.000',
    open_interest_all: '350000', m_money_positions_long_all: String(120000 + (k % 30) * 1000), m_money_positions_short_all: String(28000 + k * 10), m_money_positions_spread: '33000',
    prod_merc_positions_long: '12000', prod_merc_positions_short: '13000', swap_positions_long_all: '25000', swap__positions_short_all: '196000',
    nonrept_positions_long_all: '40000', nonrept_positions_short_all: '20000' }));
  const indexNowSent = []; let indexNowBusy = 0;   // what the Worker told the stand-in IndexNow engines; how often the busy one refused
  const pushed = []; let pushHigh = 4000.5;   // the stand-in push service's messages; the minute high it serves
  // the site's push key for this run (the real one is a Worker secret)
  const vk = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']), vj = await crypto.subtle.exportKey('jwk', vk.privateKey);
  const VAPID = JSON.stringify({ kty: 'EC', crv: 'P-256', d: vj.d, x: vj.x, y: vj.y });
  const payTron = (units, txid) => chain.tron.push({ transaction_id: txid, token_info: { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', decimals: 6 }, block_timestamp: Date.now(), to: TRON, type: 'Transfer', value: String(units) });
  const payBsc = (units, txid, block) => chain.logs.push({ address: USDT_BSC, topics: [TRANSFER, '0x' + '0'.repeat(24) + '11'.repeat(20), '0x' + '0'.repeat(24) + BEP.slice(2)],
    data: '0x' + BigInt(units).toString(16).padStart(64, '0'), transactionHash: txid, blockNumber: '0x' + block.toString(16), logIndex: '0x0' });
  const mock = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x');
    r.setHeader('content-type', 'application/json');
    if (u.pathname.startsWith('/v1/accounts/')) {
      const addr = u.pathname.split('/')[3], min = +u.searchParams.get('min_timestamp') || 0;
      return r.end(JSON.stringify({ success: true, data: chain.tron.filter(t => t.to === addr && t.block_timestamp >= min).reverse() }));
    }
    if (u.pathname === '/bsc') {
      let body = ''; q.on('data', d => body += d); q.on('end', () => {
        const j = JSON.parse(body), p = j.params || [];
        let result = null;
        if (j.method === 'eth_blockNumber') result = '0x' + chain.block.toString(16);
        if (j.method === 'eth_getBlockByNumber' && p[0] === 'finalized') result = { number: '0x' + (chain.block - 2).toString(16) };
        if (j.method === 'eth_getLogs') { const f = p[0], lo = parseInt(f.fromBlock, 16), hi = parseInt(f.toBlock, 16);
          result = chain.logs.filter(l => l.topics[2] === f.topics[2].toLowerCase() && parseInt(l.blockNumber, 16) >= lo && parseInt(l.blockNumber, 16) <= hi); }
        if (j.method === 'eth_getTransactionReceipt') { const l = chain.logs.filter(x => x.transactionHash === p[0]); result = l.length ? { status: '0x1', blockNumber: l[0].blockNumber, logs: l } : null; }
        r.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result }));
      });
      return;
    }
    // a stand-in for the IndexNow engines: records each list of changed pages
    if (u.pathname === '/indexnow-busy') { indexNowBusy++; r.statusCode = 429; return r.end(''); }
    if (u.pathname === '/indexnow') {
      let body = ''; q.on('data', d => body += d); q.on('end', () => { indexNowSent.push(JSON.parse(body)); r.statusCode = 202; r.end(''); });
      return;
    }
    // a stand-in for Cloudflare Turnstile's siteverify: only the token "good-token" with the test secret passes
    if (u.pathname === '/turnstile') {
      let body = ''; q.on('data', d => body += d); q.on('end', () => { const f = new URLSearchParams(body);
        r.end(JSON.stringify({ success: f.get('secret') === 'test-secret' && f.get('response') === 'good-token', hostname: '127.0.0.1' })); });
      return;
    }
    // a stand-in for the CFTC's report API: the weeks newest first, as many as asked for
    if (u.pathname === '/cftc') {
      cftcAsked.push(u.searchParams.get('$limit') + ':' + u.searchParams.get('cftc_contract_market_code'));
      const n = Math.min(+u.searchParams.get('$limit') || 1, cftcWeeks.length);
      r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify(cftcWeeks.slice(0, n)));
    }
    // a stand-in for DeepSeek's chat completions: the first answer is "no balance", then a brief that quotes the price
    if (u.pathname === '/deepseek') {
      let body = ''; q.on('data', d => body += d); q.on('end', () => {
        const j = JSON.parse(body); dsCalls.push({ auth: q.headers.authorization, model: j.model, format: j.response_format && j.response_format.type });
        r.setHeader('content-type', 'application/json');
        if (dsCalls.length === 1) { r.statusCode = 402; return r.end(JSON.stringify({ error: { message: 'Insufficient Balance' } })); }
        const f = JSON.parse(j.messages[1].content.slice(j.messages[1].content.indexOf('\n') + 1)), p = f.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        r.end(JSON.stringify({ model: 'deepseek-flash', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({
          headline: 'Gold trades at ' + p, summary: 'Price is ' + p + ' in the ' + f.session + ' session.', watch: ['Price ' + p + ' against the day\'s range'] }) } }] }));
      });
      return;
    }
    // a stand-in push service: records what the Worker posts
    if (u.pathname.startsWith('/push/')) {
      const parts = []; q.on('data', d => parts.push(d)); q.on('end', () => {
        pushed.push({ id: u.pathname.slice(6), headers: q.headers, body: new Uint8Array(Buffer.concat(parts)) });
        r.statusCode = u.pathname === '/push/gone' ? 410 : 201; r.end('');
      });
      return;
    }
    // the push run's fresh minute candles (limit 10): the newest closed one reaches pushHigh
    if (u.searchParams.get('interval') === '1m' && u.searchParams.get('limit') === '10') {
      const t = Math.floor(Date.now() / 60000) * 60;
      const mb = Array.from({ length: 10 }, (_, k) => { const ts = t - k * 60, h = k === 1 ? pushHigh : 4000.5;
        return { openTime: new Date(ts * 1000).toISOString(), open: 4000, high: h, low: 3999.5, close: 4000.2, tickVolume: 5, isOpen: k === 0 }; });
      return r.end(JSON.stringify({ symbol: 'XAUUSD', interval: '1m', bars: mb }));
    }
    const k = KEYS[u.searchParams.get('interval')];
    if (!k) { r.statusCode = 404; return r.end('{}'); }
    const bars = snap.candles[k].slice();
    if (k === '15m' && fix) bars[fix.k] = { ...bars[fix.k], close: fix.close, high: Math.max(bars[fix.k].high, fix.close) };
    if (k === '15m' && extra) { bars[0] = { ...bars[0], isOpen: false }; bars.unshift(extra); }
    if (drop && drop[k]) { bars[0] = { ...bars[0], isOpen: false }; bars.unshift(...drop[k]); }
    r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ symbol: 'XAUUSD', interval: u.searchParams.get('interval'), bars }));
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  const port = 8790 + Math.floor(Math.random() * 100), base = 'http://127.0.0.1:' + port;
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'aurum-d1-'));
  // the site's wrangler.jsonc plus the notification email binding (send_email to a test address), which wrangler dev
  // simulates: each email it would send is logged with the path of a .eml file
  const conf = JSON.parse(fs.readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n'));
  conf.main = path.join(root, conf.main); conf.assets.directory = path.join(root, conf.assets.directory);
  conf.send_email = [{ name: 'NOTIFY', destination_address: 'owner@example.com' }];
  conf.vars = { ...conf.vars, NOTIFY_TO: 'owner@example.com' };
  const confFile = path.join(state, 'wrangler.test.json'); fs.writeFileSync(confFile, JSON.stringify(conf));
  const dev = spawn('npx', ['-y', 'wrangler@4.169.1', 'dev', '-c', confFile, '--port', String(port), '--ip', '127.0.0.1', '--test-scheduled', '--persist-to', state,
    '--var', 'BIQUOTE:http://127.0.0.1:' + mock.address().port + '/api', '--var', 'SETUP_TOKEN:' + SETUP,
    '--var', 'TRON_API:http://127.0.0.1:' + mock.address().port, '--var', 'BSC_RPC:http://127.0.0.1:' + mock.address().port + '/bsc',
    '--var', 'TURNSTILE_SECRET:test-secret', '--var', 'TURNSTILE_VERIFY:http://127.0.0.1:' + mock.address().port + '/turnstile',
    '--var', 'VAPID_PRIVATE:' + VAPID, '--var', 'PUSH_TEST_ORIGIN:http://127.0.0.1:' + mock.address().port,
    '--var', 'COT_SOURCE:http://127.0.0.1:' + mock.address().port + '/cftc',
    '--var', 'DEEPSEEK_API_KEY:sk-test-deepseek', '--var', 'DEEPSEEK_URL:http://127.0.0.1:' + mock.address().port + '/deepseek',
    '--var', 'INDEXNOW_URL:http://127.0.0.1:' + mock.address().port + '/indexnow-busy,http://127.0.0.1:' + mock.address().port + '/indexnow'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = ''; dev.stdout.on('data', d => log += d); dev.stderr.on('data', d => log += d);
  // the emails wrangler dev would have sent: it logs the .eml file of each one
  const emails = () => [...new Set([...log.matchAll(/(\/[^\s'"]+\.eml)/g)].map(m => m[1]))].filter(f => fs.existsSync(f)).map(f => fs.readFileSync(f, 'utf8'));
  const subjectOf = t => { const m = /^Subject: (.*)$/m.exec(t); if (!m) return ''; const e = /^=\?UTF-8\?B\?([^?]+)\?=$/.exec(m[1].trim()); return e ? Buffer.from(e[1], 'base64').toString() : m[1].trim(); };
  const bodyOf = t => Buffer.from((t.split('\r\n\r\n')[1] || '').replace(/\r\n/g, ''), 'base64').toString();
  const findMail = async (re, not) => { for (let i = 0; i < 25; i++) { const hit = emails().find(t => re.test(subjectOf(t)) && !(not && not.includes(t))); if (hit) return hit; await wait(300); } return null; };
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
    for (const [u, type] of [['/manifest.webmanifest', 'application/manifest+json'], ['/sw.js', ''], ['/icons/icon-192.png', 'image/png'],
      ['/img/chart-desktop.jpg', 'image/jpeg'], ['/img/chart-desktop.webp', 'image/webp'], ['/img/chart-phone.webp', 'image/webp'], ['/fonts/barlow-condensed-700-v13.woff2', 'font/woff2'], ['/offline.html', 'text/html']]) { const r = await fetch(base + u); pub[u] = r.status + ' ' + (r.headers.get('content-type') || ''); await r.arrayBuffer(); if (!(r.status === 200 && (r.headers.get('content-type') || '').startsWith(type))) pub.bad = true; }
    ok('the installable app\'s files are public, with the right types', !pub.bad && /javascript/.test(pub['/sw.js']), pub);
    const fontRes = await fetch(base + '/fonts/barlow-condensed-700-v13.woff2'), fontBytes = Buffer.from(await fontRes.arrayBuffer());
    ok('the landing page\'s heading font is served straight from the assets as a woff2, cached for a year, no sniffing', fontRes.status === 200 && fontBytes.slice(0, 4).toString() === 'wOF2' &&
      /max-age=31536000/.test(fontRes.headers.get('cache-control') || '') && /immutable/.test(fontRes.headers.get('cache-control') || '') && fontRes.headers.get('x-content-type-options') === 'nosniff' &&
      (await get('/fonts/nope.woff2')).status === 404 && (await get('/fonts/../app.html')).status === 404,
      { status: fontRes.status, cc: fontRes.headers.get('cache-control'), len: fontBytes.length });
    const oldPerf = await get('/performance'), perfApi = await get('/api/public/perf');
    ok('the removed performance page sends its old links home; its data is gone', oldPerf.status === 301 && oldPerf.headers.get('location') === '/' && perfApi.status === 401, { page: oldPerf.status, api: perfApi.status });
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
    // an admin signs in with the password, then the 6-digit code emailed to the owner
    const adm1 = await post('/api/login', { username: 'boss', password: 'boss-password-1' });
    const codeMail = await findMail(/^Admin sign-in code: \d{6}$/), theCode = codeMail ? /(\d{6})/.exec(subjectOf(codeMail))[1] : '';
    const wrongCode = await post('/api/login/code', { challenge: adm1.json && adm1.json.challenge, code: theCode === '000000' ? '111111' : '000000' });
    const adm = await post('/api/login/code', { challenge: adm1.json && adm1.json.challenge, code: theCode });
    let A = adm.cookie;   // replaced below once the admin changes their own password (site audit 12 Dec 2026 #8)
    const reuse = await post('/api/login/code', { challenge: adm1.json && adm1.json.challenge, code: theCode });
    ok('an admin sign-in needs the 6-digit code emailed to the owner: the password alone gives no session, a wrong code is refused, a code works once',
      adm1.status === 202 && adm1.json.code === true && !adm1.cookie && adm1.json.sentTo === 'ow…@example.com' && /^To: <owner@example\.com>/m.test(codeMail || '') &&
      wrongCode.status === 401 && adm.status === 200 && !!A && reuse.status === 410, { adm1: adm1.json, wrong: wrongCode.json, adm: adm.json, reuse: reuse.status });
    ok('the admin signs in: an HttpOnly session cookie', adm.status === 200 && /^aurum_session=1\./.test(A) && /HttpOnly/.test(adm.headers.get('set-cookie') || ''), adm.json);
    // an admin may be signed in on several devices (the owner's phone and laptop); everyone else keeps one
    {
      const wsA = new WebSocket(base.replace('http', 'ws') + '/api/session/ws', { headers: { cookie: A, origin: base } });
      const gotA = []; let closedA = null;
      wsA.onmessage = e => gotA.push(String(e.data)); wsA.onclose = e => { closedA = e.code; };
      await new Promise(r => { wsA.onopen = r; wsA.onerror = r; });
      const seen = emails().slice();
      const p1 = await post('/api/login', { username: 'boss', password: 'boss-password-1' });
      const m2 = await findMail(/^Admin sign-in code: \d{6}$/, seen), c2 = m2 ? /(\d{6})/.exec(subjectOf(m2))[1] : '';
      const second = await post('/api/login/code', { challenge: p1.json && p1.json.challenge, code: c2 }), A2 = second.cookie;
      await wait(600);
      ok('an admin signing in on a second device does not sign the first out: both cookies work, the first page is not closed',
        second.status === 200 && !!A2 && A2 !== A && (await get('/api/session', A)).status === 200 && (await get('/api/session', A2)).status === 200 &&
        (await get('/api/admin/users', A)).status === 200 && (await get('/api/admin/users', A2)).status === 200 && closedA == null && !gotA.some(m => /logout/.test(m)), { gotA, closedA });
      const out2 = await post('/api/logout', {}, A2);
      ok('signing out on one admin device ends that device only', out2.status === 200 && (await get('/api/session', A2)).status === 401 && (await get('/api/session', A)).status === 200 && closedA == null);
      const seen3 = emails().slice();
      const p3 = await post('/api/login', { username: 'boss', password: 'boss-password-1' });
      const m3 = await findMail(/^Admin sign-in code: \d{6}$/, seen3), c3 = m3 ? /(\d{6})/.exec(subjectOf(m3))[1] : '';
      const third = await post('/api/login/code', { challenge: p3.json && p3.json.challenge, code: c3 }), A3 = third.cookie;
      ok('a third sign-in works beside the first', third.status === 200 && (await get('/api/session', A3)).status === 200 && (await get('/api/session', A)).status === 200);
      // site audit 12 Dec 2026 #8: an admin who changes their own password is signed out everywhere else; the device
      // that changed it carries on with a new session. Both ways in: the account page and the admin page's own row.
      const ch = await post('/api/account/password', { current: 'boss-password-1', password: 'boss-password-2' }, A3), A4 = ch.cookie;
      await wait(600);
      ok('site audit 12 Dec #8: an admin\'s own password change (account page) ends the other devices\' sessions and their open pages; this device gets a new session',
        ch.status === 200 && /^aurum_session=1\./.test(A4 || '') && A4 !== A3 && (await get('/api/session', A4)).status === 200 && (await get('/api/admin/users', A4)).status === 200 &&
        (await get('/api/session', A)).status === 401 && (await get('/api/session', A3)).status === 401 && gotA.some(m => /logout/.test(m)),
        { ch: ch.json, gotA, closedA });
      const seen5 = emails().slice();
      const p5 = await post('/api/login', { username: 'boss', password: 'boss-password-2' });
      const m5c = await findMail(/^Admin sign-in code: \d{6}$/, seen5), c5 = m5c ? /(\d{6})/.exec(subjectOf(m5c))[1] : '';
      const A5 = (await post('/api/login/code', { challenge: p5.json && p5.json.challenge, code: c5 })).cookie;
      const bossRow = (((await get('/api/admin/users?q=boss', A4)).json || {}).users || []).find(u => u.username === 'boss'), bossId = bossRow ? bossRow.id : 0;
      const ed = await post('/api/admin/users/' + bossId, { password: 'boss-password-1' }, A4), A6 = ed.cookie;
      ok('site audit 12 Dec #8: the same through the admin page\'s own row: the other device (signed in after the first change) is signed out, this one carries on',
        !!A5 && ed.status === 200 && /^aurum_session=1\./.test(A6 || '') && (await get('/api/session', A6)).status === 200 && (await get('/api/session', A5)).status === 401 &&
        (await get('/api/session', A4)).status === 401 && (await post('/api/login', { username: 'boss', password: 'boss-password-2' })).status === 401, ed.json);
      A = A6;
      wsA.close();
    }
    ok('a bad timeframe is a 400; near-miss API paths are 404', (await get('/api/history?tf=2h', A)).status === 400 &&
      (await get('/api/historyX?tf=15m', A)).status === 404 && (await get('/api/history/other', A)).status === 404);

    // ---- candle history ----
    await get('/__scheduled?cron=*/15+*+*+*+*');
    let h; for (let i = 0; i < 30; i++) { h = (await get('/api/history?tf=15m', A)).json; if (h && h.bars && h.bars.length) break; await wait(500); }
    ok('a scheduled run stores the 15m window, newest first (served from the snapshot row)', h.bars.length === snap.candles['15m'].length && Date.parse(h.bars[0].openTime) > Date.parse(h.bars[1].openTime), h.bars.length);
    // the public demo: the real chart on recorded candles. /demo is a public page with no price-provider address;
    // /api/public/demo serves the stored candles assembled from the snapshot rows.
    const dpage = await get('/demo'), ddata = (await get('/api/public/demo')).json;
    ok('the demo page is public (no session) and carries no price-provider address or account; its data has candles per timeframe and no live connection',
      dpage.status === 200 && /text\/html/.test(dpage.headers.get('content-type') || '') && /<!--DEMOPAGE-->/.test(dpage.text) && !/biquote\.io|wss:/.test(dpage.text) &&
      dpage.headers.get('x-frame-options') === 'SAMEORIGIN' && ddata && ddata.candles && Array.isArray(ddata.candles['15m']) && ddata.candles['15m'].length > 0 &&
      ddata.quote && typeof ddata.quote.mid === 'number', { page: dpage.status, xfo: dpage.headers.get('x-frame-options'), tfs: ddata && ddata.candles && Object.keys(ddata.candles) });
    const c1 = ddata.candles['1m'] && ddata.candles['1m'][0];
    ok('the demo data names its times apart (audit C5): when it was built, each timeframe\'s newest candle, and a quote that is the newest minute candle\'s close at that candle\'s close time, estimated, with no bid, ask or spread',
      typeof ddata.builtAt === 'number' && !('fetchedAt' in ddata) && ddata.last && ddata.last['15m'] === Date.parse(ddata.candles['15m'][0].openTime) / 1000 &&
      c1 && ddata.quote.mid === +c1.close && Date.parse(ddata.quote.timestamp) === Date.parse(c1.openTime) + 60000 && ddata.quote.estimated === true && ddata.quote.from === '1m' &&
      !('bid' in ddata.quote) && !('ask' in ddata.quote) && !('spread' in ddata.quote), { builtAt: ddata.builtAt, last: ddata.last, quote: ddata.quote });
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
    // 6 Dec: biquote dropped forming candles before they closed, and they stayed open in the table. The third run's
    // answer has a newer 15m candle and no longer the forming one; the 5m answer has that quarter hour's candles
    const L = last.close, at = k => new Date(Date.parse(t) + k * 300000).toISOString(), next = at(3);
    const m5 = (k, o, h, l, c, v, isOpen) => ({ openTime: at(k), open: L + o, high: L + h, low: L + l, close: L + c, tickVolume: v, isOpen });
    drop = { '5m': [m5(3, 0.75, 1, 0.5, 0.9, 2, true), m5(2, 2.5, 2.8, -1.5, 0.75, 6, false), m5(1, 1, 3, 0.5, 2.5, 5, false), m5(0, 0, 1.5, -0.5, 1, 4, false)],
      '15m': [m5(3, 0.75, 1, 0.5, 0.9, 2, true)] };
    extra = null;
    await get('/__scheduled?cron=*/15+*+*+*+*');
    let h3, gone; for (let i = 0; i < 30; i++) { h3 = (await get('/api/history?tf=15m&limit=5000', A)).json; gone = h3.bars.find(b => b.openTime === t); if (gone && !gone.isOpen) break; await wait(500); }
    const near = (a, b) => Math.abs(a - b) < 1e-9;
    ok('a forming candle the provider dropped is closed by the next run, rebuilt from the 5m candles of its quarter hour: its open, the highest high (5m), the lowest low (5m), the last close, the ticks summed',
      gone && !gone.isOpen && near(gone.open, L) && near(gone.high, L + 3) && near(gone.low, L - 1.5) && near(gone.close, L + 0.75) && gone.tickVolume === 15 &&
      h3.bars[0].openTime === next && h3.bars[0].isOpen === true && h3.bars.length === h2.bars.length + 1, { gone, newest: h3.bars[0] });
    await wait(61000);   // the snapshot row is cached for a minute per isolate
    const s2 = (await get('/api/history?tf=15m', A)).json, fs2 = s2.bars.find(b => b.openTime === fixedT);
    ok('the snapshot row follows the runs: the new candle forming, the dropped one closed and rebuilt, the one before closed, the correction',
      s2.bars[0].openTime === next && s2.bars[0].isOpen && s2.bars[1].openTime === t && !s2.bars[1].isOpen && near(s2.bars[1].close, L + 0.75) && !s2.bars[2].isOpen &&
      fs2 && Math.abs(fs2.close - fix.close) < 1e-9, s2.bars.slice(0, 3));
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
    const big = await post('/api/login', { username: 'sara', password: 'p'.repeat(5000) });
    ok('security review #9: a request body over its limit is refused (413) before it is read', big.status === 413, big.status);
    ok('security review #5: local http (wrangler dev) is served as it is, without the HTTPS-only header', !(await get('/login')).headers.get('strict-transport-security'));
    for (let i = 0; i < 5; i++) await post('/api/login', { username: 'sara', password: 'wrong-password' });
    const locked = await post('/api/login', { username: 'sara', password: 'sara-password' });
    ok('five wrong passwords lock the account for a while, even with the right one', locked.status === 429, locked.json);
    // security review 2026-12-08 #2: wrong passwords sent all at once are counted one by one, before the check
    const bu = (await post('/api/admin/users', { username: 'burst', password: 'burst-password', expires: exp }, A)).json;
    const burst = await Promise.all(Array.from({ length: 7 }, () => post('/api/login', { username: 'burst', password: 'wrong-password' })));
    const buLog = (await get('/api/admin/users/' + bu.id + '/logins', A)).json.logins;
    ok('security review #2: of 7 wrong passwords sent at once, only 5 are checked; the 5th locks the account and the rest are refused unchecked',
      burst.filter(r => r.status === 401).length === 4 && burst.filter(r => r.status === 429).length === 3 && buLog.filter(l => l.why === 'wrong password').length === 5,
      { st: burst.map(r => r.status), n: buLog.length });
    ok('the admin sets a new password: the lock is lifted and every session ends', (await post('/api/admin/users/' + id, { password: 'sara-new-pass' }, A)).json.ok &&
      (await get('/api/session', S2)).status === 401 && (await post('/api/login', { username: 'sara', password: 'sara-new-pass' })).status === 200);
    // security review #10: an account the admin ends is signed out, so extending it again does not bring its old cookie back
    const S3 = (await post('/api/login', { username: 'sara', password: 'sara-new-pass' })).cookie, s3Before = (await get('/api/session', S3)).status;
    await post('/api/admin/users/' + id, { expires: now() - 5 }, A);
    await post('/api/admin/users/' + id, { expires: exp }, A);
    ok('security review #10: an account the admin set to expired stays signed out when extended again', s3Before === 200 && (await get('/api/session', S3)).status === 401, s3Before);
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
    const bad = await post('/api/admin/settings', { support: 'not an email' }, A);
    const badAddr = await post('/api/admin/settings', { plans: [{ name: 'Pro', price: '$10', usd: 10, days: 30 }], pay: { enabled: true, trc20: TRON.slice(0, -1) + 'u' } }, A);
    ok('a TRC20 address that fails its checksum is refused', badAddr.status === 400 && /checksum/.test(badAddr.json.error), badAddr.json);
    const site = await post('/api/admin/settings', { whatsapp: '+92 300 1234567', support: 'help@example.com', trial: true, plans: [{ name: 'Monthly', price: "Rs 3,000 $& $' $1", period: 'per month', features: ['Live chart'], usd: 10, days: 30 }],
      pay: { enabled: true, trc20: TRON, bep20: BEP } }, A);
    const addrMail = await findMail(/^USDT receiving address changed$/);
    ok('changing the USDT receiving addresses emails the owner with the old and new address', !!addrMail && new RegExp('TRC20: \\(none\\) → ' + TRON).test(bodyOf(addrMail || '')), addrMail && bodyOf(addrMail));
    ok('the admin sets the support email and plans (a bad address is refused, a WhatsApp number is no longer kept); a user cannot', bad.status === 400 && site.json.ok &&
      site.json.site.support === 'help@example.com' && !('whatsapp' in site.json.site) &&
      (await get('/api/admin/settings', A)).json.site.plans[0].name === 'Monthly' && (await get('/api/admin/settings', T1)).status === 403);
    // ---- the setup backtest: the stored candles and the published result (admin only) ----
    const bars = await get('/api/admin/bars?tf=5m', A);
    ok('the stored candle archive is the admin\'s only, newest first, closed candles only', bars.status === 200 && Array.isArray(bars.json.rows) && (await get('/api/admin/bars?tf=5m', T1)).status === 403 &&
      (await get('/api/admin/bars?tf=7m', A)).status === 400 && bars.json.rows.every((r, i, a) => r.length === 5 && (!i || a[i - 1][0] > r[0])), { n: bars.json.rows && bars.json.rows.length });
    const vt = Math.floor(Date.now() / 1000), vbody = { source: 'stored', label: 'Stored candles', from: vt - 400 * 86400, to: vt - 3600, split: vt - 120 * 86400, candles: 90000, data: '0a1b2c3d', rules: '2026-12-07',
      rows: [{ type: 'A', mode: 'scalp', n20: 240, n30: 230, exp20: 0.2, exp30: 0.1, pass: false }, { type: 'B', mode: 'scalp', n20: 50, n30: 50, exp20: 0.5, exp30: 0.4, pass: true }] };
    const vodd = await post('/api/admin/validation', { ...vbody, candles: 1 }, A);
    ok('an impossible summary (230 trades from one candle) is refused (chart audit TA8)', vodd.status === 400 && /candle count/.test(vodd.json.error), vodd.json);
    const vbad = await post('/api/admin/validation', { ...vbody, rows: [] }, A), vuser = await post('/api/admin/validation', vbody, T1);
    const vok = await post('/api/admin/validation', vbody, A);
    ok('the admin publishes a backtest result; the Worker decides pass (A: 230 trades, +0.1R) and fail (B: 50 trades); a bad one and a customer are refused',
      vok.json.ok && vok.json.validation.rows.map(r => r.pass).join() === 'true,false' && vbad.status === 400 && vuser.status === 403 && (await get('/api/admin/validation', A)).json.validation.rows.length === 2, vok.json);
    const appMeta = /<meta name="aurum-site" content="([^"]*)">/.exec((await get('/', T1)).text), appSite = appMeta && JSON.parse(appMeta[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&'));
    ok('a signed-in chart gets the published result in its page data', appSite && appSite.validation && appSite.validation.rows[0].type === 'A' && appSite.validation.rows[0].pass === true, appSite);
    const vdel = await get('/api/admin/validation', A, { method: 'DELETE' });
    ok('the admin can withdraw it', vdel.json.ok && (await get('/api/admin/validation', A)).json.validation === null);

    await wait(61000);   // the landing page's settings are cached for a minute per isolate
    const land = (await get('/')).text, meta = /<meta name="aurum-site" content="([^"]*)">/.exec(land);
    const siteMeta = meta && JSON.parse(meta[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&'));
    ok('the landing page carries the settings intact, "$" in a price included', siteMeta && siteMeta.support === 'help@example.com' && !('whatsapp' in siteMeta) && siteMeta.plans[0].price === "Rs 3,000 $& $' $1" &&
      (land.match(/<head>/g) || []).length === 1, siteMeta);
    // GEO: the prices are in the page's HTML for readers that run no script, written by the Worker from the same settings
    const ldAll = [...land.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => { try { return JSON.parse(m[1]); } catch { return null; } });
    const appLd = ldAll.find(x => x && x['@type'] === 'WebApplication');
    ok('GEO: the landing page\'s HTML has the plan card ("$" kept), the USDT line, the price answer and the product data with the plan and the trial as offers; its script still matches the CSP',
      land.includes('<h3>Monthly</h3><div class="price">Rs 3,000 $&amp; $\' $1</div><div class="per">per month</div>') && land.includes('href="/pay?plan=0">Pay 10 USDT') &&
      land.includes('<p id="faqPrice">Monthly: Rs 3,000 $&amp; $\' $1 per month. Paid in USDT on TRC20 or BEP20. A free 1-day trial needs no payment.</p>') &&
      /id="plansSub">One account, one device at a time\. Pay with USDT/.test(land) && appLd && appLd.offers.map(o => o.name + ':' + o.price + ':' + o.url).join() ===
        'Monthly:10:https://xauusdterminal.com/pay?plan=0,Free 1-day trial:0:https://xauusdterminal.com/trial' &&
      ldAll.length === 2 && ldAll[0]['@graph'][0]['@type'] === 'Organization', { app: appLd, n: ldAll.length });
    ok('the public pages say which networks are on, but not the addresses', siteMeta.pay && siteMeta.pay.enabled && siteMeta.pay.nets.join() === 'trc20,bep20' && !land.includes(TRON) && !land.includes(BEP) &&
      (await get('/pay')).status === 200);

    // ---- USDT payments ----
    const payOrder = async (body, cookie) => { const r = await post('/api/pay/order', { plan: 0, turnstile: 'good-token', ...body }, cookie); return r; };
    const noTs = await post('/api/pay/order', { plan: 0, net: 'trc20', kind: 'new', username: 'tsuser', password: 'tsuser-pass-1' });
    const badTs = await payOrder({ net: 'trc20', kind: 'new', username: 'tsuser', password: 'tsuser-pass-1', turnstile: 'bad-token' });
    ok('an order needs a passed Turnstile check (none, or a failed one, is refused); the checkout page gets the site key',
      noTs.status === 403 && noTs.json.turnstile === true && badTs.status === 403 && /&quot;turnstile&quot;:&quot;0x4AAAAAAGcPyg2SobGYJUYj&quot;/.test((await get('/pay')).text), { noTs: noTs.json, badTs: badTs.json });
    const payStat = async id => (await get('/api/pay/order/' + id)).json.order;
    const tronUnits = a => BigInt(Math.round(parseFloat(a) * 1e6)), bscUnits = a => BigInt(Math.round(parseFloat(a) * 1e4)) * 10n ** 14n;
    const po1 = await payOrder({ net: 'trc20', kind: 'new', username: 'cust1', password: 'cust1-password', contact: 'cust1@example.com' });
    ok('a new-account order gets a unique amount (plan price + under 10 cents) and our TRC20 address', po1.json.ok && /^[A-Za-z0-9_-]{22}$/.test(po1.json.id), po1.json);
    const ps1 = await payStat(po1.json.id);
    ok('the order page sees the amount, address and timer', ps1.status === 'pending' && /^10\.0\d{3}$/.test(ps1.amount) && ps1.address === TRON && ps1.closes - ps1.created === 3600 && !('pass' in ps1), ps1);
    ok('the same username cannot be ordered twice, nor an existing one', (await payOrder({ net: 'trc20', kind: 'new', username: 'cust1', password: 'cust1-password' })).status === 409 &&
      (await payOrder({ net: 'trc20', kind: 'new', username: 'boss', password: 'cust1-password' })).status === 409);
    const rnNo = await payOrder({ net: 'trc20', kind: 'renew', username: 'nobody1' }), rnAdmin = await payOrder({ net: 'trc20', kind: 'renew', username: 'boss' });
    ok('a renewal of a missing account and of an account without an end date (the admin) get the same answer', rnNo.status === 404 && rnAdmin.status === 404 && rnNo.json.error === rnAdmin.json.error, { rnNo: rnNo.json, rnAdmin: rnAdmin.json });
    ok('a renewal needs an existing account; a short password is refused; payments need same-origin JSON', (await payOrder({ net: 'trc20', kind: 'renew', username: 'nobody1' })).status === 404 &&
      (await payOrder({ net: 'trc20', kind: 'new', username: 'cust9', password: 'short' })).status === 400 &&
      (await post('/api/pay/order', { plan: 0, net: 'trc20', kind: 'new', username: 'cust8', password: 'cust8-password' }, null, { origin: 'https://evil.example' })).status === 403);
    payTron(tronUnits(ps1.amount), 'a1'.repeat(32));
    await wait(16000);   // each isolate asks the chain at most every 15 s
    const pp1 = await payStat(po1.json.id);
    const pl1 = await post('/api/login', { username: 'cust1', password: 'cust1-password' });
    ok('an exact TRC20 payment is found: the account exists with the chosen password and 30 days of access', pp1.status === 'paid' && Math.abs(pp1.accessTo - now() - 30 * 86400) < 60 &&
      pl1.status === 200 && /tronscan/.test(pp1.explorer), pp1);
    const cu = (await get('/api/admin/users?q=cust1', A)).json.users[0];
    ok('the admin\'s account list shows how it was bought and the customer\'s contact', /^paid Monthly · TRC20 10\.0\d{0,3} USDT · cust1@example\.com$/.test(cu.note), cu.note);
    // renewal by BEP20
    const po2 = await payOrder({ net: 'bep20', kind: 'renew', username: 'cust1' });
    const ps2 = await payStat(po2.json.id);
    payBsc(bscUnits(ps2.amount), '0x' + 'b2'.repeat(32), 1002); chain.block = 1030;
    await wait(16000);
    const pp2 = await payStat(po2.json.id);
    ok('an exact BEP20 payment renews the account: 30 more days on top of the current end', pp2.status === 'paid' && Math.abs(pp2.accessTo - pp1.accessTo - 30 * 86400) < 5 && /bscscan/.test(pp2.explorer), { pp1: pp1.accessTo, pp2: pp2.accessTo });
    // an exchange took its fee: the customer pastes the transaction ID
    const po3 = await payOrder({ net: 'trc20', kind: 'new', username: 'cust2', password: 'cust2-password' });
    payTron(9500000n, 'c3'.repeat(32));
    const pt3 = await post('/api/pay/order/' + po3.json.id + '/txid', { txid: 'C3'.repeat(32) });
    ok('a transaction ID paying less than the plan goes to the admin to check', pt3.json.ok && pt3.json.order.status === 'review' && pt3.json.order.received === '9.5', pt3.json);
    // someone else pastes the same transaction into their order: that claim joins the admin's check too
    const po3b = await payOrder({ net: 'trc20', kind: 'new', username: 'cust2b', password: 'cust2b-password' });
    const pd = await post('/api/pay/order/' + po3b.json.id + '/txid', { txid: 'c3'.repeat(32) });
    ok('a second claim on a transaction under review goes to the admin as well (both claims visible)', pd.json.ok && pd.json.order.status === 'review', pd.json);
    const pol = (await get('/api/admin/orders?status=review', A)).json;
    ok('the admin sees them among the orders to check; a user cannot see orders', pol.orders.length === 2 && pol.orders.some(o => o.username === 'cust2' && /received 9\.5/.test(o.note)) &&
      pol.orders.some(o => o.username === 'cust2b' && /claims the same transaction as order/.test(o.note)) && (await get('/api/admin/orders', T1)).status === 403, pol.orders);
    const pap = await post('/api/admin/orders/' + po3.json.id, { action: 'approve' }, A);
    ok('the admin approves it: the account is created with the customer\'s password', pap.json.ok && (await post('/api/login', { username: 'cust2', password: 'cust2-password' })).status === 200, pap.json);
    ok('the admin cancels the other claim; a paid order cannot be cancelled', (await post('/api/admin/orders/' + po3b.json.id, { action: 'cancel' }, A)).status === 200 &&
      (await post('/api/admin/orders/' + po3.json.id, { action: 'cancel' }, A)).status === 409);
    const po4 = await payOrder({ net: 'trc20', kind: 'new', username: 'cust3', password: 'cust3-password' });
    ok('a transaction already used for an order is refused; a malformed ID too', (await post('/api/pay/order/' + po4.json.id + '/txid', { txid: 'c3'.repeat(32) })).status === 409 &&
      (await post('/api/pay/order/' + po4.json.id + '/txid', { txid: '0x' + 'c3'.repeat(32) })).status === 400);
    const pt4 = await post('/api/pay/order/' + po4.json.id + '/txid', { txid: 'd4'.repeat(32) });
    ok('a transaction ID with no payment to our address is not accepted', pt4.status === 404, pt4.json);
    // someone pastes another customer's payment (visible on the chain) into their own order: it goes to its owner
    const po5 = await payOrder({ net: 'trc20', kind: 'new', username: 'grabber', password: 'grabber-password' });
    const po6 = await payOrder({ net: 'trc20', kind: 'new', username: 'cust5', password: 'cust5-password' });
    const ps6 = (await get('/api/admin/orders?status=pending', A)).json.orders.find(o => o.username === 'cust5');
    payTron(tronUnits(ps6.amount), 'a7'.repeat(32));
    const pt5 = await post('/api/pay/order/' + po5.json.id + '/txid', { txid: 'a7'.repeat(32) });
    const own6 = (await get('/api/admin/orders?status=paid', A)).json.orders.find(o => o.username === 'cust5'), mine5 = (await get('/api/admin/orders?status=pending', A)).json.orders.find(o => o.username === 'grabber');
    ok('a transaction bringing exactly another order\'s amount cannot be claimed for a different order: it pays its own order',
      pt5.status === 409 && /another order/.test(pt5.json.error) && own6 && mine5 && po6.json.ok && (await post('/api/login', { username: 'cust5', password: 'cust5-password' })).status === 200, { pt5: pt5.json, own6, mine5 });
    // nobody watching: the cron run finds the payment
    const ps4 = await payStat(po4.json.id);
    payTron(tronUnits(ps4.amount), 'e5'.repeat(32));
    await get('/__scheduled?cron=*/15+*+*+*+*');
    let cronPaid = false;
    for (let i = 0; i < 30 && !cronPaid; i++) { await wait(1000); cronPaid = (await get('/api/admin/orders?status=paid', A)).json.orders.some(o => o.username === 'cust3'); }
    ok('the cron run applies a payment while nobody has the order page open', cronPaid);
    // ---- the customer's own password, the support email, the backup ----
    const pwu = await post('/api/admin/users', { username: 'pwuser', password: 'pwuser-pass-1', expires: now() + 86400 }, A);
    const PW = (await post('/api/login', { username: 'pwuser', password: 'pwuser-pass-1' })).cookie;
    const chart = (await get('/', PW)).text, loginPage = (await get('/login')).text;
    ok('the chart and the sign-in page carry the support email the admin set (the chart also whether Refer & Earn is open)',
      /<meta name="aurum-site" content="\{&quot;support&quot;:&quot;help@example\.com&quot;,&quot;refer&quot;:true\}">/.test(chart) &&
      /<meta name="aurum-site" content="\{&quot;support&quot;:&quot;help@example\.com&quot;\}">/.test(loginPage));
    const pwWrong = await post('/api/account/password', { current: 'not-it-1234', password: 'pwuser-pass-2' }, PW);
    const pwShort = await post('/api/account/password', { current: 'pwuser-pass-1', password: 'short' }, PW);
    const pwEvil = await post('/api/account/password', { current: 'pwuser-pass-1', password: 'pwuser-pass-2' }, PW, { origin: 'https://evil.example' });
    const pwAnon = await post('/api/account/password', { current: 'pwuser-pass-1', password: 'pwuser-pass-2' });
    const pwOk = await post('/api/account/password', { current: 'pwuser-pass-1', password: 'pwuser-pass-2' }, PW);
    ok('a customer changes their own password: the current one is checked; a short one, another site and no session are refused; the session stays signed in',
      pwWrong.status === 403 && pwShort.status === 400 && pwEvil.status === 403 && pwAnon.status === 401 && pwOk.status === 200 && (await get('/api/session', PW)).status === 200 &&
      !pwOk.headers.get('set-cookie'),   // a customer keeps the one session (site audit 12 Dec 2026 #8 changes admins only)
      { pwWrong: pwWrong.json, pwShort: pwShort.json, pwOk: pwOk.json });
    ok('after the change only the new password signs in', (await post('/api/login', { username: 'pwuser', password: 'pwuser-pass-1' })).status === 401 &&
      (await post('/api/login', { username: 'pwuser', password: 'pwuser-pass-2' })).status === 200);
    const pwHist = (await get('/api/admin/users/' + pwu.json.id + '/logins', A)).json.logins.map(l => l.why || '');
    ok('the admin sees the change and the wrong try in the sign-in history', pwHist.includes('changed the password') && pwHist.includes('wrong current password'), pwHist);
    await get('/api/admin/users/' + pwu.json.id, A, { method: 'DELETE' });
    const exU = await get('/api/admin/export/users.csv', A), exO = await get('/api/admin/export/orders.csv', A);
    // (text() drops the UTF-8 mark that makes Excel read the file as UTF-8: the raw bytes have it)
    const bom = [...new Uint8Array(await (await fetch(base + '/api/admin/export/users.csv', { headers: { cookie: A } })).arrayBuffer()).slice(0, 3)].join();
    ok('the admin downloads the accounts and the USDT orders as CSV files, without password hashes',
      exU.status === 200 && /text\/csv/.test(exU.headers.get('content-type')) && /attachment; filename="xauusd-terminal-accounts-\d{4}-\d\d-\d\d\.csv"/.test(exU.headers.get('content-disposition')) &&
      bom === '239,187,191' && /^id,username,role,status/.test(exU.text) && /\r\n\d+,boss,admin,active,no expiry/.test(exU.text) && /,cust1,user,active,/.test(exU.text) && !/pbkdf2/.test(exU.text) &&
      exO.status === 200 && /^created,order_id/.test(exO.text) && /,cust1,cust1@example\.com,Monthly,10,30,TRC20,/.test(exO.text) && !/pbkdf2/.test(exO.text),
      { bom, u: exU.text.slice(0, 300), o: exO.text.slice(0, 300) });
    ok('a user or a visitor cannot download the backup', (await get('/api/admin/export/users.csv', T1)).status === 403 && (await get('/api/admin/export/orders.csv')).status === 401);
    const stats = (await get('/api/admin/stats', A)).json.stats;
    ok('admin stats count the accounts (the four bought with USDT included, and the one from the burst check)', stats.total === 8 && stats.active === 8, stats);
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

    // ---- in a browser: the USDT checkout from the plan to the ready account ----
    const cctx = await browser.newContext({ viewport: { width: 420, height: 900 } }), cpg = await cctx.newPage(), perr = [];
    cpg.on('pageerror', e => perr.push(e.message));
    await cctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await cctx.route(/challenges\.cloudflare\.com\/turnstile/, r => r.fulfill({ contentType: 'application/javascript',
      body: 'window.turnstile={render:function(el,o){setTimeout(function(){o.callback("good-token")},50);return "w1"},reset:function(){}};window.onTurnstileReady&&window.onTurnstileReady();' }));
    await cctx.route(/qrcode-generator/, r => r.fulfill({ contentType: 'application/javascript', body: 'window.qrcode=function(){return{addData:function(){},make:function(){},createDataURL:function(){return "data:image/gif;base64,R0lGODlhAQABAAAAACw="}}}' }));
    await cpg.goto(base + '/pay');
    await cpg.fill('#user', 'webbuyer'); await cpg.fill('#pass', 'webbuyer-pass'); await cpg.fill('#pass2', 'webbuyer-pass');
    await cpg.click('#go');
    await cpg.waitForFunction(() => /^10\.0\d{3}$/.test(document.getElementById('oAmount').textContent), null, { timeout: 10000 });
    const shown = await cpg.evaluate(() => ({ amount: document.getElementById('oAmount').textContent, addr: document.getElementById('oAddr').textContent, url: location.pathname, timer: document.getElementById('oTimer').textContent }));
    payTron(tronUnits(shown.amount), 'f6'.repeat(32));
    // the page asks again every 15 s by itself (and the button asks at once): the account appears without a reload
    const ready = await cpg.waitForFunction(() => !document.getElementById('paidBox').hidden && /ready/.test(document.getElementById('paidTitle').textContent), null, { timeout: 45000 }).then(() => true, () => false);
    ok('in a browser: the checkout shows the amount and address, and after the payment the account is ready (no reload)', ready && shown.addr === TRON && /^\/pay\/[A-Za-z0-9_-]{22}$/.test(shown.url) &&
      /^\d+:\d\d$/.test(shown.timer) && (await post('/api/login', { username: 'webbuyer', password: 'webbuyer-pass' })).status === 200 && perr.length === 0, { shown, perr });
    // one address: at most 3 open orders at a time (counted in the database, so every Worker instance agrees)
    const lim1 = await payOrder({ net: 'trc20', kind: 'new', username: 'limit1', password: 'limit1-password' });
    const lim2 = await payOrder({ net: 'trc20', kind: 'new', username: 'limit2', password: 'limit2-password' });
    const lim3 = await payOrder({ net: 'trc20', kind: 'new', username: 'limit3', password: 'limit3-password' });
    ok('one address can hold 3 open orders; the next is refused until one closes', lim1.status === 200 && lim2.status === 200 && lim3.status === 429 && /open orders/.test(lim3.json.error), { lim1: lim1.json, lim3: lim3.json });
    // requests marked by the browser as coming from another site are refused even with our Origin; posts must be JSON
    const sfs = await post('/api/logout', {}, null, { 'sec-fetch-site': 'cross-site' });
    const formLogout = await get('/api/logout', null, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=1' });
    const ses = (await get('/api/session', (await post('/api/login', { username: 'webbuyer', password: 'webbuyer-pass' })).cookie)).json;
    ok('Sec-Fetch-Site cross-site is refused; sign-out takes JSON only; /api/session tells the server time', sfs.status === 403 && formLogout.status === 415 &&
      typeof ses.now === 'number' && Math.abs(ses.now - now()) < 60, { sfs: sfs.status, formLogout: formLogout.status, ses });
    // each page's policy allows only what that page uses
    const cspOf = async p => (await get(p)).headers.get('content-security-policy') || '';
    const cLogin = await cspOf('/login'), cPay = await cspOf('/pay'), cHome = await cspOf('/');
    ok('the sign-in and home pages allow no outside scripts or price feed; the checkout allows its QR library and Turnstile (script and frame)',
      !/jsdelivr|biquote|challenges/.test(cLogin) && !/jsdelivr|biquote|challenges/.test(cHome) && /qrcode-generator/.test(cPay) && /script-src[^;]*https:\/\/challenges\.cloudflare\.com/.test(cPay) &&
      /frame-src https:\/\/challenges\.cloudflare\.com/.test(cPay) && !/biquote|lightweight-charts/.test(cPay), { cLogin, cPay });
    // ---- the visitor's own free trial ----
    const tp = await get('/trial');
    ok('the trial page carries its settings (trial on, support email, Turnstile key) and allows Turnstile in its CSP', tp.status === 200 && /&quot;trial&quot;:true/.test(tp.text) &&
      /&quot;turnstile&quot;:&quot;0x4AAAAAAGcPyg2SobGYJUYj&quot;/.test(tp.text) && /frame-src https:\/\/challenges\.cloudflare\.com/.test(tp.headers.get('content-security-policy') || ''));
    const trNo = await post('/api/trial', { username: 'freebie', password: 'freebie-pass-1', email: 'free.bie+x@gmail.com' });
    const trBadMail = await post('/api/trial', { username: 'freebie', password: 'freebie-pass-1', email: 'nope', turnstile: 'good-token' });
    const trTaken = await post('/api/trial', { username: 'boss', password: 'freebie-pass-1', email: 'x@example.com', turnstile: 'good-token' });
    const trOk = await post('/api/trial', { username: 'freebie', password: 'freebie-pass-1', email: 'free.bie+x@gmail.com', turnstile: 'good-token' });
    const trHist = await get('/api/history?tf=15m&limit=5', trOk.cookie), trSes = (await get('/api/session', trOk.cookie)).json;
    ok('a visitor starts their own trial: Turnstile, an email and a free username needed; the account is signed in at once, for 24 hours, marked as a trial',
      trNo.status === 403 && trBadMail.status === 400 && trTaken.status === 409 && trOk.status === 200 && !!trOk.cookie && trHist.status === 200 &&
      trSes.account && trSes.account.trial === 1 && Math.abs(trSes.account.exp - now() - 86400) < 60, { trNo: trNo.json, trBadMail: trBadMail.json, trTaken: trTaken.json, trOk: trOk.json, trSes });
    const tr2 = await post('/api/trial', { username: 'freebie2', password: 'freebie-pass-1', email: 'other@example.com', turnstile: 'good-token' });
    const trAgain = await get('/trial', trOk.cookie);
    ok('a second trial from the same network within 24 hours is refused; a signed-in visitor goes from /trial to the chart',
      tr2.status === 429 && /network/.test(tr2.json.error) && trAgain.status === 302 && trAgain.headers.get('location') === '/', { tr2: tr2.json });
    // the same visitor retrying the same trial (the account was made, the sign-in did not finish): its own state with
    // the way to sign in, not "already used" or the network limit, and no second trial (audit D09)
    const trRetry = await post('/api/trial', { username: 'freebie', password: 'freebie-pass-1', email: 'free.bie+x@gmail.com', turnstile: 'good-token' });
    const trCount = (await get('/api/admin/users?q=freebie', A)).json.users.length;
    ok('a retried trial for an account that already exists answers "already exists, sign in" (created, with the sign-in route) and uses up no second trial',
      trRetry.status === 409 && trRetry.json.created === true && trRetry.json.signIn === '/login' && /already exists/.test(trRetry.json.error) && !trRetry.cookie && trCount === 1, { trRetry: trRetry.json, trCount });
    const fu = (await get('/api/admin/users?q=freebie', A)).json.users[0];
    ok('the admin sees the trial among the accounts, with the visitor\'s email in its note', fu && fu.trial === 1 && /^free trial \(self-serve\) · free\.bie\+x@gmail\.com$/.test(fu.note), fu);
    // ---- Help & Support, the contact form, the admin's inbox, the legal page ----
    const hp = await get('/help'), hpSigned = await get('/help', trOk.cookie);
    ok('the help page carries the support email, trial, payments and Turnstile key; signed in, the account too', hp.status === 200 &&
      /&quot;support&quot;:&quot;help@example\.com&quot;/.test(hp.text) && /&quot;turnstile&quot;:&quot;0x4AAAAAAGcPyg2SobGYJUYj&quot;/.test(hp.text) && !/<meta name="aurum-account" content=/.test(hp.text) &&
      /<meta name="aurum-account" content="\{&quot;u&quot;:&quot;freebie&quot;/.test(hpSigned.text) && /frame-src https:\/\/challenges/.test(hp.headers.get('content-security-policy') || ''),
      { status: hp.status, metas: (hp.text.match(/<meta name="aurum-[^>]*>/g) || []), signed: (hpSigned.text.match(/<meta name="aurum-[^>]*>/g) || []), csp: hp.headers.get('content-security-policy') });
    const pst = (await get('/api/public/status')).json;
    ok('the public status tells when the newest stored minute candle was, and apart from it the provider\'s newest candle on the last cron run and the market hours',
      pst.ok && typeof pst.last === 'number' && typeof pst.now === 'number' && pst.last <= pst.now && pst.every === 15 && pst.market && typeof pst.market.open === 'boolean' &&
      pst.feed && Number.isInteger(pst.feed.at) && pst.feed.at <= pst.now && Number.isInteger(pst.feed.t) && pst.feed.t <= pst.feed.at, pst);
    const msg = { topic: 'payment', email: 'buyer@example.com', username: 'cust1', message: 'My payment for the 3 month plan is not shown yet.' };
    const sNo = await post('/api/support', msg), sBad = await post('/api/support', { ...msg, topic: 'nope', turnstile: 'good-token' }), sShort = await post('/api/support', { ...msg, message: 'hi', turnstile: 'good-token' });
    const sOk = await post('/api/support', { ...msg, turnstile: 'good-token' });
    const sSigned = await post('/api/support', { topic: 'account', email: 'free@example.com', username: 'someoneelse', message: 'Please help me with my account settings.', turnstile: 'good-token' }, trOk.cookie);
    ok('the contact form needs Turnstile, a topic from the list and a real message; a message gets a ticket number', sNo.status === 403 && sBad.status === 400 && sShort.status === 400 &&
      sOk.status === 200 && sOk.json.ticket >= 1001 && sSigned.json.ticket === sOk.json.ticket + 1, { sNo: sNo.json, sOk: sOk.json, sSigned: sSigned.json });
    // the owner's email about the message: Reply-To the customer, the ticket number and the text
    let eml = null;
    for (let i = 0; i < 20 && !eml; i++) {
      await wait(500);
      const files = [...log.matchAll(/(\/[^\s'"]+\.eml)/g)].map(m => m[1]).filter(f => fs.existsSync(f));
      for (const f of files) { const t = fs.readFileSync(f, 'utf8'); if (new RegExp('\\[#' + sOk.json.ticket + '\\]').test(Buffer.from((/^Subject: =\?UTF-8\?B\?([^?]+)\?=/m.exec(t) || [])[1] || '', 'base64').toString() + (/^Subject: (.*)$/m.exec(t) || [])[1])) eml = t; }
    }
    const emlBody = eml ? Buffer.from(eml.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString() : '';
    ok('a contact message emails the owner: from notify@ the site, Reply-To the customer, with the ticket, the text and the order link',
      !!eml && /^From: XAUUSD Terminal <notify@xauusdterminal\.com>/m.test(eml) && /^To: <owner@example\.com>/m.test(eml) && /^Reply-To: <buyer@example\.com>/m.test(eml) &&
      /3 month plan/.test(emlBody) && new RegExp('ticket #' + sOk.json.ticket).test(emlBody), { found: !!eml, head: eml && eml.split('\r\n\r\n')[0], emlBody: emlBody.slice(0, 300), logTail: eml ? '' : log.slice(-1500) });
    const inbox = (await get('/api/admin/tickets?status=new', A)).json;
    const tk = inbox.tickets.find(t => t.no === sOk.json.ticket), tk2 = inbox.tickets.find(t => t.no === sSigned.json.ticket);
    ok('the admin\'s inbox lists new messages with their topic, sender and text; a signed-in sender is named by their account', inbox.counts.open === 2 && tk && tk.topicLabel === 'Payment' &&
      tk.email === 'buyer@example.com' && tk.username === 'cust1' && /3 month plan/.test(tk.message) && tk2 && tk2.username === 'freebie', inbox);
    const dn = await post('/api/admin/tickets/' + tk.id, { action: 'done' }, A), afterDone = (await get('/api/admin/tickets?status=new', A)).json;
    const rm = await post('/api/admin/tickets/' + tk2.id, { action: 'delete' }, A);
    ok('the admin marks a message done (it leaves the New list) and deletes one; a user cannot see the inbox', dn.status === 200 && afterDone.counts.open === 1 &&
      !afterDone.tickets.some(t => t.id === tk.id) && rm.status === 200 && (await get('/api/admin/tickets', trOk.cookie)).status === 403);
    // (5 an hour: two were sent above, one of them deleted since, so three more fill the hour)
    for (let i = 0; i < 4; i++) await post('/api/support', { ...msg, turnstile: 'good-token' });
    const sLimit = await post('/api/support', { ...msg, turnstile: 'good-token' });
    ok('one network sends at most 5 messages an hour', sLimit.status === 429, sLimit.json);
    const lgl = await get('/legal'), rTerms = await get('/terms'), rRefund = await get('/refund');
    ok('the legal page is public with no outside scripts; /terms and /refund lead to its sections', lgl.status === 200 && /id="terms"/.test(lgl.text) && /id="privacy"/.test(lgl.text) &&
      /id="refunds"/.test(lgl.text) && /id="risk"/.test(lgl.text) && !/challenges|jsdelivr/.test(lgl.headers.get('content-security-policy') || '') &&
      rTerms.status === 301 && rTerms.headers.get('location') === '/legal#terms' && rRefund.headers.get('location') === '/legal#refunds');
    // search engines and link previews (site audit F10): canonical links on the main host, a full-URL preview image,
    // a sitemap of the public pages, robots.txt naming it; the checkout gets no canonical link (it is noindex)
    const smx = await get('/sitemap.xml'), rbt = await get('/robots.txt'), hm0 = await get('/'), dm0 = await get('/demo'), py0 = await get('/pay');
    const locs = [...(smx.text || '').matchAll(/<loc>([^<]+)<\/loc>/g)].map(x => x[1]);
    const Learn = await import(path.join(root, 'worker/learn.mjs')), allPages = ['/', '/demo', '/help', '/legal', ...Learn.DOCS.map(d => d.path), '/learn', ...Learn.ARTICLES.map(a => '/learn/' + a.slug)];
    ok('F10: /sitemap.xml lists /, /demo, /help, /legal, /methodology, /learn and every guide on the main host (the guides with their date); robots.txt names it; public pages carry their canonical link, the landing page a full-URL preview image',
      smx.status === 200 && /application\/xml/.test(smx.headers.get('content-type') || '') && locs.join() === allPages.map(x => 'https://xauusdterminal.com' + x).join() &&
      Learn.ARTICLES.every(a => smx.text.includes('/learn/' + a.slug + '</loc><lastmod>' + a.updated + '</lastmod>')) &&
      rbt.status === 200 && /Sitemap: https:\/\/xauusdterminal\.com\/sitemap\.xml/.test(rbt.text) && /Disallow: \/api\//.test(rbt.text) &&
      /<link rel="canonical" href="https:\/\/xauusdterminal\.com\/legal">/.test(lgl.text) && /<link rel="canonical" href="https:\/\/xauusdterminal\.com\/">/.test(hm0.text) &&
      /<meta property="og:image" content="https:\/\/xauusdterminal\.com\/img\/chart-desktop\.jpg">/.test(hm0.text) && /<link rel="canonical" href="https:\/\/xauusdterminal\.com\/demo">/.test(dm0.text) &&
      /<meta name="description"/.test(dm0.text) && !/rel="canonical"/.test(py0.text) && /noindex/.test(py0.text), { locs, robots: rbt.text, home: (hm0.text || '').slice(0, 600) });
    // structured data for search engines on the landing page and Help; IndexNow: the cron runs so far sent the public
    // pages once (the files have not changed since), and the key is served where the request says
    const Seo = await import(path.join(root, 'worker/seo.mjs'));
    const hlp0 = await get('/help'), keyTxt = await get('/' + Seo.INDEXNOW_KEY + '.txt');
    const ldOf = t => { const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(t || ''); try { return m && JSON.parse(m[1]); } catch { return null; } };
    const ldHome = ldOf(hm0.text), ldHelp = ldOf(hlp0.text);
    ok('SEO: the landing page and Help carry structured data (the site and its owner; every Help question), and their one inline script still matches the CSP',
      ldHome && ldHome['@graph'][0]['@type'] === 'Organization' && ldHome['@graph'][0].url === 'https://xauusdterminal.com/' && ldHelp && ldHelp['@type'] === 'FAQPage' &&
      ldHelp.mainEntity.length === (hlp0.text.match(/<details>/g) || []).length && (hlp0.headers.get('content-security-policy') || '').split("'sha256-").length === 2, { home: ldHome, help: ldHelp && ldHelp.mainEntity.length });
    ok('IndexNow: the cron runs sent the public pages and guides once (the first address refused, the next took them), with the key and where it is served; the key file answers with the key',
      indexNowBusy === 1 && indexNowSent.length === 1 && indexNowSent[0].host === 'xauusdterminal.com' && indexNowSent[0].key === Seo.INDEXNOW_KEY &&
      indexNowSent[0].keyLocation === 'https://xauusdterminal.com/' + Seo.INDEXNOW_KEY + '.txt' &&
      indexNowSent[0].urlList.join() === allPages.map(x => 'https://xauusdterminal.com' + x).join() &&
      keyTxt.status === 200 && keyTxt.text === Seo.INDEXNOW_KEY && /text\/plain/.test(keyTxt.headers.get('content-type') || ''), { sent: indexNowSent, busy: indexNowBusy, key: keyTxt.status });
    // Learn: the list and each guide are public pages with their canonical link, structured data and a policy that runs
    // no inline script; signed in they are the same; /learn/ leads to /learn; an unknown guide or the built file's own
    // name is not found
    const lrn = await get('/learn'), lrnSigned = await get('/learn', trOk.cookie), lrnSlash = await get('/learn/'), g404 = await get('/learn/no-such-guide'), gFile = await get('/learn-cot-report-gold.html');
    const guides = {};
    for (const a of Learn.ARTICLES) { const r = await get('/learn/' + a.slug); guides[a.slug] = { status: r.status, canon: (/<link rel="canonical" href="([^"]+)">/.exec(r.text) || [])[1], ld: ldOf(r.text),
      csp: r.headers.get('content-security-policy') || '', title: (/<h1>([^<]*)<\/h1>/.exec(r.text) || [])[1], img: (/<meta property="og:image" content="([^"]+)">/.exec(r.text) || [])[1], frame: r.headers.get('x-frame-options') }; }
    ok('Learn: /learn and every guide are public pages on the main host: canonical link, full-URL preview image, Article data, no inline script allowed, no framing',
      lrn.status === 200 && /<link rel="canonical" href="https:\/\/xauusdterminal\.com\/learn">/.test(lrn.text) && ldOf(lrn.text)['@graph'][0]['@type'] === 'CollectionPage' &&
      !/sha256-|unsafe-eval/.test(lrn.headers.get('content-security-policy') || '') && /script-src https:\/\/static\.cloudflareinsights\.com;/.test(lrn.headers.get('content-security-policy') || '') &&
      lrnSigned.status === 200 && lrnSigned.text === lrn.text &&
      Learn.ARTICLES.every(a => { const g = guides[a.slug]; return g.status === 200 && g.canon === 'https://xauusdterminal.com/learn/' + a.slug && g.ld && g.ld['@graph'][0]['@type'] === 'Article' &&
        g.ld['@graph'][0].headline === a.title && g.title === a.title.replace(/&/g, '&amp;') && g.img === 'https://xauusdterminal.com' + a.image && !/sha256-/.test(g.csp) && /object-src 'none'/.test(g.csp) && g.frame === 'DENY'; }),
      { list: lrn.status, guides });
    ok('Learn: /learn/ leads to /learn; an unknown guide and the built file\'s own name are not found',
      lrnSlash.status === 301 && lrnSlash.headers.get('location') === '/learn' && g404.status === 404 && gFile.status === 404, { slash: [lrnSlash.status, lrnSlash.headers.get('location')], g404: g404.status, file: gFile.status });
    // GEO: the methodology page, one address per page, /llms.txt, and no search listing for what is not a page
    const mth = await get('/methodology'), mthLd = ldOf(mth.text), idx = await get('/index.html?ref=x'), hSlash = await get('/help/'), mSlash = await get('/methodology/'), gSlash = await get('/learn/gold-market-hours/');
    const lt = await get('/llms.txt'), st0 = await get('/api/public/status'), rb0 = await get('/robots.txt'), nope = await get('/methodology-x');
    ok('GEO: /methodology is a public page with its canonical link, TechArticle data, breadcrumb Home > Methodology, no inline script allowed, no framing; every footer links it',
      mth.status === 200 && /<link rel="canonical" href="https:\/\/xauusdterminal\.com\/methodology">/.test(mth.text) && mthLd && mthLd['@graph'][0]['@type'] === 'TechArticle' &&
      mthLd['@graph'][1].itemListElement.length === 2 && !/sha256-/.test(mth.headers.get('content-security-policy') || '') && mth.headers.get('x-frame-options') === 'DENY' &&
      [hm0, hlp0, lgl, lrn].every(r => r.text.includes('href="/methodology"')) && nope.status === 404, { status: mth.status, ld: mthLd });
    ok('GEO: /index.html and a page address with a trailing slash lead to the one address (the query kept); other addresses are not redirected',
      idx.status === 301 && idx.headers.get('location') === '/?ref=x' && hSlash.status === 301 && hSlash.headers.get('location') === '/help' &&
      mSlash.status === 301 && mSlash.headers.get('location') === '/methodology' && gSlash.status === 301 && gSlash.headers.get('location') === '/learn/gold-market-hours' &&
      (await get('/login/')).status !== 301, { idx: [idx.status, idx.headers.get('location')], help: hSlash.headers.get('location'), m: mSlash.headers.get('location'), g: gSlash.headers.get('location') });
    ok('GEO: /llms.txt is plain text naming the product, the current prices and every public page; it and the public API are kept out of search listings, robots.txt and the pages are not',
      lt.status === 200 && /^text\/plain/.test(lt.headers.get('content-type') || '') && lt.text.startsWith('# XAUUSD Terminal\n\n> ') && lt.text.includes('Prices: Monthly: Rs 3,000') &&
      allPages.every(p => lt.text.includes('](https://xauusdterminal.com' + p + ')')) && lt.headers.get('x-robots-tag') === 'noindex' && st0.headers.get('x-robots-tag') === 'noindex' &&
      !rb0.headers.get('x-robots-tag') && !hm0.headers.get('x-robots-tag') && !mth.headers.get('x-robots-tag') && /^User-agent: \*\nAllow: \/api\/public\/\nDisallow: \/api\/\n/.test(rb0.text),
      { llms: lt.status, type: lt.headers.get('content-type'), robots: rb0.text, tags: [lt.headers.get('x-robots-tag'), st0.headers.get('x-robots-tag')] });
    // visitor review 2026-12-08: the support address is in the HTML the Worker sends (no script needed), an unknown address gets a branded
    // 404 page for a browser and the plain text for anything else, and the WebP pictures are served with a long cache
    const webp = await fetch(base + '/img/chart-desktop.webp'), webpBytes = Buffer.from(await webp.arrayBuffer());
    const nfB = await get('/no-such-page', undefined, { headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } }), nfP = await get('/no-such-page'), nfJ = await get('/api/no-such-call'), nfF = await get('/notfound.html', undefined, { headers: { accept: 'text/html' } });
    ok('the landing page HTML carries the support address as a link in the footer and the contact answer (no script needed), the FAQ replies promise 12 hours and name the trial fields',
      /<span id="footMail"> · <a href="mailto:help@example\.com">help@example\.com<\/a><\/span>/.test(hm0.text) && /<span id="faqMail"> at <a href="mailto:help@example\.com">help@example\.com<\/a><\/span>/.test(hm0.text) &&
      /We usually reply within 12 hours/.test(hm0.text) && /username and password, give your email and pass a short security check/.test(hm0.text), hm0.text.match(/<span id="(foot|faq)Mail">.{0,90}/g));
    ok('the WebP pictures come straight from the assets as image/webp, cached for a day like the other pictures, and the landing page names them (the JPG stays as the fallback)',
      webp.status === 200 && webp.headers.get('content-type') === 'image/webp' && webpBytes.slice(0, 4).toString() === 'RIFF' && webpBytes.slice(8, 12).toString() === 'WEBP' &&
      /max-age=86400/.test(webp.headers.get('cache-control') || '') && /<source type="image\/webp" srcset="\/img\/chart-desktop\.webp">/.test(hm0.text) && (await get('/img/nope.webp')).status === 404,
      { status: webp.status, type: webp.headers.get('content-type'), cache: webp.headers.get('cache-control') });
    ok('an unknown address: a browser gets the branded not-found page (status 404, noindex, no script, its own policy, not cached); anything else gets plain "Not found"; the API stays JSON; the built file is not a page of its own',
      nfB.status === 404 && /^text\/html/.test(nfB.headers.get('content-type') || '') && /That page is <em>not here<\/em>/.test(nfB.text) && /<meta name="robots" content="noindex">/.test(nfB.text) && !/<script/i.test(nfB.text) &&
      !/sha256-/.test(nfB.headers.get('content-security-policy') || '') && /default-src 'self'/.test(nfB.headers.get('content-security-policy') || '') && /no-store|no-cache|max-age=0/.test(nfB.headers.get('cache-control') || '') &&
      nfP.status === 404 && /^text\/plain/.test(nfP.headers.get('content-type') || '') && nfP.text === 'Not found' &&
      nfJ.json && !/not here/.test(nfJ.text) && nfF.status === 404 && /not here/.test(nfF.text),
      { b: [nfB.status, nfB.headers.get('content-type'), nfB.headers.get('cache-control')], p: [nfP.status, nfP.text], j: [nfJ.status, nfJ.text.slice(0, 60)], f: nfF.status });
    ok('Learn: the landing page lists every guide; Help, the legal page and the guides link to /learn',
      Learn.ARTICLES.every(a => hm0.text.includes('href="/learn/' + a.slug + '"')) && /<section id="learn">/.test(hm0.text) && /href="\/learn"/.test(hlp0.text) && /href="\/learn"/.test(lgl.text) &&
      /href="\/learn\/gold-market-hours"/.test(hlp0.text));
    // ---- the sales dashboard, the new-admin alert, the price data watchdog ----
    const sd = (await get('/api/admin/sales', A)).json;
    ok('the sales dashboard counts the paid orders and their USDT, this month and in all, and the free trials (none paid yet); users cannot see it',
      sd.ok && sd.sales.total.sales === 6 && sd.sales.thisMonth.sales === 6 && sd.sales.total.usdt > 55 && sd.sales.total.usdt < 70 && sd.sales.thisMonth.new_accounts === 5 && sd.sales.thisMonth.renewals === 1 && sd.sales.months.length === 6 &&
      sd.sales.trials30.started === 1 && sd.sales.trials30.paid === 0 && sd.sales.review === 0 && (await get('/api/admin/sales', trOk.cookie)).status === 403, sd.sales);
    // ---- partners: referral codes (referral.mjs; after the sales counts above, which it would change) ----
    {
      // another visitor's network (the trial and order limits above count per address)
      const IP = { 'cf-connecting-ip': '10.20.30.40' }, RC = 'aurum_ref=GOLDPRO';
      const padd = await post('/api/admin/partners', { code: 'goldpro', name: 'Ali', pct: 30, discount: 10, note: 'tg @ali' }, A);
      const pdup = await post('/api/admin/partners', { code: 'GOLDPRO', name: 'Other', pct: 10 }, A);
      const pbad = await post('/api/admin/partners', { code: 'a b', name: 'X', pct: 30 }, A), ppct = await post('/api/admin/partners', { code: 'HIGHPCT', name: 'X', pct: 300 }, A);
      const pdisc = await post('/api/admin/partners', { code: 'HIGHDISC', name: 'X', pct: 30, discount: 95 }, A);
      const puser = await post('/api/admin/partners', { code: 'USERS', name: 'X', pct: 30 }, trOk.cookie), pevil = await post('/api/admin/partners', { code: 'EVIL1', name: 'X', pct: 30 }, A, { origin: 'https://evil.example' });
      ok('the admin adds a partner with a customer discount (the code kept in upper case); a taken code, a bad code, share or discount, a customer and another site are refused',
        padd.json.ok && padd.json.code === 'GOLDPRO' && pdup.status === 409 && pbad.status === 400 && ppct.status === 400 && pdisc.status === 400 && puser.status === 403 && pevil.status === 403,
        { padd: padd.json, pdup: pdup.status, pbad: pbad.status, ppct: ppct.status, pdisc: pdisc.status, puser: puser.status, pevil: pevil.status });
      const rk = await get('/api/pay/ref/goldpro'), rkBad = await get('/api/pay/ref/NOPE1');
      ok('the checkout can ask what a code gives: the discount on a first payment (not the partner\'s share); an unknown code is not recognised',
        rk.status === 200 && rk.json.ok && rk.json.code === 'GOLDPRO' && rk.json.discount === 10 && !('pct' in rk.json) && rkBad.status === 404 && /not recognised/.test(rkBad.json.error),
        { rk: rk.json, rkBad: rkBad.json });
      const rl = await get('/r/goldpro'), rlBad = await get('/r/NOPE1'), rq = await get('/help?ref=goldpro'), rqBad = await get('/help?ref=NOPE1');
      ok('a partner\'s link keeps the code in a cookie for 30 days and opens the home page; any page with ?ref= does the same; an unknown code sets nothing',
        rl.status === 302 && rl.headers.get('location') === '/' && /^aurum_ref=GOLDPRO; Max-Age=2592000; Path=\/; SameSite=Lax/.test(rl.headers.get('set-cookie') || '') &&
        rlBad.status === 302 && rlBad.headers.get('location') === '/' && !rlBad.headers.get('set-cookie') && rq.status === 200 && /^aurum_ref=GOLDPRO;/.test(rq.headers.get('set-cookie') || '') &&
        rqBad.status === 200 && !rqBad.headers.get('set-cookie'), { rl: rl.headers.get('set-cookie'), rq: rq.headers.get('set-cookie') });
      ok('the checkout fills in the code kept in the cookie, with its discount (an unknown one is not filled in)',
        /<meta name="aurum-ref" content="\{&quot;code&quot;:&quot;GOLDPRO&quot;,&quot;discount&quot;:10\}">/.test((await get('/pay', RC)).text) &&
        !/<meta name="aurum-ref"/.test((await get('/pay')).text) && !/<meta name="aurum-ref"/.test((await get('/pay', 'aurum_ref=NOPE1')).text));
      // a trial started after following the link is the partner's
      const rt = await post('/api/trial', { username: 'reftrial', password: 'reftrial-pass-1', email: 'ref.trial@example.com', turnstile: 'good-token' }, RC, IP);
      // an order with the code (and refused ones)
      const order = (body, cookie) => post('/api/pay/order', { plan: 0, turnstile: 'good-token', net: 'trc20', kind: 'new', password: 'refbuyer-pass', ...body }, cookie, IP);
      const rUnknown = await order({ username: 'refbuyer', ref: 'NOPE1' }), rFmt = await order({ username: 'refbuyer', ref: 'a b' });
      const ro = await order({ username: 'refbuyer', ref: 'goldpro' });
      const rpo = (await get('/api/admin/orders?status=pending', A)).json.orders.find(o => o.username === 'refbuyer');
      const ros = ro.json.ok ? (await get('/api/pay/order/' + ro.json.id)).json.order : null;
      ok('an order with the partner\'s code counts for that partner, at the price less their discount (9 USDT, not 10); an unknown or malformed code is refused with the reason (and no order)',
        rt.status === 200 && rUnknown.status === 400 && rUnknown.json.field === 'ref' && /not recognised/.test(rUnknown.json.error) && rFmt.status === 400 && rFmt.json.field === 'ref' &&
        ro.json.ok && ros && /^9\.0\d{3}$/.test(ros.amount) && ros.usd === 9 && ros.discount === 10 && ros.code === 'GOLDPRO' &&
        rpo && rpo.ref === 'GOLDPRO' && rpo.usd === 9 && rpo.ref_disc === 10, { rt: rt.json, rUnknown: rUnknown.json, rFmt: rFmt.json, ro: ro.json, ros, rpo });
      payTron(tronUnits(rpo.amount), '9a'.repeat(32));
      const rpaid = await post('/api/pay/order/' + ro.json.id + '/txid', { txid: '9a'.repeat(32) }, null, IP);
      const plist = (await get('/api/admin/partners', A)).json, gp = plist.partners && plist.partners.find(x => x.code === 'GOLDPRO');
      ok('once paid, the partners list shows the customers (the trial and the buyer), the paid order, the sales (what was paid) and 30% of them earned and owed; the link to share',
        rpaid.json.ok && rpaid.json.order.status === 'paid' && gp && gp.accounts === 2 && gp.trials === 1 && gp.orders === 1 && gp.revenue === 9 && gp.earned === 2.7 && gp.owed === 2.7 && gp.discount === 10 &&
        /\/r\/$/.test(plist.link), { rpaid: rpaid.json, gp, link: plist.link });
      const pout = await post('/api/admin/partners/GOLDPRO', { action: 'payout', usd: 1.5, note: 'TRC20 tx 1' }, A), pzero = await post('/api/admin/partners/GOLDPRO', { action: 'payout', usd: 0 }, A);
      const pdet = (await get('/api/admin/partners/goldpro', A)).json, gp2 = (await get('/api/admin/partners', A)).json.partners.find(x => x.code === 'GOLDPRO');
      ok('the admin records a payout (a zero one is refused): paid and owed follow; the partner\'s page lists the paid order and the payout; a customer cannot read partners',
        pout.json.ok && pzero.status === 400 && gp2.paid === 1.5 && gp2.owed === 1.2 && pdet.orders.length === 1 && pdet.orders[0].username === 'refbuyer' && pdet.orders[0].ref_pct === 30 &&
        pdet.orders[0].ref_disc === 10 && pdet.partner.discount === 10 &&
        pdet.payouts.length === 1 && pdet.payouts[0].note === 'TRC20 tx 1' && (await get('/api/admin/partners', trOk.cookie)).status === 403 && (await get('/api/admin/partners/NOPE1', A)).status === 404,
        { pout: pout.json, gp2, pdet });
      const byRef = (await get('/api/admin/users?q=goldpro', A)).json.users;
      ok('the admin finds a partner\'s customers by the partner code; each account names its partner', byRef.map(u => u.username).sort().join() === 'refbuyer,reftrial' &&
        byRef.every(u => u.ref === 'GOLDPRO'), byRef.map(u => [u.username, u.ref]));
      // the buyer renews with the code typed again: full price, still the partner's (the discount was for the first payment)
      const rr = await post('/api/pay/order', { plan: 0, turnstile: 'good-token', net: 'trc20', kind: 'renew', username: 'refbuyer', ref: 'GOLDPRO' }, null, IP);
      const rro = (await get('/api/admin/orders?status=pending', A)).json.orders.find(o => o.id === rr.json.id), rrs = rr.json.ok ? (await get('/api/pay/order/' + rr.json.id)).json.order : null;
      ok('a renewal is at the full price (10 USDT) even with the code typed again, and still counts for the partner',
        rr.json.ok && rrs && /^10\.0\d{3}$/.test(rrs.amount) && rrs.usd === 10 && !('discount' in rrs) && rro && rro.ref === 'GOLDPRO' && !rro.ref_disc,
        { rr: rr.json, rrs, rro });
      // the partner stops: the link and the code no longer work
      const pedit = await post('/api/admin/partners/GOLDPRO', { action: 'edit', name: 'Ali', pct: 30, active: false, note: 'stopped' }, A);
      const rOff = await get('/r/GOLDPRO'), oOff = await order({ username: 'refbuyer2', ref: 'GOLDPRO' });
      ok('an inactive partner\'s link sets no cookie and their code is refused at checkout', pedit.json.ok && !rOff.headers.get('set-cookie') && oOff.status === 400 && oOff.json.field === 'ref',
        { pedit: pedit.json, oOff: oOff.json });
      ok('the admin page has the Partners panel', /id="partnersCard"/.test((await get('/admin', A)).text));
    }
    // ---- Refer & Earn: members, the bonus on hold, withdrawals, the owner's tools (refer.mjs) ----
    {
      const IP = { 'cf-connecting-ip': '10.20.30.41' };
      const mu = await post('/api/admin/users', { username: 'mem1', password: 'mem1-password-1', expires: now() + 30 * 86400 }, A);
      const M = (await post('/api/login', { username: 'mem1', password: 'mem1-password-1' })).cookie;
      const r0 = await get('/api/refer'), r1 = await get('/api/refer', M);
      ok('Refer & Earn: signed out it asks to sign in; a customer sees the program (20%, 20 USDT, 24 hours) and can join',
        r0.status === 401 && r1.json.ok && r1.json.member === null && r1.json.canJoin === true &&
        JSON.stringify(r1.json.program) === '{"on":true,"pct":20,"min":20,"holdHours":24}', { r0: r0.status, r1: r1.json });
      const jNo = await post('/api/refer/join', {}, M), jEvil = await post('/api/refer/join', { agree: true }, M, { origin: 'https://evil.example' });
      const jOk = await post('/api/refer/join', { agree: true }, M), jAgain = await post('/api/refer/join', { agree: true }, M), jAdmin = await post('/api/refer/join', { agree: true }, A);
      const r2 = (await get('/api/refer', M)).json;
      ok('joining needs the terms ticked and this site; the code is the username; joining twice keeps it; an admin cannot join',
        jNo.status === 400 && jNo.json.field === 'agree' && jEvil.status === 403 && jOk.json.ok && jOk.json.code === 'MEM1' && jAgain.json.ok && jAdmin.status === 403 &&
        r2.member && r2.member.code === 'MEM1' && r2.member.available === 0 && /\/r\/MEM1$/.test(r2.link), { jNo: jNo.json, jOk: jOk.json, jAdmin: jAdmin.status, r2 });
      // the member's own code on their own account is refused; a new customer's account with it is the member's, at the full price
      const order = (body, cookie) => post('/api/pay/order', { plan: 0, turnstile: 'good-token', net: 'trc20', ...body }, cookie, IP);
      const own = await order({ kind: 'renew', username: 'mem1', ref: 'MEM1' }, M);
      const rl = await get('/r/mem1'), pm = (await get('/pay', M)).text, pc = (await get('/pay', 'aurum_ref=MEM1')).text;
      const bo = await order({ kind: 'new', username: 'membuyer', password: 'membuyer-pass', ref: 'mem1' });
      const bos = bo.json.ok ? (await get('/api/pay/order/' + bo.json.id)).json.order : null;
      ok('a member\'s own code is refused on their own account; their link works for others; the checkout never fills in a member\'s own code; a new customer pays the full price (no discount)',
        own.status === 400 && own.json.field === 'ref' && /your own referral code/.test(own.json.error) && /^aurum_ref=MEM1;/.test(rl.headers.get('set-cookie') || '') &&
        !/name="aurum-ref"/.test(pm) && /name="aurum-wallet" content="\{&quot;code&quot;:&quot;MEM1&quot;,&quot;active&quot;:true,&quot;available&quot;:0\}"/.test(pm) &&
        /name="aurum-ref" content="\{&quot;code&quot;:&quot;MEM1&quot;,&quot;discount&quot;:0\}"/.test(pc) && bo.json.ok && bos && bos.usd === 10 && !('discount' in bos),
        { own: own.json, bo: bo.json, bos });
      // nothing is earned before the payment is confirmed
      const r3 = (await get('/api/refer', M)).json;
      payTron(tronUnits(bos.amount), '7e'.repeat(32));
      const bpaid = await post('/api/pay/order/' + bo.json.id + '/txid', { txid: '7e'.repeat(32) }, null, IP);
      const r4 = (await get('/api/refer', M)).json;
      ok('the bonus (20% of the 10 USDT) counts once the payment is confirmed, and is on hold for 24 hours; the customer\'s name is shortened',
        r3.member.held === 0 && r3.member.orders === 0 && bpaid.json.ok && bpaid.json.order.status === 'paid' && r4.member.held === 2 && r4.member.available === 0 &&
        r4.member.orders === 1 && r4.member.joined === 1 && r4.bonuses.length === 1 && r4.bonuses[0].who === 'mem*****' && r4.bonuses[0].bonus === 2 &&
        r4.bonuses[0].readyAt === r4.bonuses[0].paidAt + 86400 && !JSON.stringify(r4).includes('membuyer'), { r3: r3.member, r4 });
      // withdrawals: the minimum, the network, a real address, the password, then the balance
      const W = body => post('/api/refer/withdraw', { usd: 20, net: 'trc20', address: TRON, password: 'mem1-password-1', ...body }, M);
      const wMin = await W({ usd: 5 }), wNet = await W({ net: 'erc20' }), wAddr = await W({ address: 'T' + 'x'.repeat(33) }), wPass = await W({ password: 'wrong-one' });
      const wBal = await W({}), wEvil = await post('/api/refer/withdraw', { usd: 20, net: 'trc20', address: TRON, password: 'mem1-password-1' }, M, { origin: 'https://evil.example' });
      ok('a withdrawal below the minimum, without a network, to a wrong address, with a wrong password, above the balance or from another site is refused, each with its reason',
        wMin.status === 400 && wMin.json.field === 'usd' && wNet.status === 400 && wNet.json.field === 'net' && wAddr.status === 400 && wAddr.json.field === 'address' &&
        wPass.status === 403 && wPass.json.field === 'password' && wBal.status === 409 && /less than that/.test(wBal.json.error) && wEvil.status === 403,
        { wMin: wMin.json, wNet: wNet.json, wAddr: wAddr.json, wPass: wPass.json, wBal: wBal.json });
      // the balance at the checkout: the bonus on hold cannot pay yet; only for the member's own renewal, signed in
      const ubHeld = await order({ kind: 'renew', username: 'mem1', useBalance: true, net: undefined }, M);
      const ubOut = await order({ kind: 'renew', username: 'mem1', useBalance: true }), ubNew = await order({ kind: 'new', username: 'memnew', password: 'memnew-pass-1', useBalance: true }, M);
      const ubOther = await order({ kind: 'renew', username: 'membuyer', useBalance: true }, M);
      ok('the checkout\'s balance option: a bonus on hold cannot pay yet; signed out, for a new account or for another account it is refused',
        ubHeld.status === 400 && ubHeld.json.field === 'balance' && /24 hours/.test(ubHeld.json.error) && ubOut.status === 401 && ubNew.status === 400 && ubOther.status === 401,
        { ubHeld: ubHeld.json, ubOut: ubOut.json, ubNew: ubNew.json, ubOther: ubOther.json });
      // the owner's view
      const ad = (await get('/api/admin/refer', A)).json, am = ad.members && ad.members.find(x => x.code === 'MEM1');
      ok('the admin sees the settings and each member\'s numbers; a customer cannot', ad.ok && JSON.stringify(ad.settings) === '{"on":true,"pct":20,"min":20}' && ad.holdHours === 24 &&
        am && am.username === 'mem1' && am.joined === 1 && am.orders === 1 && am.earned === 2 && am.held === 2 && am.available === 0 && Array.isArray(ad.requests) &&
        (await get('/api/admin/refer', M)).status === 403 && /id="referCard"/.test((await get('/admin', A)).text), { ad });
      const sBad = await post('/api/admin/refer', { on: true, pct: 80, min: 20 }, A), sEvil = await post('/api/admin/refer', { on: true, pct: 25, min: 30 }, A, { origin: 'https://evil.example' });
      const sOk = await post('/api/admin/refer', { on: true, pct: 25, min: 30 }, A), r5 = (await get('/api/refer', M)).json, homeOn = (await get('/')).text;
      const sOff = await post('/api/admin/refer', { on: false, pct: 25, min: 30 }, A), jOff = await post('/api/refer/join', { agree: true }, trOk.cookie);
      const pageOff = (await get('/', trOk.cookie)).text, homeOff = (await get('/')).text;
      await post('/api/admin/refer', { on: true, pct: 20, min: 20 }, A);
      ok('the landing page says whether Refer & Earn takes new members and its share, at once after the admin changes it (its link and note show only while it is on)',
        /&quot;refer&quot;:\{&quot;on&quot;:true,&quot;pct&quot;:25\}/.test(homeOn) && /&quot;refer&quot;:\{&quot;on&quot;:false,&quot;pct&quot;:25\}/.test(homeOff) &&
        /id="navEarn"/.test(homeOn), { homeOn: (/<meta name="aurum-site" content="[^"]*">/.exec(homeOn) || [])[0], homeOff: (/<meta name="aurum-site" content="[^"]*">/.exec(homeOff) || [])[0] });
      ok('the admin changes the bonus and the minimum (a bonus above 50% or another site is refused); members see them; switched off, nobody new can join',
        sBad.status === 400 && sEvil.status === 403 && sOk.json.ok && r5.program.pct === 25 && r5.program.min === 30 && r5.member.pct === 25 && sOff.json.ok && jOff.status === 403 &&
        /&quot;refer&quot;:false/.test(pageOff), { sBad: sBad.json, sOk: sOk.json, r5: r5.program, jOff: jOff.json });
      // a member on hold: their code is refused and nothing can be withdrawn; on again, it works
      const md = (await get('/api/admin/refer/members/' + mu.json.id, A)).json;
      const hold = await post('/api/admin/refer/members/' + mu.json.id, { action: 'active', active: false }, A);
      const offCode = await order({ kind: 'new', username: 'membuyer2', password: 'membuyer2-pass', ref: 'MEM1' }), offW = await W({});
      const offMe = (await get('/api/refer', M)).json.member;
      await post('/api/admin/refer/members/' + mu.json.id, { action: 'active', active: true }, A);
      const unb = await post('/api/admin/refer/members/' + mu.json.id, { action: 'unbonus', order: bo.json.id }, A), unbBad = await post('/api/admin/refer/members/' + mu.json.id, { action: 'unbonus', order: 'nope' }, A);
      const r6 = (await get('/api/refer', M)).json;
      ok('the admin puts a member on hold (the code refused, the balance frozen), back on; takes back a bonus (only of their own referrals)',
        md.ok && md.bonuses.length === 1 && md.bonuses[0].username === 'membuyer' && hold.json.ok && offCode.status === 400 && offCode.json.field === 'ref' && offW.status === 403 && offMe.active === false &&
        unb.json.ok && unbBad.status === 404 && r6.member.held === 0 && r6.member.earned === 0 && r6.member.active === true && (await get('/api/admin/refer/members/999999', A)).status === 404,
        { md, offCode: offCode.json, offW: offW.json, unb: unb.json, r6: r6.member });
      // an account whose access ended keeps a session for renewing: its Refer & Earn page and the checkout work, the chart does not
      await post('/api/admin/users/' + mu.json.id, { expires: now() - 5 }, A);
      const ex = await post('/api/login', { username: 'mem1', password: 'mem1-password-1' });
      const E = ex.cookie, eRefer = await get('/api/refer', E), eSess = await get('/api/session', E), ePay = await get('/pay', E), ePage = await get('/refer', E), eHist = await get('/api/history?tf=15m', E);
      ok('an expired account is told why and gets a renewal-only session: Refer & Earn and the checkout work, the chart and its data do not',
        ex.status === 403 && ex.json.reason === 'expired' && ex.json.renew === true && /^aurum_session=/.test(E) && eRefer.status === 200 && eRefer.json.member.code === 'MEM1' &&
        eSess.status === 401 && ePay.status === 200 && /name="aurum-wallet"/.test(ePay.text) && ePage.status === 200 && /name="aurum-account"/.test(ePage.text) && eHist.status === 401,
        { ex: ex.json, E, eRefer: eRefer.status, eSess: eSess.status, eHist: eHist.status });
      const pOut = await get('/refer');
      const tBack = await get('/trial?next=/refer', trOk.cookie), tChart = await get('/trial', trOk.cookie), tOdd = await get('/trial?next=https://evil.example', trOk.cookie);
      ok('the Refer & Earn page is public (it explains the program, and says trials are on for its trial button) and has no account when signed out; a signed-in visitor sent to the trial from it goes back to it',
        pOut.status === 200 && /Refer &amp; Earn/.test(pOut.text) && !/name="aurum-account"/.test(pOut.text) && /&quot;pct&quot;:20/.test(pOut.text) && /&quot;trial&quot;:true/.test(pOut.text) &&
        /id="outTrial"/.test(pOut.text) && tBack.status === 302 && tBack.headers.get('location') === '/refer' && tChart.headers.get('location') === '/' && tOdd.headers.get('location') === '/',
        { tBack: [tBack.status, tBack.headers.get('location')], tChart: tChart.headers.get('location'), tOdd: tOdd.headers.get('location') });
      await post('/api/logout', {}, E);
    }
    const na = await post('/api/admin/users', { username: 'admin2', password: 'admin2-password', role: 'admin', expires: now() + 86400 }, A);
    const naMail = await findMail(/^New admin account: admin2$/);
    ok('making an account an admin emails the owner', na.json.ok && !!naMail && /made an admin by boss/.test(bodyOf(naMail || '')), naMail && bodyOf(naMail));
    await get('/api/admin/users/' + na.json.id, A, { method: 'DELETE' });
    const Wd = await import(path.join(root, 'worker/watch.mjs')), mk = Wd.market(now());
    const wd = [...log.matchAll(/history (\{.*\})/g)].map(m => { try { return JSON.parse(m[1]).watchdog; } catch { return null; } });
    const stopMail = await findMail(/^Price data stopped/);
    ok('the watchdog runs with each cron run: with the old test prices in open market hours it emails "price data stopped" once, otherwise it stays quiet',
      wd.length >= 2 && (mk.open && mk.since >= 50 ? wd[0] === 'tell down' && wd.slice(1).every(x => x === 'down') && !!stopMail : wd.every(x => x === 'ok' || x === 'tell down' || x === 'down')), { mk, wd });

    // ---- push alerts ----
    {
      const WP = await import(path.join(root, 'worker/webpush.mjs')), subtle = crypto.subtle;
      await post('/api/admin/users', { username: 'pushy', password: 'pushy-password', expires: now() + 30 * 86400 }, A);
      const P1 = (await post('/api/login', { username: 'pushy', password: 'pushy-password' })).cookie;
      const ua = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const uaPub = new Uint8Array(await subtle.exportKey('raw', ua.publicKey)), authS = crypto.getRandomValues(new Uint8Array(16));
      const pbase = 'http://127.0.0.1:' + mock.address().port + '/push/';
      const sub = id => ({ endpoint: pbase + id, keys: { p256dh: WP.b64u(uaPub), auth: WP.b64u(authS) } });
      const g0 = await get('/api/push', P1);
      const alerts = { levels: [{ p: 4010, dir: 1, name: 'R1 15m', at: Date.now() - 300000 }, { p: 4100, dir: 1, name: 'Far', at: Date.now() - 300000 }], bos: false, sweep: false, tf: '15m', tz: 'Asia/Karachi' };
      const bad = await post('/api/push', { sub: { ...sub('x'), endpoint: 'https://example.com/push' }, alerts }, P1);
      const cross = await post('/api/push', { sub: sub('dev1'), alerts }, P1, { origin: 'https://evil.example' });
      const s1 = await post('/api/push', { sub: sub('dev1'), alerts }, P1);
      ok('push: the page gets the site\'s key; a subscription to an unknown push service or from another site is refused; a good one is stored',
        g0.json.key === WP.readVapid(VAPID).publicKey && g0.json.endpoint === null && bad.status === 400 && cross.status === 403 && s1.json.ok && s1.json.armed === true &&
        (await get('/api/push')).status === 401, { g0: g0.json, bad: bad.status, cross: cross.status, s1: s1.json });
      pushHigh = 4000.5;
      await get('/__scheduled?cron=*+*+*+*+*'); await wait(1500);
      ok('push: no message while the level is not reached', pushed.length === 0, pushed.length);
      pushHigh = 4012.3;
      await get('/__scheduled?cron=*+*+*+*+*');
      for (let i = 0; i < 20 && !pushed.length; i++) await wait(300);
      const m1 = pushed[0];
      let msg = null;
      if (m1) {
        const b = m1.body, salt = b.slice(0, 16), key = b.slice(21, 21 + b[20]), te = new TextEncoder();
        const sec = await subtle.deriveBits({ name: 'ECDH', public: await subtle.importKey('raw', key, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, ua.privateKey, 256);
        const hk = async (ikm, s2, info, bits) => new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s2, info }, await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bits));
        const ikm = await hk(sec, authS, new Uint8Array([...te.encode('WebPush: info\0'), ...uaPub, ...key]), 256);
        const pt = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: await hk(ikm, salt, te.encode('Content-Encoding: nonce\0'), 96) },
          await subtle.importKey('raw', await hk(ikm, salt, te.encode('Content-Encoding: aes128gcm\0'), 128), 'AES-GCM', false, ['decrypt']), b.slice(21 + b[20])));
        msg = JSON.parse(new TextDecoder().decode(pt.slice(0, -1)));
      }
      ok('push: the minute run posts the alert to the device\'s push service, encrypted and VAPID-signed; the device reads it',
        pushed.length === 1 && m1.id === 'dev1' && m1.headers['content-encoding'] === 'aes128gcm' && /^vapid t=.+, k=/.test(m1.headers.authorization) &&
        msg && msg.t === 'R1 15m reached' && /rose to 4,010\.00 · high 4,012\.30/.test(msg.b) && /PKT|GMT\+5/.test(msg.b) && msg.tag === 'xauusd-R1 15m reached', { n: pushed.length, msg, log: log.slice(-600) });
      const g1 = await get('/api/push', P1);
      ok('push: the fired level is disarmed on the site and listed for the page; the other stays armed', g1.json.alerts.levels.map(x => x.name).join() === 'Far' &&
        g1.json.fired.length === 1 && g1.json.fired[0].title === 'R1 15m reached' && g1.json.fired[0].lv.p === 4010 && g1.json.endpoint === pbase + 'dev1', g1.json);
      await get('/__scheduled?cron=*+*+*+*+*'); await wait(1500);
      ok('push: a level fires once', pushed.length === 1, pushed.length);
      // the account signs in on another device: the first device's subscription stops
      const P2 = (await post('/api/login', { username: 'pushy', password: 'pushy-password' })).cookie;
      pushHigh = 4105;
      await get('/__scheduled?cron=*+*+*+*+*'); await wait(1500);
      ok('push: after the account signs in elsewhere the old device gets nothing and its subscription is removed', pushed.length === 1 && (await get('/api/push', P2)).json.endpoint === null, pushed.length);
      // a push service that says the subscription is gone: removed
      await post('/api/push', { sub: sub('gone'), alerts: { ...alerts, levels: [{ p: 4001, dir: 1, name: 'Near', at: Date.now() - 300000 }] } }, P2);
      await get('/__scheduled?cron=*+*+*+*+*');
      for (let i = 0; i < 20 && pushed.length < 2; i++) await wait(300);
      await wait(500);
      const del = await post('/api/push', { sub: sub('dev3'), alerts }, P2);
      const stop = await get('/api/push', P2, { method: 'DELETE' });
      ok('push: a subscription the push service no longer knows is removed; Notifications off deletes it', pushed.length === 2 && pushed[1].id === 'gone' && del.json.ok &&
        stop.json.ok && (await get('/api/push', P2)).json.endpoint === null, pushed.map(x => x.id));
    }
    // ---- COT (cot.mjs): the admin asks the CFTC now (the cron does it at minute 37); a customer reads the summary ----
    {
      const P4 = (await post('/api/login', { username: 'pushy', password: 'pushy-password' })).cookie;
      const before = (await get('/api/cot', P4)).json;
      const userRun = await post('/api/admin/cot', {}, P4), run = await post('/api/admin/cot', {}, A), again = await post('/api/admin/cot', {}, A);
      const c = (await get('/api/cot', P4)).json.cot;
      ok('cot: nothing before the first report; the admin\'s request stores three years (the next asks for the last weeks); a customer reads the summary and cannot ask',
        before.ok && before.cot === null && userRun.status === 403 && run.json.ok && run.json.ran === 'new week 2026-12-01' && again.json.ran === 'no new week' &&
        cftcAsked.join() === '157:088691,6:088691' && c && c.d === '2026-12-01' && c.prev === '2026-11-24' && c.net === 92000 && c.dNet === -990 && c.weeks.length === 52 &&
        c.years === 3 && (await get('/api/cot')).status === 401, { before: before.cot, run: run.json.ran, again: again.json.ran, asked: cftcAsked, c: c && { ...c, weeks: c.weeks.length } });
    }
    // ---- the market brief (brief.mjs): DeepSeek writes it (a stand-in); when DeepSeek fails, the rules ----
    {
      const P3 = (await post('/api/login', { username: 'pushy', password: 'pushy-password' })).cookie;
      const none = await get('/api/brief', P3);
      const fail = await post('/api/admin/brief', {}, A), userRun = await post('/api/admin/brief', {}, P3);
      const run = await post('/api/admin/brief', {}, A);
      const ub = (await get('/api/brief', P3)).json.brief, ab = run.json.brief, fb = fail.json.brief;
      ok('brief: written on an admin\'s request; DeepSeek out of balance leaves the rules (the admin sees why); then DeepSeek\'s text is kept; a customer sees neither note nor model and cannot ask',
        none.status === 200 && fail.json.ok && /^rules \(deepseek: 402 Insufficient Balance\)$/.test(fail.json.ran) && fb.src === 'rules' && /402/.test(fb.note) &&
        run.json.ran === 'ai deepseek-flash' && ab.src === 'ai' && ab.model === 'deepseek-flash' && !ab.note && /^Gold trades at [\d,]+\.\d\d$/.test(ab.headline) &&
        ub && ub.headline === ab.headline && ub.note === undefined && ub.model === undefined && Array.isArray(ub.watch) &&
        dsCalls.length === 2 && dsCalls.every(c => c.auth === 'Bearer sk-test-deepseek' && c.model === 'deepseek-flash' && c.format === 'json_object') &&
        userRun.status === 403 && (await get('/api/brief')).status === 401, { fail: fail.json.ran, run: run.json.ran, ub, dsCalls, userRun: userRun.status });
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { process.kill(-dev.pid); } catch {}
    mock.close(); fs.rmSync(state, { recursive: true, force: true });
  }
  done();
  if (process.exitCode) console.log(log.slice(-2000));
})().catch(e => { console.error(e); process.exit(1); });
