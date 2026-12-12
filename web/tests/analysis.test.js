// Pure analysis rules that the review asked to pin down, on small hand-made inputs.
const env = require('./lib/env.js'), { ok, done } = require('./lib/check.js');
const L = require('./audit/load.js')(env.html);
const T = iso => Date.parse(iso) / 1000;
const bar = (t, o, h, l, c, v) => ({ t, o, h, l, c, v: v == null ? 10 : v });

// data validation
const rows = L.norm([
  { openTime: 'bad', open: 1, high: 2, low: 0.5, close: 1.5, tickVolume: 1 },
  { openTime: '2026-11-27T10:00:00Z', open: 10, high: 9, low: 8, close: 9.5, tickVolume: 1 },
  { openTime: '2026-11-27T10:15:00Z', open: 10, high: 11, low: 9, close: 10.5, tickVolume: -4, isOpen: true },
  { openTime: '2026-11-27T10:30:00Z', open: 0, high: 11, low: 9, close: 10.5, tickVolume: 3 }].map(L.bqRow));
ok('bars need a time, positive prices in order; bad volume becomes 0; provider open flag kept', rows.length === 1 && rows[0].v === 0 && rows[0].open === true, rows);

// FVGs and displacements need contiguous intraday bars
const fri = T('2026-11-27T20:45:00Z'), sun = T('2026-11-29T22:00:00Z');
const gapBars = [bar(fri - 900, 3640, 3645, 3638, 3644), bar(fri, 3644, 3651, 3643, 3650), bar(sun, 3680, 3690, 3679, 3688), bar(sun + 900, 3688, 3695, 3684, 3692)];
ok('no FVG across the weekend on 15m', L.fvgs(gapBars, gapBars.map(() => 5), 900).length === 0);
ok('daily bars may step over a weekend', L.fvgs(gapBars, gapBars.map(() => 5), 86400).length > 0);

// exact equal swing highs are labelled equal, not lower
const eqB = [10, 11, 12, 11, 10, 11, 12, 11, 10, 9].map((h, i) => bar(T('2026-11-27T00:00:00Z') + i * 900, h - 0.5, h, h - 1, h - 0.4));
const sw = L.swings(eqB, 1); L.structure(eqB, sw, 1);
ok('second of two equal highs is "EH"', sw.filter(s => s.type === 'H').map(s => s.lab).join(',') === ',EH', sw.map(s => s.type + s.lab));

// S/R tests: consecutive candles tagging the zone are one test, and only the side the zone faces counts
const zB = [];
const t0 = T('2026-11-26T00:00:00Z');
[[95, 99, 94, 98], [98, 104, 97, 99], [99, 103, 96, 97], [97, 103.5, 95, 96], [96, 97, 90, 92], [92, 96, 91, 95], [95, 103.2, 94, 97], [97, 98, 93, 94], [94, 96, 88, 90], [90, 92, 85, 86]]
  .forEach((x, i) => zB.push(bar(t0 + i * 900, x[0], x[1], x[2], x[3])));
const zsw = [{ i: 1, type: 'H', p: 104 }, { i: 3, type: 'H', p: 103.5 }, { i: 6, type: 'H', p: 103.2 }];
const zones = L.srZones(zB, zsw, 2, 86);
const r = zones.find(z => z.kind === 'R');
ok('resistance tested twice (bars 1-3 are one test, bar 6 another)', r && r.fromBelow === 2 && r.hits === 3, r && { fromBelow: r.fromBelow, hits: r.hits, n: r.n });

// leverage model keeps each cohort's side
const lB = [];
for (let i = 0; i < 80; i++) { const m = 3600 + Math.sin(i / 5) * 20 + i * 0.3; lB.push(bar(t0 + i * 900, m - 1, m + 3, m - 3, m + 1, i % 7 === 0 ? 400 : 50)); }
const lq = L.liqModel(lB, lB[79].c, L.swings(lB, 3));
ok('every bin keeps one side; short levels above price, long below',
  lq.prof.every(x => x.side === 'long' || x.side === 'short') && lq.above.every(x => x.side === 'short' && x.p > lB[79].c) && lq.below.every(x => x.side === 'long' && x.p < lB[79].c),
  { above: lq.above.length, below: lq.below.length });

