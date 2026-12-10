// Regression fixture for the review's findings 10-12: measuring (touch, pane, timeframe switch), full-view
// keyboard focus, and the layer menu on a short landscape phone. Exits non-zero on any failed check.
const fs = require('node:fs');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), serve = require('../lib/serve.js'), { ok, done } = require('../lib/check.js');
const lwPath = env.lw(), snapshot = JSON.parse(fs.readFileSync(env.snapshot, 'utf8'));
(async () => {
  const app = await serve('S,chart,candle,L,hits:function(){return lineHits},patPanel:function(){renderPatterns()},pcol:function(p){var c=patColor(p);return c===C.up?\'up\':c===C.down?\'down\':c===C.violet?\'violet\':c===C.sub?\'sub\':c},X,Y,patLine,ts:function(){return chart.timeScale()},col:function(){return C},smartIds,shownZones'), url = app.url;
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
  // Reset view: after the price axis is dragged (which turns its auto-fit off), the chart panned away and an
  // oscillator pane stretched, the button brings back auto-fit, the recent candles and the first pane sizes
  const ax = c.x + c.width - 20;
  await d.mouse.move(ax, c.y + 120); await d.mouse.down(); await d.mouse.move(ax, c.y + 300, { steps: 8 }); await d.mouse.up();
  await d.evaluate(() => { review.ts().setVisibleLogicalRange({ from: 20, to: 60 }); const ps = review.chart.panes(); if (ps[1]) ps[1].setStretchFactor(1.5); });
  await d.waitForTimeout(200);
  const before = await d.evaluate(() => ({ auto: review.chart.priceScale('right').options().autoScale }));
  await d.locator('#fit').click(); await d.waitForTimeout(300);
  const reset = await d.evaluate(() => {
    const B = review.S.bars[review.S.tf], r = review.ts().getVisibleLogicalRange(), ps = review.chart.panes(), h0 = ps[0].getHeight();
    const last = B[B.length - 1], yH = review.candle.priceToCoordinate(last.h), yL = review.candle.priceToCoordinate(last.l);
    return { auto: ps.every((p, i) => review.chart.priceScale('right', i).options().autoScale), to: Math.round(r.to - B.length), from: Math.round(B.length - r.from),
      onScreen: yH != null && yL != null && yH >= 0 && yL <= h0, factors: ps.map(p => p.getStretchFactor()) };
  });
  ok('Reset view: price axis back on auto-fit, the latest candles in view and on screen, panes back to their first size',
    before.auto === false && reset.auto && reset.to >= 10 && reset.to <= 14 && reset.from >= 50 && reset.from <= 150 && reset.onScreen &&
      reset.factors.every((f, i) => Math.abs(f - (i ? 0.22 : 1)) < 1e-6), { before, reset });
  const dt = await d.evaluate(() => { const shown = id => getComputedStyle(document.getElementById(id)).display !== 'none';
    return { menus: shown('menus'), draw: shown('draw'), layersBtn: shown('layersBtn'), drawBtn: shown('drawBtn'), view: document.getElementById('viewName').textContent,
      tools: Math.round(document.querySelector('.tools').getBoundingClientRect().height) }; });
  ok('desktop: one row with the four layer menus, View and the drawing buttons (the phone\'s Layers and Draw menus are not in use)',
    dt.menus && dt.draw && !dt.layersBtn && !dt.drawBtn && dt.view === 'Smart' && dt.tools < 60, dt);
  const onNowD = () => d.evaluate(() => ({ on: Object.keys(review.S.on).filter(k => review.S.on[k]).sort().join(), name: document.getElementById('viewName').textContent, view: review.S.view }));
  const s15 = await onNowD();
  ok('desktop: a first visit starts on the Smart view, with the layers it picks for 15m', s15.view === 'smart' && s15.name === 'Smart' && s15.on === 'conf,eq,fix,fvg,ms,ob,piv,rsi,sess,setups,sr,swp', s15);
  // the Smart view follows the timeframe: no blocks, gaps or equal highs and lows on 1m, fewer layers on 4H, back on 15m
  await d.keyboard.press('1'); await d.waitForTimeout(300);
  const s1 = await onNowD();
  await d.keyboard.press('6'); await d.waitForTimeout(300);
  const s4h = await onNowD();
  await d.keyboard.press('3'); await d.waitForTimeout(300);
  const s15b = await onNowD();
  ok('Smart view: 1m leaves out order blocks, gaps and equal highs and lows; 4H drops the intraday layers; back on 15m they come back; never the EMAs or VWAP',
    s1.name === 'Smart' && s1.on === 'conf,fix,ms,piv,rsi,sess,setups,sr,swp' && ![s1, s4h, s15].some(x => /ema|vwap/.test(x.on)) &&
    s4h.name === 'Smart' && s4h.on === 'conf,eq,fvg,ms,ob,piv,rsi,setups,sr' && s15b.on === s15.on && s15b.name === 'Smart' && (await d.evaluate(() => localStorage.getItem('aurum.view'))) === '"smart"', { s1, s4h, s15b });
  // LBMA gold fix lines and the market regime (15m, desktop, the Smart view)
  const fx = await d.evaluate(() => { const A = review.S.A, bx = review.hits().boxes.filter(b => b.key === 'fix');
    return { on: !!review.S.on.fix, n: A.fix && A.fix.length, names: A.fix && [...new Set(A.fix.map(f => f.name))].sort().join(), boxes: bx.map(b => b.text), y: bx.map(b => b.y) }; });
  ok('LBMA fix: on in the Smart view on 15m, both auctions found in the loaded candles, a label for at least one on the chart', fx.on && fx.n >= 2 && fx.names === 'AM,PM' && fx.boxes.length >= 1 && fx.boxes.every(t => /^LBMA (AM|PM)$/.test(t)), fx);
  const fxLbl = await d.evaluate(() => review.hits().boxes.filter(b => b.key === 'fix').map(b => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 }))[0]);
  const cbx = await d.locator('#chart').boundingBox();
  await d.mouse.click(cbx.x + fxLbl.x, cbx.y + fxLbl.y); await d.waitForTimeout(500);
  const fxToast = await d.evaluate(() => { const t = document.getElementById('toast'); return { shown: !t.hidden, explain: t.classList.contains('explain'), text: t.textContent }; });
  ok('LBMA fix: a click on its label says what it is (10:30 and 15:00 London, an auction) without calling a move', fxToast.shown && fxToast.explain && /10:30/.test(fxToast.text) && /15:00 \(PM\) London/.test(fxToast.text) && /does not predict a move/.test(fxToast.text), fxToast);
  await d.click('#tab-overview'); await d.mouse.move(5, 5); await d.waitForTimeout(500);
  const rg = await d.evaluate(() => { const A = review.S.A, ind = document.querySelector('#legend .ind'), first = document.querySelector('#legend .rgm');
    return { kind: A.reg && A.reg.kind, ind: ind && ind.textContent, firstShown: first && getComputedStyle(first).display, regV: document.getElementById('regV').textContent, regT: document.getElementById('regT').textContent,
      regVol: document.getElementById('regVol').textContent, hint: document.getElementById('regTf').textContent, secVisible: document.getElementById('regSec').getBoundingClientRect().height > 0 }; });
  ok('regime: the chart legend and the Overview agree (label, efficiency, volatility percentile of the loaded candles); the copy on the price line is for phones only',
    rg.kind && /Regime (Trending up|Trending down|Ranging|Mixed)/.test(rg.ind) && rg.ind.includes(rg.regV) && /vol (low|normal|high)/.test(rg.ind) && rg.firstShown === 'none' &&
    /^Price moved [\d,.]+ net while it travelled [\d,.]+ \(efficiency \d\.\d\d\)\.$/.test(rg.regT) && /^Volatility (low|normal|high): the ATR of [\d,.]+ is above \d+% of the \d+ earlier candles loaded\.$/.test(rg.regVol) &&
    rg.hint === '15m · last 20 candles' && rg.secVisible, rg);
  await d.mouse.move(cbx.x + 120, cbx.y + 250); await d.waitForTimeout(300);
  const hov = await d.evaluate(() => document.querySelector('#legend .ind').textContent);
  ok('regime: moving the crosshair back over older candles shows the regime as it was there (the chip stays, tied to the hovered candle)', /Regime (Trending up|Trending down|Ranging|Mixed)/.test(hov), hov);
  await d.click('#tfs button[data-tf="4H"]'); await d.mouse.move(5, 5); await d.waitForTimeout(600);
  const f4 = await d.evaluate(() => ({ fix: review.S.A.fix, on: !!review.S.on.fix, boxes: review.hits().boxes.filter(b => b.key === 'fix').length, reg: review.S.A.reg && review.S.A.reg.kind, regTf: document.getElementById('regTf').textContent }));
  ok('LBMA fix: none on 4H (an auction sits inside a 4H candle), the regime still reads on 4H', f4.fix === null && !f4.on && f4.boxes === 0 && f4.reg && f4.regTf === '4H · last 20 candles', f4);
  await d.click('#tfs button[data-tf="15m"]'); await d.waitForTimeout(400);
  const g = await page(1280, 720);
  await g.click('#menus >> text=Levels'); await g.waitForTimeout(200);
  const opt = g.locator('.opt[data-id="fix"]');
  const optInfo = await opt.evaluate(b => ({ text: b.textContent, pressed: b.getAttribute('aria-pressed') }));
  await opt.click(); await g.waitForTimeout(300);
  const fxOff = await g.evaluate(() => ({ on: !!review.S.on.fix, boxes: review.hits().boxes.filter(b => b.key === 'fix').length, view: document.getElementById('viewName').textContent }));
  ok('LBMA fix: a switch in the Levels menu ("LBMA gold fix", on); turning it off removes the labels and the view reads Custom', /LBMA gold fix/.test(optInfo.text) && optInfo.pressed === 'true' && !fxOff.on && fxOff.boxes === 0 && fxOff.view === 'Custom', { optInfo, fxOff });
  await g.close();
  // chart patterns and trend lines: two Structure layers, off in every view until chosen; drawn from closed candles by fixed rules
  const cq = await page(1280, 720);
  await cq.click('#menus >> text=Structure'); await cq.waitForTimeout(200);
  const po = await cq.evaluate(() => ['pat', 'tl'].map(id => { const b = document.querySelector('.opt[data-id="' + id + '"]'); return b && { text: b.textContent, pressed: b.getAttribute('aria-pressed') }; }));
  ok('chart patterns: "Chart patterns" and "Trend lines" are switches in the Structure menu, off to start with (not in the Smart view)',
    po[0] && po[1] && /Chart patterns/.test(po[0].text) && /Trend lines/.test(po[1].text) && po[0].pressed === 'false' && po[1].pressed === 'false', po);
  await cq.locator('.opt[data-id="pat"]').click(); await cq.locator('.opt[data-id="tl"]').click(); await cq.waitForTimeout(400); await cq.keyboard.press('Escape'); await cq.mouse.move(5, 5); await cq.waitForTimeout(300);
  const pl = await cq.evaluate(() => { const A = review.S.A, bx = review.hits().boxes.filter(b => /^(pat|tl):/.test(b.key));
    return { on: !!review.S.on.pat && !!review.S.on.tl, view: document.getElementById('viewName').textContent, pat: A.pat.map(p => p.kind + '/' + p.state), tl: A.tl.map(t => t.kind + '/' + t.state + '/' + t.touches), keys: bx.map(b => b.key), texts: bx.map(b => b.text) }; });
  ok('chart patterns: switching both on draws the 15m fixture\'s symmetrical triangle (forming) and its two trend lines; a label for the shape and one for the down line; the view reads Custom',
    pl.on && pl.view === 'Custom' && pl.pat.join() === 'sym/forming' && pl.tl.join() === 'up/intact/2,down/intact/2' && pl.keys.includes('pat:sym:forming') && pl.keys.includes('tl:down:2:i') &&
    pl.texts.includes('Symmetrical triangle · forming') && pl.texts.some(t => /^Down trend [\d,.]+ ×2$/.test(t)), pl);
  // screenshot review (Dec 9): a label is written where its shape or line is, never left out or parked at the edge
  const near = await cq.evaluate(() => { const A = review.S.A, bx = review.hits().boxes, ts = review.ts(), out = {};
    const a = Math.floor((A.pat[0].start + A.pat[0].end) / 2);
    out.mid = { a: review.X(a), half: review.X(a + 0.5), b: review.X(a + 1) };
    const pb = bx.find(b => b.key === 'pat:sym:forming'), p = A.pat[0];
    out.pat = pb && { x0: pb.x, x1: pb.x + pb.w, from: review.X(p.start), to: review.X(p.lines[0].i1) };
    out.tl = A.tl.map(t => { const b = bx.find(q => q.key === 'tl:' + t.kind + ':' + t.touches + ':i'); if (!b) return { kind: t.kind, label: false };
      // the gap between the label's box and the line, at whichever end of the box is closer to it
      const gap = x => { const ly = review.Y(t.p0 + t.slope * (ts.coordinateToLogical(x) - t.i0)); return ly >= b.y && ly <= b.y + b.h ? 0 : Math.min(Math.abs(b.y - ly), Math.abs(b.y + b.h - ly)); };
      return { kind: t.kind, label: true, text: b.text, dy: Math.round(Math.min(gap(b.x), gap(b.x + b.w))), box: [b.x, b.y, b.w, b.h].map(Math.round) }; });
    return out; });
  ok('chart patterns (screenshot review): a candle index between two candles lies between their x (the chart library itself gives 0 there), so a shape\'s name sits over the shape, not at the chart\'s left edge',
    near.mid.half > near.mid.a && near.mid.half < near.mid.b && Math.abs(near.mid.half - (near.mid.a + near.mid.b) / 2) < 0.6 &&
    near.pat && near.pat.x1 > near.pat.from && near.pat.x0 < near.pat.to && near.pat.x0 > 5, near);
  ok('trend lines (screenshot review): each intact line gets its own label (up and down, not only the one that won a place in the price column), written beside the line itself, within a few pixels of it',
    near.tl.length === 2 && near.tl.every(t => t.label && t.dy <= 6) && near.tl.some(t => t.kind === 'up' && /^Up trend [\d,.]+ ×2$/.test(t.text)), near.tl);
  const pLbl = await cq.evaluate(() => review.hits().boxes.filter(b => b.key === 'pat:sym:forming').map(b => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 }))[0]), qb = await cq.locator('#chart').boundingBox();
  await cq.mouse.click(qb.x + pLbl.x, qb.y + pLbl.y); await cq.waitForTimeout(500);
  const pToast = await cq.evaluate(() => { const t = document.getElementById('toast'); return { shown: !t.hidden, explain: t.classList.contains('explain'), text: t.textContent }; });
  ok('chart patterns: a click on the shape\'s label says what it is, that it is still forming, how it breaks, and that it is not a forecast',
    pToast.shown && pToast.explain && /Symmetrical triangle: falling highs over rising lows/.test(pToast.text) && /Still forming/.test(pToast.text) && /closes a quarter of an ATR beyond a line/.test(pToast.text) && /not a forecast/.test(pToast.text), pToast);
  const tLbl = await cq.evaluate(() => review.hits().boxes.filter(b => b.key === 'tl:down:2:i').map(b => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 }))[0]);
  await cq.mouse.click(qb.x + tLbl.x, qb.y + tLbl.y); await cq.waitForTimeout(500);
  const tToast = await cq.evaluate(() => document.getElementById('toast').textContent);
  ok('trend lines (screenshot review): a click on a line\'s label says it runs through two swing highs, the later one lower, and that the HH/LL marks compare each swing with the last six of its kind, not with the line',
    /Down trend line: the line through two recent swing highs, the later one lower/.test(tToast) && /marks compare each swing with the last six of its kind, not with the line's other point/.test(tToast) && !/lower highs/.test(tToast), tToast);
  const pc = await cq.evaluate(() => { const p = review.S.A.pat[0], c = o => review.pcol(Object.assign({}, p, o));
    const br = Object.assign({}, p, { kind: 'asc', dir: 1, brk: p.end + 1, brkDir: -1, state: 'broken', target: 3500 }), fl = Object.assign({}, br, { state: 'failed', fail: p.end + 4 });
    return { forming: c({}), up: c({ kind: 'asc', dir: 1 }), down: c({ kind: 'asc', dir: 1, brk: p.end + 1, brkDir: -1, state: 'broken' }), symUp: c({ brk: p.end + 1, brkDir: 1, state: 'broken' }),
      failed: review.pcol(fl), brLine: review.patLine(br), flLine: review.patLine(fl), flShort: review.patLine(fl, true) }; });
  ok('chart patterns: a shape is coloured by the way it is read (violet for a symmetrical triangle) until it breaks, then by the way it broke (an ascending triangle that broke down is red), and grey once the break has failed; its label then says failed, with no target',
    pc.forming === 'violet' && pc.up === 'up' && pc.down === 'down' && pc.symUp === 'up' && pc.failed === 'sub' &&
    pc.brLine === 'Ascending triangle · broke down · target 3,500.00' && pc.flLine === 'Ascending triangle · broke down · failed' && pc.flShort === 'Asc triangle · broke down · failed', pc);
  await cq.click('#tab-overview'); await cq.waitForTimeout(300);
  const pp = await cq.evaluate(() => ({ hint: document.getElementById('patTf').textContent, text: document.getElementById('patL').innerText, rows: document.querySelectorAll('#patL li').length, vis: document.getElementById('patSec').getBoundingClientRect().height > 0,
    now: review.S.A.tl.map(t => new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(t.p0 + t.slope * (review.S.A.B.length - 1 - t.i0))) }));
  ok('chart patterns: the Overview lists the same shape and lines in words (state, the edges to watch, the height; each trend line\'s price on the newest candle and how far the price is from it), with or without the layers on',
    pp.vis && pp.hint === '15m · closed candles' && pp.rows === 3 && /Symmetrical triangle\s+Forming/.test(pp.text) && /A close beyond either edge breaks it; the widest height is [\d,.]+\./.test(pp.text) &&
    /Up trend line\s+Intact/.test(pp.text) && /Down trend line\s+Intact/.test(pp.text) && /Through two swing lows, the later one higher, 2 touches\. (Its second point is marked (LL|EL) on the chart: that mark compares it with the last six swing lows, not with the line's first point\. )?The line is at [\d,.]+ now; price is [\d,.]+ (above|below) it\./.test(pp.text) && !/higher lows|lower highs/.test(pp.text) &&
    pp.now.every(v => pp.text.includes('The line is at ' + v + ' now')), pp);
  await cq.keyboard.press('2'); await cq.waitForTimeout(500);
  const p5 = await cq.evaluate(() => ({ text: document.getElementById('patL').innerText, pat: review.S.A.pat.length, tl: review.S.A.tl.map(t => t.kind + '/' + t.state).join() }));
  ok('chart patterns: on 5m the fixture has no shape (the rules are strict); on each side an intact line and a newer one that broke, with when: candles ago, or on the last closed candle',
    p5.pat === 0 && p5.tl === 'up/intact,up/broken,down/intact,down/broken' && /Up trend line\s+Intact/.test(p5.text) && /Up trend line\s+Broke down\s+Through two swing lows, the later one higher, 2 touches\. (Its second point is marked [A-Z]+ [^.]+\. )?Broke 7 candles ago\./.test(p5.text) &&
    /Down trend line\s+Intact/.test(p5.text) && /Down trend line\s+Broke up\s+Through two swing highs, the later one lower, 2 touches\. (Its second point is marked [A-Z]+ [^.]+\. )?Broke on the last closed candle\./.test(p5.text) && !/0 candles ago|triangle/i.test(p5.text), p5);
  const pe = await cq.evaluate(() => { const A = review.S.A, keep = [A.pat, A.tl, A.nc], out = {};
    A.pat = []; A.tl = []; review.patPanel(); out.none = document.getElementById('patL').innerText;
    A.nc = 20; review.patPanel(); out.short = document.getElementById('patL').innerText;
    A.pat = keep[0]; A.tl = keep[1]; A.nc = keep[2]; review.patPanel(); out.back = document.querySelectorAll('#patL li').length; return out; });
  const pf = await cq.evaluate(() => { const A = review.S.A, keep = A.pat, last = A.B.length - 1;
    A.pat = [{ kind: 'dtop', dir: -1, start: last - 40, end: last - 20, brk: last - 12, brkDir: -1, state: 'failed', fail: last - 3, far: 3800, key: 3700, height: 50, target: 3650, pts: [], lines: [] }];
    review.patPanel(); const t = document.getElementById('patL').innerText; A.pat = keep; review.patPanel(); return t; });
  ok('chart patterns (screenshot review): the Overview says when a shape broke and when it failed, where (the other side of the shape) and that its target no longer applies',
    /Double top\s+Failed\s+21 candles\. Broke down 12 candles ago, then failed 3 candles ago: a close went back above 3,800\.00, the other side of the shape, so its target no longer applies\./.test(pf) && !/3,650/.test(pf), pf);
  // every shape keeps its name, near it, on every timeframe, on a wide screen and on a phone (crowded with level labels)
  const named = [];
  for (const [w, h, touch] of [[1600, 900, false], [390, 844, true]]) {
    const pg = await page(w, h, touch);
    if (touch) { await pg.locator('#layersBtn').tap(); await pg.locator('.opt[data-id="pat"]').scrollIntoViewIfNeeded(); await pg.locator('.opt[data-id="pat"]').tap(); await pg.locator('.opt[data-id="tl"]').tap(); }
    else { await pg.click('#menus >> text=Structure'); await pg.locator('.opt[data-id="pat"]').click(); await pg.locator('.opt[data-id="tl"]').click(); }
    await pg.keyboard.press('Escape'); await pg.waitForTimeout(300);
    for (const tf of ['1m', '5m', '15m', '30m', '1H', '4H', '1D']) {
      await pg.evaluate(tf => document.querySelector('#tfs [data-tf="' + tf + '"]').click(), tf); await pg.waitForTimeout(400);
      named.push(...await pg.evaluate(([tf, w]) => { const bx = review.hits().boxes, W = document.getElementById('chart').clientWidth;
        return review.S.A.pat.map(p => { const xs = p.pts.map(q => review.X(q.i)), ys = p.pts.map(q => review.Y(q.p)), b = bx.find(z => z.key === 'pat:' + p.kind + ':' + p.state);
          if (!xs.some(x => x != null && x >= 0 && x <= W)) return null;
          const gap = b ? Math.round(Math.hypot(Math.max(0, Math.min(...xs) - (b.x + b.w), b.x - Math.max(...xs)), Math.max(0, Math.min(...ys) - (b.y + b.h), b.y - Math.max(...ys)))) : null;
          return { w, tf, key: p.kind + '/' + p.state, text: b ? b.text : null, gap }; }).filter(Boolean); }, [tf, w]));
    }
    await pg.close();
  }
  ok('chart patterns (names): every shape on the chart has its name, within 50 px of the shape, on every timeframe, at 1600 px and on a phone (a crowded chart tries more spots, then the short name, and never drops it)',
    named.length >= 4 && named.every(n => n.text && n.gap <= 50) && named.some(n => n.w === 390) && named.some(n => n.w === 1600), named);
  ok('chart patterns: a timeframe with neither a shape nor a line says so plainly; too few candles says that; the list comes back with the analysis',
    /^No pattern or trend line found on this timeframe’s closed candles\.$/.test(pe.none) && /^Needs more candles than are loaded on this timeframe\.$/.test(pe.short) && pe.back >= 1, pe);
  await cq.close();
  // phone: the same layers draw, with the short name, and the layer's Overview section is there
  const pq = await page(390, 844, true);
  await pq.locator('#layersBtn').tap(); await pq.locator('.opt[data-id="pat"]').scrollIntoViewIfNeeded(); await pq.locator('.opt[data-id="pat"]').tap(); await pq.locator('.opt[data-id="tl"]').tap(); await pq.keyboard.press('Escape'); await pq.waitForTimeout(400);
  const ph2 = await pq.evaluate(() => ({ texts: review.hits().boxes.filter(b => /^(pat|tl):/.test(b.key)).map(b => b.text), wide: document.documentElement.scrollWidth <= 390 }));
  ok('chart patterns: on a phone the shape gets its short name ("Sym triangle · forming") and the page does not scroll sideways', ph2.texts.includes('Sym triangle · forming') && ph2.wide, ph2);
  await pq.close();
  // the View menu: the main views with a tick on the one in use, More views for the rest; arrow keys and Enter choose one
  await d.click('#viewBtn');
  const vm = await d.evaluate(() => ({ rows: [...document.querySelectorAll('#pop [data-view]')].map(b => b.dataset.view + (b.getAttribute('aria-current') ? '*' : '') + (b.disabled ? '-' : '')).join(),
    more: document.querySelector('#pop [data-more]').getAttribute('aria-expanded'), back: !!document.querySelector('#pop .back'),
    focus: document.activeElement.dataset.view, note: /not trade signals/.test(document.getElementById('pop').textContent) }));
  ok('View menu: Smart, Clean, Scalping, Sweeps and Swing with a tick on Smart, More views shut, My view not saved yet, and says views are not signals',
    vm.rows === 'smart*,clean,scalp,liq,swing,my-' && vm.more === 'false' && !vm.back && vm.focus === 'smart' && vm.note, vm);
  await d.click('#pop [data-more]');
  const vm2 = await d.evaluate(() => ({ rows: [...document.querySelectorAll('#pop [data-view]')].map(b => b.dataset.view).join(), more: document.querySelector('#pop [data-more]').getAttribute('aria-expanded'),
    open: !document.getElementById('pop').hidden, focus: document.activeElement.dataset.more }));
  ok('View menu: More views opens in place with Focus, SMC, Standard and All', vm2.open && vm2.more === 'true' && vm2.focus === '1' && vm2.rows === 'smart,clean,scalp,liq,swing,focus,smc,standard,all,my', vm2);
  await d.click('#pop [data-more]');
  await d.keyboard.press('ArrowUp'); await d.keyboard.press('ArrowUp'); await d.keyboard.press('Enter'); await d.waitForTimeout(150);
  const vs = await d.evaluate(() => ({ name: document.getElementById('viewName').textContent, open: !document.getElementById('pop').hidden, on: Object.keys(review.S.on).filter(k => review.S.on[k]).sort().join(),
    saved: localStorage.getItem('aurum.layers'), view: review.S.view }));
  ok('View menu: the keyboard picks Sweeps, its layers turn on and stay saved, the menu closes',
    vs.name === 'Sweeps' && !vs.open && vs.view === null && vs.on === 'eq,lmap,sess,setups,sr,swp' && /"lmap":true/.test(vs.saved) && /"macd":false/.test(vs.saved), vs);
  // a view other than Smart stays as it is on another timeframe; Back to recommended brings Smart back
  await d.keyboard.press('6'); await d.waitForTimeout(300);
  const k4h = await onNowD();
  await d.click('#viewBtn');
  const bk = await d.evaluate(() => { const b = document.querySelector('#pop .back'); return { first: !!b && b === document.querySelector('#pop [data-view]'), text: b && b.textContent }; });
  await d.click('#pop .back'); await d.waitForTimeout(150);
  const b4h = await onNowD();
  ok('Sweeps keeps its layers on 4H; the View menu offers Back to recommended first, and it brings the Smart view for 4H',
    k4h.on === vs.on && k4h.name === 'Sweeps' && bk.first && /Back to recommended/.test(bk.text) && b4h.name === 'Smart' && b4h.view === 'smart' && b4h.on === s4h.on, { k4h, bk, b4h });
  // a layer turned on or off by hand ends the following: the mix reads Custom and keeps on another timeframe
  await d.locator('.menu-btn').filter({ hasText: 'Indicators' }).click(); await d.locator('#pop .opt[data-id="macd"]').click(); await d.keyboard.press('Escape');
  const m4h = await onNowD();
  await d.keyboard.press('3'); await d.waitForTimeout(300);
  const m15 = await onNowD();
  ok('a layer changed by hand: the mix reads Custom and stays as it is on another timeframe',
    m4h.name === 'Custom' && m4h.view === null && /macd/.test(m4h.on) && m15.on === m4h.on && m15.name === 'Custom', { m4h, m15 });
  await d.click('#viewBtn'); await d.click('#pop [data-view="liq"]'); await d.waitForTimeout(100);
  await d.locator('.menu-btn').filter({ hasText: 'Indicators' }).click(); await d.locator('#pop .opt[data-id="rsi"]').click(); await d.keyboard.press('Escape');
  const custom = await d.evaluate(() => document.getElementById('viewName').textContent);
  await d.click('#viewBtn'); await d.click('#pop [data-save]'); await d.waitForTimeout(100);
  const mine = await d.evaluate(() => ({ name: document.getElementById('viewName').textContent, saved: localStorage.getItem('aurum.myView'), toast: document.getElementById('toast').textContent }));
  await d.click('#viewBtn'); await d.click('#pop [data-more]'); await d.click('#pop [data-view="focus"]');
  await d.reload(); await d.locator('#loading').waitFor({ state: 'hidden' });
  await d.click('#viewBtn'); await d.click('#pop [data-view="my"]'); await d.waitForTimeout(100);
  const back2 = await d.evaluate(() => ({ name: document.getElementById('viewName').textContent, on: Object.keys(review.S.on).filter(k => review.S.on[k]).sort().join() }));
  ok('My view: a changed mix reads Custom; saving names it My view; after a reload it brings the same layers back',
    custom === 'Custom' && mine.name === 'My view' && JSON.parse(mine.saved).sort().join() === 'eq,lmap,rsi,sess,setups,sr,swp' && /Saved as My view/.test(mine.toast) &&
    back2.name === 'My view' && back2.on === 'eq,lmap,rsi,sess,setups,sr,swp', { custom, mine, back2 });
  await d.close();
  // the analysis panel scrolls from the keyboard (site audit F7): Tab reaches the open tab's panel, Page Down scrolls it
  {
    const k = await page(1280, 600);
    await k.click('#tab-levels'); await k.waitForTimeout(300);
    const kb = await k.evaluate(() => { const ps = document.querySelector('.panes'); ps.scrollTop = 0; document.getElementById('tab-levels').focus(); return { tall: ps.scrollHeight > ps.clientHeight + 20, h: [ps.scrollHeight, ps.clientHeight] }; });
    await k.keyboard.press('Tab');
    const focused = await k.evaluate(() => document.activeElement && document.activeElement.getAttribute('role'));
    await k.keyboard.press('PageDown'); await k.waitForTimeout(400);
    const top = await k.evaluate(() => document.querySelector('.panes').scrollTop);
    ok('keyboard: Tab from the selected tab reaches its panel, and Page Down scrolls the analysis panel', kb.tall && focused === 'tabpanel' && top > 0, { kb, focused, top });
    await k.close();
  }
  // phone: touch measuring
  const t = await page(390, 844, true);
  await t.tap('#drawBtn'); await t.tap('#pop [data-draw="measure"]');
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
    const row = ['viewBtn', 'layersBtn', 'drawBtn'].map(id => document.getElementById(id).getBoundingClientRect());
    const cw = document.querySelector('.chart-wrap').getBoundingClientRect(), corner = ['shareBtn', 'fit', 'full'].map(id => document.getElementById(id).getBoundingClientRect());
    return { hdr: h('.hdr'), tools: h('.tools'), chartTop: Math.round(document.querySelector('.chart-wrap').getBoundingClientRect().top - notes), sw: document.documentElement.scrollWidth,
      sameIcon: icon('full') === icon('fit'), oneRow: row.every(r => Math.abs(r.top - row[0].top) < 2 && r.width > 0 && r.right <= innerWidth),
      inCorner: corner.every(r => r.width >= 28 && r.top >= cw.top && r.top - cw.top <= 20 && r.right <= cw.right && r.left + r.width / 2 >= cw.left + cw.width / 2) &&
        corner.every((r, i) => !i || (Math.abs(r.top - corner[0].top) < 2 && r.left > corner[i - 1].right)), corner: corner.map(r => [Math.round(r.left), Math.round(r.right)]), cw: Math.round(cw.width),
      hidden: ['menus', 'draw'].every(id => getComputedStyle(document.getElementById(id)).display === 'none') };
  });
  ok('phone: quote bar and controls are compact and the chart starts in the top third, with no sideways scrolling', lay.hdr <= 160 && lay.tools <= 120 && lay.chartTop <= 844 / 3 && lay.sw <= 390, lay);
  ok('Reset view and Full view have different icons', !lay.sameIcon, lay);
  ok('phone: Share, Reset view and Full view sit in the chart\'s top-right corner', lay.inCorner, lay);
  // phone full view: the tools panel slides down over the top of the chart, and the corner buttons move below it,
  // so Share, Reset view and Full view can still be tapped; once the panel slides away they go back to the corner
  await q.tap('#full'); await q.waitForFunction(() => document.body.classList.contains('full') && !document.body.classList.contains('idle'));
  await q.waitForTimeout(300);
  const tappable = () => q.evaluate(() => {
    const tb = document.querySelector('.tools').getBoundingClientRect();
    const b = ['shareBtn', 'fit', 'full'].map(id => { const el = document.getElementById(id), r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { id, top: Math.round(r.top), w: Math.round(r.width), hit: !!hit && el.contains(hit) }; });
    return { idle: document.body.classList.contains('idle'), toolsBottom: Math.round(tb.bottom), toolsShown: getComputedStyle(document.querySelector('.tools')).opacity === '1', b };
  });
  const open = await tappable();
  ok('phone full view: with the tools panel out, Share, Reset view and Full view sit below it and can be tapped',
    !open.idle && open.toolsShown && open.b.every(x => x.w >= 28 && x.hit && x.top >= open.toolsBottom), open);
  await q.waitForFunction(() => document.body.classList.contains('idle'), null, { timeout: 6000 }); await q.waitForTimeout(300);
  const shut = await tappable();
  ok('phone full view: with the tools panel away, the three buttons are back in the top corner and can be tapped',
    shut.b.every(x => x.w >= 28 && x.hit && x.top <= 24), shut);
  // a real tap on Reset view in full view resets the chart, and the tools stay away so the buttons don't move
  // from under the finger (the tap used to bring the tools out, the button dropped below them and nothing reset)
  await q.evaluate(() => review.ts().setVisibleLogicalRange({ from: 20, to: 60 }));
  await q.tap('#fit'); await q.waitForTimeout(300);
  const tapReset = await q.evaluate(() => { const B = review.S.bars[review.S.tf], r = review.ts().getVisibleLogicalRange();
    return { idle: document.body.classList.contains('idle'), to: Math.round(r.to - B.length), top: Math.round(document.getElementById('fit').getBoundingClientRect().top) }; });
  ok('phone full view: tapping Reset view resets the chart, and the button stays where it was tapped', tapReset.idle && tapReset.to >= 10 && tapReset.to <= 14 && tapReset.top <= 24, tapReset);
  await q.tap('#full'); await q.waitForFunction(() => !document.body.classList.contains('full'));
  const pill = await q.evaluate(() => {
    document.getElementById('statusText').textContent = 'Recorded'; document.getElementById('age').textContent = 'recorded up to 3 Dec, 11:16 UTC';
    const s = document.getElementById('status').getBoundingClientRect(), h = document.querySelector('.hdr').getBoundingClientRect();
    return { right: Math.round(s.right), hdrRight: Math.round(h.right), lines: Math.round(s.height / 18) };
  });
  ok('phone: a long status (the demo\'s "recorded up to") stays inside the quote bar', pill.right <= pill.hdrRight - 8, pill);
  // the quote bar's worst case on purpose (site audit F6): the widest price, the largest day change gold makes, every
  // status word with a long age (the demo's "recorded up to …"), on a tall and a short phone, with the page's fonts and
  // with a wider fallback font (what a computer without Inter shows: GitHub's runner measured 179 px here). The price
  // and the status share one row, the status word stays whole beside its dot, and the chart starts in time.
  const WIDE = '*{font-family:"DejaVu Sans",Verdana,sans-serif !important} .price,.chg,.qstats dd,.status .age{font-family:"DejaVu Sans Mono","Courier New",monospace !important}';
  const LONG_AGE = 'recorded up to 30 Dec, 23:59 UTC · history refresh failed';
  const CASES = ['Live', 'Delayed', 'Waiting', 'Reconnecting', 'Connecting', 'Offline', 'Snapshot'].map(st => ['-9.99%', st, LONG_AGE]).concat([['', 'Market closed', LONG_AGE], ['', 'Recorded', LONG_AGE]]);
  const worst = [];
  for (const [w, h] of [[390, 844], [360, 640]]) for (const css of ['', WIDE]) {
    const z = await page(w, h, true);
    if (css) await z.addStyleTag({ content: css });
    for (const [chg, st, age] of CASES) worst.push(await z.evaluate(([w, h, wide, chg, st, age]) => {
      document.getElementById('price').textContent = '9,999.99'; document.getElementById('chg').textContent = chg;
      document.getElementById('statusText').textContent = st; document.getElementById('age').textContent = age;
      const r = s => document.querySelector(s).getBoundingClientRect(), q = r('.qline'), p = r('#status'), hd = r('.hdr'), t = document.getElementById('statusText');
      const notes = [...document.querySelectorAll('.notices .notice')].filter(n => !n.hidden).reduce((a, n) => a + n.getBoundingClientRect().height, 0);
      return { size: w + 'x' + h, wide, st, hdr: Math.round(hd.height), oneRow: p.top < q.bottom && p.bottom > q.top, pillIn: p.right <= hd.right - 8,
        word: t.scrollWidth <= t.clientWidth + 1, dot: Math.abs(r('#status .dot').top + 3.5 - (r('#statusText').top + r('#statusText').height / 2)) < 3,
        chartTop: Math.round(r('.chart-wrap').top - notes), sw: document.documentElement.scrollWidth };
    }, [w, h, !!css, chg, st, age]));
    await z.close();
  }
  const bad = worst.filter(x => !(x.oneRow && x.pillIn && x.word && x.dot && x.hdr <= 160 && x.chartTop <= 281 && x.sw <= +x.size.split('x')[0]));
  ok('phone: the widest price, the largest day change and every status with a long age keep price and status on one row (the status word whole, its dot beside it), at 390 and 360 px, with the page\'s fonts and a wider fallback; the quote bar stays within 160 px and the chart starts within 281 px',
    worst.length === 4 * CASES.length && bad.length === 0, bad.length ? bad : { cases: worst.length, hdr: Math.max(...worst.map(x => x.hdr)), chartTop: Math.max(...worst.map(x => x.chartTop)) });
  ok('phone: View, Layers, Draw, Full view and Reset view share one row inside the screen; the layer menus and drawing buttons give way to them', lay.oneRow && lay.hidden, lay);
  await q.tap('#layersBtn');
  const lm = await q.evaluate(() => { const p = document.getElementById('pop'), r = p.getBoundingClientRect();
    return { open: !p.hidden, heads: [...p.querySelectorAll('.ph .lbl')].map(x => x.textContent).join(), opts: p.querySelectorAll('.opt[data-id]').length, l: r.left, r: r.right, t: r.top, b: r.bottom,
      below: r.top >= document.getElementById('layersBtn').getBoundingClientRect().bottom }; });
  ok('phone: Layers opens downwards inside the screen with every layer under its group heading', lm.open && lm.heads === 'Levels,Liquidity,Structure,Indicators' && lm.opts === 26 && lm.l >= 0 && lm.r <= 390 && lm.b <= 844 && lm.below, lm);
  await q.locator('#pop .ph button[data-all="g-ind"]').tap();
  const ind = await q.evaluate(() => ['ema', 'vwap', 'bb', 'st', 'vol', 'rsi', 'macd'].every(k => review.S.on[k]));
  ok('phone: Toggle all under a heading turns that group on', ind);
  await q.tap('#layersBtn'); await q.tap('#layersBtn');
  const lb = await q.evaluate(() => { const b = document.querySelector('#pop .back'); return { first: !!b && b === document.querySelector('#pop button'), name: document.getElementById('viewName').textContent }; });
  ok('phone: after a change by hand the Layers menu offers Back to recommended first', lb.first && lb.name === 'Custom', lb);
  await q.tap('#drawBtn');
  const dm = await q.evaluate(() => ({ items: [...document.querySelectorAll('#pop [data-draw]')].map(b => b.dataset.draw).join(), layersShut: document.getElementById('layersBtn').getAttribute('aria-expanded') }));
  await q.tap('#pop [data-draw="level"]'); await q.waitForTimeout(100);
  const lv = await q.evaluate(() => ({ tool: review.S.tool, btn: document.getElementById('drawName').textContent, toast: document.getElementById('toast').textContent }));
  const cb = await q.locator('#chart').boundingBox();
  await q.tap('#chart', { position: { x: cb.width / 2, y: 150 } }); await q.waitForTimeout(100);
  await q.tap('#drawBtn'); await q.waitForTimeout(100);
  const lv2 = await q.evaluate(() => ({ tool: review.S.tool, btn: document.getElementById('drawName').textContent, levels: review.S.levels.length, pop: document.getElementById('pop').hidden }));
  ok('phone: Draw holds Level, Measure and Clear; with a tool on it reads Done, says so in the hint, and one tap ends the tool',
    dm.items === 'level,measure,clear' && dm.layersShut === 'false' && lv.tool === 'level' && lv.btn === 'Done' && /Done/.test(lv.toast) && lv2.tool === null && lv2.btn === 'Draw' && lv2.levels === 1 && lv2.pop, { dm, lv, lv2 });
  await q.close();
  // phone declutter: a first visit starts on Clean; Focus keeps price, key levels and setups; All says it crowds a phone
  const pd = await page(390, 844, true);
  const onNow = () => pd.evaluate(() => ({ on: Object.keys(review.S.on).filter(k => review.S.on[k]).sort().join(), pressed: document.getElementById('viewName').textContent,
    toast: !document.getElementById('toast').hidden && document.getElementById('toast').textContent }));
  const c0 = await onNow();
  ok('phone: a first visit starts on the Smart view, with fewer layers than a computer', c0.on === 'conf,eq,fvg,ob,piv,rsi,setups,sr,swp' && c0.pressed === 'Smart', c0);
  await pd.waitForTimeout(600);
  const prg = await pd.evaluate(() => { const first = document.querySelector('#legend .rgm'), ind = document.querySelector('#legend .ind');
    return { chip: first && first.textContent, shown: first && getComputedStyle(first).display, indShown: ind && getComputedStyle(ind).display, fix: !!review.S.on.fix, regV: document.getElementById('regV').textContent }; });
  ok('phone: the regime ends the legend\'s open-high-low-close line (the indicator line is hidden there), as the Overview says; no LBMA lines in the phone\'s Smart view', /^ · (Trending up|Trending down|Ranging|Mixed)$/.test(prg.chip) && prg.chip.includes(prg.regV) && prg.shown !== 'none' && prg.indShown === 'none' && !prg.fix, prg);
  await pd.tap('#tfs button[data-tf="4H"]'); await pd.waitForTimeout(300);
  const c4 = await onNow();
  ok('phone: on 4H the Smart view swaps sweeps for structure', c4.on === 'conf,eq,fvg,ms,ob,piv,rsi,setups,sr' && c4.pressed === 'Smart', c4);
  await pd.tap('#tfs button[data-tf="15m"]'); await pd.waitForTimeout(300);
  await pd.tap('#viewBtn'); await pd.tap('#pop [data-more]'); await pd.tap('#pop [data-view="all"]'); await pd.waitForTimeout(200);
  const c1 = await onNow();
  await pd.tap('#viewBtn'); await pd.tap('#pop [data-view="focus"]'); await pd.waitForTimeout(200);
  const c2 = await onNow();
  ok('phone: All turns every layer on with a note that it crowds a phone; Focus keeps price, key levels and setups, and the note goes',
    c1.pressed === 'All' && /Smart.*Clean/.test(c1.toast || '') && c2.on === 'conf,setups,sr' && c2.pressed === 'Focus' && c2.toast === false, { c1, c2 });
  await pd.close();
  // share a picture of the chart: a computer saves a PNG (the chart with a header and the site's address); a phone that
  // can share files opens its share sheet with the same picture
  const sd = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true }), sp = await sd.newPage();
  sp.on('pageerror', e => errors.push(e.message));
  await sp.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
  await sp.route(/fonts\.(googleapis|gstatic)\.com|biquote/, r => r.abort());
  await sp.goto(url); await sp.locator('#loading').waitFor({ state: 'hidden' });
  const [dl] = await Promise.all([sp.waitForEvent('download'), sp.click('#shareBtn')]);
  const png = fs.readFileSync(await dl.path()), chartBox = await sp.locator('#chart').boundingBox();
  const pw = png.readUInt32BE(16), phh = png.readUInt32BE(20);
  ok('Share on a computer saves a PNG of the chart with a header and a footer', /^xauusd-15m-\d{8}-\d{4}\.png$/.test(dl.suggestedFilename()) && png.slice(1, 4).toString() === 'PNG' &&
    Math.abs(pw - chartBox.width) <= 2 && phh > chartBox.height + 60, { name: dl.suggestedFilename(), pw, phh, chart: chartBox });
  await sd.close();
  const sq = await page(390, 844, true);
  await sq.evaluate(() => { navigator.canShare = o => !!(o && o.files && o.files.length); navigator.share = d => { window.__shared = { n: d.files.length, type: d.files[0].type, size: d.files[0].size, text: d.text }; return Promise.resolve(); }; });
  await sq.tap('#shareBtn'); await sq.waitForTimeout(200);
  const shared = await sq.evaluate(() => window.__shared || null);
  ok('Share on a phone hands one PNG and the site address to the share sheet', !!shared && shared.n === 1 && shared.type === 'image/png' && shared.size > 5000 && /xauusdterminal\.com/.test(shared.text), shared);
  await sq.close();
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
  // tap or click a line, label or mark: what it means shows at the bottom, in plain words
  for (const [w, h, touch] of [[1280, 720, false], [390, 844, true]]) {
    const e = await page(w, h, touch);
    await e.waitForTimeout(1000);
    const boxes = await e.evaluate(() => review.hits().boxes.map(b => ({ key: b.key, text: b.text, x: b.x + b.w / 2, y: b.y + b.h / 2 })));
    const guideHidden = await e.evaluate(() => document.getElementById('guide').hidden);
    const cb = await e.locator('#chart').boundingBox(), seen = [];
    for (const want of [/^sr:/, /^sweep:/, /^(sw|ms):/]) {
      const b = boxes.find(x => want.test(x.key)); if (!b) continue;
      if (touch) await e.touchscreen.tap(cb.x + b.x, cb.y + b.y); else await e.mouse.click(cb.x + b.x, cb.y + b.y);
      await e.waitForTimeout(700);   // apart, so two clicks do not make a double click
      seen.push(await e.evaluate(k => { const t = document.getElementById('toast'); return { key: k, shown: !t.hidden, explain: t.classList.contains('explain'), head: t.querySelector('b') && t.querySelector('b').textContent, text: t.textContent }; }, b.key));
    }
    const right = seen.every(x => x.shown && x.explain && x.text.length > x.head.length + 30) && seen.length >= 2 &&
      /zone|level/.test(seen[0].text) && (!seen[1] || !/^sweep:/.test(seen[1].key) || (/A sweep: price traded (above|below) a swing (high|low) and closed back/.test(seen[1].text) && /may have been resting/.test(seen[1].text) && !/took the stops/.test(seen[1].text))) &&
      (!/^sr:/.test(seen[0].key) || seen[0].key.split(':').length === 5);
    ok((touch ? 'phone' : 'desktop') + ': a ' + (touch ? 'tap' : 'click') + ' on a level, a sweep or a structure label shows what it means; the guide stays away under automation', right && guideHidden, { seen, guideHidden, n: boxes.length });
    await e.close();
  }
  // zooming in and out never changes the prices an order block or gap label shows (no rounding), and a gap's name
  // stays on the gap (chart review 10 Dec 2026: the FVG price seemed to move up and down with the zoom)
  {
    const e = await page(1280, 720, false);
    await e.waitForTimeout(800);
    const grab = () => e.evaluate(() => review.hits().boxes.filter(b => /^(ob|fvg):/.test(b.key)).map(b => {
      const m = /([\d,]+\.\d\d)–([\d,]+\.\d\d)/.exec(b.full || ''), lo = m && +m[1].replace(/,/g, ''), hi = m && +m[2].replace(/,/g, '');
      const yHi = m && review.candle.priceToCoordinate(hi), yLo = m && review.candle.priceToCoordinate(lo), cy = b.y + b.h / 2;
      return { key: b.key, shown: b.text, full: b.full, near: m ? cy >= yHi - 8 && cy <= yLo + 8 : false, bs: review.ts().options().barSpacing };
    }));
    const runs = [], bs0 = await e.evaluate(() => review.ts().options().barSpacing);
    for (const bs of [2.5, 4, 14, bs0]) { await e.evaluate(v => review.ts().applyOptions({ barSpacing: v }), bs); await e.waitForTimeout(450); runs.push(await grab()); }
    const all = runs.flat(), prices = s => (s.replace(/ · .*$/, '').match(/[\d,]*\d(\.\d+)?/g) || []);
    const okPrices = all.every(l => prices(l.shown).every(p => /\.\d\d$/.test(p) && l.full.indexOf(p) >= 0));
    const okNear = all.filter(l => /^fvg/.test(l.key)).every(l => l.near);
    ok('desktop: zoomed in or out, an order block or gap label shows its exact prices (never rounded) and a gap\'s name stays on the gap',
      all.length >= 3 && okPrices && okNear, { okPrices, okNear, bad: all.filter(l => !prices(l.shown).every(p => /\.\d\d$/.test(p) && l.full.indexOf(p) >= 0) || (/^fvg/.test(l.key) && !l.near)).slice(0, 6) });
    await e.close();
  }
  // order blocks and fair value gaps carry their prices, low to high, inside the box; a tap gives the exact prices
  for (const [w, h, touch] of [[1280, 720, false], [390, 844, true]]) {
    const e = await page(w, h, touch);
    await e.waitForTimeout(800);
    const lb = await e.evaluate(() => review.hits().boxes.filter(b => /^(ob|fvg):/.test(b.key)).map(b => {
      const m = /([\d,]+\.\d\d)–([\d,]+\.\d\d)(?: · tested| · \d+% filled)?$/.exec(b.full || ''), lo = m && +m[1].replace(/,/g, ''), hi = m && +m[2].replace(/,/g, '');
      const yHi = m && review.candle.priceToCoordinate(hi), yLo = m && review.candle.priceToCoordinate(lo), cy = b.y + b.h / 2;
      return { key: b.key, shown: b.text, full: b.full, lo, hi, tall: m && yLo - yHi >= 13 && yHi >= 0, at: review.candle.coordinateToPrice(cy), x: b.x + b.w / 2, y: cy };
    }));
    // every name carries its direction: ↑ for a bullish zone, ↓ for a bearish one
    const okFull = lb.length >= 3 && lb.every(l => /^[↑↓] (Bull OB|Bear OB|OB|FVG) [\d,]+\.\d\d–[\d,]+\.\d\d( · tested| · \d+% filled)?$/.test(l.full) && l.lo < l.hi &&
        (/Bull OB/.test(l.full) ? l.full[0] === '↑' : /Bear OB/.test(l.full) ? l.full[0] === '↓' : true)) &&
      lb.some(l => /^↑ (Bull OB|OB) .* · tested$/.test(l.full)) && lb.some(l => /^[↑↓] FVG .* · \d+% filled$/.test(l.full));
    const core = l => l.full.replace(/ · (tested|\d+% filled)$/, '');
    const okShown = lb.every(l => l.shown === l.full || core(l) === l.shown || core(l).endsWith(l.shown) || /^[↑↓] (Bull OB|Bear OB|OB|FVG)( [\d,]+\.\d\d–[\d,]+\.\d\d)?$/.test(l.shown)) &&
      lb.filter(l => l.shown === l.full).length >= 2 && lb.some(l => /^(ob)/.test(l.key)) && lb.some(l => /^fvg/.test(l.key));
    const okInside = lb.filter(l => l.tall).every(l => l.at >= l.lo - 0.01 && l.at <= l.hi + 0.01) && lb.some(l => l.tall);
    const cb = await e.locator('#chart').boundingBox(), t = lb.find(l => l.shown !== l.full) || lb[0];
    if (touch) await e.touchscreen.tap(cb.x + t.x, cb.y + t.y); else await e.mouse.click(cb.x + t.x, cb.y + t.y);
    await e.waitForTimeout(300);
    const head = await e.evaluate(() => { const b = document.querySelector('#toast b'); return !document.getElementById('toast').hidden && b && b.textContent; });
    ok((touch ? 'phone' : 'desktop') + ': every order block and fair value gap in view shows its low–high prices inside its box (shortened only where labels crowd), and a tap gives the exact prices',
      okFull && okShown && okInside && head === t.full, { okFull, okShown, okInside, head, lb: lb.map(l => [l.shown, l.full, l.tall, l.at && +l.at.toFixed(2)]) });
    await e.close();
  }
  // the chart review's fixes: one label per price, gaps that drop once mostly filled, VWAP broken at each new day,
  // RSI in whole numbers, a line where the market was shut with weekdays on the time axis
  {
    const e = await page(1280, 720, false);
    await e.waitForTimeout(800);
    const r = await e.evaluate(() => {
      const A = review.S.A, atr = A.I.atr[A.I.atr.length - 1], right = review.hits().boxes.filter(b => /^(sr|conf|piv|asia|eq|vp)/.test(b.key));
      const prices = right.map(b => (b.text.match(/[\d,]+\.\d\d/) || [])[0]).filter(Boolean);
      const merged = right.filter(b => b.also && b.also.length).map(b => b.text);
      const gaps = A.fvg.map(g => ({ size: g.top - g.bot, filled: g.filled, a: g.a, orig: g.top0 >= g.top - 1e-9 && g.bot0 <= g.bot + 1e-9 }));
      const pane = review.chart.panes()[1], rsi = pane && pane.getSeries()[0];
      return { prices, merged, atr, gaps, rsi: rsi && rsi.priceFormatter().format(59.33), price: review.candle.priceFormatter().format(3653.6) };
    });
    ok('desktop: lines at the same price share one label ("… · PWH"), never two labels for one price',
      r.merged.length >= 1 && r.merged.every(t => / · \S/.test(t)) && new Set(r.prices).size === r.prices.length, r);
    ok('desktop: a fair value gap keeps its first range, and goes once 80% filled or trimmed under 0.15 of the ATR it formed with; one price has not reached stays',
      r.gaps.length >= 1 && r.gaps.every(g => g.orig && g.size > 0 && g.filled < 0.8 && g.a > 0 && (g.filled === 0 || g.size >= 0.15 * g.a - 1e-9)) && r.gaps.some(g => g.filled > 0), r.gaps);
    ok('desktop: RSI reads in whole numbers while prices keep two decimals', r.rsi === '59' && r.price === '3653.60', r);
    await e.locator('.menu-btn').filter({ hasText: 'Indicators' }).click(); await e.locator('#pop .opt[data-id="vwap"]').click(); await e.keyboard.press('Escape');
    await e.waitForTimeout(400);
    const v = await e.evaluate(() => { const d = review.L.vwap.data(), day = t => new Date(t * 1000).getUTCDate(), clear = [], turns = [];
      for (let i = 0; i + 1 < d.length; i++) { if (d[i].color === 'rgba(0,0,0,0)') clear.push(i); if (day(d[i + 1].time) !== day(d[i].time)) turns.push(i); }
      return { clear, turns, n: d.length }; });
    ok('desktop: VWAP starts afresh each day with no line drawn down to the new day\'s first value', v.turns.length >= 1 && v.clear.join() === v.turns.join(), v);
    await e.keyboard.press('5'); await e.waitForTimeout(600);
    await e.evaluate(() => review.chart.timeScale().scrollToPosition(-70, false)); await e.waitForTimeout(500);
    const w = await e.evaluate(() => { const B = review.S.bars['1H'], f = review.chart.options().timeScale.tickMarkFormatter;
      return { tf: review.S.tf, wk: review.hits().boxes.filter(b => b.key === 'wknd').map(b => b.text), day: f(B[B.length - 30].t, 2) }; });
    ok('desktop: a dashed line marks the weekend on intraday charts, and day marks on the time axis carry the weekday',
      w.tf === '1H' && w.wk.includes('Weekend') && /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2}$/.test(w.day), w);
    await e.close();
  }
  // the first-visit guide: four steps beside what they point at, Escape or Skip ends it for good, Quick guide brings it back
  for (const [w, h, touch] of [[1280, 720, false], [390, 844, true]]) {
    const gp = await browser.newPage({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch });
    gp.on('pageerror', e => errors.push(e.message));
    await gp.addInitScript(() => { window.AURUM_GUIDE = true; });
    await gp.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await gp.route(/fonts\.(googleapis|gstatic)\.com|biquote/, r => r.abort());
    await gp.goto(url); await gp.locator('#loading').waitFor({ state: 'hidden' });
    await gp.waitForSelector('#guide:not([hidden])', { timeout: 4000 });
    const step = () => gp.evaluate(() => { const g = document.getElementById('guide'), r = g.getBoundingClientRect(), t = document.querySelector('.guide-target');
      return { n: document.getElementById('guideStep').textContent, title: document.getElementById('guideTitle').textContent, target: t && (t.id || t.className.split(' ')[0]), targets: document.querySelectorAll('.guide-target').length,
        next: document.getElementById('guideNext').textContent, skip: !document.getElementById('guideSkip').hidden, inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
        focus: document.activeElement.id }; });
    const st = [];
    for (let i = 0; i < 4; i++) { st.push(await step()); if (i < 3) await gp.click('#guideNext'); }
    const want = ['viewBtn', 'tfs', 'chart-wrap', 'tab-overview'];
    ok((touch ? 'phone' : 'desktop') + ': the first visit shows a four-step guide beside the View button, the timeframes, the chart and the Overview, inside the screen',
      st.every((x, i) => x.n === (i + 1) + ' of 4' && x.target === want[i] && x.targets === 1 && x.inside && x.focus === 'guideNext') &&
      st[0].title === 'The Smart view is on' && /a line/.test(st[2].title) && st[2].title.startsWith(touch ? 'Tap' : 'Click') && st[3].next === 'Done' && !st[3].skip && st[0].skip, st);
    await gp.click('#guideNext');
    const end = await gp.evaluate(() => ({ hidden: document.getElementById('guide').hidden, done: localStorage.getItem('aurum.guideDone'), targets: document.querySelectorAll('.guide-target').length }));
    await gp.reload(); await gp.locator('#loading').waitFor({ state: 'hidden' }); await gp.waitForTimeout(1200);
    const again = await gp.evaluate(() => document.getElementById('guide').hidden);
    await gp.click('#guideBtn'); await gp.waitForSelector('#guide:not([hidden])', { timeout: 2000 });
    const re = await step();
    await gp.keyboard.press('Escape');
    const esc = await gp.evaluate(() => ({ hidden: document.getElementById('guide').hidden, targets: document.querySelectorAll('.guide-target').length }));
    ok((touch ? 'phone' : 'desktop') + ': Done ends the guide for good (not after a reload); Quick guide starts it again and Escape closes it',
      end.hidden && end.done === 'true' && end.targets === 0 && again && re.n === '1 of 4' && esc.hidden && esc.targets === 0, { end, again, re, esc });
    await gp.close();
  }
  // overlay colours: one colour per kind of drawing in both themes, none of them the candles' green or red; order
  // blocks, gaps, breaks and the pivots' R/S sides are drawn by direction in --bull and --bear (chart review 10 Dec 2026)
  {
    const res = {};
    for (const th of ['dark', 'light']) {
      const p = await page(1280, 720);
      await p.evaluate(t => localStorage.setItem('aurum.theme', JSON.stringify(t)), th); await p.reload(); await p.locator('#loading').waitFor({ state: 'hidden' });
      res[th] = await p.evaluate(() => { const C = review.col(); return { t: document.documentElement.dataset.theme, ob: C.ob, fvg: C.fvg, sr: C.sr, conf: C.conf, liq: C.liq, struct: C.struct, piv: C.piv, bull: C.bull, bear: C.bear, up: C.up, down: C.down }; });
      await p.close();
    }
    const kinds = ['ob', 'fvg', 'sr', 'conf', 'liq', 'struct', 'piv'];
    const apart = t => new Set(kinds.map(k => res[t][k])).size === kinds.length && kinds.every(k => /^#[0-9a-f]{6}$/.test(res[t][k]) && res[t][k] !== res[t].up && res[t][k] !== res[t].down);
    ok('overlay colours: each kind has its own colour in dark and light, none the candles\' green or red, and bullish and bearish drawings take --bull and --bear',
      res.dark.t === 'dark' && res.light.t === 'light' && apart('dark') && apart('light') && res.dark.ob === '#a78bfa' && res.light.ob === '#6d28d9' && res.dark.fvg === '#38bdf8' && res.light.fvg === '#075985' &&
      res.dark.conf === '#fbbf24' && res.light.conf === '#854d0e' &&
      res.dark.bull === '#4ade80' && res.dark.bear === '#f87171' && res.light.bull === '#15803d' && res.light.bear === '#b91c1c', res);
  }
  // the Smart view on 5m keeps, of each kind of zone, the one price is in and the nearest above and below; layers chosen
  // by hand show them all. On 1D the Smart view leaves the intraday confluence off (it stays in Layers).
  {
    const p = await page(1280, 720);
    await p.evaluate(() => document.querySelector('#tfs [data-tf="5m"]').click()); await p.waitForTimeout(400);
    const r = await p.evaluate(() => {
      const S = review.S, A = S.A, z = review.shownZones(), px = A.price, out = { view: S.view, tf: S.tf };
      ['sr', 'conf', 'ob', 'fvg'].forEach(k => {
        const all = A[k], sh = z[k], up = all.filter(q => q.bot > px), dn = all.filter(q => q.top < px), inn = all.filter(q => q.bot <= px && q.top >= px);
        const nu = up.length ? Math.min(...up.map(q => q.bot)) : null, nd = dn.length ? Math.max(...dn.map(q => q.top)) : null;
        out[k] = { all: all.length, shown: sh.length, ok: sh.every(q => all.indexOf(q) >= 0) && sh.filter(q => q.bot > px).length <= 1 && sh.filter(q => q.top < px).length <= 1 &&
          (nu == null || sh.some(q => q.bot === nu)) && (nd == null || sh.some(q => q.top === nd)) && inn.every(q => sh.indexOf(q) >= 0) };
      });
      S.view = null; const z2 = review.shownZones(); out.manual = ['sr', 'conf', 'ob', 'fvg'].every(k => z2[k].length === A[k].length); S.view = 'smart';
      return out;
    });
    await p.evaluate(() => document.querySelector('#tfs [data-tf="1D"]').click()); await p.waitForTimeout(400);
    const d = await p.evaluate(() => ({ tf: review.S.tf, conf: review.S.on.conf, ob: review.S.on.ob, day: review.smartIds('1D').indexOf('conf'), h4: review.smartIds('4H').indexOf('conf'), d1all: review.shownZones().ob.length === review.S.A.ob.length }));
    ok('Smart view: on 5m each kind of zone shows the one price is in and the nearest above and below, all of them once layers are chosen by hand; on 1D the intraday confluence starts off',
      r.view === 'smart' && r.tf === '5m' && ['sr', 'conf', 'ob', 'fvg'].every(k => r[k].ok) && ['sr', 'ob', 'fvg'].some(k => r[k].shown < r[k].all) && r.manual &&
      d.tf === '1D' && d.conf === false && d.ob === true && d.day < 0 && d.h4 >= 0 && d.d1all, { r, d });
    await p.close();
  }
  // the right edge: short tags with the price, the whole text on a tap; zoomed out, fewer labels and the faint lines stay
  {
    const p = await page(1280, 720);
    await p.evaluate(() => document.querySelector('#tfs [data-tf="5m"]').click()); await p.waitForTimeout(500);
    const read = () => p.evaluate(() => {
      const h = review.hits();
      return { rows: h.boxes.filter(b => /^(sr|conf)/.test(b.key) && b.x > 700).map(b => ({ key: b.key, text: b.text, full: b.full || null, y: Math.round(b.y) })) };
    });
    const near = await read();
    const wide = await p.evaluate(() => { const ts = review.ts(); const o = ts.options().barSpacing; ts.applyOptions({ barSpacing: 2.5 }); return o; });
    await p.waitForTimeout(500);
    const far = await p.evaluate(() => { const h = review.hits(); return { bs: review.ts().options().barSpacing, right: h.boxes.filter(b => b.x > 700 && b.w < 200 && /^(sr|conf|asia|piv|eq|hyp|vp)/.test(b.key)).length, ob: h.boxes.filter(b => /^ob:/.test(b.key)).length }; });
    await p.evaluate(o => review.ts().applyOptions({ barSpacing: o }), wide); await p.waitForTimeout(500);
    const back = await p.evaluate(() => { const h = review.hits(); return { right: h.boxes.filter(b => b.x > 700 && b.w < 200 && /^(sr|conf|asia|piv|eq|hyp|vp)/.test(b.key)).length, ob: h.boxes.filter(b => /^ob:/.test(b.key)).length }; });
    ok('right edge: a support or resistance tag is short (R or S, the price, ×n) and a tap gives the whole name; a confluence keeps its timeframes',
      near.rows.length >= 2 && near.rows.filter(r => /^sr:/.test(r.key)).every(r => /^(Flip )?[SR] [\d,]+(\.\d\d)?( ×\d+)?( · .+)?$|^Zone [\d,]+(\.\d\d)?/.test(r.text) && /Support|Resistance|Zone/.test(r.full || '')) &&
      near.rows.filter(r => r.key === 'conf').every(r => /^Conf \d+[mHD]/.test(r.text) && /^Confluence /.test(r.full || '')), near);
    ok('zoomed out (candles under 4 px apart) the right edge keeps at most 6 level labels and no more order-block labels than when zoomed in',
      far.bs < 4 && far.right <= 6 && far.right <= back.right && far.ob <= back.ob, { far, back });
    await p.close();
  }
  await browser.close(); app.close();
  done(errors);
})().catch(e => { console.error(e); process.exitCode = 1; });
