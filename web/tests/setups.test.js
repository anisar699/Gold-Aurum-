// The setup analyzer's engine (spec: Aurum Setup Analyzer, acceptance tests 1-8, 11, 12): liquidity sweep and
// break & retest fixtures (long and the mirrored short), no repaint, no look-ahead, lifecycle and bid/ask
// rules, filters with their reasons, position size, the journal's frozen levels, speed and the sample rule.
const fs = require('node:fs');
const env = require('./lib/env.js'), { ok, done } = require('./lib/check.js');
const L = require('./audit/load.js')(env.html);
const snap = JSON.parse(fs.readFileSync(env.snapshot, 'utf8'));

const SEC = 300, T0 = Date.UTC(2026, 10, 24, 14, 5) / 1000;   // Tue 24 Nov 2026 14:05 UTC: no Asia or opening-range window
const bar = (k, o, h, l, c) => ({ t: T0 + k * SEC, o, h, l, c, v: 100, open: false });
const flat = (k, w = 2) => bar(k, 2006, 2006 + w, 2006 - w, k % 2 ? 2005 : 2007);
const D = [{ t: Date.UTC(2026, 10, 23) / 1000, o: 1990, h: 2025, l: 1950, c: 2006, v: 1 }, { t: Date.UTC(2026, 10, 24) / 1000, o: 2006, h: 2013, l: 1999, c: 2004, v: 1 }];
const M = 4000, mirror = b => ({ t: b.t, o: M - b.o, h: M - b.l, l: M - b.h, c: M - b.c, v: b.v, open: b.open });
// types are opt-in by default (none validated); these tests switch on A, B and C as a user would
const set = over => Object.assign(L.saDefaults(), { minGrade: 'C', types: { A: true, B: true, C: true, D: false } }, over || {});
const run = (B, o = {}) => L.saRun(Object.assign({ m: L.saMode('scalp'), B, L: [], X: [], H1: [], H4: [], D, set: set(), zc: {} }, o));
const close = (a, b) => Math.abs(a - b) < 1e-9;

// ---- A: liquidity sweep reversal ----
function sweepBars(warm = 2) {
  const B = [];
  for (let k = 0; k < 20; k++) B.push(flat(k, warm));
  B.push(bar(20, 2005, 2007, 2003, 2004), bar(21, 2004, 2006, 2002, 2003), bar(22, 2003, 2005, 2000, 2004),   // swing low 2000 (SSL)
    bar(23, 2004, 2007, 2002, 2006), bar(24, 2006, 2009, 2004, 2008), bar(25, 2008, 2011, 2007, 2010),
    bar(26, 2010, 2013, 2009, 2012),                                                                          // swing high 2013 (BSL)
    bar(27, 2012, 2012.5, 2008, 2009), bar(28, 2009, 2010, 2006, 2007), bar(29, 2007, 2008, 2004, 2005),
    bar(30, 2005, 2006, 2003, 2004), bar(31, 2004, 2005, 2002.5, 2003), bar(32, 2003, 2004, 2002, 2003),
    bar(33, 2003, 2003.5, 2001.5, 2002.5), bar(34, 2002.5, 2003.2, 2001.2, 2002.2),
    bar(35, 2002.2, 2003, 1999, 2001),                                                                        // S: runs 2000 by 1.0, closes back above
    bar(36, 2001, 2005, 2000.8, 2004.5),                                                                      // confirmation: close above S.high
    bar(37, 2004.5, 2009, 2004, 2008), bar(38, 2008, 2013.3, 2007.5, 2012), bar(39, 2012, 2012.5, 2009, 2010));
  return B;
}
const B1 = sweepBars(), out1 = run(B1), A1 = out1.setups.filter(s => s.type === 'A');
const atr = L.wilder(L.trueRange(B1), 14)[36], buf = Math.max(0.10, 0.05 * atr, 0.5), tol = Math.max(0.15, 0.10 * atr);
const e1 = 2004.5 + 0.125, sl1 = 1999 - buf, R1 = e1 - sl1, r3 = Math.floor((2025 - e1 + tol) / R1) + 1;
const s1 = A1[0] || {};
ok('long sweep fixture: exactly one setup, a long sweep reversal on the confirmation candle', A1.length === 1 && out1.setups.length === 1 && s1.d === 1 && s1.i === 36, out1.setups.map(s => s.id));
ok('entry is the confirmation close at the ask, SL the sweep low minus the buffer', close(s1.entry, e1) && close(s1.sl, sl1), { entry: s1.entry, sl: s1.sl, want: [e1, sl1] });
ok('TP1 the nearest BSL paying 1R (swing high 2013), TP2 the next pool (PDH 2025), TP3 an R multiple',
  close(s1.tps[0], 2013) && close(s1.tps[1], 2025) && close(s1.tps[2], e1 + r3 * R1) && /Swing high|BSL/.test(s1.tpn[0]) && /PDH/.test(s1.tpn[1]) && /R-target/.test(s1.tpn[2]), { tps: s1.tps, tpn: s1.tpn });