// VWAP: partial anchor flagged; zero volume does not weigh in
const one = [bar(T('2026-11-27T10:00:00Z'), 10, 12, 8, 11, 0), bar(T('2026-11-27T10:05:00Z'), 11, 13, 10, 12, 5)];
const vw = L.vwap(one, 300);
ok('VWAP over one loaded session is flagged partial', vw.partial === true);
ok('a bar without volume does not weigh in (value = typical price until volume arrives)', Math.abs(vw[0] - 31 / 3) < 1e-9 && Math.abs(vw[1] - 35 / 3) < 1e-9, vw.slice());
const two = [bar(T('2026-11-26T23:55:00Z'), 10, 12, 8, 11, 1), bar(T('2026-11-27T00:00:00Z'), 11, 13, 10, 12, 5)];
ok('VWAP that starts inside the loaded history is not partial', L.vwap(two, 300).partial === false);

// rating: group averages as TradingView, exact ties neutral
const flat = []; for (let i = 0; i < 60; i++) flat.push(bar(t0 + i * 900, 100, 100.5, 99.5, 100));
const I = L.indicators(flat, 900), R = L.rate(flat, I);
const cross = R.list.find(x => x.name === 'EMA 20 vs 50'), macd = R.list.find(x => x.name.startsWith('MACD'));
ok('equal EMA 20/50 and MACD = signal are neutral', cross && cross.s === 0 && macd && macd.s === 0, { cross: cross && cross.s, macd: macd && macd.s });
const avg = g => { const xs = R.list.filter(x => x.g === g); return xs.reduce((t, x) => t + x.s, 0) / xs.length; };
ok('score is the mean of the moving-average and oscillator group means', Math.abs(R.score - (avg('ma') + avg('osc')) / 2) < 1e-12);
ok('missing EMA 200 is reported', R.missing.length === 1);

// history merge by time
const cur = [bar(100, 1, 2, 0.5, 1.5), bar(200, 1, 2, 0.5, 1.6), bar(300, 1, 2, 0.5, 1.7), Object.assign(bar(400, 1, 3, 0.5, 2.5), { qts: 5000, open: true })];
const inc = [bar(200, 1, 2, 0.5, 9), Object.assign(bar(300, 1, 2, 0.5, 9.1)), Object.assign(bar(400, 1, 2.2, 0.5, 2.1), { open: true })];
const m = L.mergeHistory(cur, inc, 4000);
ok('merge keeps older bars, takes the provider window, keeps a fresher live close',
  m.map(b => b.t).join() === '100,200,300,400' && m[1].c === 9 && m[3].c === 2.5 && m[3].h === 3, m.map(b => [b.t, b.c, b.h]));
// audit finding 6: a stored prefix fills gaps only; it never overwrites or removes candles already received
const held = [bar(3000, 201, 204, 200, 202), bar(3300, 202, 208, 201, 207), bar(3600, 207, 210, 206, 209)];
const provider = [bar(3600, 207, 210, 206, 209), bar(3900, 209, 211, 207, 210)];
const stored = [bar(2700, 200, 202, 199, 201), bar(3000, 201, 203, 200, 201)];   // an older close at 3000, no 3300
const pm = L.mergeHistory(held, provider, 0, stored);
ok('stored history fills only missing older candles; held provider candles keep their values',
  pm.map(b => b.t).join() === '2700,3000,3300,3600,3900' && pm[1].c === 202 && pm[1].h === 204 && pm[2].c === 207, pm.map(b => [b.t, b.c]));
