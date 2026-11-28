// Regression fixture for the review's findings 10-12: measuring (touch, pane, timeframe switch), full-view
// keyboard focus, and the layer menu on a short landscape phone. Exits non-zero on any failed check.
const fs = require('node:fs');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), serve = require('../lib/serve.js'), { ok, done } = require('../lib/check.js');
const lwPath = env.lw(), snapshot = JSON.parse(fs.readFileSync(env.snapshot, 'utf8'));
(async () => {
  const app = await serve('S,chart'), url = app.url;
  const browser = await chromium.launch(), errors = [];
  async function page(w, h, touch) {
    const p = await browser.newPage({ viewport: { width: w, height: h }, hasTouch: !!touch, isMobile: !!touch });
    p.on('pageerror', e => errors.push(e.message));
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com|biquote/, r => r.abort());
    await p.goto(url); await p.locator('#loading').waitFor({ state: 'hidden' });
    return p;
  }
  // desktop: measure, timeframe switch, oscillator pane, full-view focus
  const d = await page(1280, 720);
  const c = await d.locator('#chart').boundingBox();
  await d.keyboard.press('m'); await d.mouse.move(c.x + 200, c.y + 160); await d.mouse.down(); await d.mouse.move(c.x + 380, c.y + 210, { steps: 4 }); await d.mouse.up();
  const m1 = await d.evaluate(() => review.S.measure);
  ok('desktop measure stored as time/price on the current timeframe', m1 && m1.tf === '15m' && m1.t1 > m1.t0, m1);
  await d.keyboard.press('1'); await d.waitForTimeout(300);
  ok('timeframe switch clears the measurement', (await d.evaluate(() => review.S.measure)) === null);
  await d.keyboard.press('Escape'); await d.keyboard.press('3'); await d.waitForTimeout(300);
  const ph = await d.evaluate(() => review.chart.panes()[0].getHeight());
  await d.keyboard.press('m'); await d.mouse.move(c.x + 220, c.y + ph + 30); await d.mouse.down(); await d.mouse.move(c.x + 360, c.y + ph + 45, { steps: 4 }); await d.mouse.up();
  ok('drag that starts in the RSI/MACD panes does not measure', (await d.evaluate(() => review.S.measure)) === null);
  await d.keyboard.press('Escape');
  await d.locator('#tab-levels').click();
  await d.keyboard.press('f'); await d.waitForFunction(() => document.body.classList.contains('full'));
  await d.mouse.move(600, 400); await d.waitForTimeout(2900);
  const idle = await d.evaluate(() => document.body.classList.contains('idle'));
  await d.keyboard.press('Tab');
  const f = await d.evaluate(() => { const a = document.activeElement, r = a.getBoundingClientRect(), vis = r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && getComputedStyle(a).visibility !== 'hidden'; const tl = a.closest('.tools'); return { el: a.id || a.className, visible: vis && (!tl || getComputedStyle(tl).opacity === '1'), inSide: !!a.closest('.side'), sideInert: document.querySelector('.side').inert }; });
  ok('full view: tools idle away, Tab lands on a visible control, covered panel is inert', idle && f.visible && !f.inSide && f.sideInert === true, { idle, ...f });
  await d.keyboard.press('Escape'); await d.waitForFunction(() => !document.body.classList.contains('full'));
  const back = await d.evaluate(() => ({ inert: document.querySelector('.side').inert, active: document.activeElement && document.activeElement.id }));
  ok('leaving full view restores the panel and focus', back.inert === false && back.active === 'tab-levels', back);
  await d.close();
  // phone: touch measuring
  const t = await page(390, 844, true);
  await t.tap('#tMeasure');
  const cdp = await t.context().newCDPSession(t), tb = await t.locator('#chart').boundingBox();
  await t.evaluate(() => { window.plog = []; ['pointerup', 'pointercancel'].forEach(k => document.addEventListener(k, () => plog.push(k), true)); });
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', tb.x + 120, tb.y + 140);
  for (let i = 1; i < 8; i++) await touch('touchMove', tb.x + 120 + i * 12, tb.y + 140 + i * 9);
  await touch('touchEnd');
  const tm = await t.evaluate(() => ({ m: review.S.measure, plog }));
  ok('touch drag measures to the end (no pointercancel)', tm.m && tm.m.t1 > tm.m.t0 && !tm.plog.includes('pointercancel') && tm.plog.includes('pointerup'), tm);
  await t.close();
  // short landscape phone: Indicators menu fits and its last switch is reachable
  const l = await page(568, 320, true);
  await l.tap('#full'); await l.locator('.menu-btn').filter({ hasText: 'Indicators' }).tap();
  const pop = await l.locator('#pop').boundingBox();
  await l.locator('#pop .opt').last().scrollIntoViewIfNeeded();
  const last = await l.locator('#pop .opt').last().boundingBox();
  ok('landscape menu stays inside the viewport and scrolls to its last switch', pop.y >= 0 && pop.y + pop.height <= 320 && last.y + last.height <= 320 + 0.5, { pop, last });
  await l.close();
  // a timeframe whose history request fails shows an error with a working retry
  const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
  let broken = true;
  const r = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  r.on('pageerror', e => errors.push(e.message));
  await r.route('https://cdn.jsdelivr.net/**', x => x.fulfill({ path: lwPath, contentType: 'application/javascript' }));
  await r.route(/fonts\.(googleapis|gstatic)\.com/, x => x.abort());
  await r.routeWebSocket(/biquote\.io/, () => {});
  await r.route(/biquote\.io\/api\//, x => { const k = KEYS[new URL(x.request().url()).searchParams.get('interval')];
    if (k === '30m' && broken) return x.fulfill({ status: 503, body: 'down' });
    return x.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } }); });
  await r.goto(url); await r.locator('#loading').waitFor({ state: 'hidden' });
  await r.click('#tfs button[data-tf="30m"]');
  await r.waitForFunction(() => /Couldn.t load 30m/.test(document.getElementById('loadingText').textContent));
  broken = false; await r.click('#retryTf'); await r.locator('#loading').waitFor({ state: 'hidden' });
  ok('failed timeframe shows an error, Try again recovers it', await r.evaluate(() => review.S.bars['30m'].length > 30 && review.S.tf === '30m'));
  await r.close();
  await browser.close(); app.close();
  done(errors);
})().catch(e => { console.error(e); process.exitCode = 1; });
