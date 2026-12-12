// Regressions for the developer audit of 30 Nov 2026 (AURUM-BUG-AUDIT, version eff8cb7), checked in the page:
// 10 stored preferences that are null or odd never stop the chart; 12 setup types are opt-in; 8 lots shown at the
// lot step's precision with per-target shares; 1 a finished journal trade is final whatever the settings say;
// 4 no live decision on a dropped feed, stale candles or a candle the provider still marks open; 5 a correction to
// an older candle reaches the analyzer; 9 a slow history store never holds the chart up and its candles arrive
// without moving the viewer's view. Second report (docs/AUDIT_RESPONSE_2026-11-30.md): H-03 journal keys of the wrong
// shape are dropped; H-02 the analyzer's execution candles stream with the chart's; M-04 putBar keeps open buckets
// open and takes the provider's open; M-05 Show on chart waits for the timeframe's candles. Exits non-zero on any
// failed check.
const fs = require('node:fs');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), serve = require('../lib/serve.js'), { ok, done } = require('../lib/check.js');
const snapshot = JSON.parse(fs.readFileSync(env.snapshot, 'utf8')), lwPath = env.lw();
const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
const frame = m => JSON.stringify(m) + '\x1e';
const tick = (mid, ms) => ({ symbol: 'XAUUSD', mid, bid: mid - 0.07, ask: mid + 0.07, timestamp: new Date(ms).toISOString() });