const late = L.mergeHistory(held, [], 0, stored, [3600, 3600]);
ok('stored history arriving after biquote is merged the same way', late.map(b => b.t).join() === '2700,3000,3300,3600' && late[1].c === 202, late.map(b => [b.t, b.c]));
// 6 Dec: biquote's window no longer had Friday's last candles (the daily one among them); the stored copies fill those
// gaps inside the window. Our own unconfirmed candle there gives way to the stored one; a confirmed one we hold keeps
// its place; nothing stored is added after the window's newest candle.
const gapHeld = [bar(0, 1, 2, 0.5, 1.1), bar(300, 1, 2, 0.5, 1.2), Object.assign(bar(600, 1, 2, 0.5, 1.3), { open: true }), bar(900, 1, 2, 0.5, 1.4)];
const gapStored = [bar(600, 1, 2.5, 0.5, 1.35), bar(900, 1, 2, 0.4, 1.45), bar(1200, 1, 2, 0.5, 1.5), bar(1800, 1, 2, 0.5, 1.9)];
const gap = L.mergeHistory(gapHeld, [bar(300, 1, 2, 0.5, 1.25), bar(1500, 1, 2, 0.5, 1.6)], 0, gapStored);
ok('stored candles fill gaps inside the provider window too (a candle it dropped), never after its newest; held confirmed candles keep their values',
  gap.map(b => b.t).join() === '0,300,600,900,1200,1500' && gap[2].c === 1.35 && gap[2].h === 2.5 && gap[3].c === 1.4 && gap[4].c === 1.5, gap.map(b => [b.t, b.c]));
const gapLate = L.mergeHistory(gapHeld, [], 0, gapStored, [300, 1500]);
ok('the same when the stored candles arrive after biquote\'s window (its range remembered)', gapLate.map(b => b.t).join() === '0,300,600,900,1200' && gapLate[2].open === true && gapLate[4].c === 1.5, gapLate.map(b => [b.t, b.c]));
// audit 3 Dec (D04): a provider window that omits an interior candle is not a deletion; only our own quote-built
// estimates give way inside the window
const held4 = [bar(0, 1, 2, 0.5, 1.1), bar(300, 1, 2, 0.5, 1.2), bar(600, 1, 2, 0.5, 1.3), bar(900, 1, 2, 0.5, 1.4), Object.assign(bar(1200, 1, 2, 0.5, 1.5), { est: true })];
const sparse = L.mergeHistory(held4, [bar(300, 1, 2, 0.5, 1.25), bar(900, 1, 2, 0.5, 1.45), bar(1500, 1, 2, 0.5, 1.6)], 0);
ok('a sparse refresh keeps the confirmed candle it omits (600) and takes its own values; an unconfirmed estimate inside the window (1200) gives way',
  sparse.map(b => b.t).join() === '0,300,600,900,1500' && sparse[1].c === 1.25 && sparse[2].c === 1.3, sparse.map(b => [b.t, b.c]));
