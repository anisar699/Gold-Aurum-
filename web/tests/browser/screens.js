// Screenshots for visual review (written to tests/out/) plus layout checks: no sideways scrolling at
// laptop and phone widths and no page errors. Runs offline on the snapshot fixture.
const { chromium } = require('playwright');
const path = require('node:path'), fs = require('node:fs');
const env = require('../lib/env.js'), serve = require('../lib/serve.js'), { ok, done } = require('../lib/check.js');
const lwPath = env.lw(), out = f => path.join(env.out, f);
(async () => {
  fs.mkdirSync(env.out, { recursive: true });
  const app = await serve('S'), browser = await chromium.launch(), errors = [];
  async function page(w, h, touch) {
    const p = await browser.newPage({ viewport: { width: w, height: h }, hasTouch: !!touch, isMobile: !!touch });
    p.on('pageerror', e => errors.push(e.message));
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com|biquote/, r => r.abort());
    await p.goto(app.url); await p.locator('#loading').waitFor({ state: 'hidden' });
    await p.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
    await p.reload(); await p.locator('#loading').waitFor({ state: 'hidden' }); await p.waitForTimeout(500);
    return p;
  }
  for (const [w, h, touch] of [[1280, 720], [1366, 768], [1920, 1080], [390, 844, 1], [320, 568, 1]]) {
    const p = await page(w, h, touch);
    const ow = await p.evaluate(() => document.documentElement.scrollWidth);
    ok('no sideways scrolling at ' + w + 'px', ow <= w, ow);
    if (w === 390) { await p.screenshot({ path: out('phone.png'), fullPage: true }); await p.tap('#full'); await p.waitForTimeout(3000); await p.screenshot({ path: out('phone-full-view.png') }); }
    await p.close();
  }
  const d = await page(1440, 900);
  await d.screenshot({ path: out('desktop.png') });
  await d.click('.menu-btn:has-text("Structure")'); await d.waitForTimeout(250);
  await d.screenshot({ path: out('layer-menu.png'), clip: { x: 0, y: 0, width: 960, height: 440 } });
  await d.keyboard.press('Escape');
  await d.click('#viewBtn'); await d.waitForTimeout(250); await d.screenshot({ path: out('view-menu.png') });
  await d.click('#pop [data-view="clean"]'); await d.waitForTimeout(400); await d.screenshot({ path: out('clean-view.png') });
  await d.click('#viewBtn'); await d.click('#pop [data-more]'); await d.click('#pop [data-view="smc"]');
  for (const t of ['levels', 'liquidity']) { await d.click('#tab-' + t); await d.waitForTimeout(250); await d.locator('.side').screenshot({ path: out('tab-' + t + '.png') }); }
  await d.click('#tab-overview');
  await d.close();
  const f = await page(1600, 900);
  await f.keyboard.press('f'); await f.mouse.move(800, 450); await f.waitForTimeout(3000);
  for (const [k, tf] of [['3', '15m'], ['5', '1H'], ['6', '4H'], ['7', '1D']]) {
    await f.keyboard.press(k); await f.mouse.move(1590, 890); await f.waitForTimeout(900);
    await f.screenshot({ path: out('full-view-' + tf + '.png') });
  }
  await f.keyboard.press('3'); await f.waitForTimeout(500);
  await f.keyboard.press('m'); await f.mouse.move(520, 480); await f.mouse.down(); await f.mouse.move(820, 260, { steps: 8 }); await f.mouse.up();
  await f.mouse.move(1590, 890); await f.waitForTimeout(300); await f.screenshot({ path: out('measure.png') });
  ok('measurement drawn in full view', await f.evaluate(() => !!review.S.measure && review.S.measure.t1 !== review.S.measure.t0));
  await f.close();
  await browser.close(); app.close();
  console.log('screenshots in', env.out);
  done(errors);
})().catch(e => { console.error(e); process.exitCode = 1; });