ok('the swept pool is named and the sweep candle is marked', /SSL · Swing low 5m 2000\.00/.test(s1.via) && s1.from === 35, { via: s1.via, from: s1.from });
ok('a market setup fills at its signal close, then TP1 at the bid', s1.ev[1].k === 'FILLED' && s1.ev.some(e => e.k === 'TP_HIT' && e.n === 1 && e.t === B1[38].t + SEC), s1.ev);

const outM = run(B1.map(mirror), { D: D.map(mirror) }), sM = outM.setups[0] || {};
ok('short mirror: one short with the mirrored entry, SL and targets', outM.setups.length === 1 && sM.d === -1 && sM.type === 'A' &&
  close(sM.entry, M - e1) && close(sM.sl, M - sl1) && sM.tps.every((p, k) => close(p, M - s1.tps[k])), { entry: sM.entry, sl: sM.sl, tps: sM.tps });

// ---- B: break and retest ----
function breakBars(retestClose) {
  const B = [];
  for (let k = 0; k < 20; k++) B.push(flat(k));
  B.push(bar(20, 2006, 2009, 2005, 2008), bar(21, 2008, 2010, 2007, 2009), bar(22, 2009, 2012, 2008, 2010),   // swing high 2012 (BSL)
    bar(23, 2010, 2011, 2007, 2008), bar(24, 2008, 2009, 2005.5, 2006));
  for (let k = 25; k < 30; k++) B.push(bar(k, 2007, 2009.5, 2006, k % 2 ? 2008 : 2007.5));
  B.push(bar(30, 2008, 2016.5, 2007.8, 2016),                    // the break: a displacement close above the level
    bar(31, 2016, 2017, 2013.5, 2014),
    bar(32, 2014, 2014.5, 2012.3, retestClose));                   // the retest
  for (let k = 33; k < 40; k++) B.push(bar(k, 2012, 2012.15, 2011.6, 2011.9));
  return B;
}
const D2 = [{ t: Date.UTC(2026, 10, 23) / 1000, o: 1990, h: 2030, l: 1950, c: 2006, v: 1 }];
const outB = run(breakBars(2013.2), { D: D2 }), sB = outB.setups.find(s => s.type === 'B') || {};
// the level band is padded with the tolerance of the candle that confirmed the pool (24); the buffer is the retest candle's
const atB = L.wilder(L.trueRange(breakBars(2013.2)), 14), bufB = Math.max(0.10, 0.05 * atB[32], 0.5), tolB = Math.max(0.15, 0.10 * atB[24]);
ok('break & retest fixture: a long on the retest close, SL below the level band', sB.d === 1 && sB.i === 32 && close(sB.entry, 2013.325) && close(sB.sl, 2012 - tolB / 2 - bufB) && close(sB.tps[0], 2030),
  { id: sB.id, entry: sB.entry, sl: sB.sl, tps: sB.tps, rejected: outB.rejected.map(r => r.type + ' ' + r.why) });
