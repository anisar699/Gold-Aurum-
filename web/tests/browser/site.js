// The Cloudflare Pages build: the page runs live under the headers in _headers (no CSP violations), and the
// Content-Security-Policy really blocks an inline script that differs from the one it was built for.
// Unknown paths get index.html back, as Pages does for a site without a 404 page.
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
  const headers = {};
  fs.readFileSync(path.join(out, '_headers'), 'utf8').split('\n').filter(l => /^\s+\S+:/.test(l))
    .forEach(l => { const i = l.indexOf(':'); headers[l.slice(0, i).trim()] = l.slice(i + 1).trim(); });
  ok('_headers sets a CSP with the inline script hash and the usual hardening headers',
    /script-src 'sha256-[A-Za-z0-9+/=]{44}'/.test(headers['Content-Security-Policy'] || '') && headers['X-Content-Type-Options'] === 'nosniff' && !!headers['Referrer-Policy'], Object.keys(headers));
  let html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  const app = http.createServer((q, r) => { Object.entries(headers).forEach(([k, v]) => r.setHeader(k, v)); r.setHeader('content-type', 'text/html'); r.end(html); });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + app.address().port + '/';
  const browser = await chromium.launch();
  async function open() {
    const p = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const log = { violations: [], errors: [] };
    p.on('pageerror', e => log.errors.push(e.message));
    p.on('console', m => { const t = m.text(); if (t.startsWith('CSP ')) log.violations.push(t); });
    await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.log('CSP ' + e.violatedDirective + ' ' + (e.blockedURI || 'inline'))));
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '', contentType: 'text/css' }));
    await p.route(/biquote\.io\/api\//, r => { const k = KEYS[new URL(r.request().url()).searchParams.get('interval')]; return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } }); });
    await p.routeWebSocket(/biquote\.io/, ws => ws.onMessage(m => { const o = JSON.parse(String(m).slice(0, -1)); if (o.protocol) ws.send(frame({})); }));
    await p.goto(url);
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
  await browser.close(); app.close(); fs.rmSync(out, { recursive: true, force: true });
  done();
})().catch(e => { console.error(e); process.exit(1); });
