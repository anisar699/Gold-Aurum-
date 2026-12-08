// The Cloudflare build (dist/): the chart runs live under its own security headers (no CSP violations), the
// Content-Security-Policy really blocks an inline script that differs from the one it was built for, and the
// sign-in and admin pages run under theirs. The headers are the ones the Worker sends (worker/security.mjs),
// as the build writes them into _headers.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), { ok, done } = require('../lib/check.js');
const snapshot = JSON.parse(fs.readFileSync(env.snapshot, 'utf8')), lwPath = env.lw();
const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
const frame = m => JSON.stringify(m) + '\x1e';
(async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'aurum-site-'));
  execFileSync(process.execPath, [path.resolve(__dirname, '../../tools/build_site.mjs'), out]);
  const blocks = {};   // _headers: "/page" then indented "Name: value" lines
  let cur = null;
  fs.readFileSync(path.join(out, '_headers'), 'utf8').split('\n').forEach(l => {
    if (/^\/\S+/.test(l)) blocks[cur = l.trim()] = {};
    else if (cur && /^\s+\S+:/.test(l)) { const i = l.indexOf(':'); blocks[cur][l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
  });
  const headers = blocks['/app.html'] || {};
  ok('the build writes the chart, landing, checkout, sign-in, admin, trial, help and Refer & Earn pages, each with a CSP for its own inline script and the hardening headers; no performance page',
    !fs.existsSync(path.join(out, 'perf.html')) && ['/app.html', '/home.html', '/pay.html', '/login.html', '/admin.html', '/trial.html', '/help.html', '/refer.html'].every(k => blocks[k] && /script-src 'sha256-[A-Za-z0-9+/=]{44}'/.test(blocks[k]['Content-Security-Policy'] || '') &&
      blocks[k]['X-Content-Type-Options'] === 'nosniff' && blocks[k]['X-Frame-Options'] === 'DENY') && !fs.existsSync(path.join(out, 'index.html')), Object.keys(blocks));
  let html = fs.readFileSync(path.join(out, 'app.html'), 'utf8');
  const other = { '/login': 'login.html', '/admin': 'admin.html', '/home': 'home.html', '/pay': 'pay.html', '/trial': 'trial.html', '/help': 'help.html', '/legal': 'legal.html', '/demo': 'demo.html', '/refer': 'refer.html' };
  // the Learn list and guides, at the Worker's addresses
  const guideFiles = fs.readdirSync(out).filter(f => /^learn-[a-z0-9-]+\.html$/.test(f)).sort();
  other['/learn'] = 'learn.html';
  for (const f of guideFiles) other['/learn/' + f.slice(6, -5)] = f;
  other['/methodology'] = 'methodology.html';
  other['/missing'] = 'notfound.html';   // the Worker answers an unknown address with this page, status 404
  // the Worker writes the plans and prices into the landing page's HTML (worker/plans.mjs); this server does the same
  const Plans = await import(path.resolve(__dirname, '../../../worker/plans.mjs'));
  const siteMeta = site => '<meta name="aurum-site" content="' + JSON.stringify(site).replace(/"/g, '&quot;') + '">';
  const mailSite = { plans: [{ name: 'Pro Plan', price: '$10', period: 'per month', features: ['Live chart'], usd: 10, days: 30 }],
    pay: { enabled: true, nets: ['trc20', 'bep20'] }, trial: true, support: 'help@example.com', refer: { on: true, pct: 25 } };
  const files = { '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'], '/sw.js': ['sw.js', 'text/javascript'], '/icons/icon-192.png': ['icons/icon-192.png', 'image/png'],
    '/icons/favicon-32.png': ['icons/favicon-32.png', 'image/png'], '/icons/apple-180.png': ['icons/apple-180.png', 'image/png'], '/offline.html': ['offline.html', 'text/html'] };
  // the demo's data in the Worker's shape (built later than the newest candle; the quote is that candle's close)
  // demoCap: when each timeframe was recorded (none: an older Worker's answer, recorded when it was built)
  let demoDown = false, demoCalls = 0, demoCap = null, fontDelay = 0;   // fontDelay: how late the landing page's heading font arrives (ms)
  const demoBody = () => {
    const c1 = snapshot.candles['1m'][0], last = {};
    Object.keys(snapshot.candles).forEach(k => { last[k] = Date.parse(snapshot.candles[k][0].openTime) / 1000; });
    return { builtAt: Date.parse(c1.openTime) + 82 * 60000, source: 'demo', last, candles: snapshot.candles, ...(demoCap ? { captured: demoCap } : {}),
      quote: { mid: +c1.close, timestamp: new Date(Date.parse(c1.openTime) + 60000).toISOString(), from: '1m', estimated: true, high: snapshot.quote.high, low: snapshot.quote.low, dayDiffPercent: 1.2, marketState: 'closed' } };
  };
  // the help page's status: by default no market or provider fields (an older Worker); tests set other answers
  let statusFor = t => ({ ok: true, now: t, last: t - 180 });
  const imgGets = [];   // every /img/ file the browser asked for (the landing page's picture checks read this)
  const app = http.createServer((q, r) => {
    const u = q.url.split('?')[0], pg = other[u] || (/^\/pay\/[A-Za-z0-9_-]{22}$/.test(u) ? 'pay.html' : undefined);
    if (u === '/api/public/status') { const t = Math.floor(Date.now() / 1000); r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify(statusFor(t))); }
    if (u === '/api/public/demo') { demoCalls++; if (demoDown) { r.statusCode = 503; r.setHeader('content-type', 'application/json'); return r.end('{"ok":false,"error":"Temporarily unavailable"}'); }
      r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify(demoBody())); }
    if (/^\/api\//.test(q.url)) { r.statusCode = 401; r.setHeader('content-type', 'application/json'); return r.end('{"ok":false,"reason":"logged-out"}'); }
    if (files[u]) { r.setHeader('content-type', files[u][1]); return r.end(fs.readFileSync(path.join(out, files[u][0]))); }
    if (/^\/img\/[a-z-]+\.(jpg|webp)$/.test(u) && fs.existsSync(path.join(out, u))) { imgGets.push(u); r.setHeader('content-type', u.endsWith('.webp') ? 'image/webp' : 'image/jpeg'); return r.end(fs.readFileSync(path.join(out, u))); }
    if (/^\/fonts\/[a-z0-9-]+\.woff2$/.test(u) && fs.existsSync(path.join(out, u))) { r.setHeader('content-type', 'font/woff2'); r.setHeader('cache-control', 'public, max-age=31536000, immutable');
      return setTimeout(() => r.end(fs.readFileSync(path.join(out, u))), fontDelay); }
    Object.entries(pg ? blocks['/' + pg] : headers).forEach(([k, v]) => r.setHeader(k, v)); r.setHeader('content-type', 'text/html');
    if (pg === 'notfound.html') r.statusCode = 404;
    let body = pg ? fs.readFileSync(path.join(out, pg), 'utf8') : html;
    // the Worker adds the support email to the sign-in page (here: when asked with ?sup=1)
    if (pg === 'login.html' && /[?&]sup=1/.test(q.url)) body = body.replace('<head>', '<head>\n<meta name="aurum-site" content="{&quot;support&quot;:&quot;help@example.com&quot;}">');
    // the landing page with a support email, a plan and payments on (here: when asked with ?mail=1)
    if (pg === 'home.html' && /[?&]mail=1/.test(q.url)) body = Plans.fillHome(body.replace('<head>', () => '<head>\n' + siteMeta(mailSite)), mailSite);
    // the same with the script blocked: what a reader that runs no JavaScript gets (here: when asked with ?raw=1)
    if (pg === 'home.html' && /[?&]raw=1/.test(q.url)) body = Plans.fillHome(body.replace('<head>', () => '<head>\n' + siteMeta(mailSite)), mailSite).replace(/<script>[\s\S]*?<\/script>/g, '');
    // the help page with a support email, trials, payments and Turnstile
    if (pg === 'help.html') body = body.replace('<head>', '<head>\n<meta name="aurum-site" content="' + JSON.stringify({ support: 'help@example.com', trial: true, pay: { enabled: true, nets: ['trc20'] }, turnstile: 'test-site-key' }).replace(/"/g, '&quot;') + '">');
    // the trial page with trials on, a support email and Turnstile
    if (pg === 'trial.html') body = body.replace('<head>', '<head>\n<meta name="aurum-site" content="' + JSON.stringify({ trial: true, support: 'help@example.com', turnstile: 'test-site-key' }).replace(/"/g, '&quot;') + '">');
    // the checkout with payments on and Turnstile (here: when asked with ?ts=1)
    if (pg === 'pay.html' && /[?&]ts=1/.test(q.url)) body = body.replace('<head>', '<head>\n<meta name="aurum-site" content="' + JSON.stringify({ plans: [{ name: 'Pro', price: '$10', usd: 10, days: 30 }],
      pay: { enabled: true, nets: ['trc20'] }, turnstile: 'test-site-key', support: 'help@example.com' }).replace(/"/g, '&quot;') + '">');
    // the checkout opened after a partner's link: payments on, the partner's code and its 10% discount filled in (here:
    // when asked with ?ref=1)
    if (pg === 'pay.html' && /[?&]ref=1/.test(q.url)) body = body.replace('<head>', '<head>\n<meta name="aurum-site" content="' + JSON.stringify({ plans: [{ name: 'Pro', price: '$10', usd: 10, days: 30 }],
      pay: { enabled: true, nets: ['trc20'] } }).replace(/"/g, '&quot;') + '">\n<meta name="aurum-ref" content="' + JSON.stringify({ code: 'GOLDPRO', discount: 10 }).replace(/"/g, '&quot;') + '">');
    // Refer & Earn: the program's settings; signed in as a customer with ?m=1
    const metaOf = (n, v) => '<meta name="' + n + '" content="' + JSON.stringify(v).replace(/"/g, '&quot;') + '">';
    const member = { u: 'mem1', role: 'user', exp: Math.floor(Date.now() / 1000) + 20 * 86400 };
    // (trials on, unless asked with ?nt=1)
    if (pg === 'refer.html') body = body.replace('<head>', '<head>\n' + metaOf('aurum-site', { support: 'help@example.com', trial: !/[?&]nt=1/.test(q.url), refer: { on: true, pct: 20, min: 20, holdHours: 24 } }) +
      (/[?&]m=1/.test(q.url) ? '\n' + metaOf('aurum-account', member) : ''));
    // the landing page with Refer & Earn off (?er=0), or on at 25% with trials off (?er=2)
    if (pg === 'home.html' && /[?&]er=[02]/.test(q.url)) body = body.replace('<head>', '<head>\n' + metaOf('aurum-site', { plans: [{ name: 'Pro Plan', price: '$10', usd: 10, days: 30 }],
      trial: /er=0/.test(q.url), refer: { on: /er=2/.test(q.url), pct: 25 } }));
    // the checkout of a signed-in member with 18 USDT in their Refer & Earn balance (here: when asked with ?bal=1)
    if (pg === 'pay.html' && /[?&]bal=1/.test(q.url)) body = body.replace('<head>', '<head>\n' + metaOf('aurum-site', { plans: [{ name: 'Pro', price: '$10', usd: 10, days: 30 }, { name: '3 Months', price: '$27', usd: 27, days: 90 }],
      pay: { enabled: true, nets: ['trc20'] } }) + '\n' + metaOf('aurum-account', member) + '\n' + metaOf('aurum-wallet', { code: 'MEM1', active: true, available: 18 }));
    r.end(body);
  });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + app.address().port + '/';
  const browser = await chromium.launch();
  async function open(rel) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const log = { violations: [], errors: [] };
    p.on('pageerror', e => log.errors.push(e.message));
    p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
    await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
    await p.route(/qrcode-generator/, r => r.abort());   // offline test: the checkout works without its QR code
    await p.route(/biquote\.io\/api\//, r => { const k = KEYS[new URL(r.request().url()).searchParams.get('interval')]; return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } }); });
    await p.routeWebSocket(/biquote\.io/, ws => ws.onMessage(m => { const o = JSON.parse(String(m).slice(0, -1)); if (o.protocol) ws.send(frame({})); }));
    await p.goto(url + (rel || ''));
    return { p, log };
  }
  const A = await open();
  await A.p.locator('#loading').waitFor({ state: 'hidden', timeout: 20000 }).catch(() => {});
  await A.p.waitForTimeout(1500);
  const live = await A.p.evaluate(() => ({ loading: !document.getElementById('loading').hidden, status: document.getElementById('statusText').textContent,
    legend: document.getElementById('legend').textContent.slice(0, 40), canvases: document.querySelectorAll('#chart canvas').length }));
  ok('the built site runs under its own CSP: chart drawn, feed connected', !live.loading && live.canvases > 0 && /XAU\/USD/.test(live.legend) && live.status !== 'Connecting', live);
  ok('no CSP violations and no page errors', A.log.violations.length === 0 && A.log.errors.length === 0, A.log);
  await A.p.close();

  html = html.replace('<script>', '<script> var __tampered__ = 1;', 1);   // change the inline script so its CSP hash no longer matches
  const B = await open();
  await B.p.waitForTimeout(2500);
  const blocked = await B.p.evaluate(() => ({ loading: !document.getElementById('loading').hidden, status: document.getElementById('statusText').textContent }));
  ok('an inline script that differs from the built one is blocked by the CSP', blocked.loading && B.log.violations.some(v => /script-src/.test(v)), { blocked, v: B.log.violations.slice(0, 2) });
  await B.p.close();

  // the sign-in page under its own CSP: no violations, a reason from ?r= is shown, a sign-in is sent as JSON
  const L = await open('login?r=other-device');
  await L.p.waitForTimeout(400);
  const lg = await L.p.evaluate(() => ({ msg: document.getElementById('msg').textContent, focus: document.activeElement && document.activeElement.id }));
  let sent = null;
  await L.p.route('**/api/login', r => { sent = { body: r.request().postData(), type: r.request().headers()['content-type'] }; return r.fulfill({ status: 401, json: { ok: false, error: 'Wrong username or password' } }); });
  await L.p.fill('#user', 'sara'); await L.p.fill('#pass', 'secret-pass'); await L.p.click('#go');
  await L.p.waitForFunction(() => /Wrong username/.test(document.getElementById('msg').textContent));
  ok('the sign-in page runs under its CSP, says why the user was signed out, and posts the credentials as JSON',
    /another device/.test(lg.msg) && lg.focus === 'user' && sent && /application\/json/.test(sent.type) && JSON.parse(sent.body).username === 'sara' &&
    L.log.violations.length === 0 && L.log.errors.length === 0, { lg, sent, log: L.log });
  const noForgot = await (async () => { const p2 = await open('login'); await p2.p.waitForTimeout(300); const v = await p2.p.evaluate(() => document.getElementById('forgotWrap').hidden); await p2.p.close(); return v; })();
  const savedMsg = await (async () => { const p2 = await open('login?r=saved-copy'); await p2.p.waitForTimeout(300); const v = await p2.p.evaluate(() => document.getElementById('msg').textContent); await p2.p.close(); return v; })();
  ok('security review #1: a saved copy of the chart sent here is told to sign in on the site', /saved copy of the chart does not work on its own/.test(savedMsg), savedMsg);
  await L.p.close();
  // an admin's sign-in: after the password, the code emailed to the owner
  {
    const C = await open('login'); let codeSent = null;
    await C.p.route(u => new URL(u).pathname === '/', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>chart</title>' }));
    await C.p.route('**/api/login', r => r.fulfill({ status: 202, json: { ok: false, code: true, challenge: 'C'.repeat(22), sentTo: 'ow…@example.com', minutes: 10 } }));
    await C.p.route('**/api/login/code', r => { codeSent = JSON.parse(r.request().postData() || '{}'); return r.fulfill({ json: { ok: true, account: { u: 'boss', role: 'admin', exp: null } } }); });
    await C.p.fill('#user', 'boss'); await C.p.fill('#pass', 'boss-password-1'); await C.p.click('#go');
    await C.p.waitForFunction(() => !document.getElementById('codeForm').hidden, null, { timeout: 5000 }).catch(() => {});
    const step = await C.p.evaluate(() => ({ lead: document.getElementById('codeLead').textContent, signinHidden: document.getElementById('signin').hidden, focus: document.activeElement.id }));
    await C.p.fill('#code', '12345'); await C.p.click('#cgo');
    const short = await C.p.textContent('#cmsg');
    await C.p.fill('#code', '123 456'); await C.p.click('#cgo');
    await C.p.waitForURL(u => new URL(u).pathname === '/', { timeout: 5000 }).catch(() => {});
    ok('an admin sign-in asks for the emailed code (where it went, how long it works), checks it has 6 digits, sends it with the challenge and opens the site',
      /ow…@example\.com/.test(step.lead) && /10 minutes/.test(step.lead) && step.signinHidden && step.focus === 'code' && /6 digits/.test(short) &&
      codeSent && codeSent.code === '123456' && codeSent.challenge === 'C'.repeat(22) && new URL(C.p.url()).pathname === '/' && C.log.errors.length === 0, { step, short, codeSent, url: C.p.url() });
    await C.p.close();
  }
  // "Forgot your password?": an email to support with the username (not sent anywhere by the page itself)
  const F = await open('login?sup=1');
  await F.p.evaluate(() => document.addEventListener('click', e => { if (e.target.closest('#forgot')) e.preventDefault(); }));
  await F.p.click('#forgot');
  const f1 = await F.p.evaluate(() => ({ msg: document.getElementById('forgotMsg').textContent, focus: document.activeElement.id }));
  await F.p.fill('#user', 'sara'); await F.p.click('#forgot');
  const f2 = await F.p.evaluate(() => ({ href: document.getElementById('forgot').href, msg: document.getElementById('forgotMsg').textContent }));
  const body = decodeURIComponent((/[?&]body=([^&]*)/.exec(f2.href) || [])[1] || '');
  ok('"Forgot your password?" asks for the username first, then opens an email to support with it and the contact given at purchase (a transaction ID alone is not enough, site audit R2); hidden without a support email',
    noForgot && /Type your username/.test(f1.msg) && f1.focus === 'user' && /^mailto:help@example\.com\?subject=Password%20reset%20for%20sara/.test(f2.href) &&
    /Username: sara/.test(body) && /email or contact I gave when buying/.test(body) && !/transaction ID/.test(body) &&
    /to that contact only: a transaction ID alone is not enough/.test(f2.msg) && F.log.violations.length === 0 && F.log.errors.length === 0, { noForgot, f1, f2, body, log: F.log });
  await F.p.close();
  // the visitor's own free trial: the form under its CSP, Turnstile, the request, then the chart; a device remembers it
  {
    const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } }), p = await ctx.newPage(), log = { violations: [], errors: [] };
    let sent = null;
    p.on('pageerror', e => log.errors.push(e.message));
    p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
    await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
    await p.route(/challenges\.cloudflare\.com\/turnstile/, r => r.fulfill({ contentType: 'application/javascript',
      body: 'window.turnstile={render:function(el,o){setTimeout(function(){o.callback("good-token")},50);return "w1"},reset:function(){}};window.onTurnstileReady&&window.onTurnstileReady();' }));
    // (the chart at / was altered by an earlier check on purpose: here / just has to be reached)
    await p.route(u => new URL(u).pathname === '/', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>chart</title><p>chart</p>' }));
    await p.route('**/api/trial', r => { sent = JSON.parse(r.request().postData() || '{}'); return r.fulfill({ json: { ok: true, account: { u: 'free.user', role: 'user', exp: 1, trial: 1 } } }); });
    await p.goto(url + 'trial');
    await p.fill('#user', 'free.user'); await p.fill('#pass', 'free-pass-1'); await p.fill('#pass2', 'free-pass-2');
    await p.click('#go');
    const mismatch = await p.textContent('#msg');
    await p.fill('#pass2', 'free-pass-1'); await p.fill('#email', 'me@example.com');
    await p.waitForTimeout(200); await p.click('#go');
    await p.waitForURL(u => new URL(u).pathname === '/', { timeout: 5000 }).catch(() => {});
    const landed = new URL(p.url()).pathname;
    await p.goto(url + 'trial'); await p.waitForTimeout(300);
    const again = await p.textContent('#msg');
    await ctx.close();
    ok('the trial page: checks the form, sends username, password, email and the Turnstile token, then opens the chart; the device remembers its trial',
      /differ/.test(mismatch) && sent && sent.username === 'free.user' && sent.password === 'free-pass-1' && sent.email === 'me@example.com' && sent.turnstile === 'good-token' &&
      landed === '/' && /already used a free trial/.test(again) && log.violations.length === 0 && log.errors.length === 0, { mismatch, sent, landed, again, log });
  }
  // Help & Support: under its CSP; quick links, market hours and status, search, and the contact form with its ticket
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), p = await ctx.newPage(), log = { violations: [], errors: [] };
    let sent = null;
    p.on('pageerror', e => log.errors.push(e.message));
    p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
    await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
    await p.route(/challenges\.cloudflare\.com\/turnstile/, r => r.fulfill({ contentType: 'application/javascript',
      body: 'window.turnstile={render:function(el,o){setTimeout(function(){o.callback("good-token")},50);return "w1"},reset:function(){}};window.onTurnstileReady&&window.onTurnstileReady();' }));
    await p.route('**/api/support', r => { sent = JSON.parse(r.request().postData() || '{}'); return r.fulfill({ json: { ok: true, ticket: 1042 } }); });
    await p.goto(url + 'help'); await p.waitForTimeout(600);
    const page1 = await p.evaluate(() => ({ quick: [...document.querySelectorAll('#quick a')].map(a => a.querySelector('b').textContent),
      open: document.getElementById('hOpen').textContent, brk: document.getElementById('hBreak').textContent, close: document.getElementById('hClose').textContent,
      market: document.getElementById('mText').textContent, price: document.getElementById('pText').textContent, direct: document.getElementById('direct').textContent }));
    // the live provider and the stored history are told apart (audit D07); the hour after the daily break is not "delayed"
    const statusCases = {
      normal: t => ({ ok: true, now: t, last: t - 180, every: 15, feed: { at: t - 120, t: t - 180 }, market: { open: true, since: 300 } }),
      reopened: t => ({ ok: true, now: t, last: t - 78 * 60, every: 15, feed: { at: t - 20, t: t - 60 }, market: { open: true, since: 15 } }),
      archive: t => ({ ok: true, now: t, last: t - 90 * 60, every: 15, feed: { at: t - 300, t: t - 360 }, market: { open: true, since: 300 } }),
      provider: t => ({ ok: true, now: t, last: t - 55 * 60, every: 15, feed: { at: t - 300, t: t - 55 * 60 }, market: { open: true, since: 300 } }),
      unreachable: t => ({ ok: true, now: t, last: t - 55 * 60, every: 15, feed: { at: t - 300, t: null }, market: { open: true, since: 300 } }),
      closed: t => ({ ok: true, now: t, last: t - 3000 * 60, every: 15, feed: { at: t - 300, t: t - 3000 * 60 }, market: { open: false, since: 2000 } })
    }, seen = {};
    for (const [k, fn] of Object.entries(statusCases)) {
      statusFor = fn; await p.reload(); await p.waitForFunction(() => !/Checking/.test(document.getElementById('pSub').textContent), null, { timeout: 5000 }).catch(() => {});
      seen[k] = await p.evaluate(() => ({ live: document.getElementById('fText').textContent, liveDot: document.getElementById('fDot').className, store: document.getElementById('pText').textContent,
        storeDot: document.getElementById('pDot').className, storeSub: document.getElementById('pSub').textContent }));
    }
    statusFor = t => ({ ok: true, now: t, last: t - 180 }); await p.reload(); await p.waitForTimeout(300);
    ok('Help status: live prices and the stored history apart; after the daily break the stored history is "catching up", not delayed; a stuck archive or a silent provider is named',
      seen.normal.live === 'Live prices: working' && seen.normal.store === 'Stored history: up to date' && /on/.test(seen.normal.storeDot) &&
      seen.reopened.live === 'Live prices: working' && seen.reopened.store === 'Stored history: catching up' && !/bad/.test(seen.reopened.storeDot) &&
      seen.archive.live === 'Live prices: working' && seen.archive.store === 'Stored history: behind' && /bad/.test(seen.archive.storeDot) && /live chart may still move/.test(seen.archive.storeSub) &&
      seen.provider.live === 'Live prices: delayed' && /bad/.test(seen.provider.liveDot) && seen.unreachable.live === 'Live prices: delayed' &&
      seen.closed.live === 'Live prices: paused' && seen.closed.store === 'Stored history: paused' && !/bad/.test(seen.closed.storeDot + seen.closed.liveDot), seen);
    await p.fill('#q', 'network');
    const found = await p.evaluate(() => [...document.querySelectorAll('#faq details')].filter(d => !d.hidden).map(d => d.querySelector('summary').textContent));
    await p.fill('#q', 'zzqx'); const none = await p.evaluate(() => !document.getElementById('noHit').hidden && ![...document.querySelectorAll('#faq details')].some(d => !d.hidden));
    await p.fill('#q', '');
    await p.selectOption('#topic', 'payment');
    const orderShown = await p.evaluate(() => !document.getElementById('orderWrap').hidden);
    await p.fill('#email', 'buyer@example.com'); await p.fill('#text', 'My payment is not shown yet, network TRC20.');
    await p.waitForTimeout(300); await p.click('#send');
    await p.waitForFunction(() => !document.getElementById('sent').hidden, null, { timeout: 5000 }).catch(() => {});
    const done = await p.evaluate(() => ({ ticket: document.getElementById('ticket').textContent, to: document.getElementById('sentTo').textContent }));
    await ctx.close();
    ok('Help: quick links (trial, buy, forgot password, contact), market hours in the visitor\'s time, market and price status, the support address',
      page1.quick.join() === 'Start free trial,Buy a plan,Forgot password,Contact us' && /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\w* \d\d:\d\d$/.test(page1.open) &&
      /^\d\d:\d\d – \d\d:\d\d/.test(page1.brk) && /^\w+ \d\d:\d\d$/.test(page1.close) && /^Gold market: (open|closed)$/.test(page1.market) &&
      /^Stored history: (up to date|paused)$/.test(page1.price) && /help@example\.com/.test(page1.direct), page1);
    ok('Help: the search keeps only matching answers (and says when none match)', found.length >= 2 &&
      found.some(t => /Which network/.test(t)) && none, found);
    ok('Help: the contact form (payment adds the order field) sends topic, email, message and the Turnstile token, and shows the ticket number; no CSP problems',
      orderShown && sent && sent.topic === 'payment' && sent.email === 'buyer@example.com' && /TRC20/.test(sent.message) && sent.turnstile === 'good-token' &&
      done.ticket === '#1042' && done.to === 'buyer@example.com' && log.violations.length === 0 && log.errors.length === 0, { sent, done, log });
  }
  // the public demo: built with no price-provider address and framable only by the site itself; the page renders the
  // real chart on recorded candles with no account, no live feed and no request to the provider
  {
    const demoHtml = fs.readFileSync(path.join(out, 'demo.html'), 'utf8');
    ok('the demo build carries no price-provider address and allows same-origin framing (only the demo page)',
      !/biquote\.io|wss:/.test(demoHtml) && /<!--DEMOPAGE-->/.test(demoHtml) && (blocks['/demo.html'] || {})['X-Frame-Options'] === 'SAMEORIGIN' &&
      /frame-ancestors 'self'/.test(blocks['/demo.html']['Content-Security-Policy']) && !/biquote|wss:/.test(blocks['/demo.html']['Content-Security-Policy']), Object.keys(blocks['/demo.html'] || {}));
    // the recorded-mode words are in the built page before any data arrives (audit U2)
    ok('the demo page says "recorded" from its first paint: never "Live spot feed" or "Connecting to the gold feed"',
      /<span id="srcNote">Demo · recorded candles<\/span>/.test(demoHtml) && /<span id="statusText">Loading<\/span>/.test(demoHtml) && !/Live spot feed|Connecting to the gold feed/.test(demoHtml) &&
      /<title>Demo · recorded candles · /.test(demoHtml));
    // a live account's journal and timeframe saved in this browser (audit C9): the demo neither shows nor changes them
    const ctxD = await browser.newContext({ viewport: { width: 1280, height: 760 }, timezoneId: 'Asia/Karachi' });
    await ctxD.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1');
      localStorage.setItem('aurum.tf', '"1H"');
      localStorage.setItem('aurum.saJournal', JSON.stringify({ intraday: { iAL1735700000: { id: 'iAL1735700000', mode: 'intraday', type: 'A', d: 1, tf: '15m', t: 1735700000, entry: 2600, sl: 2590, tps: [2610, 2620, 2630], grade: 'B', score: 70, ev: [], status: 'SL', R: -1, done: true } } })); } });
    const D2 = await ctxD.newPage(), D2log = { violations: [], errors: [] }, forbidden = [];
    D2.on('pageerror', e => D2log.errors.push(e.message));
    D2.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) D2log.violations.push(t); });
    await D2.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
    await D2.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await D2.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
    await D2.route(/biquote\.io|\/api\/session|\/api\/history|\/XAUUSD\//, r => { forbidden.push(r.request().url()); return r.abort(); });
    // first the demo data is down (audit C6): an error state with a Retry; timeframe changes and going off/online stay in the demo
    demoDown = true; demoCalls = 0;
    await D2.goto(url + 'demo');
    await D2.waitForFunction(() => /could not load/.test(document.getElementById('loadingText').textContent), null, { timeout: 15000 }).catch(() => {});
    const down = await D2.evaluate(() => ({ status: document.getElementById('statusText').textContent, text: document.getElementById('loadingText').textContent, retry: !!document.getElementById('demoRetry'),
      note: document.getElementById('srcNote').textContent }));
    await D2.click('#tfs button[data-tf="5m"]'); await D2.waitForTimeout(300);
    const afterTf = await D2.evaluate(() => ({ text: document.getElementById('loadingText').textContent, retry: !!document.getElementById('demoRetry') }));
    await ctxD.setOffline(true); await D2.evaluate(() => window.dispatchEvent(new Event('offline'))); await D2.waitForTimeout(200);
    await ctxD.setOffline(false); await D2.evaluate(() => window.dispatchEvent(new Event('online'))); await D2.waitForTimeout(500);
    const callsDown = demoCalls;
    demoDown = false;
    await D2.click('#demoRetry');
    await D2.waitForFunction(() => document.getElementById('loading').hidden && window.LightweightCharts, null, { timeout: 15000 }).catch(() => {});
    await D2.waitForTimeout(1200);
    const dv = await D2.evaluate(() => ({ canvases: document.querySelectorAll('#chart canvas').length, status: document.getElementById('statusText').textContent, age: document.getElementById('age').textContent,
      banner: (document.getElementById('banner') && !document.getElementById('banner').hidden) ? document.getElementById('banner').innerText : '',
      tops: [...document.querySelectorAll('#banner a')].map(a => a.getAttribute('href') + '|' + a.getAttribute('target')),
      price: document.getElementById('price').textContent, bid: document.getElementById('bid').textContent, ask: document.getElementById('ask').textContent, spr: document.getElementById('spr').textContent,
      note: document.getElementById('srcNote').textContent, tf: [...document.querySelectorAll('#tfs button')].find(b => b.getAttribute('aria-pressed') === 'true').dataset.tf,
      acctHidden: !document.getElementById('acct') || document.getElementById('acct').hidden, brief: document.getElementById('briefWrap') ? !document.getElementById('briefWrap').hidden : false }));
    // History: the live journal's 2025 entry is not shown in the demo
    const hist = await D2.evaluate(() => { document.getElementById('tab-setups').click(); document.querySelector('#saViews [data-v="hist"]').click();
      return { rows: [...document.querySelectorAll('#saBody .sa-row')].map(e => e.dataset.id), body: (document.getElementById('saBody') || {}).textContent || '' }; });
    // switching the zone to UTC relabels the range's last candle with the chart (audit U2)
    await D2.selectOption('#tz', 'UTC'); await D2.waitForTimeout(300);
    const utc = await D2.evaluate(() => ({ banner: document.getElementById('banner').innerText, age: document.getElementById('age').textContent }));
    const ls = await D2.evaluate(() => ({ tf: localStorage.getItem('aurum.tf'), journal: localStorage.getItem('aurum.saJournal'), demoTf: localStorage.getItem('aurum-demo.tf') }));
    await ctxD.close();
    ok('the demo: a failed load shows "Demo unavailable" with a Retry; a timeframe change and going off/online stay in the demo with no request to the live feed or the account API; Retry renders the chart without reloading (audit C6)',
      down.status === 'Demo unavailable' && down.retry && down.note === 'Demo · recorded candles' && afterTf.retry && /could not load/.test(afterTf.text) && callsDown === 1 && demoCalls === 2 &&
      dv.canvases > 0 && forbidden.length === 0, { down, afterTf, callsDown, demoCalls, forbidden });
    ok('the demo renders "Recorded" with the time its recording reaches and the zone, the newest close as its price, no bid, ask or spread (audit C5), and its links leave the frame (audit C8: the trial and plans links go to the top window, the method link opens a new tab)',
      dv.status === 'Recorded' && /^recorded up to 28 Nov, 00:45 GMT\+5$/.test(dv.age) && dv.price === '3,654.06' && dv.bid === '—' && dv.ask === '—' && dv.spr === '—' &&
      dv.tops.length >= 2 && dv.tops.every(x => /\|(_top|_blank)$/.test(x)) && dv.tops.filter(x => /\|_top$/.test(x)).length >= 2 && dv.tops.filter(x => /\|_blank$/.test(x)).every(x => /^\/methodology#setups\|/.test(x)) && dv.acctHidden && !dv.brief && D2log.violations.length === 0 && D2log.errors.length === 0, { dv, log: D2log });
    ok('the banner: recorded candles, both years of the range, the zone, estimated liquidity, unvalidated setups; it follows a zone change (audit U1, U2)',
      /Demo · recorded candles, no sign-up/.test(dv.banner) && /21 Apr 2025 – 2[78] Nov 2026/.test(dv.banner) && /recorded up to 28 Nov, 00:45 GMT\+5/.test(dv.banner) &&
      /estimated liquidity zones/.test(dv.banner) && /unvalidated/.test(dv.banner) && /recorded up to 27 Nov, 19:45 UTC/.test(utc.banner) && /19:45 UTC$/.test(utc.age), { banner: dv.banner, utc });
    ok('the demo keeps its own preferences and never shows the live journal: the saved 1H timeframe and the 2025 journal entry stay untouched and unseen (audit C9)',
      dv.tf !== '1H' && ls.tf === '"1H"' && /iAL1735700000/.test(ls.journal || '') && ls.demoTf === '"5m"' && !hist.rows.includes('iAL1735700000') && !/2,600\.00/.test(hist.body), { tf: dv.tf, ls, hist: hist.rows.slice(0, 5) });
    // chart audit TA2: recorded while its newest minute was still open (19:44:25), the demo says how far the recording
    // really goes, not the minute's scheduled end (19:45)
    {
      const cap = Date.parse(snapshot.candles['1m'][0].openTime) + 25000; demoCap = {}; Object.keys(snapshot.candles).forEach(k => { demoCap[k] = cap; });
      const ctxE = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'UTC' }), E = await ctxE.newPage();
      await E.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
      await E.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
      await E.route(/biquote\.io|\/api\/session|\/api\/history|\/XAUUSD\//, r => r.abort());
      await E.addInitScript(() => localStorage.setItem('aurum-demo.tz', '"UTC"'));
      await E.goto(url + 'demo');
      await E.waitForFunction(() => document.getElementById('loading').hidden && /recorded up to/.test(document.getElementById('age').textContent), null, { timeout: 15000 }).catch(() => {});
      const ev = await E.evaluate(() => ({ age: document.getElementById('age').textContent, banner: document.getElementById('banner').innerText }));
      demoCap = null; await ctxE.close();
      ok('chart audit TA2: a demo recorded while its newest minute was open shows the recording time (19:44), not the minute\'s end (19:45)', /recorded up to 27 Nov, 19:44 UTC$/.test(ev.age) && /recorded up to 27 Nov, 19:44 UTC/.test(ev.banner), ev);
    }
  }
  // the legal page: five sections, no script, no CSP problems
  {
    const L2 = await open('legal'); await L2.p.waitForTimeout(300);
    const lg2 = await L2.p.evaluate(() => ({ ids: [...document.querySelectorAll('main section')].map(s => s.id), scripts: document.scripts.length, h: document.querySelector('h1').textContent }));
    ok('the legal page has the Terms, Privacy, Refund, Refer & Earn and Risk sections, runs no script and has no CSP problems',
      lg2.ids.join() === 'terms,privacy,refunds,refer,risk' && lg2.scripts === 0 && L2.log.violations.length === 0 && L2.log.errors.length === 0, lg2);
    await L2.p.close();
  }
  // the landing page's trial buttons lead to /trial
  {
    const H = await open('home?mail=1'); await H.p.waitForTimeout(300);
    const hrefs = await H.p.evaluate(() => [...document.querySelectorAll('[data-trial]')].map(a => a.getAttribute('href')));
    ok('the landing page\'s trial buttons open the trial page', hrefs.length === 2 && hrefs.every(h => h === '/trial'), hrefs);
    await H.p.close();
    // the demo framed in the landing page (desktop): its trial link opens the trial page at the top, not in the frame (audit C8)
    const H2 = await open('home');
    await H2.p.evaluate(() => document.getElementById('demoEmbed').scrollIntoView());
    const fr = await H2.p.waitForSelector('#demoEmbed iframe', { timeout: 8000 }).then(h => h.contentFrame()).catch(() => null);
    let topUrl = null, inFrame = null;
    let frameTheme = null;
    if (fr) {
      await fr.waitForSelector('#banner a.go', { state: 'visible', timeout: 15000 }).catch(() => {});
      frameTheme = await fr.evaluate(() => [document.documentElement.dataset.theme, matchMedia('(prefers-color-scheme: light)').matches, document.getElementById('shareBtn').hidden]).catch(() => null);
      await Promise.all([H2.p.waitForURL(/\/trial$/, { timeout: 8000 }).catch(() => {}), fr.click('#banner a.go').catch(e => { inFrame = String(e.message).slice(0, 120); })]);
      topUrl = H2.p.url();
    }
    ok('the demo framed in the landing page opens "Start free trial" in the whole window, not inside the frame (audit C8)', !!fr && /\/trial$/.test(topUrl || ''), { framed: !!fr, topUrl, inFrame });
    ok('the demo framed in the dark landing page stays dark on a light device (theme Auto)', !!frameTheme && frameTheme[0] === 'dark' && frameTheme[1] === true, frameTheme);
    ok('the demo framed in the landing page hides Share (a frame can neither share nor save a file)', !!frameTheme && frameTheme[2] === true, frameTheme);
    await H2.p.close();
  }
  // the demo on a short phone (site audit F6): the notice in its short form (the same facts: recorded, until when, not
  // moving, estimated zones, unvalidated setups) and the chart starting in the upper half of the screen, in both themes
  {
    const res = [];
    for (const theme of ['dark', 'light']) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true, colorScheme: theme }), p = await ctx.newPage();
      await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
      await p.route(/fonts\.(googleapis|gstatic)\.com|biquote\.io/, r => r.abort());
      await p.goto(url + 'demo');
      await p.waitForFunction(() => document.getElementById('loading').hidden && !document.getElementById('banner').hidden, null, { timeout: 15000 }).catch(() => {});
      res.push(await p.evaluate(t => { const b = document.getElementById('banner'), cs = getComputedStyle(document.body);
        return { theme: t, bg: cs.backgroundColor, banner: b.innerText.replace(/\s+/g, ' '), bannerH: Math.round(b.getBoundingClientRect().height),
          chartTop: Math.round(document.querySelector('.chart-wrap').getBoundingClientRect().top), sw: document.documentElement.scrollWidth }; }, theme));
      await ctx.close();
    }
    ok('demo on a 390 × 664 phone: the notice in its short form keeps the facts (a demo, recorded up to when, estimated zones, unvalidated setups) in two lines and the chart starts by 350 px, in both themes (it began near 471 px)',
      res.length === 2 && res[0].bg !== res[1].bg && res.every(r => /^Demo · recorded up to \d+ \w+, \d\d:\d\d \S+\. Liquidity zones are estimated; setups are unvalidated\. Start free trial/.test(r.banner) &&
        !/Price-derived/.test(r.banner) && r.bannerH <= 80 && r.chartTop <= 350 && r.sw <= 390), res);
  }
  // "unvalidated" is not a dead end: where a visitor meets it (the demo notice, the landing page's Setup analyzer card,
  // Help's answer) it leads to how setups are tested; exactly one such link shows in the notice, in either form
  {
    const notice = [];
    for (const [name, opts] of [['phone', { viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true }], ['computer', { viewport: { width: 1366, height: 800 } }]]) {
      const ctx = await browser.newContext(opts), p = await ctx.newPage();
      await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
      await p.route(/fonts\.(googleapis|gstatic)\.com|biquote\.io/, r => r.abort());
      await p.goto(url + 'demo');
      await p.waitForFunction(() => document.getElementById('loading').hidden && !document.getElementById('banner').hidden, null, { timeout: 15000 }).catch(() => {});
      notice.push({ name, ...await p.evaluate(() => { const l = [...document.querySelectorAll('#banner a[href="/methodology#setups"]')].filter(a => a.getClientRects().length);
        return { n: l.length, text: l[0] && l[0].textContent, target: l[0] && l[0].target, rel: l[0] && l[0].rel, sw: document.documentElement.scrollWidth, iw: innerWidth }; }) });
      await ctx.close();
    }
    const Hm = await open('home'), card = await Hm.p.evaluate(() => [...document.querySelectorAll('#features a[href="/methodology#setups"]')].map(a => a.textContent + '|' + a.closest('.card').querySelector('h3').textContent));
    await Hm.p.close();
    const Hp = await open('help'), faq = await Hp.p.evaluate(() => [...document.querySelectorAll('details')].filter(d => /Validated/.test(d.querySelector('summary').textContent)).map(d => [...d.querySelectorAll('a[href="/methodology#setups"]')].map(a => a.textContent).join()));
    await Hp.p.close();
    ok('"unvalidated" leads to how setups are tested: one link in the demo notice on a phone and on a computer (new tab, no opener), one in the landing page\'s Setup analyzer card, one in Help\'s Validated answer',
      notice.every(n => n.n === 1 && n.text === 'unvalidated' && n.target === '_blank' && /noopener/.test(n.rel) && n.sw <= n.iw) && card.length === 1 && /^How setups are tested\|Setup analyzer$/.test(card[0]) && faq.length === 1 && faq[0] === 'Methodology',
      { notice, card, faq });
  }
  // the link from "unvalidated" lands on its section with the heading in view, on a computer and a phone (the page keeps
  // settling for a moment after a jump, so the heading needs room above it)
  {
    const landed = [];
    for (const [name, opts] of [['computer', { viewport: { width: 1280, height: 800 } }], ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
      const ctx = await browser.newContext(opts), p = await ctx.newPage();
      await p.route(/fonts\.(googleapis|gstatic)\.com|cloudflareinsights/, r => r.fulfill({ body: '', contentType: 'text/css' }));
      await p.goto(url + 'methodology#setups', { waitUntil: 'load' });
      // the jump is a smooth scroll of about a second: wait until the position has not moved for three samples
      let prev = -1, still = 0;
      for (let i = 0; i < 40 && still < 3; i++) { const y = await p.evaluate(() => Math.round(scrollY)); still = (y === prev && y > 0) ? still + 1 : 0; prev = y; await p.waitForTimeout(300); }
      landed.push({ name, ...await p.evaluate(() => { const r = document.getElementById('setups').getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), ih: innerHeight, y: Math.round(scrollY) }; }) });
      await ctx.close();
    }
    ok('the methodology link from "unvalidated" lands on "Setups and how they are tested" with its heading fully in view (computer and phone)',
      landed.every(l => l.y > 0 && l.top >= 0 && l.bottom <= l.ih * 0.5), landed);
  }
  // Turnstile fails (Cloudflare cannot confirm the browser): the checkout says why and what to do, with a retry
  async function tsFailPage(ctxOpts) {
    const ctx = await browser.newContext(ctxOpts), p = await ctx.newPage(), log = { violations: [], errors: [] }, calls = [];
    p.on('pageerror', e => log.errors.push(e.message));
    p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
    await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
    await p.route(/qrcode-generator/, r => r.abort());
    await p.exposeFunction('tsCall', c => calls.push(c));
    await p.route(/challenges\.cloudflare\.com\/turnstile/, r => r.fulfill({ contentType: 'application/javascript',
      body: 'window.turnstile={render:function(el,o){window.tsCall("render:"+o.sitekey);setTimeout(function(){o["error-callback"]("600010")},50);return "w1"},reset:function(){window.tsCall("reset")}};window.onTurnstileReady&&window.onTurnstileReady();' }));
    await p.goto(url + 'pay?ts=1');
    await p.waitForFunction(() => !document.getElementById('tsMsg').hidden, null, { timeout: 5000 }).catch(() => {});
    const before = await p.evaluate(() => document.getElementById('tsText').textContent);
    await p.fill('#user', 'buyer.one'); await p.fill('#pass', 'buyer-pass-1'); await p.fill('#pass2', 'buyer-pass-1'); await p.click('#go');
    const submit = await p.evaluate(() => document.getElementById('msg').textContent);
    await p.click('#tsRetry');
    const after = { hidden: await p.evaluate(() => document.getElementById('tsMsg').hidden), calls: calls.slice() };
    await ctx.close();
    return { before, submit, after, log };
  }
  const tsPc = await tsFailPage({ viewport: { width: 1280, height: 800 } });
  const tsPhoneDesktop = await tsFailPage({ viewport: { width: 980, height: 1800 }, screen: { width: 393, height: 873 }, hasTouch: true, isMobile: false,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' });
  ok('a failed Turnstile check is explained (code, other browser, support email) with a Try again that resets it; the order is not sent',
    /could not confirm this browser \(code 600010\)/.test(tsPc.before) && /help@example\.com/.test(tsPc.before) && /did not pass/.test(tsPc.submit) &&
    tsPc.after.hidden && tsPc.after.calls.join() === 'render:test-site-key,reset' && tsPc.log.violations.length === 0 && tsPc.log.errors.length === 0, tsPc);
  ok('a phone in "Desktop site" mode (a computer\'s user agent with a touch screen) is told to turn that mode off', /"Desktop site" mode: turn it off/.test(tsPhoneDesktop.before), tsPhoneDesktop.before);
  // the checkout after a partner's link: the code is filled in with its discount on the first payment (not a renewal),
  // checked as typed and before sending, sent in upper case; a code the server refuses is pointed out
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }), p = await ctx.newPage(), log = { violations: [], errors: [] }, sent = [];
    p.on('pageerror', e => log.errors.push(e.message));
    p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
    await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
    await p.route(/qrcode-generator|challenges\.cloudflare\.com/, r => r.abort());
    const asked = [];
    await p.route('**/api/pay/ref/*', r => { const c = decodeURIComponent(r.request().url().split('/').pop()); asked.push(c);
      return c === 'GOLDPRO' ? r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, code: 'GOLDPRO', discount: 10 }) })
        : r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'That referral code is not recognised. Check it, or leave the box empty.' }) }); });
    await p.route('**/api/pay/order', r => { sent.push(r.request().postDataJSON());
      return r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'That referral code is not recognised. Check it, or leave the box empty.', field: 'ref' }) }); });
    await p.goto(url + 'pay?ref=1');
    const filled = await p.inputValue('#ref'), shown = await p.evaluate(() => getComputedStyle(document.getElementById('ref')).textTransform);
    const look = () => p.evaluate(() => { const pr = document.querySelector('#plans .choice .p'), n = document.getElementById('refNote');
      return { price: pr.textContent, struck: (pr.querySelector('s') || {}).textContent || '', note: n.hidden ? '' : n.textContent, bad: n.classList.contains('bad') }; });
    const first = await look();
    await p.click('.tabs button[data-kind="renew"]'); const renew = await look();
    await p.click('.tabs button[data-kind="new"]');
    await p.fill('#ref', ''); const cleared = await look();
    await p.fill('#ref', 'goldpro2'); await p.waitForFunction(() => /not recognised/.test(document.getElementById('refNote').textContent), null, { timeout: 5000 }).catch(() => {});
    const unknown = await look();
    await p.fill('#ref', 'goldpro'); await p.waitForFunction(() => !!document.querySelector('#plans .choice .p s'), null, { timeout: 5000 }).catch(() => {});
    const typed = await look(), askedThen = asked.join();
    await p.fill('#user', 'buyer.two'); await p.fill('#pass', 'buyer-pass-2'); await p.fill('#pass2', 'buyer-pass-2');
    await p.fill('#ref', 'gold pro'); await p.click('#go');
    const local = { msg: await p.textContent('#msg'), sent: sent.length, focus: await p.evaluate(() => document.activeElement.id) };
    await p.fill('#ref', 'goldpro2'); await p.click('#go');
    await p.waitForFunction(() => /not recognised/.test(document.getElementById('msg').textContent), null, { timeout: 5000 }).catch(() => {});
    const server = { msg: await p.textContent('#msg'), focus: await p.evaluate(() => document.activeElement.id), body: sent[0] };
    await ctx.close();
    ok('the checkout after a partner\'s link shows the plan at its first-payment price (10 struck, 9 USDT) and says renewals are at the full price; a renewal shows the full price',
      first.struck === '10' && first.price === '109 USDT' && /10% off this first payment\. Renewals are at the full price/.test(first.note) &&
      renew.struck === '' && renew.price === '10 USDT' && /10% off an account's first payment/.test(renew.note), { first, renew });
    ok('the checkout checks a typed code: none or an unknown one gives the full price (an unknown one is pointed out); the partner\'s code brings the discount back',
      cleared.price === '10 USDT' && cleared.note === '' && unknown.price === '10 USDT' && unknown.bad && /not recognised/.test(unknown.note) &&
      typed.struck === '10' && typed.price === '109 USDT' && askedThen === 'GOLDPRO2,GOLDPRO', { cleared, unknown, typed, askedThen });
    ok('the checkout after a partner\'s link has the code filled in; a malformed code is caught before sending; the code goes in upper case, and one the server refuses is pointed out',
      filled === 'GOLDPRO' && shown === 'uppercase' && /3–20 letters/.test(local.msg) && local.sent === 0 && local.focus === 'ref' &&
      sent.length === 1 && server.body.ref === 'GOLDPRO2' && server.body.username === 'buyer.two' && /not recognised/.test(server.msg) && server.focus === 'ref' &&
      log.violations.length === 0 && log.errors.length === 0, { filled, shown, local, server, log });
  }
  // an order's page when the server does not answer (site audit F4): it keeps asking by itself, says when a check
  // failed (never "not seen yet" then), and moves from review to paid without a reload
  {
    const T0 = Date.UTC(2026, 11, 7, 12, 0, 0), OID = 'Q'.repeat(22), seq = ['down', 'pending', 'down', 'pending', 'review', 'paid'], got = [];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), p = await ctx.newPage(), log = { violations: [], errors: [] };
    p.on('pageerror', e => log.errors.push(e.message));
    p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
    await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
    await p.route(/qrcode-generator|challenges\.cloudflare\.com/, r => r.abort());
    await p.route('**/api/pay/order/*', r => {
      // the server's clock as the page's fake one sees it: a minute after the order was made (polled every 15 s)
      const st = seq[got.length] || 'paid', t = Math.floor(T0 / 1000) + 60; got.push(st);
      if (st === 'down') return r.fulfill({ status: 503, json: { ok: false, error: 'Temporarily unavailable.' } });
      return r.fulfill({ json: { ok: true, order: { id: OID, kind: 'new', username: 'buyer.one', plan: 'Pro', days: 30, net: 'trc20', netLabel: 'TRC20 (Tron)', amount: '10.0347',
        address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', status: st, now: t, created: Math.floor(T0 / 1000), closes: Math.floor(T0 / 1000) + 3600, txidUntil: Math.floor(T0 / 1000) + 86400,
        accessTo: st === 'paid' ? t + 30 * 86400 : null, received: st === 'paid' ? '10.0347' : null } } });
    });
    await p.clock.install({ time: T0 });
    await p.goto(url + 'pay/' + OID + '?ts=1');
    const view = () => p.evaluate(() => ({ title: document.getElementById('oTitle').textContent, msg: document.getElementById('omsg').hidden ? '' : document.getElementById('omsg').textContent,
      pay: !document.getElementById('payBox').hidden, paid: !document.getElementById('paidBox').hidden, status: document.getElementById('oStatus').textContent, amount: document.getElementById('oAmount').textContent }));
    await p.waitForFunction(() => /Trying again automatically/.test(document.getElementById('omsg').textContent), null, { timeout: 5000 }).catch(() => {});
    const v1 = await view();
    await p.clock.runFor(5200);
    await p.waitForFunction(() => document.getElementById('oTitle').textContent === 'Complete your payment', null, { timeout: 5000 }).catch(() => {});
    const v2 = await view();
    await p.click('#check');
    await p.waitForFunction(() => /Could not check|Not seen/.test(document.getElementById('oStatus').textContent), null, { timeout: 5000 }).catch(() => {});
    const v3 = await view();
    await p.click('#check');
    await p.waitForFunction(() => /Not seen yet/.test(document.getElementById('oStatus').textContent), null, { timeout: 5000 }).catch(() => {});
    const v4 = await view();
    await p.clock.runFor(15200);
    await p.waitForFunction(() => document.getElementById('oTitle').textContent === 'We are checking your payment', null, { timeout: 5000 }).catch(() => {});
    const v5 = await view();
    await p.clock.runFor(60200);
    await p.waitForFunction(() => document.getElementById('oTitle').textContent === 'You are all set', null, { timeout: 5000 }).catch(() => {});
    const v6 = await view();
    await ctx.close();
    ok('an order\'s page whose first load fails shows no payment details yet and asks again by itself; then shows the order',
      v1.title === 'Loading your order…' && !v1.pay && /Temporarily unavailable\. Trying again automatically/.test(v1.msg) && v2.title === 'Complete your payment' && v2.pay && v2.amount === '10.0347' && v2.msg === '', { v1, v2 });
    ok('"I have paid: check now" says the check failed when the server does not answer (not "not seen yet"); "not seen yet" only after a check that worked',
      /^Could not check just now/.test(v3.status) && !/Not seen/.test(v3.status) && /^Not seen yet/.test(v4.status) && v4.msg === '', { v3: v3.status, v4: v4.status });
    ok('an order under review keeps being asked: it turns paid on the page without a reload', v5.paid && !v5.pay && v6.title === 'You are all set' && v6.paid &&
      got.join() === seq.join() && log.violations.length === 0 && log.errors.length === 0, { v5: v5.title, v6: v6.title, got, log });
  }
  // the admin page under its CSP (signed out here: it goes to the sign-in page)
  const D = await open('admin');
  await D.p.waitForURL(/\/login\?next=\/admin/, { timeout: 5000 }).catch(() => {});
  ok('the admin page runs under its CSP and sends a signed-out visitor to sign in', /\/login\?next=\/admin/.test(D.p.url()) && D.log.violations.length === 0 && D.log.errors.length === 0, { url: D.p.url(), log: D.log });
  // the landing page: without settings the plans say to sign in; no performance record, no link to one
  const Hm = await open('home');
  await Hm.p.waitForTimeout(400);
  const hm = await Hm.p.evaluate(() => ({ plans: document.querySelectorAll('.plan').length, record: !!document.getElementById('performance') || /\/performance|performance record/i.test(document.body.innerHTML),
    imgs: [...document.images].filter(i => i.complete && i.naturalWidth > 0).length, manifest: !!document.querySelector('link[rel=manifest]') }));
  await Hm.p.waitForTimeout(800);
  const swOk = await Hm.p.evaluate(() => navigator.serviceWorker.getRegistration().then(r => !!r));
  ok('the landing page runs under its CSP: screenshots load, a plan card, the service worker registers; no performance record or link',
    hm.plans === 1 && !hm.record && hm.imgs >= 2 && hm.manifest && swOk && Hm.log.violations.length === 0 && Hm.log.errors.length === 0, { hm, swOk, log: Hm.log });
  await Hm.p.close();
  // with a support email: every contact on the landing page is an email to it (no WhatsApp anywhere)
  const Hmail = await open('home?mail=1');
  await Hmail.p.waitForTimeout(400);
  const hmail = await Hmail.p.evaluate(() => ({ trial: [...document.querySelectorAll('[data-mail="trial"]')].map(a => a.getAttribute('href')),
    buttons: [...document.querySelectorAll('.plan a')].map(a => a.textContent + ' ' + a.getAttribute('href')), foot: document.querySelector('footer').innerText,
    faq: document.getElementById('faqMail').textContent, wa: /wa\.me|whatsapp/i.test(document.documentElement.outerHTML.replace(/<script>[\s\S]*<\/script>/, '')) || /whatsapp/i.test(document.body.innerText) }));
  ok('the landing page: plan buttons open an email to support with a ready subject; the address is shown in the footer and the FAQ; no WhatsApp',
    hmail.trial.length === 0 &&
    hmail.buttons.some(b => /^Pay 10 USDT · instant access \/pay\?plan=0$/.test(b)) && hmail.buttons.some(b => /^Or email us mailto:help@example\.com\?subject=Pro%20Plan/.test(b)) &&
    /help@example\.com/.test(hmail.foot) && / at help@example\.com/.test(hmail.faq) && !hmail.wa && Hmail.log.violations.length === 0 && Hmail.log.errors.length === 0, hmail);
  // GEO: the page's script draws the same cards the Worker wrote into the HTML, in their place (no second set)
  const hfill = await Hmail.p.evaluate(() => ({ n: document.querySelectorAll('#plans .plan').length, html: document.getElementById('plans').innerHTML, price: document.getElementById('faqPrice').textContent }));
  ok('GEO: with the script running the landing page shows one card per plan, the same markup the Worker wrote, and the price answer in the questions',
    hfill.n === 1 && hfill.html === Plans.plansHtml(mailSite) && hfill.price === Plans.priceAnswer(mailSite), { hfill, server: Plans.plansHtml(mailSite) });
  await Hmail.p.close();
  const Hraw = await open('home?raw=1');
  const hraw = await Hraw.p.evaluate(() => ({ scripts: [...document.scripts].filter(x => x.type !== 'application/ld+json').length, cards: [...document.querySelectorAll('#plans .plan')].map(x => x.innerText.replace(/\s+/g, ' ')),
    faq: [...document.querySelectorAll('#faq summary')].map(x => x.textContent.trim()), price: document.getElementById('faqPrice').textContent,
    app: [...document.querySelectorAll('script[type="application/ld+json"]')].map(x => JSON.parse(x.textContent)['@type'] || JSON.parse(x.textContent)['@graph'][0]['@type']) }));
  ok('GEO: without JavaScript the landing page still shows the plan with its price and period, the "How much does it cost?" answer with the price, and the question "What is XAUUSD Terminal?"',
    hraw.scripts === 0 && hraw.cards.length === 1 && /Pro Plan/.test(hraw.cards[0]) && /\$10/.test(hraw.cards[0]) && /per month/.test(hraw.cards[0]) && /Pay 10 USDT/.test(hraw.cards[0]) &&
    hraw.faq.includes('How much does it cost?') && hraw.faq.includes('What is XAUUSD Terminal?') && /^Pro Plan: \$10 per month\./.test(hraw.price) && hraw.app.includes('Organization'), hraw);
  // the support address is in the HTML the Worker sends (footer and "How do I contact you?"), so a reader with no script sees it
  const hrawMail = await Hraw.p.evaluate(() => ({ foot: document.querySelector('#footMail a') && document.querySelector('#footMail a').getAttribute('href'),
    faq: document.querySelector('#faqMail a') && document.querySelector('#faqMail a').getAttribute('href'), faqText: document.querySelector('#faqMail').parentElement.textContent.replace(/\s+/g, ' ').trim(),
    access: [...document.querySelectorAll('#faq details')].map(d => d.textContent.replace(/\s+/g, ' ').trim()).find(t => /^How do I get access/.test(t)) || '' }));
  ok('the support address is in the landing page\'s HTML with no script (footer and the contact answer), the contact answer promises a reply within 12 hours, and the access answer names the trial form\'s fields',
    hrawMail.foot === 'mailto:help@example.com' && hrawMail.faq === 'mailto:help@example.com' && /By email at help@example\.com\. We usually reply within 12 hours\./.test(hrawMail.faqText) &&
    /username and password, give your email and pass a short security check/.test(hrawMail.access), hrawMail);
  await Hraw.p.close();
  // the same page with its script running writes the address once (no second link beside the one in the HTML)
  {
    const Hm2 = await open('home?mail=1'); await Hm2.p.waitForTimeout(300);
    const one = await Hm2.p.evaluate(() => ({ foot: document.querySelectorAll('#footMail a').length, faq: document.querySelectorAll('#faqMail a').length }));
    ok('with the script running, the support address shows once in the footer and once in the contact answer', one.foot === 1 && one.faq === 1, one);
    await Hm2.p.close();
  }
  // the demo has one heading for readers and search engines, hidden from view (the chart is the page)
  const demoH1 = fs.readFileSync(path.join(out, 'demo.html'), 'utf8').match(/<h1[^>]*>[^<]*<\/h1>/g) || [];
  ok('GEO: the demo has one h1 naming it, visually hidden', demoH1.length === 1 && /XAUUSD Terminal demo/.test(demoH1[0]) && /position:absolute;width:1px/.test(demoH1[0]), demoH1);
  // the landing page's heading font (web/fonts): from this site and preloaded, the heading is one line from the first
  // paint; if the file is ever late the page keeps its fallback font, so nothing moves (layout shift under 0.02 on a
  // computer, where it was 0.22 when the swap came after the first paint)
  {
    const clsOf = async delay => {
      fontDelay = delay;
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } }), p = await ctx.newPage(), viol = [];
      await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
      p.on('console', m => { if (m.text().startsWith('CSP ')) viol.push(m.text()); });
      await p.addInitScript(() => { window.__cls = 0; new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
        document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))); });
      await p.goto(url + 'home', { waitUntil: 'load' }); await p.waitForTimeout(delay + 1500);
      const first = await p.evaluate(() => ({ cls: window.__cls, h: document.querySelector('h1').getBoundingClientRect().height, fs: parseFloat(getComputedStyle(document.querySelector('h1')).fontSize),
        font: document.fonts.check('700 20px "Barlow Condensed"') ? [...document.fonts].filter(f => f.family.includes('Barlow')).map(f => f.status).join() : 'none' }));
      fontDelay = 0; await p.reload({ waitUntil: 'load' }); await p.waitForTimeout(800);
      const again = await p.evaluate(() => ({ cls: window.__cls, h: document.querySelector('h1').getBoundingClientRect().height, fs: parseFloat(getComputedStyle(document.querySelector('h1')).fontSize) }));
      await ctx.close(); return { first, again, viol };
    };
    const fast = await clsOf(0), late = await clsOf(700);
    ok('the landing page\'s heading font is its own file: at once the heading is one line and the page does not move; late (700 ms) the page keeps its fallback and does not move either; the next visit has the font',
      fast.first.cls < 0.02 && fast.first.font === 'loaded' && fast.first.h < fast.first.fs * 1.3 && fast.viol.length === 0 &&
      late.first.cls < 0.02 && late.viol.length === 0 && late.again.cls < 0.02 && late.again.h < late.again.fs * 1.3, { fast, late });
  }
  // Refer & Earn on the landing page: while the program takes new members, a link in the top bar (on a computer; a phone
  // keeps the name, Help and Sign in there), a short note under the trial box and a footer link, with the owner's share
  // (not a fixed 20%); nothing while it is off or without settings; the top bar stays one row on small phones
  {
    const look = async rel => {
      const H = await open(rel); await H.p.waitForTimeout(300);
      const v = await H.p.evaluate(() => {
        const on = id => { const e = document.getElementById(id); return !!e && !e.closest('[hidden]') && e.getClientRects().length > 0; };
        return { nav: on('navEarn'), note: on('earn'), foot: on('footEarn'), navText: document.getElementById('navEarn').innerText.trim(), navHref: document.getElementById('navEarn').getAttribute('href'),
          noteText: document.getElementById('earn').innerText, noteHref: document.querySelector('#earn a').getAttribute('href'), notePad: parseFloat(getComputedStyle(document.getElementById('earn')).paddingTop),
          afterTrial: document.querySelector('.trial').closest('section').nextElementSibling.id, footHref: document.querySelector('#footEarn a').getAttribute('href') };
      });
      return { H, v };
    };
    const on = await look('home?mail=1'), off = await look('home?er=0'), none = await look('home'), noTrial = await look('home?er=2');
    const rows = [];
    for (const w of [320, 360, 375, 414]) {
      await on.H.p.setViewportSize({ width: w, height: 760 }); await on.H.p.waitForTimeout(150);
      rows.push(await on.H.p.evaluate(() => {
        const r = e => e.getBoundingClientRect(), bar = r(document.querySelector('nav.top')), earn = document.getElementById('navEarn');
        const items = [...document.querySelectorAll('nav.top .brand, nav.top .links a, nav.top .btn')].filter(e => e.getClientRects().length);
        return { w: innerWidth, sw: document.documentElement.scrollWidth, fit: items.every(e => r(e).top >= bar.top && r(e).bottom <= bar.bottom && r(e).right <= innerWidth),
          earn: earn.getClientRects().length > 0, help: document.querySelector('nav.top .help').getClientRects().length > 0 };
      }));
    }
    ok('Refer & Earn on the landing page: the top-bar link, the note under the trial box (to /refer) and the footer link show the owner\'s 25%; no hype words',
      on.v.nav && on.v.note && on.v.foot && on.v.navText === 'Refer & Earn' && on.v.navHref === '/refer' && on.v.noteHref === '/refer' && on.v.footHref === '/refer' &&
      /earn 25% of every payment they make, renewals included/.test(on.v.noteText) && !/20%/.test(on.v.noteText) && !/guarantee|easy money|get rich|passive income|quick money/i.test(on.v.noteText) &&
      on.v.afterTrial === 'earn' && on.v.notePad === 0 && on.H.log.violations.length === 0 && on.H.log.errors.length === 0, { v: on.v, log: on.H.log });
    ok('Refer & Earn on the landing page: nothing while the program is off or without settings; with trials off the note keeps a section\'s space above it',
      !off.v.nav && !off.v.note && !off.v.foot && !none.v.nav && !none.v.note && !none.v.foot && noTrial.v.nav && noTrial.v.note && noTrial.v.notePad > 0, { off: off.v, none: none.v, noTrial: noTrial.v });
    ok('the landing page\'s top bar on phones of 320–414 px is one row with the name, Help and Sign in, and no sideways scrolling; Refer & Earn is not in it (the note under the trial box and the footer carry it, and the desktop bar keeps it)',
      rows.every(r => r.sw <= r.w && r.fit && !r.earn && r.help), rows);
    for (const x of [on, off, none, noTrial]) await x.H.p.close();
  }
  // the checkout under its CSP: the QR library is allowed by its integrity hash; without the admin's settings it says
  // payments are off and cannot be submitted
  const Py = await open('pay');
  await Py.p.waitForTimeout(800);
  const py = await Py.p.evaluate(() => ({ msg: document.getElementById('msg').textContent, off: document.getElementById('go').disabled,
    qrTag: !!document.querySelector('script[src*="qrcode-generator@1.4.4"][integrity^="sha384-"]') }));
  ok('the checkout runs under its CSP (QR library pinned with its hash); with payments off it says so', /not available/.test(py.msg) && py.off && py.qrTag &&
    Py.log.violations.length === 0 && Py.log.errors.length === 0, { py, log: Py.log });
  await Py.p.close();
  // Learn: the list and every guide load under their policy (no script of their own) with no errors, every picture
  // loads, and they fit a phone (no sideways scrolling, the top bar on one row); the landing page lists the guides
  {
    const rels = ['learn', ...guideFiles.map(f => 'learn/' + f.slice(6, -5)), 'methodology'], res = [];
    for (const rel of rels) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), p = await ctx.newPage(), log = { violations: [], errors: [] };
      p.on('pageerror', e => log.errors.push(e.message));
      p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
      await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
      await p.route(/fonts\.(googleapis|gstatic)\.com|cloudflareinsights/, r => r.fulfill({ body: '', contentType: 'text/css' }));
      await p.goto(url + rel, { waitUntil: 'load' });
      await p.evaluate(() => Promise.all([...document.images].map(i => i.loading === 'lazy' ? (i.loading = 'eager', i.decode().catch(() => {})) : i.decode().catch(() => {}))));
      res.push({ rel, log, ...await p.evaluate(() => {
        const bar = document.querySelector('nav.top .wrap').getBoundingClientRect(), links = [...document.querySelectorAll('nav.top .right a')].map(a => a.getBoundingClientRect());
        return { sw: document.documentElement.scrollWidth, w: innerWidth, h1: document.querySelectorAll('h1').length, imgs: document.images.length,
          broken: [...document.images].filter(i => !i.complete || i.naturalWidth === 0).map(i => i.getAttribute('src')),
          barOne: links.every(r => r.height < 30 && r.bottom <= bar.bottom), scripts: [...document.scripts].filter(x => x.type !== 'application/ld+json').length,
          tblScroll: [...document.querySelectorAll('.tbl')].filter(t => t.scrollWidth > t.clientWidth + 1).length, tbls: document.querySelectorAll('.tbl').length };
      }) });
      await ctx.close();
    }
    ok('Learn: the list, every guide and the methodology load under their policy with no errors or blocked items, every picture loads (the list one per guide), one h1 each, no script of their own, and they fit a 390 px phone with the top bar on one row',
      res.length === guideFiles.length + 2 && guideFiles.length >= 10 && blocks['/learn.html'] && !/sha256-/.test(blocks['/learn.html']['Content-Security-Policy']) &&
      res.every(r => r.log.violations.length === 0 && r.log.errors.length === 0 && r.broken.length === 0 && (r.rel !== 'learn' || r.imgs === guideFiles.length) && r.h1 === 1 && r.scripts === 0 && r.sw <= r.w && r.barOne),
      res.filter(r => !(r.log.violations.length === 0 && r.log.errors.length === 0 && r.broken.length === 0 && (r.rel !== 'learn' || r.imgs === guideFiles.length) && r.h1 === 1 && r.scripts === 0 && r.sw <= r.w && r.barOne)));
    ok('Learn: no table in any guide scrolls sideways on a 390 px phone (the text wraps), and the guides do have tables',
      res.every(r => r.tblScroll === 0) && res.reduce((n, r) => n + r.tbls, 0) >= 8, res.map(r => r.rel + ':' + r.tbls + '/' + r.tblScroll));
    // and on a 360 px phone, for the guides whose tables were widest
    {
      const wide = [];
      for (const rel of ['learn/gold-market-hours', 'learn/multi-timeframe-analysis', 'methodology']) {
        const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true }), p = await ctx.newPage();
        await p.route(/fonts\.(googleapis|gstatic)\.com|cloudflareinsights/, r => r.fulfill({ body: '', contentType: 'text/css' }));
        await p.goto(url + rel, { waitUntil: 'load' });
        wide.push({ rel, ...await p.evaluate(() => ({ tbls: document.querySelectorAll('.tbl').length, scroll: [...document.querySelectorAll('.tbl')].filter(t => t.scrollWidth > t.clientWidth + 1).length, sw: document.documentElement.scrollWidth, w: innerWidth })) });
        await ctx.close();
      }
      ok('Learn: the widest tables (market hours, timeframes, methodology) also fit a 360 px phone without scrolling', wide.every(x => x.tbls > 0 && x.scroll === 0 && x.sw <= x.w), wide);
    }
    const H = await open('home');
    const lh = await H.p.evaluate(() => { const s = document.getElementById('learn'), faq = document.getElementById('faq');
      return { cards: s ? s.querySelectorAll('a.card[href^="/learn/"]').length : 0, all: !!(s && s.querySelector('a[href="/learn"]')), beforeFaq: !!(s && faq && (s.compareDocumentPosition(faq) & Node.DOCUMENT_POSITION_FOLLOWING)),
        foot: !!document.querySelector('footer a[href="/learn"]') }; });
    ok('Learn: the landing page has a guides section before the questions, a card per guide and a link to all of them; the footer links Learn',
      lh.cards === guideFiles.length && lh.all && lh.beforeFaq && lh.foot && H.log.violations.length === 0 && H.log.errors.length === 0, { lh, log: H.log });
    await H.p.close();
  }
  // the landing page's hero picture (visitor review 2026-12-08): on a computer the live demo fills the frame and nothing
  // covers it (the phone picture is not shown, so not downloaded either); on a phone the poster keeps the phone picture;
  // pictures come as WebP (the JPG stays only as the fallback and the share image)
  {
    const probe = async (opts, wait) => {
      imgGets.length = 0;
      const ctx = await browser.newContext(opts), p = await ctx.newPage(), log = { violations: [], errors: [] };
      p.on('pageerror', e => log.errors.push(e.message));
      p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
      await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
      await p.route(/fonts\.(googleapis|gstatic)\.com|cloudflareinsights/, r => r.fulfill({ body: '', contentType: 'text/css' }));
      await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
      await p.route(/biquote\.io\/api\//, r => { const k = KEYS[new URL(r.request().url()).searchParams.get('interval')]; return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } }); });
      await p.routeWebSocket(/biquote\.io/, ws => ws.onMessage(m => { const o = JSON.parse(String(m).slice(0, -1)); if (o.protocol) ws.send(frame({})); }));
      await p.goto(url + 'home');
      await p.evaluate(() => document.getElementById('demoEmbed').scrollIntoView());
      const r = await wait(p);
      await ctx.close();
      return { ...r, gets: imgGets.slice(), log };
    };
    // a computer (mouse): the frame, no phone picture over it
    const desk = await probe({ viewport: { width: 1366, height: 800 } }, async p => {
      await p.waitForSelector('#demoEmbed iframe', { timeout: 8000 }).catch(() => {});
      await p.waitForTimeout(400);
      return p.evaluate(() => {
        const ph = document.querySelector('.shot .phone'), f = document.querySelector('#demoEmbed iframe'), fr = f && f.getBoundingClientRect();
        const at = fr ? document.elementFromPoint(fr.right - 24, fr.bottom - 24) : null;   // where the phone picture used to sit
        return { phone: getComputedStyle(ph).display, frame: !!f, corner: at === f, w: fr && Math.round(fr.width) };
      });
    });
    ok('landing hero (computer): the live demo frame is shown and nothing covers its corner (the phone picture is hidden and not downloaded); the poster came as WebP, never as the JPG',
      desk.phone === 'none' && desk.frame && desk.corner && desk.gets.includes('/img/chart-desktop.webp') && !desk.gets.some(g => /chart-phone|\.jpg$/.test(g)) &&
      desk.log.violations.length === 0 && desk.log.errors.length === 0, desk);
    // a phone (touch): no frame; the poster with the phone picture over its corner, both WebP
    const ph = await probe({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, async p => {
      await p.evaluate(() => { const i = document.querySelector('.shot .phone img'); i.loading = 'eager'; document.querySelector('.shot .phone').scrollIntoView(); });
      await p.waitForFunction(() => { const i = document.querySelector('.shot .phone img'); return i.complete && i.naturalWidth > 0; }, null, { timeout: 8000 }).catch(() => {});
      return p.evaluate(() => {
        const ph = document.querySelector('.shot .phone'), r = ph.getBoundingClientRect(), imgs = [...document.querySelectorAll('.shot img')];
        return { phone: getComputedStyle(ph).display, shown: r.width > 60 && r.height > 100, frame: !!document.querySelector('#demoEmbed iframe'), link: document.getElementById('demoEmbed').getAttribute('href'),
          srcs: imgs.map(i => i.currentSrc.replace(/^https?:\/\/[^/]+/, '')), sw: document.documentElement.scrollWidth, w: innerWidth };
      });
    });
    ok('landing hero (phone): no frame, the poster links to /demo and keeps the phone picture; both pictures are WebP; the page does not scroll sideways',
      ph.phone === 'block' && ph.shown && !ph.frame && ph.link === '/demo' && ph.srcs.length === 2 && ph.srcs.every(x => /\.webp$/.test(x)) && ph.sw <= ph.w &&
      ph.log.violations.length === 0 && ph.log.errors.length === 0, ph);
    // the pictures: each has a JPG fallback of the same name and a WebP that is smaller (the point of the change)
    const pics = fs.readdirSync(path.join(out, 'img')).filter(f => /^chart-.*\.webp$/.test(f));
    ok('every WebP picture has a JPG of the same name, is smaller, and the landing page names both', pics.length === 4 && pics.every(f => { const j = f.replace(/\.webp$/, '.jpg'), hm = fs.readFileSync(path.join(out, 'home.html'), 'utf8');
      return fs.existsSync(path.join(out, 'img', j)) && fs.statSync(path.join(out, 'img', f)).size < fs.statSync(path.join(out, 'img', j)).size && hm.includes('/img/' + f) && hm.includes('/img/' + j); }), pics);
  }
  // an unknown address: the not-found page (status 404, no script, its own policy), with a way back, and it fits a phone
  {
    const res = [];
    for (const [name, opts] of [['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }], ['computer', { viewport: { width: 1280, height: 760 } }]]) {
      const ctx = await browser.newContext(opts), p = await ctx.newPage(), log = { violations: [], errors: [] };
      p.on('pageerror', e => log.errors.push(e.message));
      p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
      await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
      await p.route(/fonts\.(googleapis|gstatic)\.com|cloudflareinsights/, r => r.fulfill({ body: '', contentType: 'text/css' }));
      const resp = await p.goto(url + 'missing', { waitUntil: 'load' });
      res.push({ name, status: resp.status(), log, ...await p.evaluate(() => {
        const vis = sel => { const a = document.querySelector(sel); if (!a) return false; const r = a.getBoundingClientRect(); return r.width > 40 && r.height > 20 && r.right <= innerWidth; };
        return { h1: document.querySelector('h1').innerText.replace(/\s+/g, ' '), robots: (document.querySelector('meta[name=robots]') || {}).content, scripts: document.scripts.length,
          back: ['a[href="/"]', 'a[href="/demo"]', 'a[href="/learn"]', 'a[href="/help"]'].map(vis), sw: document.documentElement.scrollWidth, w: innerWidth, title: document.title };
      }) });
      await ctx.close();
    }
    ok('the not-found page: status 404, one clear heading, noindex, no script, a visible way to the home page, demo, guides and help, nothing blocked, and it fits a phone',
      res.every(r => r.status === 404 && /not here/i.test(r.h1) && r.robots === 'noindex' && r.scripts === 0 && r.back.every(Boolean) && r.sw <= r.w && r.log.violations.length === 0 && r.log.errors.length === 0) &&
      blocks['/notfound.html'] && !/script-src[^;]*'sha256/.test(blocks['/notfound.html']['Content-Security-Policy'] || ''), res);
  }
  // small fixes after the visitor review (phone): footer links have a tap area of about 44 px (and a computer's footer is
  // unchanged), the landing page shows three guide cards and the link to all of them (a computer and a tablet show every card)
  {
    const pages = ['home?mail=1', 'help', 'legal', 'refer', 'pay?ts=1&plan=0', 'learn/gold-market-hours', 'missing'], res = [];
    for (const [w, opts] of [[390, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }], [320, { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true }], [1280, { viewport: { width: 1280, height: 760 } }]]) {
      const ctx = await browser.newContext(opts), p = await ctx.newPage();
      await p.route(/fonts\.(googleapis|gstatic)\.com|cloudflareinsights|biquote\.io|challenges\.cloudflare\.com|qrcode-generator/, r => r.fulfill({ body: '', contentType: 'text/css' }));
      for (const rel of pages) {
        await p.goto(url + rel, { waitUntil: 'load' });
        res.push({ w, rel, ...await p.evaluate(() => {
          const links = [...document.querySelectorAll('.flinks a')].filter(a => a.getClientRects().length);
          const own = links.filter(a => { a.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = a.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return e === a || a.contains(e); }).length;
          return { n: links.length, minH: Math.round(Math.min(...links.map(a => a.getBoundingClientRect().height))), own, sw: document.documentElement.scrollWidth, iw: innerWidth };
        }) });
      }
      await ctx.close();
    }
    const phoneOk = r => r.n >= 4 && r.minH >= 40 && r.own === r.n && r.sw <= r.iw, deskOk = r => r.n >= 4 && r.minH < 25 && r.sw <= r.iw;
    ok('footer links on a phone (320 and 390 px) are about 44 px tall, every one receives a tap at its centre, nothing scrolls sideways; on a computer they keep their text height',
      res.filter(r => r.w < 600).every(phoneOk) && res.filter(r => r.w >= 600).every(deskOk), res.filter(r => r.w < 600 ? !phoneOk(r) : !deskOk(r)));
    const cards = [];
    for (const [w, opts] of [[390, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }], [768, { viewport: { width: 768, height: 900 } }], [1280, { viewport: { width: 1280, height: 760 } }]]) {
      const ctx = await browser.newContext(opts), p = await ctx.newPage();
      await p.route(/fonts\.(googleapis|gstatic)\.com|cloudflareinsights/, r => r.fulfill({ body: '', contentType: 'text/css' }));
      await p.goto(url + 'home', { waitUntil: 'load' });
      cards.push({ w, ...await p.evaluate(() => ({ all: document.querySelectorAll('.guides a.card').length, shown: [...document.querySelectorAll('.guides a.card')].filter(c => c.getClientRects().length).length,
        link: [...document.querySelectorAll('#learn a[href="/learn"]')].filter(a => a.getClientRects().length).length, sw: document.documentElement.scrollWidth, iw: innerWidth })) });
      await ctx.close();
    }
    ok('the landing page lists three guide cards and the "All guides" link on a phone, and every card on a tablet and a computer (all of them stay in the HTML)',
      cards.every(c => c.all === guideFiles.length && c.link === 1 && c.sw <= c.iw) && cards[0].shown === 3 && cards[1].shown === guideFiles.length && cards[2].shown === guideFiles.length, cards);
  }
  // colour contrast (site audit F7): axe finds no text under 4.5:1 on a phone, on the landing page, Help, the legal page,
  // the sign-in and trial forms (a password typed, so their Show controls are there), the checkout with its plans, and
  // the demo in both themes (before the fix: 193 such texts on these pages, the Show controls at 3.64:1)
  {
    const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'), found = [];
    for (const [rel, theme] of [['home?mail=1', 'dark'], ['help', 'dark'], ['legal', 'dark'], ['login', 'dark'], ['trial', 'dark'], ['pay?ts=1&plan=0', 'dark'], ['demo', 'dark'], ['demo', 'light'], ['learn', 'dark'], ['learn/order-blocks-and-fair-value-gaps', 'dark']]) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: theme, bypassCSP: true }), p = await ctx.newPage();
      await p.route('https://cdn.jsdelivr.net/npm/lightweight-charts**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
      await p.route(/fonts\.(googleapis|gstatic)\.com|biquote\.io|challenges\.cloudflare\.com|qrcode-generator/, r => r.abort());
      await p.goto(url + rel);
      if (rel === 'demo') await p.waitForFunction(() => document.getElementById('loading').hidden && !document.getElementById('banner').hidden, null, { timeout: 15000 }).catch(() => {});
      else await p.waitForTimeout(500);
      await p.evaluate(() => document.querySelectorAll('input[type=password]').forEach(i => { i.value = 'abc12345'; i.dispatchEvent(new Event('input', { bubbles: true })); }));
      await p.addScriptTag({ content: AXE });
      const v = await p.evaluate(() => axe.run(document, { runOnly: ['color-contrast'] }).then(r => r.violations.flatMap(x => x.nodes.map(n => n.target.join(' ') + ' · ' + ((n.any[0] && n.any[0].data) ? n.any[0].data.contrastRatio + ':1' : '')))));
      found.push({ page: rel, theme, n: v.length, first: v.slice(0, 4) });
      await ctx.close();
    }
    ok('contrast (site audit F7): no text under 4.5:1 on the landing page, Help, legal, sign-in and trial (with Show), the checkout, the demo in both themes and the Learn pages, on a phone',
      found.length === 10 && found.every(f => f.n === 0), found.filter(f => f.n));
  }
  const man = JSON.parse(fs.readFileSync(path.join(out, 'manifest.webmanifest'), 'utf8'));
  ok('the app manifest: standalone, start at /, 192 and 512 icons and a maskable one, all in the build',
    man.display === 'standalone' && man.start_url.startsWith('/') && ['192x192', '512x512'].every(z => man.icons.some(i => i.sizes === z)) && man.icons.some(i => i.purpose === 'maskable') &&
    man.icons.every(i => fs.existsSync(path.join(out, i.src))), man.icons.map(i => i.src));
  // Refer & Earn: signed out the page explains the program; a customer joins, sees their link, bonuses and balance, and
  // asks for a withdrawal (checked on the page first); it fits a phone
  {
    const TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', T = Math.floor(Date.now() / 1000), sent = [];
    let joined = false, waiting = false;
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), p = await ctx.newPage(), log = { violations: [], errors: [] };
    p.on('pageerror', e => log.errors.push(e.message));
    p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
    await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
    const program = { on: true, pct: 20, min: 20, holdHours: 24 };
    const data = () => !joined ? { ok: true, program, member: null, canJoin: true } : { ok: true, program, link: 'https://xauusdterminal.com/r/MEM1',
      member: { code: 'MEM1', active: true, pct: 20, joined: 3, buyers: 2, orders: 3, held: 2, available: waiting ? 5.5 : 25.5, spent: 5, withdrawn: waiting ? 20 : 0, earned: 32.5,
        nextReady: T + 23 * 3600, min: 20, canWithdraw: !waiting },
      bonuses: [{ who: 'ali*****', kind: 'new', plan: 'Pro', usd: 10, pct: 20, bonus: 2, paidAt: T - 3600, readyAt: T + 23 * 3600 },
        { who: 'sar*', kind: 'renew', plan: '3 Months', usd: 27, pct: 20, bonus: 5.4, paidAt: T - 3 * 86400, readyAt: T - 2 * 86400 }],
      withdrawals: waiting ? [{ id: 1, usd: 20, net: 'trc20', address: TRON, status: 'pending', at: T, done_at: null, note: '' }] : [],
      spends: [{ plan: 'Pro', credit: 5, status: 'paid', at: T - 86400 }] };
    await p.route('**/api/refer', r => r.fulfill({ json: data() }));
    await p.route('**/api/refer/join', r => { sent.push(['join', r.request().postDataJSON()]); joined = true; return r.fulfill({ json: { ok: true, code: 'MEM1' } }); });
    await p.route('**/api/refer/withdraw', r => { sent.push(['withdraw', r.request().postDataJSON()]); waiting = true; return r.fulfill({ json: { ok: true } }); });
    const vis = id => p.evaluate(i => !document.getElementById(i).hidden && !document.getElementById(i).closest('[hidden]'), id);
    await p.goto(url + 'refer');
    const outView = { out: await vis('outBox'), join: await vis('joinBox'), member: await vis('memberBox'), earn: await p.textContent('#stepEarn'), rules: await p.textContent('#rules'), asked: sent.length,
      trial: await vis('outTrial'), trialHref: await p.getAttribute('#outTrial', 'href'), note: await p.textContent('#outNote') };
    await p.goto(url + 'refer?nt=1');
    const noTrials = { trial: await vis('outTrial'), note: await p.textContent('#outNote') };
    ok('Refer & Earn signed out: the program is explained (20%, 24 hours on hold, 20 USDT to withdraw, not on your own account) with a sign-in and a free trial; nothing is asked of the server',
      outView.out && !outView.join && !outView.member && /20%/.test(outView.earn) && /24 hours/.test(outView.rules) && /20 USDT/.test(outView.rules) && /own account/.test(outView.rules) && outView.asked === 0 &&
      outView.trial && outView.trialHref === '/trial?next=/refer' && /free 1-day trial: you can join at once/.test(outView.note), outView);
    ok('Refer & Earn signed out with trials off: no trial button, the note says to get an account', !noTrials.trial && /Get one first/.test(noTrials.note), noTrials);
    await p.goto(url + 'refer?m=1');
    await p.waitForFunction(() => !document.getElementById('joinBox').hidden, null, { timeout: 5000 }).catch(() => {});
    const canJoin = await vis('joinBox');
    await p.click('#join');
    const noAgree = { msg: await p.textContent('#msg'), sent: sent.length };
    await p.check('#agree'); await p.click('#join');
    await p.waitForFunction(() => !document.getElementById('memberBox').hidden, null, { timeout: 5000 }).catch(() => {});
    const dash = await p.evaluate(() => ({ link: document.getElementById('myLink').textContent, code: document.getElementById('myCode').textContent, avail: document.getElementById('sAvail').textContent,
      held: document.getElementById('sHeld').textContent, heldNote: document.getElementById('sHeldNote').textContent, earned: document.getElementById('sEarned').textContent,
      bonuses: [...document.querySelectorAll('#bonusList tbody tr')].map(r => r.textContent), hist: [...document.querySelectorAll('#histList tbody tr')].map(r => r.textContent),
      form: !document.getElementById('wdForm').hidden, usd: document.getElementById('wdUsd').value, wa: document.getElementById('shareWa').href }));
    ok('a customer ticks the terms and joins (not before); then the page shows their link and code, the balance, the bonus on hold with when it is ready, each bonus and what the balance paid',
      canJoin && /Tick the box/.test(noAgree.msg) && noAgree.sent === 0 && sent[0][0] === 'join' && sent[0][1].agree === true &&
      /\/r\/MEM1$/.test(dash.link) && dash.code === 'MEM1' && dash.avail === '25.50 USDT' && dash.held === '2.00' && /Next one available/.test(dash.heldNote) && dash.earned === '32.50' &&
      dash.bonuses.length === 2 && /ali\*{5}/.test(dash.bonuses[0]) && /On hold until/.test(dash.bonuses[0]) && /\+2\.00 \(20%\)/.test(dash.bonuses[0]) && /Available/.test(dash.bonuses[1]) &&
      dash.hist.length === 1 && /Plan · Pro/.test(dash.hist[0]) && dash.form && dash.usd === '25.50' && /wa\.me\/\?text=.*r%2FMEM1/.test(dash.wa), { noAgree, dash, sent });
    // the withdrawal form checks the amount, the address and the password before asking the server
    await p.fill('#wdUsd', '10'); await p.fill('#wdAddr', TRON); await p.fill('#wdPass', 'mem1-password'); await p.click('#wdGo');
    const tooLittle = await p.textContent('#wdMsg');
    await p.fill('#wdUsd', '30'); await p.click('#wdGo'); const tooMuch = await p.textContent('#wdMsg');
    await p.fill('#wdUsd', '20'); await p.fill('#wdAddr', 'Tabc'); await p.click('#wdGo'); const badAddr = await p.textContent('#wdMsg');
    await p.fill('#wdAddr', TRON); await p.fill('#wdPass', ''); await p.click('#wdGo'); const noPass = await p.textContent('#wdMsg');
    const before = sent.length;
    await p.fill('#wdPass', 'mem1-password'); await p.click('#wdGo');
    await p.waitForFunction(() => !document.getElementById('wdWait').hidden, null, { timeout: 5000 }).catch(() => {});
    const after = { wait: await p.textContent('#wdWait'), form: await vis('wdForm'), pass: await p.inputValue('#wdPass'), hist: await p.evaluate(() => document.querySelectorAll('#histList tbody tr').length) };
    ok('a withdrawal below the minimum, above the balance, to a malformed address or without the password is caught on the page; a good one is sent, then shown as waiting (one at a time)',
      /least you can withdraw is 20/.test(tooLittle) && /25\.50 USDT available/.test(tooMuch) && /starts with T/.test(badAddr) && /password/.test(noPass) && before === 1 &&
      sent.length === 2 && JSON.stringify(sent[1][1]) === JSON.stringify({ usd: 20, net: 'trc20', address: TRON, password: 'mem1-password' }) &&
      /20\.00 USDT \(TRC20\) is waiting/.test(after.wait) && !after.form && after.pass === '' && after.hist === 2, { tooLittle, tooMuch, badAddr, noPass, after });
    await p.setViewportSize({ width: 375, height: 800 }); await p.waitForTimeout(200);
    const phone = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
    ok('the Refer & Earn page fits a phone (no sideways scrolling) and runs under its CSP', phone.sw <= phone.w && log.violations.length === 0 && log.errors.length === 0, { phone, log });
    await ctx.close();
  }
  // a visitor without an account starts a free trial from Refer & Earn and comes back to it to join
  {
    const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } }), p = await ctx.newPage(), log = { violations: [], errors: [] };
    let sent = null;
    p.on('pageerror', e => log.errors.push(e.message));
    p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
    await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
    await p.route(/challenges\.cloudflare\.com\/turnstile/, r => r.fulfill({ contentType: 'application/javascript',
      body: 'window.turnstile={render:function(el,o){setTimeout(function(){o.callback("good-token")},50);return "w1"},reset:function(){}};window.onTurnstileReady&&window.onTurnstileReady();' }));
    await p.route('**/api/trial', r => { sent = JSON.parse(r.request().postData() || '{}'); return r.fulfill({ json: { ok: true, account: { u: 'new.trader', role: 'user', exp: 1, trial: 1 } } }); });
    await p.goto(url + 'refer');
    await p.click('#outTrial');
    await p.waitForURL(u => new URL(u).pathname === '/trial', { timeout: 5000 }).catch(() => {});
    const onTrial = new URL(p.url()).search;
    await p.fill('#user', 'new.trader'); await p.fill('#pass', 'new-pass-1'); await p.fill('#pass2', 'new-pass-1'); await p.fill('#email', 'new@example.com');
    await p.waitForTimeout(200); await p.click('#go');
    await p.waitForURL(u => new URL(u).pathname === '/refer', { timeout: 5000 }).catch(() => {});
    const back = new URL(p.url()).pathname;
    await ctx.close();
    ok('Refer & Earn: "Start free trial" opens the trial page, which comes back to Refer & Earn once the trial starts (other visitors still land on the chart)',
      onTrial === '?next=/refer' && sent && sent.username === 'new.trader' && back === '/refer' && log.violations.length === 0 && log.errors.length === 0, { onTrial, sent, back, log });
  }
  // the checkout of a member with a Refer & Earn balance: it pays a plan in full (no network to choose) or in part
  // (at least 1 USDT left to pay on the chain); a renewal paid in full is done at once
  {
    const OID = 'B'.repeat(22), T = Math.floor(Date.now() / 1000), sent = [];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), p = await ctx.newPage(), log = { violations: [], errors: [] };
    p.on('pageerror', e => log.errors.push(e.message));
    p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
    await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
    await p.addInitScript(() => { try { localStorage.clear(); } catch (e) {} });
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
    await p.route(/qrcode-generator/, r => r.abort());
    await p.route('**/api/pay/order', r => { sent.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true, id: OID, paid: true } }); });
    await p.route('**/api/pay/order/' + OID, r => r.fulfill({ json: { ok: true, order: { id: OID, kind: 'renew', username: 'mem1', plan: 'Pro', usd: 0, days: 30, net: 'balance', netLabel: 'Referral balance',
      address: '', amount: '0', status: 'paid', created: T, closes: T + 3600, now: T, txid: null, explorer: null, received: '0', accessTo: T + 50 * 86400, txidUntil: T + 86400, credit: 10 } } }));
    await p.goto(url + 'pay?bal=1');
    const look = () => p.evaluate(() => ({ prices: [...document.querySelectorAll('#plans .choice .p')].map(x => x.textContent), box: !document.getElementById('balBox').hidden,
      text: document.getElementById('balText').textContent, net: !document.getElementById('netCard').hidden, go: document.getElementById('go').textContent,
      user: document.getElementById('user').value, ro: document.getElementById('user').readOnly }));
    const off = await look();
    await p.check('#useBal'); const on = await look();
    await p.click('#plans .choice:nth-child(2)'); const part = await look();
    await p.click('#plans .choice:nth-child(1)');
    await p.click('#go');
    await p.waitForFunction(() => !document.getElementById('paidBox').hidden, null, { timeout: 5000 }).catch(() => {});
    const paid = await p.evaluate(() => ({ title: document.getElementById('paidTitle').textContent, kv: document.getElementById('paidKv').textContent, url: location.pathname }));
    ok('a member renewing sees their balance: ticked, it pays the 10 USDT plan in full (no network to choose) or 18 of the 27 USDT plan (9 left to pay in USDT)',
      off.box && /18\.00 USDT available/.test(off.text) && off.prices.join('|') === '10 USDT|27 USDT' && off.net && off.user === 'mem1' && off.ro &&
      on.prices.join('|') === '10From balance|279 USDT' && !on.net && on.go === 'Renew with my balance' && part.net && part.go === 'Continue to renewal payment', { off, on, part });
    ok('a renewal paid in full from the balance is sent without a network and is done at once', sent.length === 1 && sent[0].useBalance === true && !('net' in sent[0]) && sent[0].kind === 'renew' &&
      sent[0].username === 'mem1' && paid.title === 'Your access is extended' && /10 USDT from your referral balance/.test(paid.kv) && paid.url === '/pay/' + OID &&
      log.violations.length === 0 && log.errors.length === 0, { sent, paid, log });
    await ctx.close();
  }

  await browser.close(); app.close(); fs.rmSync(out, { recursive: true, force: true });
  done();
})().catch(e => { console.error(e); process.exit(1); });
