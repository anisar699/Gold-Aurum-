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
  ok('the build writes the chart, sign-in and admin pages, each with a CSP for its own inline script and the hardening headers',
    ['/app.html', '/login.html', '/admin.html'].every(k => blocks[k] && /script-src 'sha256-[A-Za-z0-9+/=]{44}'/.test(blocks[k]['Content-Security-Policy'] || '') &&
      blocks[k]['X-Content-Type-Options'] === 'nosniff' && blocks[k]['X-Frame-Options'] === 'DENY') && !fs.existsSync(path.join(out, 'index.html')), Object.keys(blocks));
  let html = fs.readFileSync(path.join(out, 'app.html'), 'utf8');
  const other = { '/login': 'login.html', '/admin': 'admin.html' };
  const app = http.createServer((q, r) => {
    const pg = other[q.url.split('?')[0]];
    if (/^\/api\//.test(q.url)) { r.statusCode = 401; r.setHeader('content-type', 'application/json'); return r.end('{"ok":false,"reason":"logged-out"}'); }
    Object.entries(pg ? blocks['/' + pg] : headers).forEach(([k, v]) => r.setHeader(k, v)); r.setHeader('content-type', 'text/html');
    r.end(pg ? fs.readFileSync(path.join(out, pg), 'utf8') : html);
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

  html = html.replace("'use strict';", "'use strict'; /* changed after the build */");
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
  await L.p.close();
  // the admin page under its CSP (signed out here: it goes to the sign-in page)
  const D = await open('admin');
  await D.p.waitForURL(/\/login\?next=\/admin/, { timeout: 5000 }).catch(() => {});
  ok('the admin page runs under its CSP and sends a signed-out visitor to sign in', /\/login\?next=\/admin/.test(D.p.url()) && D.log.violations.length === 0 && D.log.errors.length === 0, { url: D.p.url(), log: D.log });
  await browser.close(); app.close(); fs.rmSync(out, { recursive: true, force: true });
  done();
})().catch(e => { console.error(e); process.exit(1); });