// ---- site audit 12 Dec 2026 ----
// #2: a stored closed row does not block the provider's open row for the forming candle, in either arrival order,
// and the fresher close is kept on the row that survives
{
  const low = () => [Object.assign(bar(900, 10, 13, 8, 9), { open: false })];
  const cur = () => [bar(600, 10, 11, 9, 10), Object.assign(bar(900, 10, 12.5, 9, 12), { open: true, qts: 950000 })];
  const inc = () => [bar(600, 10, 11, 9, 10.2), Object.assign(bar(900, 10, 12, 9, 11), { open: true })];
  const a = L.mergeHistory(cur(), inc(), 940000, low());
  const la = a[a.length - 1];
  ok('audit #2: stored row first, then the provider window: the forming candle is the provider\'s open row with the fresher close',
    a.length === 2 && la.t === 900 && la.open === true && la.c === 12 && la.qts === 950000, a);
  const b = L.mergeHistory(a, [], 0, low(), [600, 900]);
  const lb = b[b.length - 1];
  ok('audit #2: the stored row arriving after the window does not replace the forming candle', lb.t === 900 && lb.open === true && lb.c === 12, b);
  const fin = L.mergeHistory(cur(), [bar(600, 10, 11, 9, 10.2), Object.assign(bar(900, 10, 12, 9, 11), { open: false })], 940000, low());
  ok('audit #2: a provider close for the candle wins over a quote close', fin[1].open === false && fin[1].c === 11, fin);
}
// #5: the order block's own candle must be inside the same unbroken run as the move
{
  const t0 = T('2026-11-24T10:00:00Z'), A = [1, 1, 1, 1, 1, 1, 1];
  const mk = (gapAfterAnchor, dir) => {
    const up = [[100, 101.2, 99.8, 101], [101, 101.5, 100, 100.2], [100.2, 100.8, 100.1, 100.6], [100.6, 100.9, 100.5, 100.8], [100.8, 101.1, 100.7, 101], [101, 103.6, 100.9, 103.4]];
    const rows = dir > 0 ? up : up.map(x => [200 - x[0], 200 - x[2], 200 - x[1], 200 - x[3]]);
    return rows.map((x, i) => bar(t0 + i * 900 + (gapAfterAnchor && i >= 2 ? 3 * 86400 : 0), x[0], x[1], x[2], x[3]));
  };
  [1, -1].forEach(d => {
    const keep = L.orderBlocks(mk(false, d), A, 900).filter(o => o.dir === d);
    const cut = L.orderBlocks(mk(true, d), A, 900).filter(o => o.dir === d);
    ok('audit #5: ' + (d > 0 ? 'bullish' : 'bearish') + ' block four candles back qualifies when trading is unbroken', keep.length === 1 && keep[0].i === 1, keep);
    ok('audit #5: ' + (d > 0 ? 'bullish' : 'bearish') + ' block is dropped when a break lies between it and the move', cut.length === 0, cut);
  });
}
// #10: the learn page's worked example matches the chart's own gap rules
{
  const t0 = T('2026-11-24T10:00:00Z'), A = [6, 6, 6, 6];   // the page's ATR of 6 dollars
  const bull = L.fvgs([bar(t0, 3765, 3770, 3764, 3769), bar(t0 + 900, 3769, 3776, 3768, 3775), bar(t0 + 1800, 3775, 3778, 3772.5, 3777), bar(t0 + 2700, 3777, 3778, 3771, 3774)], A, 900).filter(g => g.dir === 1);
  const bear = L.fvgs([bar(t0, 3757, 3758, 3752.5, 3753), bar(t0 + 900, 3753, 3754, 3746, 3747), bar(t0 + 1800, 3747, 3750, 3744, 3745), bar(t0 + 2700, 3745, 3751, 3744, 3749)], A, 900).filter(g => g.dir === -1);
  const page = require('fs').readFileSync(require('path').join(__dirname, '..', 'learn', 'order-blocks-and-fair-value-gaps.html'), 'utf8');
  ok('audit #10: bullish gap 3,770.00-3,772.50, dip to 3,771.00 leaves 3,770.00-3,771.00, 60% filled',
    bull.length === 1 && bull[0].bot === 3770 && bull[0].top === 3771 && Math.abs(bull[0].filled - 0.6) < 1e-9, bull);
  ok('audit #10: bearish gap 3,750.00-3,752.50, rally to 3,751.00 leaves 3,751.00-3,752.50, 40% filled',
    bear.length === 1 && bear[0].bot === 3751 && bear[0].top === 3752.5 && Math.abs(bear[0].filled - 0.4) < 1e-9, bear);
  ok('audit #10: the learn page states those numbers', /3,770\.00[^<]{0,40}3,771\.00/.test(page) && /60%/.test(page) && /3,751\.00[^<]{0,40}3,752\.50/.test(page) && /40%/.test(page));
}
done();