const outB2 = run(breakBars(2012.0), { D: D2 });
ok('a retest that closes back below the level produces no break & retest setup', !outB2.setups.some(s => s.type === 'B'), outB2.setups.map(s => s.id));

// ---- no repaint, no look-ahead (real candles, both modes) ----
const prep = k => { let B = L.norm(snap.candles[k].map(L.bqRow)).filter(b => !b.open); if (k === '1D') B = L.mergeSundays(B); return B; };
for (const id of ['scalp', 'intraday']) {
  const m = L.saMode(id), base = { m, L: prep(m.liq), X: prep(m.bias), H1: prep('1H'), H4: prep('4H'), D: prep('1D'), set: set({ types: { A: true, B: true, C: true, D: true } }), zc: {} };
  const B = prep(m.ex), full = L.saRun(Object.assign({ B }, base));
  const sig = s => [s.id, s.entry, s.sl, s.tps.join(), s.grade].join('|');
  let bad = [];
  for (let k = 60; k < B.length; k += 7) {
    const pre = L.saRun(Object.assign({ B: B.slice(0, k + 1) }, base)), cut = B[k].t + m.sec;
    const a = full.setups.filter(s => s.t <= cut).map(sig).join('\n'), b = pre.setups.map(sig).join('\n');
    if (a !== b) bad.push(k);
  }
  ok(id + ': no repaint, setups on every prefix equal the full run up to that candle', full.setups.length > 0 && bad.length === 0, { setups: full.setups.length, mismatches: bad.slice(0, 5) });
}
// one decision per type, direction and candle: no id twice among setups and rejections
for (const id of ['scalp', 'intraday']) {
  const m = L.saMode(id), o = L.saRun({ m, B: prep(m.ex), L: prep(m.liq), X: prep(m.bias), H1: prep('1H'), H4: prep('4H'), D: prep('1D'), set: set({ types: { A: true, B: true, C: true, D: true } }), zc: {} });
  const ids = o.setups.concat(o.rejected).map(s => s.id), dup = ids.filter((x, k) => ids.indexOf(x) !== k);
  ok(id + ': every candidate is decided once (no duplicate ids)', ids.length > 5 && dup.length === 0, { n: ids.length, dup });
  const close2 = o.setups.filter(s => s.tps.some((t, k) => k && Math.abs(t - s.tps[k - 1]) < 0.25 * Math.abs(s.entry - s.sl) - 1e-9));
  ok(id + ': targets are at least 0.25R apart', close2.length === 0, close2.map(s => s.id + ' ' + s.tps.join('/')));
}
// no look-ahead: rewriting every candle after the signal leaves the setup as it was
const fut = B1.map((b, k) => k > 36 ? { t: b.t, o: b.o + 40, h: b.h + 45, l: b.l + 35, c: b.c + 40, v: b.v, open: false } : b);
const sF = run(fut).setups.find(s => s.id === s1.id) || {};
ok('no look-ahead: entry, SL and targets use nothing after the signal close', close(sF.entry, s1.entry) && close(sF.sl, s1.sl) && sF.tps.every((p, k) => close(p, s1.tps[k])), { sF: sF.tps, s1: s1.tps });

