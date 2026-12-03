// Regression fixture for the review's findings 1-3: quote freshness, market state, candle corrections,
// reconnect repair, startup race, short and malformed history. Exits non-zero on any failed check.
const fs = require('node:fs');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), serve = require('../lib/serve.js'), { ok, done } = require('../lib/check.js');
const snapshot = JSON.parse(fs.readFileSync(env.snapshot, 'utf8')), lwPath = env.lw();
const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
const frame = m => JSON.stringify(m) + '\x1e';
const tick = (mid, ms) => ({ symbol: 'XAUUSD', mid, bid: mid - 0.05, ask: mid + 0.05, timestamp: new Date(ms).toISOString() });
(async () => {
  const app = await serve('S,candle,chart,tickStatus,loadQuote,onTick,applyTick,putBar,commitBars,prepBars,mergeHistory,selectTf');
  const url = app.url;
  const browser = await chromium.launch();
  const errors = [];
  async function page(opts = {}) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 760 }, timezoneId: 'UTC' });
    p.on('pageerror', e => errors.push(e.message));
    if (opts.clock) await p.clock.install({ time: opts.clock });
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await p.route(/biquote\.io\/api\//, opts.rest || (r => { const k = KEYS[new URL(r.request().url()).searchParams.get('interval')]; return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } }); }));
    const sockets = [];
    await p.routeWebSocket(/biquote\.io/, ws => {
      const i = sockets.length; sockets.push(ws);
      ws.onMessage(payload => {
        const m = JSON.parse(String(payload).slice(0, -1));
        if (m.protocol) ws.send(frame({}));
        if (m.target === 'Subscribe') {
          ws.send(frame({ type: 1, target: 'ReceiveTick', arguments: [snapshot.quote.timestamp ? { symbol: 'XAUUSD', ...snapshot.quote } : snapshot.quote] }));
          if (i === 0) ws.send(frame({ type: 1, target: 'ReceiveSubscriptionState', arguments: [[{ symbol: 'XAUUSD', state: 'closed', seeded: true }]] }));
        }
      });
    });
    return { p, sockets, send: (target, arg, s = sockets[sockets.length - 1]) => s.send(frame({ type: 1, target, arguments: [arg] })) };
  }
  const status = p => p.evaluate(() => (review.tickStatus(), document.querySelector('#statusText').textContent));

  // ---- stream behaviour on a Sunday reopen ----
  const sunday = Date.parse('2026-11-29T23:01:00Z');
  const A = await page({ clock: sunday });
  await A.p.goto(url);
  await A.p.waitForFunction(() => review.S.hubUp && review.S.bars['15m'] && review.S.bars['15m'].length > 30);
  await A.p.waitForFunction(() => review.S.market === 'closed');
  ok('seed + closed state -> Market closed, no live evidence', (await status(A.p)) === 'Market closed' && (await A.p.evaluate(() => review.S.lastAdv)) === 0);
  A.send('ReceiveTick', tick(3710, sunday));
  await A.p.waitForFunction(() => review.S.tick.mid === 3710);
  const t1 = await A.p.evaluate(() => ({ s: (review.tickStatus(), document.querySelector('#statusText').textContent), bar: review.S.bars['15m'].at(-1) }));
  ok('first Sunday tick -> Live', t1.s === 'Live', t1.s);
  ok('new bucket opens at the first quote, not at Friday close', t1.bar.o === 3710 && t1.bar.l === 3710 && t1.bar.partial === true, t1.bar);
  await A.p.clock.runFor(1100);
  const br0 = await A.p.evaluate(() => ({ n: review.S.A.ms.breaks.length, forming: review.S.A.forming }));
  ok('forming bar excluded from structure while market open', br0.forming === true, br0);
  A.send('ReceiveSubscriptionState', [{ symbol: 'XAUUSD', state: 'closed' }]);
  await A.p.waitForTimeout(150);
  ok('late "closed" does not override advancing quotes', (await status(A.p)) === 'Live');
  A.send('ReceiveTick', tick(3712, sunday + 2000)); await A.p.waitForFunction(() => review.S.tick.mid === 3712);
  A.send('ReceiveTick', tick(3701, sunday + 1000)); await A.p.waitForTimeout(150);
  const t2 = await A.p.evaluate(() => ({ q: review.S.tick.mid, c: review.S.bars['15m'].at(-1).c }));
  ok('out-of-order tick ignored (quote and bar keep 3712)', t2.q === 3712 && t2.c === 3712, t2);
  const advBefore = await A.p.evaluate(() => review.S.lastAdv);
  A.send('ReceiveTick', tick(3712.4, sunday + 2000)); await A.p.waitForFunction(() => review.S.tick.mid === 3712.4);
  ok('equal-time update changes price but does not renew freshness', (await A.p.evaluate(() => review.S.lastAdv)) === advBefore);
  A.send('ReceiveCandle', { symbol: 'XAUUSD', interval: '15m', openTime: '2026-11-29T23:00:00Z', open: 3709, high: 3720, low: 3709, close: 3710, tickVolume: 2, isOpen: true });
  await A.p.waitForTimeout(150);
  const t3 = await A.p.evaluate(() => review.S.bars['15m'].at(-1));
  ok('open-bucket candle widens range, live close stays', t3.c === 3712.4 && t3.h === 3720, t3);
  A.send('ReceiveCandle', { symbol: 'XAUUSD', interval: '15m', openTime: '2026-11-27T19:15:00Z', open: 3650, high: 3651, low: 3640, close: 3645, tickVolume: 99, isOpen: false });
  await A.p.waitForTimeout(150);
  const t4 = await A.p.evaluate(() => { const B = review.S.bars['15m']; const b = B.find(x => x.t === Date.parse('2026-11-27T19:15:00Z') / 1000); return b && { c: b.c, v: b.v }; });
  ok('closed candle correction applied by time (older than penultimate)', t4 && t4.c === 3645 && t4.v === 99, t4);
  // the 23:00 bar closes when the 23:15 bucket starts: only then may its close above the swing count as a break
  await A.p.clock.runFor(14 * 60000);
  A.send('ReceiveTick', tick(3713, sunday + 14 * 60000 + 30000)); await A.p.waitForFunction(() => review.S.tick.mid === 3713);
  await A.p.clock.runFor(1100);
  const br1 = await A.p.evaluate(() => { const b = review.S.A.ms.breaks.at(-1); return { n: review.S.A.ms.breaks.length, last: b && { kind: b.kind, dir: b.dir, at: new Date(review.S.bars['15m'][b.to].t * 1000).toISOString() } }; });
  ok('break appears only once the 23:00 candle has closed', br1.n > br0.n && br1.last.at === '2026-11-29T23:00:00.000Z' && br1.last.dir === 1, { before: br0.n, after: br1 });
  // stale REST quote after a fresh tick
  const qBefore = await A.p.evaluate(() => review.S.tick.mid);
  await A.p.evaluate(() => review.loadQuote());
  ok('older REST quote does not roll the price back', (await A.p.evaluate(() => review.S.tick.mid)) === qBefore, qBefore);
  // server close -> reconnect -> history reload, Live only after a new tick
  let restCalls = 0; A.p.on('request', r => { if (/ohlc/.test(r.url())) restCalls++; });
  A.sockets.at(-1).send(frame({ type: 7 }));
  await A.p.waitForFunction(() => !review.S.hubUp);
  await A.p.clock.runFor(2000);
  await A.p.waitForFunction(() => review.S.hubUp);
  await A.p.waitForTimeout(300);
  ok('reconnect reloads history', restCalls > 0, restCalls);
  ok('after reconnect: not Live until a new tick', (await status(A.p)) !== 'Live', await status(A.p));
  A.send('ReceiveTick', tick(3714, sunday + 15 * 60000 + 5000)); await A.p.waitForFunction(() => review.S.tick.mid === 3714);
  ok('new tick after reconnect -> Live', (await status(A.p)) === 'Live');
  const before = A.sockets.length;
  await A.p.clock.runFor(60000);
  await A.p.waitForFunction(n => review.S.hubUp && document.readyState === 'complete', before);
  ok('silent (half-open) socket replaced by watchdog', A.sockets.length > before, { before, after: A.sockets.length });
  // daily countdown on Sunday night
  await A.p.evaluate(() => review.selectTf('1D')); await A.p.waitForTimeout(300);
  A.send('ReceiveTick', tick(3715, sunday + 17 * 60000)); await A.p.waitForFunction(() => review.S.tick.mid === 3715);
  await A.p.clock.runFor(1100);
  ok('1D countdown shown on Sunday night (to next 00:00 UTC)', await A.p.evaluate(() => !document.querySelector('#cd').hidden), await A.p.evaluate(() => document.querySelector('#cd').textContent));
  await A.p.close();

  // ---- audit 3 Dec (C2/D02): quotes that keep arriving but carry an old provider time are Delayed, not Live ----
  const tue = Date.parse('2026-12-01T10:00:00Z');
  const D = await page({ clock: tue });
  await D.p.goto(url);
  await D.p.waitForFunction(() => review.S.hubUp && review.S.bars['15m'] && review.S.bars['15m'].length > 30);
  for (let k = 0; k < 3; k++) { D.send('ReceiveTick', tick(3650 + k, tue - 3600000 + k * 1000)); await D.p.waitForFunction(m => review.S.tick.mid === m, 3650 + k); }
  const dl = await D.p.evaluate(() => (review.tickStatus(), { s: document.querySelector('#statusText').textContent, st: document.querySelector('#status').dataset.s, age: document.querySelector('#age').textContent }));
  ok('advancing quotes an hour behind show Delayed with the quote\'s own time, not "Live · 0s ago"', dl.st === 'delayed' && /^Delayed/.test(dl.s) && /quote time .*10:00|quote time .*09:00/.test(dl.age) && /60 min behind/.test(dl.age), dl);
  D.send('ReceiveTick', tick(3660, tue)); await D.p.waitForFunction(() => review.S.tick.mid === 3660);
  ok('a current quote in order restores Live', (await status(D.p)) === 'Live');
  // ---- C3: a closed candle is never reopened by a later open update; a closed correction still applies; off-grid rows
  // are refused by the stream and REST paths alike (the candle store's rule) ----
  const at = '2026-12-01T10:00:00Z', T = Date.parse(at) / 1000;
  D.send('ReceiveCandle', { symbol: 'XAUUSD', interval: '15m', openTime: at, open: 3650, high: 3658, low: 3649, close: 3655, tickVolume: 40, isOpen: false });
  await D.p.waitForTimeout(150);
  D.send('ReceiveCandle', { symbol: 'XAUUSD', interval: '15m', openTime: at, open: 3650, high: 3658, low: 3649, close: 3652, tickVolume: 41, isOpen: true });
  await D.p.waitForTimeout(150);
  const fin = await D.p.evaluate(t => { const b = review.S.bars['15m'].find(x => x.t === t); return b && { c: b.c, open: b.open }; }, T);
  D.send('ReceiveCandle', { symbol: 'XAUUSD', interval: '15m', openTime: at, open: 3650, high: 3658, low: 3649, close: 3651, tickVolume: 42, isOpen: false });
  await D.p.waitForTimeout(150);
  const cor = await D.p.evaluate(t => { const b = review.S.bars['15m'].find(x => x.t === t); return b && { c: b.c, open: b.open }; }, T);
  ok('a confirmed candle keeps its close against a later open update (3655, closed); a closed correction (3651) applies', fin && fin.c === 3655 && fin.open === false && cor && cor.c === 3651 && cor.open === false, { fin, cor });
  const n0 = await D.p.evaluate(() => review.S.bars['15m'].length);
  D.send('ReceiveCandle', { symbol: 'XAUUSD', interval: '15m', openTime: '2026-12-01T14:07:00Z', open: 3650, high: 3651, low: 3649, close: 3650, tickVolume: 1, isOpen: false });
  await D.p.waitForTimeout(150);
  const grid = await D.p.evaluate(() => review.prepBars('15m', [{ openTime: '2026-12-01T14:07:00Z', open: 1, high: 2, low: 0.5, close: 1.5 }, { openTime: '2026-12-01T14:15:00Z', open: 1, high: 2, low: 0.5, close: 1.5 }]).map(b => b.t));
  ok('a 15m candle at 14:07 is refused over the stream and over REST; 14:15 is kept', (await D.p.evaluate(() => review.S.bars['15m'].length)) === n0 && grid.join() === String(Date.parse('2026-12-01T14:15:00Z') / 1000), grid);
  await D.p.close();

  // ---- startup race: 15m response arrives after switching to 1m ----
  let release; const gate = new Promise(r => release = r);
  const B = await page({ rest: async r => { const k = KEYS[new URL(r.request().url()).searchParams.get('interval')]; if (k === '15m') await gate; return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } }); } });
  await B.p.goto(url);
  await B.p.evaluate(() => review.selectTf('1m'));
  await B.p.waitForFunction(() => review.S.bars['1m'] && review.S.bars['1m'].length > 30);
  release(); await B.p.waitForTimeout(500);
  const race = await B.p.evaluate(() => { const b = review.S.bars['1m']; return { tf: review.S.tf, n: b.length, step: b.at(-1).t - b.at(-2).t, n15: (review.S.bars['15m'] || []).length }; });
  ok('startup race: 1m cache holds 1m bars, 15m stored under 15m', race.step === 60 && race.n15 > 30 && race.tf === '1m', race);
  await B.p.close();

  // ---- empty refresh does not wipe a usable series; malformed rows are dropped ----
  let empty = false;
  const C = await page({ rest: r => { const k = KEYS[new URL(r.request().url()).searchParams.get('interval')]; return r.fulfill({ json: k ? { bars: empty && k === '1H' ? [] : snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } }); } });
  await C.p.goto(url);
  await C.p.waitForFunction(() => review.S.bars['1H'] && review.S.bars['1H'].length > 30);
  empty = true;
  await C.p.evaluate(() => review.selectTf('1H')); await C.p.waitForTimeout(500);
  const sh = await C.p.evaluate(() => ({ cache: review.S.bars['1H'].length, stale: review.S.stale['1H'], loading: !document.querySelector('#loading').hidden, chart: review.candle.data().length }));
  ok('empty history keeps cache, marks stale, chart stays', sh.cache > 30 && sh.stale === true && !sh.loading && sh.chart === sh.cache, sh);
  const bad = await C.p.evaluate(() => review.prepBars('15m', [
    { openTime: 'nope', open: 1, high: 2, low: 0.5, close: 1.5, tickVolume: 1 },
    { openTime: '2026-11-27T10:00:00Z', open: 10, high: 9, low: 8, close: 9.5, tickVolume: 1 },
    { openTime: '2026-11-27T10:15:00Z', open: 10, high: 11, low: 9, close: 10.5, tickVolume: -4 },
    { openTime: '2026-11-27T10:30:00Z', open: 0, high: 11, low: 9, close: 10.5, tickVolume: 3 }]));
  ok('malformed rows dropped, negative volume -> 0', bad.length === 1 && bad[0].v === 0, bad);
  await C.p.close();

  await browser.close(); app.close();
  done(errors);
})().catch(e => { console.error(e); process.exitCode = 1; });
