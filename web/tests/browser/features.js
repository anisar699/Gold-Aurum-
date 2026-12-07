// Checks for the features taken over from the Gold Desk review: alerts, multi-timeframe confluence, ATR
// distances, Retry-After back-off, offline handling and saved candles, time zone, keyboard chart navigation,
// and a day range that never trails the live price. Exits non-zero on any failed check.
const fs = require('node:fs');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), serve = require('../lib/serve.js'), { ok, done } = require('../lib/check.js');
const snapshot = JSON.parse(fs.readFileSync(env.snapshot, 'utf8')), lwPath = env.lw();
const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
const frame = m => JSON.stringify(m) + '\x1e';
const tick = (mid, ms) => ({ symbol: 'XAUUSD', mid, bid: mid - 0.05, ask: mid + 0.05, timestamp: new Date(ms).toISOString() });
(async () => {
  const app = await serve('S,AL,net,alCursor,checkEventAlerts,loadQuote,tickStatus,chart');
  const browser = await chromium.launch();
  const errors = [];
  async function page(opts = {}) {
    const ctx = opts.ctx || await browser.newContext({ viewport: { width: 1280, height: 760 }, timezoneId: 'UTC' });
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push(e.message));
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    if (opts.noSnapshot) await p.route(/snapshot\.json/, r => r.fulfill({ status: 404, body: 'none' }));
    const restCalls = [], histCalls = [];
    if (opts.hist) {
      await p.addInitScript(() => { window.AURUM_HIST = 'https://hist.test/api/history'; });
      await p.route('https://hist.test/**', r => { const u = new URL(r.request().url()); histCalls.push(u.searchParams.get('tf')); return opts.hist(u, r); });
    }
    await p.route(/biquote\.io\/api\//, r => {
      restCalls.push(r.request().url());
      if (opts.rest) return opts.rest(r);
      const k = KEYS[new URL(r.request().url()).searchParams.get('interval')];
      return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } });
    });
    const sockets = [];
    await p.routeWebSocket(/biquote\.io/, ws => {
      const i = sockets.length; sockets.push(ws);
      if (opts.noHub) { ws.close(); return; }
      ws.onMessage(payload => {
        const m = JSON.parse(String(payload).slice(0, -1));
        if (m.protocol) ws.send(frame({}));
        if (m.target === 'Subscribe') {
          ws.send(frame({ type: 1, target: 'ReceiveTick', arguments: [{ symbol: 'XAUUSD', ...snapshot.quote }] }));
          if (i === 0) ws.send(frame({ type: 1, target: 'ReceiveSubscriptionState', arguments: [[{ symbol: 'XAUUSD', state: 'closed', seeded: true }]] }));
        }
      });
    });
    await p.goto(app.url);
    return { p, ctx, sockets, restCalls, histCalls, send: (target, arg) => sockets[sockets.length - 1].send(frame({ type: 1, target, arguments: [arg] })) };
  }

  // ---- live page: confluence, ATR distances, level alert, structure alert, day range ----
  const A = await page();
  await A.p.waitForFunction(() => review.S.hubUp && ['15m', '1H', '4H'].every(k => review.S.bars[k] && review.S.bars[k].length > 60));
  await A.p.waitForTimeout(1300);
  let now = Date.now();
  A.send('ReceiveTick', tick(3654, now));
  await A.p.waitForFunction(() => review.S.tick.mid === 3654 && review.S.market === 'open');
  await A.p.click('#tab-levels');
  await A.p.waitForTimeout(1300);
  const lad = await A.p.evaluate(() => ({
    conf: review.S.A.conf, rows: [...document.querySelectorAll('#ladder .row')].map(r => r.textContent),
    bells: document.querySelectorAll('#ladder .bell').length
  }));
  ok('confluence zones come from two or more timeframes and have a real overlap', Array.isArray(lad.conf) && lad.conf.length > 0 &&
    lad.conf.every(o => o.tfs.length >= 2 && new Set(o.tfs).size === o.tfs.length && o.top > o.bot), lad.conf);
  ok('confluence is listed in the levels ladder', lad.rows.some(t => /Confluence (15m|1H|4H) \+/.test(t)));
  ok('every ladder row shows its distance in ATR and has a bell', lad.rows.length > 4 && lad.rows.every(t => /× ATR/.test(t)) && lad.bells === lad.rows.length, lad.rows.slice(0, 3));

  const target = await A.p.evaluate(() => Math.min(...[...document.querySelectorAll('#ladder .bell')].map(b => +b.dataset.p).filter(p => p > review.S.tick.mid)));
  await A.p.locator(`#ladder .bell[data-p="${target}"]`).first().click();
  const armed = await A.p.evaluate(() => ({ al: review.AL.levels, chips: document.querySelectorAll('#alArmed .chip').length, saved: JSON.parse(localStorage.getItem('aurum.alerts')).levels.length,
    pressed: document.querySelector('#ladder .bell[aria-pressed="true"]') != null, live: document.getElementById('srLive').textContent }));
  ok('bell arms an upward alert, shows a chip, presses the bell and is saved', armed.al.length === 1 && armed.al[0].dir === 1 && armed.chips === 1 && armed.saved === 1 && armed.pressed, armed);
  now = Date.now();
  A.send('ReceiveTick', tick(target - 0.2, now)); await A.p.waitForTimeout(120);
  ok('price just under the level does not fire', (await A.p.evaluate(() => review.AL.levels.length)) === 1);
  A.send('ReceiveTick', tick(target + 0.3, now + 1000));
  await A.p.waitForFunction(() => review.AL.levels.length === 0);
  await A.p.waitForTimeout(150);
  const fired = await A.p.evaluate(() => ({ toast: document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent,
    live: document.getElementById('srLive').textContent, log: document.querySelectorAll('#alLog div').length,
    saved: JSON.parse(localStorage.getItem('aurum.alerts')).levels.length, chips: document.querySelectorAll('#alArmed .chip').length }));
  ok('crossing the level fires once: toast, read-out, log entry, alert removed', /reached/.test(fired.toast) && /reached/.test(fired.live) && fired.log === 1 && fired.saved === 0 && fired.chips === 0, fired);
  A.send('ReceiveTick', tick(target + 0.6, now + 2000)); await A.p.waitForTimeout(150);
  ok('a fired alert does not fire again', (await A.p.evaluate(() => document.querySelectorAll('#alLog div').length)) === 1);

  const dh = await A.p.evaluate(() => +document.getElementById('dh').textContent.replace(/,/g, ''));
  A.send('ReceiveTick', tick(dh + 25, now + 3000));
  await A.p.waitForFunction(v => review.S.tick.mid === v, dh + 25);
  await A.p.waitForTimeout(100);
  const dh2 = await A.p.evaluate(() => +document.getElementById('dh').textContent.replace(/,/g, ''));
  ok('day high never trails the live price', dh2 === dh + 25, { before: dh, after: dh2 });

  await A.p.click('#alBos');
  const bos = await A.p.evaluate(() => {
    const S = review.S, b = S.A.ms.breaks.at(-1);
    review.alCursor[S.tf] = S.A.B[b.to - 1].t;   // as if the last break happened after we started watching
    review.checkEventAlerts();
    return { kind: b.kind, toast: document.getElementById('toast').textContent, on: document.getElementById('alBos').getAttribute('aria-pressed') };
  });
  ok('a new BOS/CHoCH on a closed candle raises an alert', bos.on === 'true' && bos.toast.includes(bos.kind), bos);
  const again = await A.p.evaluate(() => { const n = document.querySelectorAll('#alLog div').length; review.checkEventAlerts(); return n === document.querySelectorAll('#alLog div').length; });
  ok('the same break is not reported twice', again);

  // ---- time zone and keyboard ----
  await A.p.selectOption('#tz', 'Asia/Karachi');
  const tz = await A.p.evaluate(() => ({ cross: review.chart.options().localization.timeFormatter(1795896000), saved: localStorage.getItem('aurum.tz') }));
  ok('time zone choice relabels chart times and is saved', /01:00/.test(tz.cross) && tz.saved === '"Asia/Karachi"', tz);
  await A.p.selectOption('#tz', 'UTC');
  ok('UTC choice shows UTC times', /20:00/.test(await A.p.evaluate(() => review.chart.options().localization.timeFormatter(1795896000))));
  await A.p.focus('.chart-wrap');
  const r0 = await A.p.evaluate(() => review.chart.timeScale().getVisibleLogicalRange());
  await A.p.keyboard.press('ArrowLeft'); await A.p.waitForTimeout(120);
  const r1 = await A.p.evaluate(() => review.chart.timeScale().getVisibleLogicalRange());
  ok('Left arrow pans the focused chart back in time', r1.to < r0.to - 0.5, { r0, r1 });
  await A.p.keyboard.press('-'); await A.p.waitForTimeout(120);
  const r2 = await A.p.evaluate(() => review.chart.timeScale().getVisibleLogicalRange());
  ok('minus zooms out', r2.to - r2.from > (r1.to - r1.from) * 1.1);
  await A.p.keyboard.press('Shift+ArrowLeft'); await A.p.keyboard.press('Shift+ArrowLeft');
  await A.p.waitForTimeout(80);
  const read = await A.p.evaluate(() => document.getElementById('srLive').textContent);
  ok('Shift+arrow steps through candles and reads out OHLC', /Open [\d,.]+, high [\d,.]+, low [\d,.]+, close [\d,.]+/.test(read), read);
  await A.p.keyboard.press('Escape'); await A.p.waitForTimeout(80);
  ok('Escape clears the candle selection', /cleared/.test(await A.p.evaluate(() => document.getElementById('srLive').textContent)));

  // ---- offline and back ----
  await A.ctx.setOffline(true);
  await A.p.evaluate(() => window.dispatchEvent(new Event('offline')));
  ok('offline shows Offline', (await A.p.evaluate(() => (review.tickStatus(), document.getElementById('statusText').textContent))) === 'Offline');
  const before = A.restCalls.length;
  await A.p.evaluate(() => review.loadQuote().catch(() => {}));
  ok('no biquote requests while offline', A.restCalls.length === before);
  await A.ctx.setOffline(false);
  await A.p.evaluate(() => window.dispatchEvent(new Event('online')));
  await A.p.waitForTimeout(600);
  ok('back online: requests resume and the status recovers', A.restCalls.length > before && (await A.p.evaluate(() => (review.tickStatus(), document.getElementById('statusText').textContent))) !== 'Offline');

  // ---- saved candles open the chart on an offline visit to the live page ----
  const saved = await A.p.evaluate(() => { const v = JSON.parse(localStorage.getItem('aurum.bars') || 'null'); return v && Object.keys(v.bars).length; });
  ok('the live page saves its candles', saved >= 1, saved);
  await A.p.close();
  const O = await page({ ctx: A.ctx, noSnapshot: true, rest: r => r.abort() });
  await O.p.locator('#loading').waitFor({ state: 'hidden' });
  const off = await O.p.evaluate(() => ({ src: review.S.src, status: document.getElementById('statusText').textContent, age: document.getElementById('age').textContent, banner: !document.getElementById('banner').hidden && document.getElementById('banner').textContent }));
  ok('offline visit shows the saved candles, clearly labelled', off.src === 'cache' && off.status === 'Offline' && /^saved candles · /.test(off.age) && /saved/.test(off.banner), off);
  await O.ctx.close();

  // ---- stored history (Cloudflare /api/history) extends biquote's window ----
  const step = { '15m': 900, '1h': 3600 };
  // the fixture's whole window moved back by its own span, so it ends just before biquote's first candle
  const older = tf => { const k = KEYS[tf], rows = snapshot.candles[k], ts = rows.map(b => Date.parse(b.openTime)),
    sh = Math.max(...ts) - Math.min(...ts) + (step[tf] || 0) * 1000;
    return rows.map(b => ({ ...b, openTime: new Date(Date.parse(b.openTime) - sh).toISOString(), isOpen: false })); };
  const Hp = await page({ hist: (u, r) => { const tf = u.searchParams.get('tf');
    return r.fulfill({ json: { symbol: 'XAUUSD', interval: tf, bars: step[tf] ? older(tf).concat(snapshot.candles[KEYS[tf]]) : [] }, headers: { 'Access-Control-Allow-Origin': '*' } }); } });
  await Hp.p.waitForFunction(() => review.S.bars['15m'] && review.S.bars['15m'].length > 300 && review.S.bars['1H'] && review.S.bars['1H'].length > 300, null, { timeout: 15000 }).catch(() => {});
  await Hp.p.waitForTimeout(1300);
  // the EMAs are not in the Smart view a first visit starts on: turn them on to read EMA 200 in the legend
  await Hp.p.locator('.menu-btn').filter({ hasText: 'Indicators' }).click(); await Hp.p.locator('#pop .opt[data-id="ema"]').click(); await Hp.p.keyboard.press('Escape');
  await Hp.p.waitForTimeout(200);
  const hs = await Hp.p.evaluate(() => { const B = review.S.bars['15m']; let gaps = 0; for (let i = 1; i < B.length; i++) if (B[i].t <= B[i - 1].t) gaps++;
    return { n: B.length, n1h: review.S.bars['1H'].length, order: gaps, open: B.slice(0, -1).filter(b => b.open).length, legend: document.getElementById('legend').textContent }; });
  ok('stored history is put in front of biquote\'s window (15m and 1H double)', hs.n === 2 * snapshot.candles['15m'].length && hs.n1h === 2 * snapshot.candles['1H'].length && hs.order === 0 && hs.open === 0, hs);
  ok('with the longer history EMA 200 has a value', /EMA200 [\d,]+\.\d\d/.test(hs.legend), hs.legend.slice(0, 140));
  const calls15 = Hp.histCalls.filter(t => t === '15m').length;
  await Hp.p.evaluate(() => review.S.dirty = true);
  await Hp.p.evaluate(() => window.dispatchEvent(new Event('online')));   // refetches biquote history now
  await Hp.p.waitForTimeout(1200);
  ok('stored history is asked for once per timeframe, not on every refresh', calls15 === 1 && Hp.histCalls.filter(t => t === '15m').length === 1, Hp.histCalls);
  ok('after a refresh the older candles are still there', (await Hp.p.evaluate(() => review.S.bars['15m'].length)) === hs.n);
  await Hp.ctx.close();
  const Hf = await page({ hist: (u, r) => r.fulfill({ status: 503, body: 'down' }) });
  await Hf.p.waitForFunction(() => review.S.bars['15m'] && review.S.bars['15m'].length > 30, null, { timeout: 15000 }).catch(() => {});
  ok('a failing history API leaves the chart on biquote alone', (await Hf.p.evaluate(() => review.S.bars['15m'].length)) === snapshot.candles['15m'].length);
  await Hf.ctx.close();

  // ---- Retry-After: biquote asks to wait, the page waits and says so ----
  let limited = false;
  const R = await page({ rest: r => {
    const k = KEYS[new URL(r.request().url()).searchParams.get('interval')];
    if (limited) return r.fulfill({ status: 429, headers: { 'Retry-After': '120', 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After' }, body: 'slow down' });
    return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } });
  } });
  await R.p.waitForFunction(() => review.S.hubUp && review.S.bars['15m']);
  limited = true;
  await R.p.evaluate(() => review.loadQuote().catch(() => {}));
  await R.p.waitForTimeout(200);
  const n429 = R.restCalls.length;
  const cool = await R.p.evaluate(() => { review.loadQuote().catch(() => {}); review.tickStatus(); return { wait: Math.round((review.net.coolUntil - Date.now()) / 1000), age: document.getElementById('age').textContent }; });
  await R.p.waitForTimeout(200);
  ok('429 with Retry-After: 120 pauses biquote requests and the status counts down', cool.wait > 110 && cool.wait <= 120 && /retry in \d+s/.test(cool.age) && R.restCalls.length === n429, cool);
  await R.p.context().close();

  await browser.close(); app.close();
  done(errors);
})().catch(e => { console.error(e); process.exit(1); });