// ---- lifecycle and bid/ask (saTrack) ----
const T = (k, o, h, l, c) => ({ t: 1e9 + k * 60, o, h, l, c, v: 1 });
const cfg = { pend: 3, hold: 4, be: true, split: [50, 30, 20] };
const st = over => Object.assign({ d: 1, entry: 100, sl: 98, tps: [102, 104, 106], sp: 0.2, limit: false, i: 0, t: 1e9 + 60 }, over);
const tr = (s, rows, c = cfg) => L.saTrack(s, [T(0, 100, 100, 100, 100)].concat(rows.map((r, k) => T(k + 1, ...r))), 60, c);
let x = tr(st(), [[100, 102.1, 99.5, 101.5], [101.5, 101.6, 100.05, 100.5]]);
ok('long: TP1 when the bid reaches it, then the stop moves to entry: breakeven, +0.5R', x.status === 'BE' && close(x.R, 0.5) && x.ev.map(e => e.k).join() === 'CREATED,FILLED,TP_HIT,BE', x);
x = tr(st(), [[100, 102.09, 99.5, 101]]);
ok('bid/ask: a long target needs the bid (high − half spread) at the level', x.status === 'ACTIVE' && !x.ev.some(e => e.k === 'TP_HIT'), x.ev);
x = tr(st(), [[100, 102.5, 98.05, 101]]);
ok('same candle reaches stop and target: counted as the stop, flagged ambiguous', x.status === 'SL' && x.amb === true && close(x.R, -1), x);
x = tr(st(), [[100, 101, 99, 100.4], [100.4, 101, 99, 100.6], [100.6, 101, 99, 100.2], [100.2, 101, 99, 100.9], [100.9, 101, 99, 101]]);
ok('timeout after the maximum hold, closed at the bid', x.status === 'TIMEOUT' && x.exitI === 4 && close(x.R, (100.9 - 0.1 - 100) / 2), x);
x = tr(st({ limit: true, entry: 99 }), [[100, 101, 99.2, 100], [100, 101, 99.15, 100.5], [100.5, 101, 99.5, 100.2]]);
ok('a limit not reached within the pending window expires', x.status === 'EXPIRED' && x.exitI === 3 && x.fillI === null, x);
x = tr(st({ limit: true, entry: 99 }), [[100, 101, 98.91, 100]]);
ok('bid/ask: a long limit fills only when the ask (low + half spread) reaches entry', x.status === 'EXPIRED' || x.status === 'PENDING', x.status);
x = tr(st({ limit: true, entry: 99 }), [[100, 101, 98.9, 100]]);
ok('… and fills at that touch', x.status === 'ACTIVE' && x.fillI === 1, x.status);
x = tr(st({ limit: true, entry: 99 }), [[97.5, 97.8, 97.2, 97.6]]);
ok('a candle that opens beyond the stop before the fill invalidates the setup', x.status === 'INVALIDATED' && x.fillI === null, x);
x = tr(st({ d: -1, entry: 100, sl: 102, tps: [98, 96, 94] }), [[99.8, 99.85, 97.9, 98.5]]);
ok('short: fills at the bid, targets on the ask (low + half spread)', x.status === 'TP1' && x.ev.some(e => e.k === 'TP_HIT' && e.n === 1), x.ev);
x = tr(st({ d: -1, entry: 100, sl: 102, tps: [98, 96, 94] }), [[100, 101.95, 99, 100]]);
ok('short: the stop is hit on the ask (high + half spread)', x.status === 'SL', x.status);

