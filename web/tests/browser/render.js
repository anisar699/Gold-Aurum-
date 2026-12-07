// Checks from the live-market review (30 Nov 2026): the levels ladder lists one row per price, chart labels are
// never cut by the pane's edge, a phone-width chart uses the short label forms, and the page keeps no animation
// running on the main thread while it is live (the pulse only scales and fades; the price flash has no
// transition). Exits non-zero on any failed check.
const fs = require('node:fs');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), serve = require('../lib/serve.js'), { ok, done } = require('../lib/check.js');
const snapshot = JSON.parse(fs.readFileSync(env.snapshot, 'utf8')), lwPath = env.lw();
const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
const frame = m => JSON.stringify(m) + '\x1e';
const tick = (mid, ms) => ({ symbol: 'XAUUSD', mid, bid: mid - 0.05, ask: mid + 0.05, timestamp: new Date(ms).toISOString() });
const WORDS = /^(BOS|CHoCH|SWEEP|HH|HL|LH|LL|EH|EL|FVG|Bull OB|Bear OB|Asia|London|New York)$/;

(async () => {
  const app = await serve('S,chart,candle,renderLadder,scheduleSide,overlay');
  const browser = await chromium.launch();
  const errors = [];
  async function page(viewport) {
    const ctx = await browser.newContext({ viewport, timezoneId: 'UTC' });
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push(e.message));
    // every text the chart draws, with where it starts and ends and the width of the canvas it went to
    await p.addInitScript(() => {
      window.__texts = [];
      const fill = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y) {
        const m = this.getTransform(), w = this.measureText(text).width, align = this.textAlign;
        const x0 = align === 'center' ? x - w / 2 : align === 'right' || align === 'end' ? x - w : x;
        window.__texts.push({ text: String(text), x0: x0 * m.a + m.e, x1: (x0 + w) * m.a + m.e, cw: this.canvas.width });
        return fill.apply(this, arguments);
      };
    });
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await p.route(/biquote\.io\/api\//, r => {
      const k = KEYS[new URL(r.request().url()).searchParams.get('interval')];
      return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } });
    });
    const sockets = [];
    await p.routeWebSocket(/biquote\.io/, ws => {
      sockets.push(ws);
      ws.onMessage(payload => {
        const m = JSON.parse(String(payload).slice(0, -1));
        if (m.protocol) ws.send(frame({}));
        if (m.target === 'Subscribe') ws.send(frame({ type: 1, target: 'ReceiveTick', arguments: [{ symbol: 'XAUUSD', ...snapshot.quote }] }));
      });
    });
    await p.goto(app.url);
    await p.waitForFunction(() => window.review && review.S.A && review.S.hubUp && ['15m', '1H', '4H'].every(k => review.S.bars[k] && review.S.bars[k].length > 60));
    return { p, ctx, send: (target, arg) => sockets[sockets.length - 1].send(frame({ type: 1, target, arguments: [arg] })) };
  }

  // ---- desktop: live status, animations, ladder, labels at the edge ----
  const D = await page({ width: 1280, height: 760 });
  let now = Date.now();
  for (let k = 0; k < 6; k++) { D.send('ReceiveTick', tick(3654 + (k % 2 ? 0.4 : -0.4), now + k * 200)); await D.p.waitForTimeout(60); }
  await D.p.waitForFunction(() => document.getElementById('status').dataset.s === 'live');
  const anim = await D.p.evaluate(() => document.getAnimations().map(a => ({
    name: a.animationName || a.transitionProperty || a.constructor.name, endless: a.effect.getTiming().iterations === Infinity,
    target: a.effect.target && (a.effect.target.id || a.effect.target.className), pseudo: a.effect.pseudoElement || '',
    props: [...new Set(a.effect.getKeyframes().flatMap(f => Object.keys(f)).filter(k => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)))]
  })));
  const pulse = anim.find(a => a.name === 'pulse');
  ok('the live dot pulses', !!pulse && pulse.endless && pulse.pseudo === '::after', anim);
  ok('endless animations only scale and fade (no restyle or repaint on every frame)', anim.filter(a => a.endless).every(a => a.props.every(k => k === 'transform' || k === 'opacity')), anim);
  ok('the price flash runs no colour transition', anim.every(a => a.target !== 'price'), anim);

  await D.p.click('#tab-levels');
  await D.p.waitForTimeout(500);
  // a level of your own placed exactly on a ladder level shares that level's row
  // every timeframe loaded (the ladder lists each one's nearest support and resistance); take the level nearest price
  await D.p.waitForFunction(() => ['1m', '5m', '15m', '30m', '1H', '4H', '1D'].every(k => review.S.bars[k] && review.S.bars[k].length > 60));
  await D.p.waitForTimeout(400);
  const onto = await D.p.evaluate(() => {
    review.renderLadder();
    const bells = [...document.querySelectorAll('#ladder .bell')].filter(x => !/My level/.test(x.dataset.n)), mid = review.S.A.price;
    const b = bells.sort((x, y) => Math.abs(+x.dataset.p - mid) - Math.abs(+y.dataset.p - mid))[0];
    review.S.levels = [+b.dataset.p]; window.__ontoName = b.dataset.n;
    review.renderLadder();
    return +b.dataset.p;
  });
  const lad = await D.p.evaluate(p => ({
    prices: [...document.querySelectorAll('#ladder .row .p')].map(e => e.textContent),
    rows: [...document.querySelectorAll('#ladder .bell')].filter(b => Math.abs(+b.dataset.p - p) < 0.01).map(b => b.dataset.n),
    was: window.__ontoName,
    cut: [...document.querySelectorAll('#ladder .row .t')].filter(e => (e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1) && e.textContent.length < 40).map(e => e.textContent)
  }), onto);
  ok('the levels ladder has one row per price', lad.prices.length > 4 && new Set(lad.prices).size === lad.prices.length, lad.prices);
  ok('levels at the same price are named together in that row', lad.rows.length === 1 && lad.rows[0].includes(lad.was) && /My level/.test(lad.rows[0]), lad);
  ok('level names are not cut short', lad.cut.length === 0, lad.cut);
  // the same rows in a wider fallback font (a computer without Inter, as on GitHub's runner, cut
  // "Resistance 4H ×2 · Confluence 1H + 4H" at the third line): every name still whole, and a row no taller than
  // its name or its bell
  const wideCss = await D.p.addStyleTag({ content: '*{font-family:"DejaVu Sans",Verdana,sans-serif !important} .ladder .p,.ladder .d{font-family:"DejaVu Sans Mono","Courier New",monospace !important}' });
  const ladWide = await D.p.evaluate(() => {
    const rows = [...document.querySelectorAll('#ladder .row')];
    return {
      cut: rows.map(r => r.querySelector('.t')).filter(e => (e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1) && e.textContent.length < 40).map(e => e.textContent),
      tall: rows.filter(r => r.clientHeight > Math.max(r.querySelector('.t').scrollHeight, r.querySelector('.bell').offsetHeight) + 9).map(r => r.textContent),
      nameRoom: Math.min(...rows.map(r => r.querySelector('.t').clientWidth))
    };
  });
  await wideCss.evaluate(e => e.remove());
  ok('level names are not cut short in a wider fallback font either', ladWide.cut.length === 0 && ladWide.tall.length === 0, ladWide);
  await D.p.evaluate(() => { review.S.levels = []; review.renderLadder(); });

  // put marks right at the left edge of the price pane: their labels stay whole and inside the pane
  const edge = [];
  for (const back of [0, 3, 6, 9]) {
    edge.push(...await D.p.evaluate(async back => {
      const A = review.S.A, s = A.sw.filter(x => x.lab).slice(-12 - back)[0];
      const r = review.chart.timeScale().getVisibleLogicalRange(), span = r.to - r.from;
      review.chart.timeScale().setVisibleLogicalRange({ from: s.i - 0.2, to: s.i - 0.2 + span });
      await new Promise(f => setTimeout(f, 250));
      window.__texts = []; review.overlay.refresh();
      await new Promise(f => requestAnimationFrame(() => requestAnimationFrame(f)));
      return window.__texts.filter(t => /^(BOS|CHoCH|SWEEP|HH|HL|LH|LL|EH|EL|FVG|Bull OB|Bear OB|Asia|London|New York)$/.test(t.text));
    }, back));
  }
  const cut = edge.filter(t => t.x0 < -0.5 || t.x1 > t.cw + 0.5);
  ok('chart labels at the pane edge are drawn whole, never cut (as "EEP" or "oCH")', edge.length > 10 && cut.length === 0, { drawn: edge.length, cut: cut.slice(0, 4) });
  await D.ctx.close();

  // ---- phone: the narrow chart keeps the key levels in short form ----
  const M = await page({ width: 390, height: 844 });
  await M.p.waitForTimeout(800);
  const tags = await M.p.evaluate(async () => {
    window.__texts = []; review.overlay.refresh();
    await new Promise(f => requestAnimationFrame(() => requestAnimationFrame(f)));
    return window.__texts.map(t => t.text).filter(t => /\d,\d{3}\.\d\d/.test(t));
  });
  ok('a phone-width chart labels levels in short form', tags.some(t => /^(R|S|Flip R|Flip S|Zone|Conf [\w+]+) \d/.test(t)) &&
    !tags.some(t => /^(Resistance|Support|Flip resistance|Flip support|Zone at price|Confluence) /.test(t)), tags);
  ok('short labels keep the price and the touch count', tags.filter(t => /^(R|S) /.test(t)).every(t => /^(R|S) [\d,]+\.\d\d( ×\d+)?$/.test(t)), tags);
  await M.ctx.close();

  await browser.close(); app.close();
  done(errors);
})().catch(e => { console.error(e); process.exitCode = 1; });
