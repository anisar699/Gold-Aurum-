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
  const dt = await d.evaluate(() => ({ strip: getComputedStyle(document.getElementById('strip')).display, more: document.getElementById('stripMore').hidden, tools: Math.round(document.querySelector('.tools').getBoundingClientRect().height) }));
  ok('desktop: the tool bar stays one row; the phone strip and its "›" are not in use', dt.strip === 'contents' && dt.more && dt.tools < 60, dt);
  const dOn = await d.evaluate(() => ({ macd: review.S.on.macd, vp: review.S.on.vp, ob: review.S.on.ob, fib: review.S.on.fib }));
  ok('desktop: a first visit keeps the usual layers (the phone default does not apply)', dOn.macd && dOn.vp && dOn.ob && !dOn.fib, dOn);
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
  // phone layout: a compact quote bar and two rows of controls, so the chart starts in the first screen
  const q = await page(390, 844, true);
  const lay = await q.evaluate(() => {
    const h = s => Math.round(document.querySelector(s).getBoundingClientRect().height);
    const notes = [...document.querySelectorAll('.notices .notice')].filter(n => !n.hidden).reduce((a, n) => a + n.getBoundingClientRect().height, 0);
    const icon = id => document.querySelector('#' + id + ' svg').innerHTML;
    return { hdr: h('.hdr'), tools: h('.tools'), chartTop: Math.round(document.querySelector('.chart-wrap').getBoundingClientRect().top - notes), sw: document.documentElement.scrollWidth,
      sameIcon: icon('full') === icon('fit'), more: !document.getElementById('stripMore').hidden };
  });
  ok('phone: quote bar and controls are compact and the chart starts in the top third, with no sideways scrolling', lay.hdr <= 160 && lay.tools <= 120 && lay.chartTop <= 844 / 3 && lay.sw <= 390, lay);
  ok('Reset view and Full view have different icons', !lay.sameIcon, lay);
  const pill = await q.evaluate(() => {
    document.getElementById('statusText').textContent = 'Recorded'; document.getElementById('age').textContent = 'last recorded candle 3 Dec, 11:16 UTC';
    const s = document.getElementById('status').getBoundingClientRect(), h = document.querySelector('.hdr').getBoundingClientRect();
    return { right: Math.round(s.right), hdrRight: Math.round(h.right), lines: Math.round(s.height / 18) };
  });
  ok('phone: a long status (the demo\'s last recorded candle) stays inside the quote bar', pill.right <= pill.hdrRight - 8, pill);
  const swipe = [];
  for (let i = 0; i < 8 && await q.evaluate(() => !document.getElementById('stripMore').hidden); i++) { await q.tap('#stripMore'); await q.waitForTimeout(450); swipe.push(await q.evaluate(() => Math.round(document.getElementById('strip').scrollLeft))); }
  const end = await q.evaluate(() => { const s = document.getElementById('strip'); return { atEnd: s.scrollLeft + s.clientWidth >= s.scrollWidth - 4, clear: document.getElementById('tClear').getBoundingClientRect().right <= s.getBoundingClientRect().right + 1 }; });
  ok('phone: "›" shows while more controls are off to the right, brings them in, and goes away at the end', lay.more && swipe.length > 0 && end.atEnd && end.clear, { swipe, end });
  await q.waitForTimeout(400);   // the strip has settled at its end, with Indicators in view
  await q.locator('.menu-btn').filter({ hasText: 'Indicators' }).tap();
  const pp = await q.evaluate(() => { const r = document.getElementById('pop').getBoundingClientRect(); return { open: !document.getElementById('pop').hidden, l: r.left, r: r.right }; });
  ok('phone: a menu in the strip opens inside the screen', pp.open && pp.l >= 0 && pp.r <= 390, pp);
  await q.close();
  // phone declutter: a first visit starts on Clean; Focus keeps price, key levels and setups; All says it crowds a phone
  const pd = await page(390, 844, true);
  const onNow = () => pd.evaluate(() => ({ on: Object.keys(review.S.on).filter(k => review.S.on[k]).sort().join(), pressed: [...document.querySelectorAll('#presets button[aria-pressed="true"]')].map(b => b.dataset.preset).join(),
    toast: !document.getElementById('toast').hidden && document.getElementById('toast').textContent }));
  const c0 = await onNow();
  ok('phone: a first visit starts on the Clean preset', c0.on === 'ema,rsi,setups,sr,vol,vwap' && c0.pressed === 'clean', c0);
  await pd.tap('#presets button[data-preset="all"]'); await pd.waitForTimeout(200);
  const c1 = await onNow();
  await pd.tap('#presets button[data-preset="focus"]'); await pd.waitForTimeout(200);
  const c2 = await onNow();
  ok('phone: All turns every layer on with a note that it crowds a phone; Focus keeps price, key levels and setups, and the note goes',
    c1.pressed === 'all' && /Focus.*Clean/.test(c1.toast || '') && c2.on === 'conf,setups,sr' && c2.pressed === 'focus' && c2.toast === false, { c1, c2 });
  await pd.close();
  // colour theme: Auto follows the device; the button steps Auto → Light → Dark → Auto, remembers it and recolours the chart
  const th = await page(1280, 720);
  const look = () => th.evaluate(() => ({ t: document.documentElement.dataset.theme, bg: review.chart.options().layout.background.color, saved: localStorage.getItem('aurum.theme'),
    body: getComputedStyle(document.body).backgroundColor }));
  await th.emulateMedia({ colorScheme: 'light' }); await th.waitForTimeout(150);
  const a0 = await look();
  await th.emulateMedia({ colorScheme: 'dark' }); await th.waitForTimeout(150);
  const a1 = await look();
  ok('theme: Auto follows the device, light and then dark, chart and page together', a0.t === 'light' && a0.bg === '#ffffff' && a0.body === 'rgb(235, 231, 223)' &&
    a1.t === 'dark' && a1.bg === '#0d0c0a' && a1.body === 'rgb(9, 8, 7)', { a0, a1 });
  const st = [];
  for (let i = 0; i < 4; i++) { await th.click('#theme'); await th.waitForTimeout(150); st.push(await look()); }
  ok('theme: the button steps Auto → Light → Dark → Auto → Light and remembers the choice',
    st[0].t === 'light' && st[0].saved === '"light"' && st[0].bg === '#ffffff' && st[1].t === 'dark' && st[1].saved === '"dark"' && st[1].bg === '#0d0c0a' &&
    st[2].t === 'dark' && st[2].saved === '"auto"' && st[3].t === 'light', st);
  await th.reload(); await th.locator('#loading').waitFor({ state: 'hidden' });
  const a2 = await look(), lbl = await th.getAttribute('#theme', 'aria-label');
  ok('theme: Light stays after a reload on a dark device, and the button says what it is and what comes next', a2.t === 'light' && a2.bg === '#ffffff' && /Light\. Tap for Dark/.test(lbl), { a2, lbl });
  await th.close();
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