// gaps, breakeven inside the TP1 candle, and targets with no share of the position (audit findings 2 and 3)
x = tr(st(), [[92, 94, 90, 93]]);
ok('a gap through the stop exits at the first executable bid, not at the stop (estimate)', x.status === 'SL' && close(x.R, (91.9 - 100) / 2) && x.ev.at(-1).gap === true && close(x.ev.at(-1).p, 91.9), x.ev.at(-1));
x = tr(st({ d: -1, entry: 100, sl: 102, tps: [98, 96, 94] }), [[108, 109, 107, 108.5]]);
ok('… and for a short at the first executable ask', x.status === 'SL' && close(x.R, -(108.1 - 100) / 2) && x.ev.at(-1).gap === true, x.ev.at(-1));
x = tr(st(), [[100.5, 102.5, 99.95, 99.75]]);
ok('TP1 and a close back below entry in one candle: breakeven in that candle (the close came after TP1)', x.status === 'BE' && x.done && close(x.R, 0.5) && !x.amb, x);
x = tr(st(), [[100, 102.25, 99.5, 101.5], [101.5, 106.5, 101.2, 106]]);
ok('TP1 and only a wick back to entry in one candle: breakeven, marked ambiguous', x.status === 'BE' && x.amb === true && close(x.R, 0.5), x);
x = tr(st(), [[100, 102.25, 100.6, 101.5], [101.5, 101.6, 99.95, 100.5]], Object.assign({}, cfg, { split: [100, 0, 0] }));
ok('a 100/0/0 split ends the trade at TP1 (nothing left to stop out)', x.status === 'TP1' && x.done && x.exitI === 1 && close(x.R, 1) && x.ev.at(-1).k === 'TP_HIT', x);
x = tr(st(), [[100, 102.25, 100.6, 101.5], [101.5, 104.5, 101.2, 104], [104, 106.5, 103.8, 106]], Object.assign({}, cfg, { split: [50, 50, 0] }));
ok('a 50/50/0 split ends the trade at TP2', x.status === 'TP2' && x.done && x.exitI === 2 && close(x.R, 0.5 * 1 + 0.5 * 2), x);
x = tr(st(), [[100, 102.25, 100.6, 101.5], [101.5, 104.5, 101.2, 104], [104, 106.5, 103.8, 106]], Object.assign({}, cfg, { split: [50, 0, 50] }));
ok('a target with no share of the position is passed without an event', x.status === 'TP3' && !x.ev.some(e => e.k === 'TP_HIT' && e.n === 2) && close(x.R, 0.5 * 1 + 0.5 * 3), x.ev);
x = L.saTrack(Object.assign(st(), { cfg: { pend: 3, hold: 4, be: false, split: [50, 30, 20] } }), [T(0, 100, 100, 100, 100), T(1, 100, 102.25, 100.6, 101.5), T(2, 101.5, 101.6, 99.9, 100.5), T(3, 100.5, 106.5, 100.25, 105.5)], 60, cfg);
ok('the setup\'s own rules win over the current settings (breakeven off as published)', x.status === 'TP3' && close(x.R, 1.7), x);
// audit D06: in the candle where TP1 moves the stop to entry and price is back at entry, a later target in the same
// range is not counted (OHLC cannot tell whether it came first); a gap through a stop at entry pays the gap price
x = tr(st(), [[100, 104.5, 99.5, 101.5]]);
ok('TP1, TP2 and a wick back to entry in one candle: only TP1 counts, then breakeven, marked ambiguous (audit D06)',
  x.status === 'BE' && x.amb === true && close(x.R, 0.5) && !x.ev.some(e => e.k === 'TP_HIT' && e.n === 2) && x.ev.at(-1).k === 'BE' && x.ev.at(-1).amb === true, x);
x = tr(st(), [[100, 104.5, 100.6, 104]]);
ok('… with no return to entry in that candle both targets count', x.status === 'TP2' && close(x.R, 0.5 + 0.3 * 2) && !x.done, x);
x = tr(st(), [[100, 102.25, 100.6, 101.5], [97, 98, 96.5, 97.5]]);
ok('a gap through the stop at entry is told by what it paid: a stop hit (gap) below entry, the trade below zero is SL, not breakeven (audit D06)',
  x.status === 'SL' && x.ev.at(-1).k === 'SL_HIT' && x.ev.at(-1).gap === true && x.ev.at(-1).be === true && close(x.R, 0.5 + 0.5 * (96.9 - 100) / 2), x);
x = tr(st(), [[100, 102.25, 100.6, 101.5], [99.5, 100, 99.2, 99.6]]);
ok('… a small gap past entry that the TP1 share still pays for: status breakeven, the event a gap stop hit with its price',
  x.status === 'BE' && x.ev.at(-1).k === 'SL_HIT' && x.ev.at(-1).gap === true && close(x.R, 0.5 + 0.5 * (99.4 - 100) / 2) && x.R > 0, x);