(async () => {
  const app = await serve('S,SA,saMode,saGate,saBars,saCompute,saJournal,saCard,saTrack,saFind,renderSetups,selectTab,chart,iToT,tToI,putBar,saSave,subCandles,selectTf,closedBars,analyze,statusNow,pictureStatus,MAXBARS');
  const browser = await chromium.launch();
  const errors = [];
  async function page(opts = {}) {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 820 }, timezoneId: 'UTC' });
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push(e.message));
    if (opts.storage) await p.addInitScript(st => { Object.keys(st).forEach(k => localStorage.setItem('aurum.' + k, st[k])); }, opts.storage);
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    if (opts.hist) {
      await p.addInitScript(() => { window.AURUM_HIST = 'https://hist.test/api/history'; });
      await p.route('https://hist.test/**', opts.hist);
    }
    await p.route(/biquote\.io\/api\//, r => {
      const k = KEYS[new URL(r.request().url()).searchParams.get('interval')];
      return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } });
    });
    const sockets = [], msgs = [];
    await p.routeWebSocket(/biquote\.io/, ws => {
      sockets.push(ws);
      ws.onMessage(payload => {
        const m = JSON.parse(String(payload).slice(0, -1));
        msgs.push(m);
        if (m.protocol) ws.send(frame({}));
        if (m.target === 'Subscribe') ws.send(frame({ type: 1, target: 'ReceiveTick', arguments: [{ symbol: 'XAUUSD', ...snapshot.quote }] }));
      });
    });
    const t0 = Date.now();
    await p.goto(app.url);
    return { p, ctx, t0, msgs, send: (target, arg) => sockets[sockets.length - 1].send(frame({ type: 1, target, arguments: [arg] })) };
  }

  // ---- 10: odd stored preferences ----
  const P10 = await page({ storage: { layers: 'null', tf: '"constructor"', saWm: '"x"', sa: 'null', alerts: '7', saJournal: '[1,2]', levels: '{"a":1}' } });
  const booted = await P10.p.waitForFunction(() => window.review && review.S.A, null, { timeout: 15000 }).then(() => true, () => false);
  const st10 = booted ? await P10.p.evaluate(() => ({ tf: review.S.tf, layers: Object.keys(review.S.on).length, wm: typeof review.SA.wm })) : null;
  ok('null or odd stored preferences fall back to defaults and the chart starts (audit 10)', booted && st10.tf === '15m' && st10.layers > 10 && st10.wm === 'object', st10);
  await P10.ctx.close();

  // ---- 12: types are opt-in; 8: lots; 1: final journal trades ----
  const A = await page();
  await A.p.waitForFunction(() => review.S.A && review.S.hubUp && review.SA.out.scalp);
  const t12 = await A.p.evaluate(() => {
    review.selectTab('setups'); review.SA.view = 'active'; review.SA.html = ''; review.renderSetups();
    return { types: review.SA.set.types, note: !!document.querySelector('#saBody [data-act="types-on"]'), setups: review.SA.out.scalp.setups.length };
  });
  ok('fresh storage: no setup type is on, the panel says why and offers to turn them on (audit 12)',
    !t12.types.A && !t12.types.B && !t12.types.C && !t12.types.D && t12.note && t12.setups === 0, t12);
  // the setup warning shows once: which visible parts of the panel say "not financial advice"
  const warn = (fn) => A.p.evaluate((fn) => {
    if (fn) new Function(fn)();
    review.SA.html = ''; review.renderSetups();
    const vis = e => !!e && !e.hidden && e.offsetParent !== null, says = e => /not financial advice/.test(e.textContent);
    const at = ['saFirst', 'saDisc'].filter(id => { const e = document.getElementById(id); return vis(e) && says(e); });
    document.querySelectorAll('#saBody .sa-first').forEach(e => { if (vis(e)) at.push(says(e) ? 'off card with the warning' : 'off card'); });
    return at;
  }, fn);
  const w0 = await warn();
  ok('first visit with the types off: one warning, in the "Setup types are off" card', w0.join() === 'off card with the warning', w0);
  await A.p.click('#saBody [data-act="types-on"]');
  const w1 = await warn();
  ok('after turning the types on from that card: only the short caption', w1.join() === 'saDisc', w1);
  const w2 = await warn("localStorage.removeItem('aurum.saAck')");
  ok('types on before the warning was read: only the first-use note, until "I understand"', w2.join() === 'saFirst', w2);
  await A.p.click('#saAck');
  const w3 = await warn();
  const w4 = await warn("review.SA.set.types.A = review.SA.set.types.B = review.SA.set.types.C = false");
  ok('after "I understand": the caption; types off again: the short card and the caption, the warning still once', w3.join() === 'saDisc' && w4.join() === 'saDisc,off card', { w3, w4 });
  await A.p.evaluate(() => { review.SA.set.types.A = review.SA.set.types.B = review.SA.set.types.C = true; review.SA.html = ''; review.renderSetups(); });
  const on12 = await A.p.evaluate(() => ({ types: review.SA.set.types, saved: JSON.parse(localStorage.getItem('aurum.sa')) }));
  ok('one tap turns on A, B and C and remembers the choice', on12.types.A && on12.types.B && on12.types.C && !on12.types.D && on12.saved.ver === 2 && on12.saved.types.A === true, on12.saved);

  const lots = await A.p.evaluate(() => {
    Object.assign(review.SA.set, { balance: 1000, risk: 0.5, contract: 100, lotStep: 0.001, minLot: 0.001 });
    const html = review.saCard({ id: 'x', mode: 'scalp', type: 'A', d: 1, tf: '5m', t: Date.now() / 1000, sig: Date.now() / 1000 - 300, entry: 100, sl: 90, tps: [110, 120, 130], tpn: ['', '', ''],
      rr: [1, 2, 3], grade: 'B', score: 70, status: 'ACTIVE', ev: [], cfg: { pend: 3, hold: 12, be: true, split: [50, 30, 20] } });
    return new DOMParser().parseFromString(html, 'text/html').querySelector('.sa-size').textContent;
  });
  ok('a 0.005 lot is shown as 0.005 with its own risk, and each target pays only its share (audit 8)',
    /^0\.005 lot · risk \$5\.00 · TP1 \(50%\) \+\$2\.50 · TP2 \(30%\) \+\$3\.00 · TP3 \(20%\) \+\$3\.00 · all targets \+\$8\.50$/.test(lots), lots);

  const j1 = await A.p.evaluate(() => {
    const { SA, saTrack, saJournal } = review, now = Date.now() / 1000;
    const st = { id: 'audit-final', mode: 'scalp', type: 'A', d: 1, tf: '5m', i: 0, t: now - 2000, sig: now - 2300, entry: 100, sl: 98, limit: false, sp: 0.2, tps: [102, 104, 106],
      tpn: ['x', 'y', 'z'], rr: [1, 2, 3], grade: 'B', score: 70, sess: 'London', checks: [], cfg: { pend: 3, hold: 12, be: true, split: [50, 30, 20] } };
    const bars = [[100, 100, 100, 100], [100, 102.25, 100.6, 101.5], [101.5, 101.6, 99.9, 100.5], [100.5, 106.5, 100.25, 105.5]].map(([o, h, l, c], i) => ({ t: st.t - 300 + i * 300, o, h, l, c, v: 1 }));
    const put = cfg => { const s = Object.assign({}, st, cfg ? { cfg } : {}), tr = saTrack(s, bars, 300); saJournal('scalp', { setups: [Object.assign(s, tr, { fill: tr.fillI, tp1: true })], rejected: [] }); return JSON.parse(JSON.stringify(SA.J.scalp[st.id])); };
    const first = put(null);
    const second = put({ pend: 3, hold: 12, be: false, split: [50, 30, 20] });   // as if the settings had changed
    return { first: [first.status, first.R, first.ev.map(e => e.k).join()], second: [second.status, second.R, second.ev.map(e => e.k).join()], cfg: first.cfg };
  });
  ok('a finished journal trade keeps its outcome and events when the rules change later (audit 1)',
    j1.first.join('|') === j1.second.join('|') && j1.first[0] === 'BE' && j1.first[1] === 0.5 && j1.cfg && j1.cfg.be === true, j1);

  // ---- 4: readiness of live decisions ----
  for (let k = 0; k < 3; k++) { A.send('ReceiveTick', tick(3650 + k * 0.2, Date.now() + k)); await A.p.waitForTimeout(80); }
  await A.p.waitForFunction(() => document.getElementById('status').dataset.s === 'live');
  const g4 = await A.p.evaluate(() => {
    const { S, saGate, saBars, saMode } = review, m = saMode('scalp');
    const live = saGate(m).gate;                               // fixture candles are days old while quotes stream
    S.hubUp = false; const dropped = saGate(m).gate; S.hubUp = true;
    const B = S.bars['5m'], last = B[B.length - 1], was = last.open, now = Date.now() / 1000;
    last.open = true;                                          // the provider still calls it open, its time is long past
    const openMarket = saBars('5m').at(-1) === last;
    const mk = S.market; S.market = 'closed';
    const closedMarket = saBars('5m').at(-1) === last;         // after the close the provider's last candle is final
    S.market = mk; last.open = was;
    return { live, dropped, openMarket, closedMarket, age: Math.round((now - last.t) / 3600) };
  });
  ok('stale input candles block a live decision, with the reason (audit 4)', /5m candles not current \(last closed \d\d:\d\d UTC\)/.test(g4.live || ''), g4);
  ok('a dropped live feed blocks a live decision', /disconnected/.test(g4.dropped || ''), g4);
  ok('a candle the provider still marks open is not a closed candle while the market trades, only after the close', !g4.openMarket && g4.closedMarket, g4);

  // ---- 5: a correction to an older candle reaches the analyzer ----
  const c5 = await A.p.evaluate(() => {
    const { S, SA, saCompute } = review;
    Object.assign(SA.set.types, { A: true, B: true, C: true, D: true }); SA.set.minGrade = 'C'; SA.rev++;
    const before = saCompute('scalp'), pools0 = JSON.stringify(before.pools.map(p => [p.price, p.state]));
    const old = S.bars['5m'][S.bars['5m'].length - 8]; old.h += 35;   // same length, same last candle
    const after = saCompute('scalp'), pools1 = JSON.stringify(after.pools.map(p => [p.price, p.state]));
    old.h -= 35;
    return { recomputed: before !== after, changed: pools0 !== pools1 };
  });
  ok('a correction to an older candle (same length, same last candle) recomputes the analyzer (audit 5)', c5.recomputed && c5.changed, c5);
  await A.ctx.close();

  // ---- 9: a slow history store does not hold the chart up ----
  const step = { '15m': 900 };
  const older = rows => { const ts = rows.map(b => Date.parse(b.openTime)), sh = Math.max(...ts) - Math.min(...ts) + 900000;
    return rows.map(b => ({ ...b, openTime: new Date(Date.parse(b.openTime) - sh).toISOString(), isOpen: false })); };
  const H = await page({ storage: { tf: '"15m"' }, hist: async r => {
    const tf = new URL(r.request().url()).searchParams.get('tf');
    await new Promise(f => setTimeout(f, 2500));
    return r.fulfill({ json: { bars: step[tf] ? older(snapshot.candles['15m']) : [] }, headers: { 'Access-Control-Allow-Origin': '*' } });
  } });
  await H.p.waitForFunction(() => window.review && document.getElementById('loading').hidden && review.S.bars['15m'] && review.S.bars['15m'].length > 30);
  const shown = Date.now() - H.t0, n0 = await H.p.evaluate(() => review.S.bars['15m'].length);
  const view0 = await H.p.evaluate(() => { const r = review.chart.timeScale().getVisibleLogicalRange(); return { from: review.iToT(r.from), to: review.iToT(r.to) }; });
  await H.p.waitForFunction(n => review.S.bars['15m'].length > n, n0, { timeout: 10000 });
  const merged = await H.p.evaluate(() => { const r = review.chart.timeScale().getVisibleLogicalRange(); return { n: review.S.bars['15m'].length, from: review.iToT(r.from), to: review.iToT(r.to) }; });
  ok('the chart opens on biquote\'s window without waiting for a slow history store (audit 9)', shown < 2500 && n0 === snapshot.candles['15m'].length, { shownMs: shown, bars: n0 });
  ok('the stored candles are added when they arrive, and the view stays on the same candles', merged.n === 2 * n0 && Math.abs(merged.from - view0.from) < 1 && Math.abs(merged.to - view0.to) < 1, { view0, merged });
  await H.ctx.close();

  // ---- second report ----
  const rec = (id, over) => Object.assign({ id, mode: 'scalp', type: 'A', d: 1, tf: '5m', t: 1764500300, sig: 1764500000, entry: 2000, sl: 1995, tps: [2006, 2012, 2018],
    grade: 'B', score: 70, ev: [{ k: 'CREATED', t: 1764500300, p: 2000 }], status: 'PENDING' }, over || {});
  const bad = 'x"],[data-id="y', R2 = await page({ storage: { tf: '"1H"', saJournal: JSON.stringify({ scalp: { sAL1764500000: rec('sAL1764500000'), [bad]: rec(bad), iAL1764500000: rec('iAL1764500000') } }) } });
  await R2.p.waitForFunction(() => window.review && review.S.A && review.S.hubUp);
  await R2.p.waitForTimeout(300);
  const subs = () => R2.msgs.filter(m => /^(Subscribe|Unsubscribe)Candles$/.test(m.target || '')).map(m => (m.target[0] === 'U' ? '-' : '+') + m.arguments[1]);
  const j3 = await R2.p.evaluate(() => Object.keys(review.SA.J.scalp));
  ok('journal entries with a key the analyzer never makes are dropped on load (report 2 H-03)', j3.join() === 'sAL1764500000', j3);

  // H-02: the chart's interval and the analyzer's execution interval stream; a mode change moves the stream
  const s0 = subs().slice();
  await R2.p.evaluate(() => { review.SA.mode = 'intraday'; review.subCandles(); });
  await R2.p.waitForTimeout(200);
  const s1 = subs().slice(s0.length);
  await R2.p.evaluate(() => { review.SA.set.alerts.scalp = true; review.saSave(); });
  await R2.p.waitForTimeout(200);
  const s2 = subs().slice(s0.length + s1.length);
  ok('closed candles stream for the chart (1h) and the analyzer\'s execution timeframe (5m) (report 2 H-02)', s0.includes('+1h') && s0.includes('+5m'), s0);
  ok('switching the analyzer to Intraday streams 15m and drops 5m; Scalp alerts bring 5m back', s1.join() === '-5m,+15m' && s2.join() === '+5m', { s1, s2 });
  const before = await R2.p.evaluate(() => { const B = review.S.bars['5m']; return { n: B.length, t: B[B.length - 1].t }; });
  const next = new Date((before.t + 300) * 1000).toISOString();
  R2.send('ReceiveCandle', { symbol: 'XAUUSD', interval: '5m', openTime: next, open: 2650, high: 2651, low: 2649, close: 2650.5, tickVolume: 9 });
  await R2.p.waitForFunction(n => review.S.bars['5m'].length > n, before.n, { timeout: 5000 }).catch(() => {});
  const got = await R2.p.evaluate(() => { const b = review.S.bars['5m'].at(-1); return { t: b.t, open: b.open, c: b.c }; });
  ok('a streamed 5m candle reaches the analyzer\'s series while the chart shows 1h', got.t === before.t + 300 && got.open === false && got.c === 2650.5, got);

  // M-04: putBar keeps an open bucket open, and a quote-built bar takes the provider's open
  const m4 = await R2.p.evaluate(() => {
    const { S, putBar } = review, B = S.bars['30m'], last = B[B.length - 1], i = B.length - 1;
    const keep = JSON.parse(JSON.stringify(last));
    Object.assign(last, { open: true, partial: true, o: last.c });
    putBar('30m', { t: last.t, o: keep.o, h: last.h, l: last.l, c: last.c, v: 1 }, false);
    const partial = { o: B[i].o === keep.o, partial: B[i].partial };
    putBar('30m', { t: last.t, o: keep.o, h: keep.h + 1, l: keep.l, c: keep.c + 0.25, v: 2 }, false);
    const stillOpen = B[i].open;
    // once the provider has closed it, a late open revision changes nothing (audit C3; it used to reopen the candle)
    B[i].open = false; const c0 = B[i].c, h0 = B[i].h;
    putBar('30m', { t: last.t, o: keep.o, h: h0 + 5, l: keep.l, c: c0 + 3, v: 3 }, false);
    const late = { open: B[i].open, same: B[i].c === c0 && B[i].h === h0 };
    putBar('30m', { t: B[i - 3].t, o: B[i - 3].o, h: B[i - 3].h, l: B[i - 3].l, c: B[i - 3].c + 0.1, v: 2 }, false);
    return { partial, stillOpen, late, older: B[i - 3].open };
  });
  ok('putBar: the provider\'s open replaces a quote-built open; the newest bucket stays open while it is open; a closed one is not reopened by a late open revision; older ones are never open (report 2 M-04, audit C3)',
    m4.partial.o && m4.partial.partial === false && m4.stillOpen === true && m4.late.open === false && m4.late.same && m4.older === false, m4);

  // M-05: "Show on chart" on another timeframe scrolls once that timeframe's candles are in
  const m5 = await R2.p.evaluate(async () => {
    const { S, selectTf, tToI, chart } = review, B = S.bars['30m'], t = B[10].t;   // far left of the fitted view
    delete S.bars['30m'];
    selectTf('30m', t);
    for (let k = 0; k < 100 && !(S.bars['30m'] && document.getElementById('loading').hidden); k++) await new Promise(r => setTimeout(r, 50));
    await new Promise(r => setTimeout(r, 100));
    const r = chart.timeScale().getVisibleLogicalRange(), i = tToI(t);
    const inView = r.from <= i && i <= r.to;
    selectTf('5m', S.bars['5m'][0].t - 30 * 86400);
    return { inView, from: r.from, to: r.to, i, toast: document.getElementById('toast').textContent };
  });
  ok('Show on chart on another timeframe lands on the setup after the candles load (report 2 M-05)', m5.inView, m5);
  ok('a setup older than the loaded candles says so', /older than the 5m candles loaded/.test(m5.toast), m5.toast);

  // ---- site audit 12 Dec 2026 ----
  // #1: every candle before the newest confirmed one is checked, not only the last eight; a provider open candle no
  // quote touched is not made final when the next one opens
  const a1 = await R2.p.evaluate(() => {
    const { S, closedBars, putBar } = review, keep = S.bars['30m'], sec = 1800;
    const base = Math.floor(Date.now() / 1000 / sec) * sec + 30 * 86400;   // future times: nothing is overdue
    const mk = (n, f) => Array.from({ length: n }, (_, i) => Object.assign({ t: base + i * sec, o: 10, h: 11, l: 9, c: 10.5, v: 1, open: false }, f ? f(i) : {}));
    S.bars['30m'] = mk(40, i => i === 20 ? { est: true } : {}); const midEst = closedBars('30m').length;
    S.bars['30m'] = mk(40, i => i >= 28 ? { est: true } : {}); const twelve = closedBars('30m').length;
    S.bars['30m'] = mk(40, i => i === 39 ? { open: true } : {});
    putBar('30m', { t: base + 40 * sec, o: 10, h: 11, l: 9, c: 10.5, v: 1, open: true }, false);
    const B = S.bars['30m'], rolled = { est: B[39].est === true, open: B[39].open, n: closedBars('30m').length };
    putBar('30m', { t: base + 39 * sec, o: 10, h: 11.5, l: 9, c: 11, v: 2 }, true);
    const settled = { est: !!B[39].est, c: B[39].c, n: closedBars('30m').length };
    // after a break in trading (here two days) the old open candle ended with the market: final, as before
    S.bars['30m'] = mk(40, i => i === 39 ? { open: true } : {});
    putBar('30m', { t: base + 39 * sec + 2 * 86400, o: 10, h: 11, l: 9, c: 10.5, v: 1, open: true }, false);
    const gap = { est: !!S.bars['30m'][39].est, n: closedBars('30m').length };
    S.bars['30m'] = keep;
    return { midEst, twelve, rolled, settled, gap };
  });
  ok('audit 12 Dec #1: an unconfirmed candle anywhere stops the confirmed series there (one 20 back, or 12 quote-only candles)', a1.midEst === 20 && a1.twelve === 28, a1);
  ok('audit 12 Dec #1: a provider open candle stays unconfirmed when the next opens, until the provider closes it', a1.rolled.est && a1.rolled.open === false && a1.rolled.n === 39 && !a1.settled.est && a1.settled.c === 11 && a1.settled.n === 40, a1);
  ok('audit 12 Dec #1: across a break in trading the provider\'s last open candle is final when the next opens', !a1.gap.est && a1.gap.n === 40, a1.gap);

  // #3: the series keeps the newest MAXBARS candles whatever arrives
  const a3 = await R2.p.evaluate(() => {
    const { S, putBar, MAXBARS } = review, keep = S.bars['30m'], sec = 1800;
    const base = Math.floor(Date.now() / 1000 / sec) * sec - (MAXBARS + 10) * sec;
    const row = (i, c) => ({ t: base + i * sec, o: 10, h: 12, l: 9, c: c || 10.5, v: 1, open: false });
    const full = () => Array.from({ length: MAXBARS + 1 }, (_, i) => row(i)).filter((_, i) => i !== 600);   // MAXBARS rows, 600 missing
    const sum = B => ({ n: B.length, first: B[0].t, last: B[B.length - 1].t });
    const out = {};
    S.bars['30m'] = full(); const f0 = sum(S.bars['30m']);
    putBar('30m', row(-1), true); out.older = sum(S.bars['30m']);
    putBar('30m', row(600), true); out.gap = Object.assign(sum(S.bars['30m']), { has: S.bars['30m'].some(b => b.t === base + 600 * sec) });
    putBar('30m', row(700, 11.25), true); out.dup = Object.assign(sum(S.bars['30m']), { c: S.bars['30m'].find(b => b.t === base + 700 * sec).c });
    putBar('30m', row(MAXBARS + 1), true); out.append = sum(S.bars['30m']);
    S.bars['30m'] = full().slice(1); putBar('30m', row(-1), true); out.below = sum(S.bars['30m']);
    S.bars['30m'] = keep;
    return { f0, out, base, sec, max: MAXBARS };
  });
  const { f0, out: o3, base: b3, sec: s3, max: M } = a3;
  ok('audit 12 Dec #3: at a full window an older candle is left out; a filled gap drops the oldest, never the newest; a duplicate replaces; a new one appends',
    o3.older.n === M && o3.older.last === f0.last && o3.older.first === f0.first &&
    o3.gap.n === M && o3.gap.last === f0.last && o3.gap.has && o3.gap.first === b3 + s3 &&
    o3.dup.n === M && o3.dup.c === 11.25 && o3.dup.last === f0.last && o3.append.n === M && o3.append.last === b3 + (M + 1) * s3, a3);
  ok('audit 12 Dec #3: below a full window an older closed candle is added in front', o3.below.n === M && o3.below.first === b3 - s3 && o3.below.last === f0.last, o3.below);

  // #4: a forming candle's high and low do not move the zones or the equal highs and lows
  const a4 = await R2.p.evaluate(() => {
    const { S, analyze } = review, B = S.bars[S.tf], last = B[B.length - 1], keep = Object.assign({}, last), mk = S.market;
    S.market = 'open'; last.est = true;
    const pick = A => JSON.stringify({ sr: A.sr, eq: A.eq });
    const before = pick(analyze());
    last.h += 60; last.l -= 60;
    const wide = pick(analyze());
    Object.keys(last).forEach(k => delete last[k]); Object.assign(last, keep); S.market = mk;
    return { same: before === wide, n: before.length };
  });
  ok('audit 12 Dec #4: zones and equal levels stay put while the forming candle\'s range changes', a4.same && a4.n > 20, a4);

  // #6: a chart picture says live spot price only when the page says Live
  const a6 = await R2.p.evaluate(() => {
    const { S, statusNow, pictureStatus } = review;
    const keep = { market: S.market, hubUp: S.hubUp, hubEver: S.hubEver, tick: S.tick, src: S.src, lastAdv: S.lastAdv, hubOpenAt: S.hubOpenAt, cacheAt: S.cacheAt };
    const now = Date.now(), tk = { mid: 2650.5, bid: 2650.43, ask: 2650.57, spread: 0.14, ts: now, recv: performance.now() };
    const at = o => { Object.assign(S, o); const st = statusNow(), p = pictureStatus(); return { s: st && st.s, text: st && st.text, tf: S.tf, live: p.live, line: p.line, price: p.price }; };
    const r = {
      live: at({ src: 'biquote', market: 'open', hubUp: true, hubEver: true, tick: tk, hubOpenAt: 0, lastAdv: performance.now() }),
      stale: at({ lastAdv: performance.now() - 120000 }),
      closed: at({ market: 'closed' }),
      dropped: at({ market: 'open', hubUp: false }),
      noQuote: at({ tick: null }),
      cache: at({ src: 'cache', cacheAt: now - 3600000 })
    };
    Object.assign(S, keep);
    return r;
  });
  const notLive = ['stale', 'closed', 'dropped', 'noQuote', 'cache'];
  ok('audit 12 Dec #6: the picture says live spot price exactly when the page status is Live', a6.live.live === (a6.live.s === 'live') && (a6.live.s !== 'live' || /live spot price$/.test(a6.live.line)), a6.live);
  ok('audit 12 Dec #6: a delayed, closed, disconnected, quote-less or saved chart picture names its state and time, never live',
    notLive.every(k => !a6[k].live && !/live spot price/.test(a6[k].line)) && a6.stale.s !== 'live' && a6.stale.line.startsWith(a6.stale.text + ' · last quote ') &&
    a6.closed.line.startsWith('Market closed · last quote ') && a6.dropped.line.startsWith('Reconnecting · last quote ') &&
    a6.noQuote.line.startsWith('Reconnecting · no quote · ' + a6.noQuote.tf + ' candle of ') && /, its close$/.test(a6.noQuote.line) && /saved candles, offline$/.test(a6.cache.line), a6);
  await R2.ctx.close();

  await browser.close(); app.close();
  done(errors);
})().catch(e => { console.error(e); process.exit(1); });
