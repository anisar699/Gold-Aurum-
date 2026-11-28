// The chart library is served altered: the integrity check must block it and the page must say so.
const fs = require('node:fs');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), serve = require('../lib/serve.js'), { ok, done } = require('../lib/check.js');
const lwPath = env.lw();
(async () => {
  const app = await serve();
  const b = await chromium.launch(), p = await b.newPage();
  await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: fs.readFileSync(lwPath, 'utf8') + '\n/* altered */', contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
  await p.route(/fonts|biquote/, r => r.abort());
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(app.url); await p.waitForTimeout(800);
  const out = await p.evaluate(() => ({ lib: !!window.LightweightCharts, msg: document.getElementById('loadingText').textContent, status: document.getElementById('statusText').textContent }));
  ok('altered library is blocked by its integrity hash and the page says so', !out.lib && /could not be loaded/.test(out.msg) && out.status === 'Chart unavailable', out);
  await b.close(); app.close();
  done(errs);
})();
