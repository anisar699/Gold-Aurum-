// The chart page's account part (docs/ACCOUNTS.md), offline: the page is served with the account <meta> the
// Worker adds, and its session socket (/api/session/ws) is mocked.
//  - the status bar shows the account, its access date, and Admin only for admins
//  - a {type:'logout'} message from the server sends the page to the sign-in page with the reason
//  - a socket the server refuses: the page asks /api/session why and follows that
//  - an access date that has passed signs the page out, unless the server says the account was renewed meanwhile;
//    Sign out calls /api/logout
//  - without the <meta> (the Claude copy, a local file) there is no account bar and no session socket
const fs = require('node:fs'), http = require('node:http');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), { ok, done } = require('../lib/check.js');
const snapshot = JSON.parse(fs.readFileSync(env.snapshot, 'utf8')), lwPath = env.lw();
const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
const frame = m => JSON.stringify(m) + '\x1e';
(async () => {
  const src = fs.readFileSync(env.html, 'utf8');
  let account = null;
  const app = http.createServer((q, r) => {
    const u = q.url.split('?')[0];
    if (u === '/api/history') { r.setHeader('content-type', 'application/json'); return r.end('{"bars":[]}'); }
    r.setHeader('content-type', 'text/html');
    if (u === '/login') return r.end('<!doctype html><title>login</title><p id="login">sign in</p>');
    r.end(account ? src.replace('<head>', '<head>\n<meta name="aurum-account" content="' + JSON.stringify(account).replace(/"/g, '&quot;') + '">') : src);
  });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.address().port;
  const browser = await chromium.launch(), errors = [];

  async function open(acc, opts = {}) {
    account = acc;
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'UTC' });
    const p = await ctx.newPage(), sockets = [], calls = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await p.route(/biquote\.io\/api\//, r => { const k = KEYS[new URL(r.request().url()).searchParams.get('interval')]; return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } }); });
    await p.routeWebSocket(/biquote\.io/, ws => ws.onMessage(m => { const o = JSON.parse(String(m).slice(0, -1)); if (o.protocol) ws.send(frame({})); }));
    await p.routeWebSocket(/\/api\/session\/ws$/, ws => { sockets.push(ws); if (opts.refuse) ws.close({ code: 1006 }); else ws.onMessage(m => { if (m === 'ping') ws.send('pong'); }); });
    await p.route('**/api/session', r => { calls.push('session'); return r.fulfill({ status: opts.refuse ? 401 : 200, json: opts.refuse ? { ok: false, reason: opts.refuse } : opts.session || { ok: true } }); });
    await p.route('**/api/logout', r => { calls.push('logout:' + r.request().method()); return r.fulfill({ json: { ok: true } }); });
    await p.goto(base + '/');
    return { p, ctx, sockets, calls };
  }
  const later = Math.floor(Date.now() / 1000) + 40 * 86400;

  // a user: account bar, no Admin link; the server signs the page out
  const U = await open({ u: 'sara', role: 'user', exp: later });
  await U.p.waitForFunction(() => window.LightweightCharts && !document.getElementById('acct').hidden, null, { timeout: 15000 });
  await U.p.waitForTimeout(500);
  const bar = await U.p.evaluate(() => ({ text: document.getElementById('acct').innerText, admin: !document.getElementById('acctAdmin').hidden,
    brief: !document.getElementById('briefWrap').hidden, install: !document.getElementById('installWrap').hidden }));
  ok('the status bar shows the account and its access date; no Admin link or Daily brief for a user; Install appears only when the browser offers it',
    /Signed in as sara · access until \d+ \w+ \d{4}/.test(bar.text) && !bar.admin && !bar.brief && !bar.install && U.sockets.length === 1, { bar, sockets: U.sockets.length });
  U.sockets[0].send(JSON.stringify({ type: 'logout', reason: 'other-device' }));
  await U.p.waitForURL(/\/login\?r=other-device$/, { timeout: 5000 }).catch(() => {});
  ok('a logout message from the server sends the page to sign in, with the reason', /\/login\?r=other-device$/.test(U.p.url()), U.p.url());
  await U.ctx.close();

  // an admin: the Admin link; Sign out
  const D = await open({ u: 'boss', role: 'admin', exp: null });
  await D.p.waitForFunction(() => !document.getElementById('acct').hidden, null, { timeout: 15000 });
  const dbar = await D.p.evaluate(() => ({ text: document.getElementById('acct').innerText, admin: !document.getElementById('acctAdmin').hidden }));
  // the daily brief: an image and a message from the chart's analysis
  await D.p.waitForFunction(() => document.getElementById('loading').hidden && window.LightweightCharts, null, { timeout: 15000 });
  await D.p.waitForTimeout(2500);
  await D.p.click('#briefBtn');
  await D.p.waitForTimeout(400);
  const br = await D.p.evaluate(() => {
    const cv = document.getElementById('briefCanvas'), x = cv.getContext('2d'), px = x.getImageData(0, 0, cv.width, cv.height).data;
    let lit = 0; for (let i = 0; i < px.length; i += 4 * 97) if (px[i] + px[i + 1] + px[i + 2] > 300) lit++;
    const text = document.getElementById('briefText').value;
    document.querySelector('#briefSize [data-h="1920"]').click();
    return { open: !document.getElementById('brief').hidden, w: cv.width, lit, text, tall: cv.height };
  });
  ok('an admin\'s Daily brief draws a 1080 px image and a WhatsApp message with bias, levels and the disclaimer; the status size is 1080×1920',
    br.open && br.w === 1080 && br.lit > 200 && /\*Bias\*/.test(br.text) && /15m: (Up|Down|Range)/.test(br.text) && /\*Resistance\*: \d/.test(br.text) && /\*Support\*: \d/.test(br.text) &&
    /not financial advice/.test(br.text) && br.tall === 1920, { open: br.open, lit: br.lit, tall: br.tall, text: br.text.slice(0, 300) });
  await D.p.click('#briefClose');
  await D.p.click('#signOut');
  await D.p.waitForURL(/\/login\?r=logged-out$/, { timeout: 5000 }).catch(() => {});
  ok('an admin sees the Admin link and no access date; Sign out calls /api/logout and goes to sign in',
    dbar.admin && !/access until/.test(dbar.text) && D.calls.includes('logout:POST') && /\/login\?r=logged-out$/.test(D.p.url()), { dbar, calls: D.calls, url: D.p.url() });
  await D.ctx.close();

  // the server refuses the socket: the page asks why
  const R = await open({ u: 'sara', role: 'user', exp: later }, { refuse: 'disabled' });
  await R.p.waitForURL(/\/login\?r=disabled$/, { timeout: 8000 }).catch(() => {});
  ok('a refused session socket: the page asks /api/session and goes to sign in with its reason', /\/login\?r=disabled$/.test(R.p.url()) && R.calls.includes('session'), { url: R.p.url(), calls: R.calls });
  await R.ctx.close();

  // the access date has passed
  const E = await open({ u: 'sara', role: 'user', exp: Math.floor(Date.now() / 1000) - 60 });
  await E.p.waitForURL(/\/login\?r=expired$/, { timeout: 8000 }).catch(() => {});
  ok('an access date in the past signs the page out', /\/login\?r=expired$/.test(E.p.url()) && E.calls.includes('session'), { url: E.p.url(), calls: E.calls });
  await E.ctx.close();
  // ...unless the account was renewed meanwhile (paid in another tab): the page keeps running with the new date
  const renewed = Math.floor(Date.now() / 1000) + 30 * 86400;
  const RN = await open({ u: 'sara', role: 'user', exp: Math.floor(Date.now() / 1000) - 60 }, { session: { ok: true, account: { u: 'sara', role: 'user', exp: renewed } } });
  await RN.p.waitForFunction(() => /access until/.test(document.getElementById('acct').innerText), null, { timeout: 8000 }).catch(() => {});
  await RN.p.waitForTimeout(1500);
  const rn = await RN.p.evaluate(() => ({ url: location.pathname, text: document.getElementById('acct').innerText }));
  const want = new Date(renewed * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  ok('a renewed account is not signed out at its old end date: the page shows the new date', rn.url === '/' && rn.text.includes('access until ' + want) && RN.calls.includes('session'), { rn, want });
  await RN.ctx.close();

  // no account (the Claude copy, a local file): nothing of the above
  const N = await open(null);
  await N.p.waitForFunction(() => window.LightweightCharts && document.getElementById('loading').hidden, null, { timeout: 15000 });
  await N.p.waitForTimeout(1000);
  const none = await N.p.evaluate(() => document.getElementById('acct').hidden);
  ok('without an account there is no account bar and no session socket', none && N.sockets.length === 0 && N.calls.length === 0, { hidden: none, sockets: N.sockets.length });
  await N.ctx.close();

  await browser.close(); app.close();
  done(errors);
})().catch(e => { console.error(e); process.exit(1); });
