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
  ok('the build writes the chart, landing, checkout, sign-in, admin, trial and help pages, each with a CSP for its own inline script and the hardening headers; no performance page',
    !fs.existsSync(path.join(out, 'perf.html')) && ['/app.html', '/home.html', '/pay.html', '/login.html', '/admin.html', '/trial.html', '/help.html'].every(k => blocks[k] && /script-src 'sha256-[A-Za-z0-9+/=]{44}'/.test(blocks[k]['Content-Security-Policy'] || '') &&
      blocks[k]['X-Content-Type-Options'] === 'nosniff' && blocks[k]['X-Frame-Options'] === 'DENY') && !fs.existsSync(path.join(out, 'index.html')), Object.keys(blocks));
  let html = fs.readFileSync(path.join(out, 'app.html'), 'utf8');
  const other = { '/login': 'login.html', '/admin': 'admin.html', '/home': 'home.html', '/pay': 'pay.html', '/trial': 'trial.html', '/help': 'help.html', '/legal': 'legal.html', '/demo': 'demo.html' };
  const files = { '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'], '/sw.js': ['sw.js', 'text/javascript'], '/icons/icon-192.png': ['icons/icon-192.png', 'image/png'],
    '/icons/favicon-32.png': ['icons/favicon-32.png', 'image/png'], '/icons/apple-180.png': ['icons/apple-180.png', 'image/png'], '/offline.html': ['offline.html', 'text/html'] };
  const app = http.createServer((q, r) => {
    const u = q.url.split('?')[0], pg = other[u];
    if (u === '/api/public/status') { const t = Math.floor(Date.now() / 1000); r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify({ ok: true, now: t, last: t - 180 })); }
    if (u === '/api/public/demo') { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify({ fetchedAt: Date.now(), candles: snapshot.candles, quote: snapshot.quote })); }
    if (/^\/api\//.test(q.url)) { r.statusCode = 401; r.setHeader('content-type', 'application/json'); return r.end('{"ok":false,"reason":"logged-out"}'); }
    if (files[u]) { r.setHeader('content-type', files[u][1]); return r.end(fs.readFileSync(path.join(out, files[u][0]))); }
    if (/^\/img\/[a-z-]+\.jpg$/.test(u) && fs.existsSync(path.join(out, u))) { r.setHeader('content-type', 'image/jpeg'); return r.end(fs.readFileSync(path.join(out, u))); }
    Object.entries(pg ? blocks['/' + pg] : headers).forEach(([k, v]) => r.setHeader(k, v)); r.setHeader('content-type', 'text/html');
    let body = pg ? fs.readFileSync(path.join(out, pg), 'utf8') : html;
    // the Worker adds the support email to the sign-in page (here: when asked with ?sup=1)
    if (pg === 'login.html' && /[?&]sup=1/.test(q.url)) body = body.replace('<head>', '<head>\n<meta name="aurum-site" content="{&quot;support&quot;:&quot;help@example.com&quot;}">');
    // the landing page with a support email, a plan and payments on (here: when asked with ?mail=1)
    if (pg === 'home.html' && /[?&]mail=1/.test(q.url)) body = body.replace('<head>', '<head>\n<meta name="aurum-site" content="' + JSON.stringify({ plans: [{ name: 'Pro Plan', price: '$10', period: 'per month', features: ['Live chart'], usd: 10, days: 30 }],
      pay: { enabled: true, nets: ['trc20', 'bep20'] }, trial: true, support: 'help@example.com' }).replace(/"/g, '&quot;') + '">');
    // the help page with a support email, trials, payments and Turnstile
    if (pg === 'help.html') body = body.replace('<head>', '<head>\n<meta name="aurum-site" content="' + JSON.stringify({ support: 'help@example.com', trial: true, pay: { enabled: true, nets: ['trc20'] }, turnstile: 'test-site-key' }).replace(/"/g, '&quot;') + '">');
    // the trial page with trials on, a support email and Turnstile
    if (pg === 'trial.html') body = body.replace('<head>', '<head>\n<meta name="aurum-site" content="' + JSON.stringify({ trial: true, support: 'help@example.com', turnstile: 'test-site-key' }).replace(/"/g, '&quot;') + '">');
    // the checkout with payments on and Turnstile (here: when asked with ?ts=1)
    if (pg === 'pay.html' && /[?&]ts=1/.test(q.url)) body = body.replace('<head>', '<head>\n<meta name="aurum-site" content="' + JSON.stringify({ plans: [{ name: 'Pro', price: '$10', usd: 10, days: 30 }],
      pay: { enabled: true, nets: ['trc20'] }, turnstile: 'test-site-key', support: 'help@example.com' }).replace(/"/g, '&quot;') + '">');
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
  ok('"Forgot your password?" asks for the username first, then opens an email to support with it and says what to include; hidden without a support email',
    noForgot && /Type your username/.test(f1.msg) && f1.focus === 'user' && /^mailto:help@example\.com\?subject=Password%20reset%20for%20sara/.test(f2.href) &&
    /Username: sara/.test(body) && /transaction ID/.test(f2.msg) && F.log.violations.length === 0 && F.log.errors.length === 0, { noForgot, f1, f2, body, log: F.log });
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
      /^Price data: (working|paused)$/.test(page1.price) && /help@example\.com/.test(page1.direct), page1);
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
    const D2 = await open('demo'), forbidden = [];
    await D2.p.route(/biquote\.io|\/api\/session|\/api\/history/, r => { forbidden.push(r.request().url()); return r.abort(); });
    await D2.p.reload();
    await D2.p.waitForFunction(() => document.getElementById('loading') && document.getElementById('loading').hidden && window.LightweightCharts, null, { timeout: 15000 }).catch(() => {});
    await D2.p.waitForTimeout(1500);
    const dv = await D2.p.evaluate(() => ({ canvases: document.querySelectorAll('#chart canvas').length, status: (document.getElementById('statusText') || {}).textContent,
      banner: (document.getElementById('banner') && !document.getElementById('banner').hidden) ? document.getElementById('banner').innerText : '',
      acctHidden: !document.getElementById('acct') || document.getElementById('acct').hidden, brief: document.getElementById('briefWrap') ? !document.getElementById('briefWrap').hidden : false }));
    ok('the demo renders the chart on recorded candles, shows the demo banner with the trial and plans links, hides the account and the daily brief, and never calls the provider',
      dv.canvases > 0 && dv.status === 'Snapshot' && /Demo · recorded prices/.test(dv.banner) && /Start free trial/.test(dv.banner) && dv.acctHidden && !dv.brief &&
      forbidden.length === 0 && D2.log.violations.length === 0 && D2.log.errors.length === 0, { dv, forbidden, log: D2.log });
    await D2.p.close();
  }
  // the legal page: four sections, no script, no CSP problems
  {
    const L2 = await open('legal'); await L2.p.waitForTimeout(300);
    const lg2 = await L2.p.evaluate(() => ({ ids: [...document.querySelectorAll('main section')].map(s => s.id), scripts: document.scripts.length, h: document.querySelector('h1').textContent }));
    ok('the legal page has the Terms, Privacy, Refund and Risk sections, runs no script and has no CSP problems',
      lg2.ids.join() === 'terms,privacy,refunds,risk' && lg2.scripts === 0 && L2.log.violations.length === 0 && L2.log.errors.length === 0, lg2);
    await L2.p.close();
  }
  // the landing page's trial buttons lead to /trial
  {
    const H = await open('home?mail=1'); await H.p.waitForTimeout(300);
    const hrefs = await H.p.evaluate(() => [...document.querySelectorAll('[data-trial]')].map(a => a.getAttribute('href')));
    ok('the landing page\'s trial buttons open the trial page', hrefs.length === 2 && hrefs.every(h => h === '/trial'), hrefs);
    await H.p.close();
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
  await Hmail.p.close();
  // the checkout under its CSP: the QR library is allowed by its integrity hash; without the admin's settings it says
  // payments are off and cannot be submitted
  const Py = await open('pay');
  await Py.p.waitForTimeout(800);
  const py = await Py.p.evaluate(() => ({ msg: document.getElementById('msg').textContent, off: document.getElementById('go').disabled,
    qrTag: !!document.querySelector('script[src*="qrcode-generator@1.4.4"][integrity^="sha384-"]') }));
  ok('the checkout runs under its CSP (QR library pinned with its hash); with payments off it says so', /not available/.test(py.msg) && py.off && py.qrTag &&
    Py.log.violations.length === 0 && Py.log.errors.length === 0, { py, log: Py.log });
  await Py.p.close();
  const man = JSON.parse(fs.readFileSync(path.join(out, 'manifest.webmanifest'), 'utf8'));
  ok('the app manifest: standalone, start at /, 192 and 512 icons and a maskable one, all in the build',
    man.display === 'standalone' && man.start_url.startsWith('/') && ['192x192', '512x512'].every(z => man.icons.some(i => i.sizes === z)) && man.icons.some(i => i.purpose === 'maskable') &&
    man.icons.every(i => fs.existsSync(path.join(out, i.src))), man.icons.map(i => i.src));
  await browser.close(); app.close(); fs.rmSync(out, { recursive: true, force: true });
  done();
})().catch(e => { console.error(e); process.exit(1); });