// second report: H-01 (100/0/0 without breakeven), L-04 (pending invalidation priced like a stop)
x = tr(st(), [[100, 102.25, 100.6, 101.5], [101.5, 101.6, 97.5, 98]], Object.assign({}, cfg, { be: false, split: [100, 0, 0] }));
ok('100/0/0 with breakeven off: the trade ends at TP1, a later drop through the stop changes nothing (report 2 H-01)',
  x.status === 'TP1' && x.done && x.exitI === 1 && close(x.R, 1) && !x.ev.some(e => e.k === 'SL_HIT'), x);
x = tr(st({ limit: true, entry: 99 }), [[98.05, 98.3, 98.02, 98.2]]);
ok('a pending long whose candle opens with the bid through the stop is invalidated at that bid (report 2 L-04)',
  x.status === 'INVALIDATED' && x.fillI === null && close(x.ev.at(-1).p, 97.95), x.ev);
x = tr(st({ d: -1, entry: 101, sl: 102, tps: [99, 97, 95], limit: true }), [[101.95, 101.98, 101.7, 101.8]]);
ok('… and a pending short at the ask', x.status === 'INVALIDATED' && x.fillI === null && close(x.ev.at(-1).p, 102.05), x.ev);

// ---- session ranges (report 2 M-03): a missing opening candle, the unwalked first candle, no partial ranges ----
{
  const day = Date.UTC(2026, 10, 24) / 1000;   // a Tuesday
  const mk = (from, n, spikeT, spikeH, skip = []) => Array.from({ length: n }, (_, k) => {
    const t = day + from + k * 300, o = 2000 + Math.sin(k / 3) * 2;
    return { t, o, h: t === spikeT ? spikeH : o + 1, l: o - 1, c: o + 0.2, v: 1, open: false };
  }).filter(b => !skip.includes(b.t));
  const asiaH = B => run(B, { D: [] }).pools.filter(p => /Asia H/.test(p.name)).map(p => p.price);
  ok('Asia range with the 00:00 candle missing mid-series', asiaH(mk(-7200, 160, day + 7200, 2020, [day])).join() === '2020', asiaH(mk(-7200, 160, day + 7200, 2020, [day])));
  ok('Asia range when the data starts at 00:05', asiaH(mk(300, 115, day + 7200, 2020)).join() === '2020');
  ok('Asia range includes the first candle of the data when it opens the session', asiaH(mk(0, 120, day, 2030)).join() === '2030');
  ok('no partial range: data starting an hour into the session gives no Asia pool', asiaH(mk(3600, 108, day + 7200, 2020)).length === 0);
  const sat = L.saSess(Date.UTC(2026, 10, 28, 10) / 1000), tue = L.saSess(Date.UTC(2026, 10, 24, 10) / 1000);
  ok('London and New York sessions are weekdays only (report 2 L-04)', !sat.lon && !sat.ny && tue.lon, { sat, tue });
}

// ---- filters and their reasons ----
const rej = (o, B = B1) => { const r = run(B, o); return r.rejected.map(s => s.why); };
ok('minimum R:R rejects with the reason', rej({ m: Object.assign(L.saMode('scalp'), { minRR: 2 }) }).some(w => /^Low R:R \(1\.\d\d < 2\)/.test(w)));
const wide = sweepBars(); wide[35] = bar(35, 2002.2, 2003, 1986, 2001);
ok('a stop beyond 2× ATR is rejected as too wide', rej({}, wide).some(w => /^SL too wide/.test(w)), rej({}, wide));
const tight = breakBars(2013.2).map((b, k) => k < 20 ? bar(k, 2006, 2014, 1998, 2006) : b);
ok('a stop inside 0.3× ATR is rejected as too tight', rej({ D: D2 }, tight).some(w => /^SL too tight/.test(w)), rej({ D: D2 }, tight));
ok('a live spread above max($0.40, 25% of the stop) rejects the newest setup', rej({ live: { i: 36, spread: 2 } }).some(w => w === 'Spread $2.00 above limit'));
ok('a blocked feed rejects the newest candle with the exact reason', rej({ live: { i: 36, gate: 'Market closed' } }).includes('Market closed'));
{
  const chk = o => { const q = run(B1, o).setups.find(x => x.i === 36); return q && q.checks.find(c => /^Spread/.test(c[0])); };
  const lo = chk({ live: { i: 36, spread: 0.1 } }), hi = chk({ live: { i: 36, spread: 1.4 } });
  ok('the grade\'s spread item uses the live spread on the newest candle (report 2 M-02)', lo && lo[2] === true && hi && hi[2] === false, { lo, hi });
}
ok('grade below the publish grade is rejected', rej({ set: set({ minGrade: 'A' }) }).some(w => /^Grade [BC] \(below A\)/.test(w)));

// ---- position size ----
let z = L.saSize(2004.625, 1998.5, { balance: 10000, risk: 1, contract: 100, lotStep: 0.01, minLot: 0.01 });
ok('position size rounds down to the lot step', close(z.lots, 0.16) && close(z.riskUsd, 100) && !z.below, z);
z = L.saSize(2004.625, 1998.5, { balance: 1000, risk: 0.5, contract: 100, lotStep: 0.01, minLot: 0.01 });
ok('below the minimum lot: the warning flag is set', z.lots === 0 && z.below, z);
// audit D03: the size keeps the lot step's own decimals (0.025 stays 0.025, not 0.03), so the size and its risk agree
{
  const steps = [[0.005, 3], [0.025, 3], [0.125, 3], [0.25, 2], [0.01, 2], [1, 0], [0.0025, 4]];
  const decOk = steps.every(([st, n]) => L.saLotDec(st) === n);
  // $25 risk over a $10 stop at 100 oz a lot = 0.025 lots exactly
  const sz = steps.slice(0, 4).map(([st]) => ({ st, z: L.saSize(2010, 2000, { balance: 2500, risk: 1, contract: 100, lotStep: st, minLot: st }) }));
  const shown = sz.map(({ st, z }) => ({ st, lots: z.lots, text: z.lots.toFixed(L.saLotDec(st)), risk: z.atRisk }));
  ok('lot sizes: the step\'s own decimals (0.005, 0.025, 0.125, 0.25); the size shown is the size computed, and its risk matches it (audit D03)', decOk &&
    shown[0].text === '0.025' && close(shown[0].risk, 25) && shown[1].text === '0.025' && close(shown[1].risk, 25) &&
    shown[2].text === '0.000' && shown[2].lots === 0 && shown[3].text === '0.00' &&
    shown.every(x => close(+x.text, x.lots) && close(x.risk, x.lots * 100 * 10)), shown);
}

// ---- journal: a published setup keeps its levels whatever the candles say later ----
const frozen = { [s1.id]: { id: s1.id, entry: 2004, sl: 1998, tps: [2010, 2020, 2030], tpn: ['x', 'y', 'z'], limit: false, sp: 0.25, score: 70, grade: 'B', checks: [] } };
const sJ = run(B1, { frozen }).setups.find(s => s.id === s1.id) || {};
ok('a journaled setup keeps its recorded entry, SL and targets', sJ.entry === 2004 && sJ.sl === 1998 && sJ.tps.join() === '2010,2020,2030', sJ);
const sR = run(B1, { frozen: { [s1.id]: { id: s1.id, rej: 'Quote stale' } } });
ok('a candidate rejected live stays rejected on later runs', !sR.setups.some(s => s.id === s1.id) && sR.rejected.some(s => s.id === s1.id && s.why === 'Quote stale'));
ok('the newest candle waits for the first live quote (no decision yet)', run(B1, { live: { i: 36, defer: true } }).setups.length === 0 && !run(B1, { live: { i: 36, defer: true } }).rejected.some(s => s.i === 36));

// ---- speed: 720 candles ----
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const W = []; let px = 2400;
for (let k = 0; k < 720; k++) { const o = px; px += (rnd() - 0.5) * 6; const h = Math.max(o, px) + rnd() * 2, l = Math.min(o, px) - rnd() * 2; W.push({ t: T0 + k * SEC, o, h, l, c: px, v: 50, open: false }); }
const agg = (B, n) => { const out = []; for (let k = 0; k + n <= B.length; k += n) { const g = B.slice(k, k + n); out.push({ t: g[0].t, o: g[0].o, h: Math.max(...g.map(b => b.h)), l: Math.min(...g.map(b => b.l)), c: g[n - 1].c, v: 1 }); } return out; };
const big = { m: L.saMode('scalp'), B: W, L: agg(W, 3), X: agg(W, 12), H1: agg(W, 12), H4: agg(W, 48), D: [], set: set(), zc: {} };
L.saRun(big);
const runs = []; for (let k = 0; k < 5; k++) { const t0 = process.hrtime.bigint(); L.saRun(big); runs.push(Number(process.hrtime.bigint() - t0) / 1e6); }
runs.sort((a, b) => a - b);
// the best run measures the code (under 20 ms); the median allows for a busy machine (under 40 ms)
ok('detection and tracking on 720 candles take under 20 ms (best of 5; median under 40 ms)', runs[0] < 20 && runs[2] < 40, { bestMs: +runs[0].toFixed(1), medianMs: +runs[2].toFixed(1) });

// ---- stats: fewer than 30 trades is not a sample ----
const rec = n => Array.from({ length: n }, (_, k) => ({ type: 'A', mode: 'scalp', sess: 'London', t: k, done: true, fill: true, R: k % 3 ? 1.2 : -1, tp1: k % 3 > 0 }));
const st29 = L.saStats(rec(29))[0], st30 = L.saStats(rec(30))[0];
ok('"Insufficient sample" below 30 trades, a sample from 30', st29.enough === false && st30.enough === true && st30.n === 30, { n29: st29.n, n30: st30.n });
ok('stats: TP1 share, average R, profit factor, longest losing run', close(st30.tp1, 20 / 30) && close(st30.avg, (20 * 1.2 - 10) / 30) && close(st30.pf, 24 / 10) && st30.maxRun === 1, st30);
// ---- replay archive times (audit finding 11): the zone applies to naive times only ----
{
  const os = require('node:os'), path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, 'replay/setups.js'), 'utf8');
  const parseCsv = new Function('fs', src.slice(src.indexOf('function zoneOffset('), src.indexOf('function agg(')) + '; return parseCsv;')(fs);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurum-csv-')), f = path.join(dir, 'm5.csv'), unix = Date.parse('2026-11-30T08:10:00Z') / 1000;
  fs.writeFileSync(f, ['2026-11-30T08:00:00Z,100,101,99,100', '2026.11.30 10:05,100,101,99,100', unix + ',100,101,99,100', '2026-07-01 10:00,100,101,99,100', '2026-11-30T09:15:00+01:00,100,101,99,100'].join('\n'));
  const iso = rows => rows.map(x => new Date(x.t * 1000).toISOString().slice(0, 16));
  const fixed = iso(parseCsv(f, 7200)), zoned = iso(parseCsv(f, 0, 'Europe/Athens'));
  fs.rmSync(dir, { recursive: true, force: true });
  ok('replay: Z, explicit offsets and unix times are kept; naive times take the archive offset', fixed.join() === '2026-07-01T08:00,2026-11-30T08:00,2026-11-30T08:05,2026-11-30T08:10,2026-11-30T08:15', fixed);
  ok('replay: an IANA zone follows daylight saving (July 10:00 Athens = 07:00 UTC)', zoned[0] === '2026-07-01T07:00' && zoned[2] === '2026-11-30T08:05', zoned);
}
done();
