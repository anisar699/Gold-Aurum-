// Market-time rules on the XAUUSD fixture: the Sunday stub is folded into Monday, and pivots / previous
// day and week levels come from the last completed session at different moments of the week.
const fs = require('node:fs'), env = require('./lib/env.js'), { ok, done } = require('./lib/check.js');
const L = require('./audit/load.js')(env.html);
const snap = JSON.parse(fs.readFileSync(env.snapshot, 'utf8'));
const D = L.mergeSundays(L.norm(snap.candles['1D'].map(L.bqRow)));
ok('no Sunday bars left in the daily series', D.every(b => new Date(b.t * 1000).getUTCDay() !== 0));
const mon = D.find(b => b.t === Date.parse('2026-11-23T00:00:00Z') / 1000);
ok('Monday 23 Nov opens at the Sunday open and keeps its low', mon && mon.o === 3570.843 && mon.l === 3558.955, mon);
const r2 = v => Math.round(v * 100) / 100;
const cases = [
  ['Saturday', '2026-11-28T15:00:00Z', { PDH: 3685.43, PDL: 3557.80, P: 3632.43, PWH: 3689.81, PWL: 3426.72 }],
  ['Sunday after the open', '2026-11-29T23:00:00Z', { PDH: 3685.43, PDL: 3557.80, P: 3632.43, PWH: 3689.81, PWL: 3426.72 }],
  ['Monday', '2026-11-30T10:00:00Z', { PDH: 3685.43, PDL: 3557.80, P: 3632.43, PWH: 3689.81, PWL: 3426.72 }],
  ['Friday midday', '2026-11-27T12:00:00Z', { PDH: 3607.36, PDL: 3551.44, P: 3575.66, PWH: 3901.43, PWL: 3502.78 }]
];
for (const [name, iso, want] of cases) {
  const p = L.pivotsFromDaily(D, Date.parse(iso) / 1000, 900), got = {};
  Object.keys(want).forEach(k => got[k] = r2(p[k]));
  ok(name + ': levels from the last completed session', Object.keys(want).every(k => got[k] === want[k]), got);
}
const w = L.pivotsFromDaily(D, Date.parse('2026-11-28T15:00:00Z') / 1000, 900);
ok('Traditional R3/S3 = H + 2(P - L) / L - 2(H - P)', r2(w.R3) === 3834.68 && r2(w.S3) === 3451.81, { R3: r2(w.R3), S3: r2(w.S3) });
ok('pivot period follows the chart: 15m daily, 1H weekly, 1D monthly',
  L.pivotsFromDaily(D, Date.parse('2026-11-28T15:00:00Z') / 1000, 900).mode === 'D' &&
  L.pivotsFromDaily(D, Date.parse('2026-11-28T15:00:00Z') / 1000, 3600).mode === 'W' &&
  L.pivotsFromDaily(D, Date.parse('2026-11-28T15:00:00Z') / 1000, 86400).mode === 'M');

// Multi-timeframe confluence: only overlaps between different timeframes, a third timeframe joins, role from price.
const z = (tf, bot, top) => ({ tf, bot, top, hits: 2 });
const conf = L.overlapZones([[z('15m', 3600, 3610), z('15m', 3700, 3704)], [z('1H', 3605, 3620), z('1H', 3650, 3652)], [z('4H', 3606, 3609)]], 3660);
ok('confluence keeps only the part every timeframe in it shares (a narrower third one narrows it)', conf.length === 1 && conf[0].bot === 3606 && conf[0].top === 3609 && conf[0].mid === 3607.5, conf);
// the chart audit's case (TA3): 15m 3,600–3,610, 1H 3,604–3,612, 4H 3,608–3,615 share only 3,608–3,610
const c3 = L.overlapZones([[z('15m', 3600, 3610)], [z('1H', 3604, 3612)], [z('4H', 3608, 3615)]], 3700);
ok('three timeframes: the confluence is the range all three share, its middle inside each zone',
  c3.length === 1 && c3[0].tfs.join('+') === '15m+1H+4H' && c3[0].bot === 3608 && c3[0].top === 3610 && c3[0].mid === 3609, c3);
const touch = L.overlapZones([[z('15m', 3600, 3610)], [z('1H', 3604, 3612)], [z('4H', 3610, 3615)]], 3700);
ok('a zone that only touches a confluence\'s edge does not join it (the 1H and 4H zones make their own, where they overlap)',
  touch.length === 2 && !touch.some(o => o.tfs.length > 2) && touch.some(o => o.tfs.join('+') === '15m+1H' && o.bot === 3604 && o.top === 3610) &&
  touch.some(o => o.tfs.join('+') === '1H+4H' && o.bot === 3610 && o.top === 3612), touch);
const two = L.overlapZones([[z('15m', 3600, 3610)], [z('1H', 3604, 3612)], [z('4H', 3650, 3660)]], 3700);
ok('where only two timeframes overlap, the confluence names those two and their shared range', two.length === 1 && two[0].tfs.join('+') === '15m+1H' && two[0].bot === 3604 && two[0].top === 3610, two);
ok('a third timeframe on the same area joins it, in timeframe order', conf[0] && conf[0].tfs.join('+') === '15m+1H+4H', conf[0] && conf[0].tfs);
ok('confluence below price is support', conf[0] && conf[0].kind === 'S');
ok('zones of one timeframe never make confluence', L.overlapZones([[z('15m', 1, 5), z('15m', 2, 6)]], 3).length === 0);
const many = L.overlapZones([[1, 2, 3, 4, 5].map(k => z('15m', 3600 + k * 20, 3610 + k * 20)), [1, 2, 3, 4, 5].map(k => z('1H', 3605 + k * 20, 3615 + k * 20))], 3601);
ok('at most four confluence zones, nearest first', many.length === 4 && many[0].mid < many[1].mid, many.map(o => o.mid));

// Level alerts fire once in the direction they were armed.
const lv = [{ p: 3650, dir: 1 }, { p: 3600, dir: -1 }, { p: 3640, dir: 1 }];
ok('price rising to 3645 hits only the 3640 alert armed upwards', JSON.stringify(L.levelHits(lv, 3645)) === '[2]');
ok('price falling to 3599.99 hits the downward alert', JSON.stringify(L.levelHits(lv, 3599.99)) === '[1]');
ok('reaching the level exactly counts', JSON.stringify(L.levelHits(lv, 3650)) === '[0,2]');

// Retry-After: seconds or an HTTP date, 30 s when missing, between 1 s and 5 minutes.
const now = Date.parse('2026-11-29T10:00:00Z');
ok('Retry-After in seconds', L.retryDelay('90', now) === 90000);
ok('Retry-After as an HTTP date', L.retryDelay('Sun, 29 Nov 2026 10:02:00 GMT', now) === 120000);
ok('missing or odd Retry-After waits 30 s', L.retryDelay(null, now) === 30000 && L.retryDelay('soon', now) === 30000);
ok('Retry-After is capped at 5 minutes and at least 1 s', L.retryDelay('3600', now) === 300000 && L.retryDelay('0', now) === 1000);
// Chart audit TA1: two rows for one time in a provider answer: an open copy never replaces a closed one.
const row = (t, c, isOpen) => ({ openTime: new Date(t * 1000).toISOString(), open: 3600, high: 3610, low: 3590, close: c, tickVolume: 5, isOpen });
const dupA = L.norm([row(1796738400, 3605, false), row(1796738400, 3600, true)].map(L.bqRow)), dupB = L.norm([row(1796738400, 3600, true), row(1796738400, 3605, false)].map(L.bqRow));
ok('duplicate rows: the closed copy wins in either order', dupA.length === 1 && dupA[0].c === 3605 && !dupA[0].open && dupB.length === 1 && dupB[0].c === 3605 && !dupB[0].open, { dupA, dupB });

// Chart audit TA6: sessions share the setup analyzer's weekday rule; an Asia range missing candles is partial.
const bar = (t, h, l) => ({ t, o: (h + l) / 2, h, l, c: (h + l) / 2, v: 1 });
const tue = 1796688000;   // Tue 8 Dec 2026 00:00 UTC
const asiaFull = []; for (let k = 0; k < 24; k++) asiaFull.push(bar(tue + k * 900, 3610 + (k === 3 ? 40 : 0), 3600));
const sFull = L.sessions(asiaFull.concat([bar(tue + 6 * 3600, 3612, 3601)]), 900), sCut = L.sessions(asiaFull.slice(1).concat([bar(tue + 6 * 3600, 3612, 3601)]), 900);
const sHole = L.sessions(asiaFull.slice(0, 5).concat(asiaFull.slice(6), [bar(tue + 6 * 3600, 3612, 3601)]), 900), sRun = L.sessions(asiaFull.slice(0, 8), 900);
ok('Asia range: whole when its candles cover 00:00 onward; partial when the first one or one inside is missing; a session still running is not partial',
  sFull.last.partial === false && sFull.last.hi === 3650 && sCut.last.partial === true && sHole.last.partial === true && sRun.last.partial === false, { full: sFull.last, cut: sCut.last, hole: sHole.last, run: sRun.last });
const sat = 1797033600 + 13 * 3600;   // Sat 12 Dec 13:00 UTC
const sw = L.sessions([bar(sat, 1, 0.5), bar(sat + 900, 1, 0.5)], 900);
ok('a Saturday candle is in neither London nor New York (as in the setup analyzer)', !sw.lon[0] && !sw.ny[0] && !sw.asia[0] && L.saSess(sat).lon === false, sw);

// Chart audit TA7: ×n is the larger of the swing points in a zone and its separate tests; both are kept to be shown.
const zB = []; for (let k = 0; k < 60; k++) zB.push(bar(1796688000 + k * 900, 3600 + (k === 20 || k === 40 ? 30 : 0) + (k % 5), 3590 + (k % 5)));
const zSw = L.swings(zB, 4), zZ = L.srZones(zB, zSw, 10, 3595);
const zTop = zZ.find(q => q.kind === 'R');
ok('an S/R zone keeps its two counts (swing points, separate tests) and shows the larger', zTop && zTop.n >= 2 && typeof zTop.tests === 'number' && zTop.hits === Math.max(zTop.n, zTop.tests), zTop && { n: zTop.n, tests: zTop.tests, hits: zTop.hits });
// LBMA fix lines: 10:30 and 15:00 London time on weekdays, with daylight saving; on 1H and lower only.
const day = (y, m, d) => Date.UTC(y, m, d) / 1000;
const dayBars = (t0, sec) => { const out = []; for (let t = t0; t < t0 + 86400; t += sec) out.push(bar(t, 3610, 3600)); return out; };
const iso = t => new Date(t * 1000).toISOString().slice(11, 16);
const winter = day(2026, 11, 8), summer = day(2026, 6, 7);   // Tue 8 Dec (GMT) and Tue 7 Jul (BST)
const fixAt = (B, f) => iso(B[f.i].t) + '+' + Math.round(f.frac * 100) + '%';
const fw = L.lbmaFix(dayBars(winter, 900), 900), fSum = L.lbmaFix(dayBars(summer, 900), 900), fh = L.lbmaFix(dayBars(summer, 3600), 3600);
ok('LBMA fix in winter (London = UTC): 10:30 and 15:00 UTC, on 15m candles that open at those times',
  new Date(summer * 1000).getUTCDay() === 2 && fw.length === 2 && fw[0].name === 'AM' && fw[1].name === 'PM' && fixAt(dayBars(winter, 900), fw[0]) === '10:30+0%' && fixAt(dayBars(winter, 900), fw[1]) === '15:00+0%', fw);
ok('LBMA fix in summer (London = UTC+1): 09:30 and 14:00 UTC, so the lines move with daylight saving', fSum.length === 2 && fixAt(dayBars(summer, 900), fSum[0]) === '09:30+0%' && fixAt(dayBars(summer, 900), fSum[1]) === '14:00+0%', fSum);
ok('on 1H candles the line sits inside the candle that holds the auction (09:30 UTC is half way into the 09:00 candle)', fh.length === 2 && fixAt(dayBars(summer, 3600), fh[0]) === '09:00+50%' && fixAt(dayBars(summer, 3600), fh[1]) === '14:00+0%', fh);
ok('no LBMA fix on a Saturday, and none on 4H or daily candles', L.lbmaFix(dayBars(day(2026, 11, 12), 900), 900).length === 0 && L.lbmaFix(dayBars(winter, 14400), 14400) === null && L.lbmaFix(dayBars(winter, 86400), 86400) === null);
ok('a missing candle leaves out its line (no 10:30 candle, no AM line)', L.lbmaFix(dayBars(winter, 900).filter(b => iso(b.t) !== '10:30'), 900).map(f => f.name).join() === 'PM');

// Market regime: efficiency ratio of the last 20 candles and the ATR's place among the earlier ATRs.
const closes = cs => cs.map((c, k) => ({ t: k * 900, o: c, h: c + 1, l: c - 1, c, v: 1 }));
const walk = steps => { let c = 3600; const o = [c]; steps.forEach(s => { c += s; o.push(c); }); return closes(o); };
const up30 = walk(Array(30).fill(1)), dn30 = walk(Array(30).fill(-1)), zig = walk(Array.from({ length: 30 }, (_, k) => k % 2 ? -1 : 1));
const mix = walk(Array.from({ length: 30 }, (_, k) => k % 5 < 3 ? 1 : -1)), none = Array(31).fill(null);   // 3 up, 2 down in every 5: net 4 in 20 steps
const rUp = L.regime(up30, none), rDn = L.regime(dn30, none), rZig = L.regime(zig, none), rMix = L.regime(mix, none);
ok('regime: a straight climb is trending up (efficiency 1), a straight fall trending down',
  rUp.kind === 'trend' && rUp.dir === 1 && rUp.er === 1 && L.regimeLabel(rUp) === 'Trending up' && L.regimeClass(rUp) === 'pos' &&
  rDn.kind === 'trend' && rDn.dir === -1 && L.regimeLabel(rDn) === 'Trending down' && L.regimeClass(rDn) === 'neg', { rUp, rDn });
ok('regime: up and down in turn is ranging (efficiency 0), 12 up and 8 down in 20 steps is mixed (0.2), no colour for either',
  rZig.kind === 'range' && rZig.er === 0 && L.regimeLabel(rZig) === 'Ranging' && rMix.kind === 'mixed' && Math.abs(rMix.er - 0.2) < 1e-9 && L.regimeLabel(rMix) === 'Mixed' &&
  L.regimeClass(rZig) === '' && L.regimeClass(rMix) === '', { rZig, rMix });
ok('regime: the net move and the distance travelled are reported in dollars; flat candles are ranging, not a division by zero',
  rUp.net === 20 && rUp.path === 20 && rZig.net === 0 && L.regime(closes(Array(30).fill(3600)), none).er === 0 && L.regime(closes(Array(30).fill(3600)), none).kind === 'range');
ok('regime: fewer than 21 candles, or a candle past the end, gives none', L.regime(up30.slice(0, 20), none) === null && L.regime(up30, none, 99) === null && L.regime(up30, none, 19) === null && L.regime(up30, none, 20) !== null);
const atrs = n => Array.from({ length: n }, (_, k) => k % 100 + 1), B200 = closes(Array.from({ length: 200 }, (_, k) => 3600 + (k % 7)));
const aMid = atrs(200); aMid[199] = 50.5; const aHi = atrs(200); aHi[199] = 500; const aLo = atrs(200); aLo[199] = 0.5;
const vMid = L.regime(B200, aMid), vHi = L.regime(B200, aHi), vLo = L.regime(B200, aLo);
ok('regime: volatility is the share of earlier ATRs that are lower: about half is normal, above 80 high, below 20 low',
  vMid.pct === 50 && vMid.vol === 'normal' && vMid.of === 199 && vHi.pct === 100 && vHi.vol === 'high' && vLo.pct === 0 && vLo.vol === 'low', { vMid, vHi, vLo });
const early = L.regime(B200, aMid, 60);
ok('regime: with fewer than 100 earlier ATRs the volatility is left out (no percentile of too few), the trend part still works',
  early.pct === null && early.vol === null && early.of === 60 && early.kind && L.regime(B200, aMid, 99).pct === null && L.regime(B200, aMid, 100).pct !== null, { early });
ok('regime: a missing ATR (the first candles) is skipped, and no ATR array at all still gives the trend part', L.regime(B200, [null, null, ...aMid.slice(2)]).of === 197 && L.regime(B200, null).vol === null && L.regime(B200, null).kind);
// Chart patterns and trend lines: fixed rules on closed candles. The candles walk a zigzag between turning prices,
// so every key line, height and target below is a number worked out by hand.
const PAT_KINDS = ['dtop', 'dbot', 'hs', 'ihs', 'asc', 'desc', 'sym', 'bflag', 'rflag'];
const turns = (prices, per = 8, w = 0.2) => {
  const B = []; let prev = prices[0], t = 1700000000;
  for (let k = 1; k < prices.length; k++) for (let j = 1; j <= per; j++) {
    const c = prices[k - 1] + (prices[k] - prices[k - 1]) * j / per, o = prev;
    B.push({ t, o, h: Math.max(o, c) + w, l: Math.min(o, c) - w, c, v: 100 }); prev = c; t += 900;
  }
  return B;
};
// every shape found (all = true, the default here) and the trend lines the chart shows
const found = (B, all = true) => { const I = L.indicators(B, 900), sw = L.swings(B, 4); return { pat: L.chartPatterns(B, sw, I.atr, all), tl: L.trendLines(B, sw, I.atr) }; };
// closes added after the candles, each opening at the last close
const append = (B, cs, w = 0.2) => { for (const c of cs) { const q = B[B.length - 1], o = q.c; B.push({ t: q.t + 900, o, h: Math.max(o, c) + w, l: Math.min(o, c) - w, c, v: 100 }); } return B; };
const flatTo = (B, n, c) => { for (let k = 0; k < n; k++) { const q = B[B.length - 1]; B.push({ t: q.t + 900, o: c, h: c + 0.1, l: c - 0.1, c, v: 100 }); } return B; };
const kinds = B => found(B).pat.map(p => p.kind + '/' + p.state).join() || 'none';
const one = (prices, kind) => found(turns(prices)).pat.find(p => p.kind === kind);
const near = (a, b) => Math.abs(a - b) < 0.011;
const mirror = prices => prices.map(x => 230 - x);
const dtB = [100, 100, 110, 100, 110.2, 95, 94], dtF = [100, 100, 110, 100, 110.2, 104];
const dt = one(dtB, 'dtop'), dtf = one(dtF, 'dtop'), db = one(mirror(dtB), 'dbot');
ok('patterns: a double top is two equal tops with a dip between them; it breaks on a close below the dip; the target is its height from the break',
  dt && dt.state === 'broken' && dt.dir === -1 && dt.brkDir === -1 && near(dt.key, 99.8) && near(dt.height, 10.5) && near(dt.target, 89.3) && dt.brk === 37 && dt.pts.length === 3, dt);
ok('patterns: the same shape before the break is forming: no break, no target, the dip is the line to watch',
  dtf && dtf.state === 'forming' && dtf.brk === -1 && dtf.brkDir === 0 && dtf.target === null && near(dtf.key, 99.8) && dtf.lines[0].ext === true, dtf);
ok('patterns: a double bottom is the mirror: same rules on negated prices, broken on a close above the rally, target above',
  db && db.state === 'broken' && db.dir === 1 && db.brkDir === 1 && near(db.key, 130.2) && near(db.height, 10.5) && near(db.target, 140.7) && db.brk === dt.brk, db);
const hsB = [100, 100, 110, 103, 118, 104, 110.3, 98, 97], ihsB = mirror(hsB);
const hs = one(hsB, 'hs'), ihs = one(ihsB, 'ihs'), hsf = one([100, 100, 110, 103, 118, 104, 110.3, 106], 'hs');
ok('patterns: head and shoulders is three tops with the middle clearly highest and level shoulders; broken below the neckline, the target is the head\'s height from the break',
  hs && hs.state === 'broken' && hs.dir === -1 && hs.pts.length === 5 && near(hs.height, 14.9) && near(hs.key, 104.55) && near(hs.target, 89.65) && hs.lines.length === 1, hs);
ok('patterns: the inverse head and shoulders is its mirror, broken above the neckline',
  ihs && ihs.state === 'broken' && ihs.dir === 1 && ihs.brkDir === 1 && near(ihs.key, 125.45) && near(ihs.target, 140.35) && ihs.brk === hs.brk, ihs);
ok('patterns: a head and shoulders that has not broken is forming, with the neckline as the key line and no target', hsf && hsf.state === 'forming' && hsf.target === null && near(hsf.key, 104.8), hsf);
const ascB = [100, 100, 110, 101, 110.1, 104.5, 110, 107, 109.8], descB = [120, 120, 110, 119, 110.1, 115.5, 110, 113, 110.2];
const asc = one(ascB, 'asc'), ascUp = one([...ascB, 115], 'asc'), desc = one(descB, 'desc'), sym = one([100, 100, 112, 101, 110, 103, 108.5, 104.5, 107.2, 105.5], 'sym');
ok('patterns: an ascending triangle (flat top, rising lows) forming, then broken up by a close beyond the top edge; the height is measured where both edges have started (candle 39: 110.25 − 104.3), the target is that height from the break',
  asc && asc.state === 'forming' && asc.dir === 1 && asc.brkDir === 0 && asc.lines.length === 2 && ascUp && ascUp.state === 'broken' && ascUp.brkDir === 1 && ascUp.brk === 64 &&
  near(ascUp.height, 5.95) && near(ascUp.key, 110.094) && near(ascUp.target, 116.044), { asc, ascUp });
ok('patterns: a descending triangle forming; a symmetrical triangle (falling highs over rising lows) has no side, here it broke down at candle 71 through its lower edge (105.80): a triangle reports whichever way it broke',
  desc && desc.state === 'forming' && desc.dir === -1 && sym && sym.dir === 0 && sym.state === 'broken' && sym.brkDir === -1 && sym.brk === 71 && near(sym.key, 105.8) && near(sym.height, 5.15) && near(sym.target, 100.65), { desc, sym });
ok('patterns: each triangle edge starts at its own first point (no line drawn back before it), its points are its two highs then its two lows (drawn as two edges, not one path), and the edges stop before they cross',
  [asc, desc, sym, ascUp].every(p => p.lines[0].i0 === p.pts[0].i && p.lines[1].i0 === p.pts[2].i && p.pts[0].i < p.pts[1].i && p.pts[2].i < p.pts[3].i &&
    (p.dir < 0 ? p.lines[0].p1 <= p.lines[1].p1 : p.lines[0].p1 >= p.lines[1].p1) && p.area[1].i === p.lines[0].i1), { asc, desc, sym });
ok('patterns (screenshot review): a triangle is shaded only where both edges have started (from the later first point, candle 39 here, 47 for the symmetrical one), not out past the edge that starts later',
  [asc, desc, sym, ascUp].every(p => p.area.length === 4 && p.area[0].i === Math.max(p.lines[0].i0, p.lines[1].i0) && p.area[3].i === p.area[0].i && p.area[2].i === p.area[1].i) &&
  asc.area[0].i === 39 && near(asc.area[0].p, 110.25) && near(asc.area[3].p, 104.3) && sym.area[0].i === 47, { asc: asc.area, sym: sym.area });
const bf = one([100, 100, 100, 112, 109], 'bflag'), bfb = one([100, 100, 112, 109, 116], 'bflag'), rfb = one([120, 120, 108, 111, 104], 'rflag');
ok('patterns: a bull flag is a sharp rise then a shallow pause; broken by a close above the pause, the target is the pole\'s height from the break; the bear flag is its mirror',
  bf && bf.state === 'forming' && bf.target === null && near(bf.key, 112.2) && bfb && bfb.state === 'broken' && near(bfb.height, 12.4) && near(bfb.target, 124.6) && rfb && rfb.dir === -1 && rfb.brkDir === -1 && near(rfb.target, 95.4) && !!bfb.box, { bf, bfb, rfb });
ok('patterns: a flag\'s pole starts at the last candle on its lowest low (candle 16, where the rise began, not the first of the flat candles before it)', bf.pts[0].i === 16 && bf.start === 16, bf.pts);
// a break that does not follow through: the first close back beyond the shape's other side after the break fails it
const fl = (B, kind) => found(B).pat.find(p => p.kind === kind);
const dtX = fl(append(turns(dtB), [100, 105, 110.1, 110.5]), 'dtop'), dbX = fl(append(turns(mirror(dtB)), [130, 125, 119.9, 119.5]), 'dbot'), dtR = fl(append(turns(dtB), [100, 105, 110.1]), 'dtop');
ok('patterns (screenshot review): a double top that broke down has failed once a close goes back above its higher top (110.4 with the wick): grey, no target; a close just under it is only a retest; the double bottom is the mirror',
  dtX && dtX.state === 'failed' && dtX.brk === 37 && dtX.fail === 51 && near(dtX.far, 110.4) && dtR && dtR.state === 'broken' && dtR.fail === -1 &&
  dbX && dbX.state === 'failed' && dbX.fail === 51 && near(dbX.far, 119.6) && dt.state === 'broken' && dt.fail === -1, { dtX, dtR, dbX });
const hsX = fl(append(turns(hsB), [104, 108, 110.2, 110.6]), 'hs'), hsR = fl(append(turns(hsB), [104, 108, 110.2]), 'hs');
ok('patterns (screenshot review): a head and shoulders that broke down has failed once a close goes back above the right shoulder (110.5), not before',
  hsX && hsX.state === 'failed' && hsX.brk === 51 && hsX.fail === 67 && near(hsX.far, 110.5) && hsR && hsR.state === 'broken' && hsR.fail === -1, { hsX, hsR });
const ascDn = fl(turns([...ascB, 102]), 'asc'), ascX = fl(append(turns([...ascB, 102]), [106, 110, 111]), 'asc'), ascR = fl(append(turns([...ascB, 102]), [106, 109.5]), 'asc'), ascUR = fl(append(turns([...ascB, 115]), [110, 108]), 'asc');
ok('patterns (screenshot review): an ascending triangle that broke down (the live 15m case) has failed once a close goes more than a quarter of an ATR above its top edge where it was at the break (110.20); a close back inside is a retest; one that broke up and came back to 108 stays broken (its lower edge was at 107.96)',
  ascDn && ascDn.state === 'broken' && ascDn.brkDir === -1 && ascDn.brk === 65 && near(ascDn.far, 110.197) && ascX && ascX.state === 'failed' && ascX.fail === 74 && ascX.brk === 65 &&
  ascR && ascR.state === 'broken' && ascR.fail === -1 && ascUR && ascUR.state === 'broken' && ascUR.brkDir === 1 && near(ascUR.far, 107.957) && ascUR.fail === -1, { ascDn, ascX, ascR, ascUR });
const bfX = fl(append(turns([100, 100, 112, 109, 116]), [112, 109, 108.5]), 'bflag'), rfX = fl(append(turns([120, 120, 108, 111, 104]), [108, 111, 111.6]), 'rflag');
ok('patterns (screenshot review): a bull flag that broke up has failed once a close goes back below the pause\'s low (108.8); the bear flag is the mirror (above 111.2)',
  bfX && bfX.state === 'failed' && bfX.brk === 27 && bfX.fail === 34 && near(bfX.far, 108.8) && bfb.fail === -1 && rfX && rfX.state === 'failed' && rfX.fail === 34 && near(rfX.far, 111.2), { bfX, rfX });
ok('patterns (screenshot review): a shape that has not broken cannot fail; failing keeps the break, the key line and the arithmetic target (the chart no longer draws it)',
  [dtf, hsf, asc, desc, bf].every(p => p.fail === -1 && p.state === 'forming') && dtX.key === dt.key && dtX.target === dt.target && dtX.brkDir === dt.brkDir, { dtX });
ok('patterns: unequal tops, a dip that is too shallow, and a middle top that is not higher make no double top or head and shoulders',
  !one([100, 100, 110, 100, 112, 95, 94], 'dtop') && !one([100, 100, 110, 109.5, 110.2, 95, 94], 'dtop') && !one([100, 100, 110, 103, 110.2, 104, 110.3, 98, 97], 'hs'));
ok('patterns: a steady staircase up is no pattern (no flag, no top)', found(turns([100, 100, 106, 103, 110, 107, 114, 111, 118])).pat.length === 0);
ok('patterns: a double top that closes above its tops by half an ATR is dropped (the shape failed)', !one([100, 100, 110, 100, 110.2, 112, 114], 'dtop'));
const Bd = turns(dtB), tail = n => { const t0 = Bd[Bd.length - 1].t; return Array.from({ length: n }, (_, k) => ({ t: t0 + (k + 1) * 900, o: 94, h: 94.1, l: 93.9, c: 94, v: 100 })); };
ok('patterns: a broken pattern is shown while its break is at most 30 candles old (candle 37, so up to 67 candles in), then dropped', found(Bd.concat(tail(20))).pat.some(p => p.kind === 'dtop') && !found(Bd.concat(tail(21))).pat.some(p => p.kind === 'dtop'));   // the break is candle 37 of 48
ok('patterns: fewer than 31 candles give no pattern and no trend line', found(Bd.slice(0, 30)).pat.length === 0 && found(Bd.slice(0, 30)).tl.length === 0 && found([]).pat.length === 0);
ok('patterns: the same candles give the same answer twice, and at most 3 are shown unless all are asked for',
  JSON.stringify(found(Bd)) === JSON.stringify(found(Bd)) && L.chartPatterns(Bd, L.swings(Bd, 4), L.indicators(Bd, 900).atr).length <= 3);
// the two reviews of the first version (December 2026): each finding as a case
{ const B = turns([...ascB, 115, 111, 113]), at = n => found(B.slice(0, n)).pat.find(p => p.kind === 'asc');
  const flip = X => X.map(b => ({ ...b, o: 300 - b.o, h: 300 - b.l, l: 300 - b.h, c: 300 - b.c })), d = found(flip(B.slice(0, 80))).pat.find(p => p.kind === 'desc'), u = at(80);
  ok('patterns (review): a broken triangle stays while its break is at most 30 candles old, though newer swings have formed since (break 64, still there at 94); the mirror gives the same break',
    [65, 75, 80, 88].every(n => (at(n) || {}).brk === 64) && d && u && d.brk === u.brk && near(d.key, 300 - u.key), [65, 75, 80, 88].map(n => (at(n) || {}).brk)); }
{ const B = append(turns(ascB), Array.from({ length: 32 }, (_, i) => 109.8 + 0.01 * (i + 1))), seen = [];
  for (let n = 60; n <= B.length; n++) { const p = found(B.slice(0, n)).pat.find(q => q.kind === 'asc'); seen.push(p ? p.state[0] + (p.lines[0].p1 >= p.lines[1].p1 ? '' : 'x') : '-'); }
  ok('patterns (review): a triangle that narrows to its tip unbroken gets no break there: once its edges are less than half an ATR apart it is dropped, and until then its edges never cross',
    !seen.includes('b') && !seen.some(x => x.includes('x')) && seen[0] === 'f' && seen[seen.length - 1] === '-', seen.join('')); }
{ const B = flatTo(turns([100, 100, 112, 101, 110, 103, 108.5, 104.5, 107.2, 105.6]), 15, 106.02);
  ok('patterns (review): flat candles at a symmetrical triangle\'s tip are no break either way', !found(B).pat.some(p => p.kind === 'sym' && p.state === 'broken'), kinds(B)); }
{ const B = append(turns([100, 100, 110, 100, 125, 106, 116]), [115.5, 115, 114.9, 114.8, ...Array.from({ length: 25 }, (_, i) => 114.9 + i * 0.1)]);
  const C = append(turns([100, 100, 110, 98, 120, 107, 116]), [115.5, 115, 114.5, 114, 113.5, 113.5, 113.5, 113.5, 113.5]);
  ok('patterns (review): a head and shoulders whose neckline is too tilted (troughs more than 35% of the head apart) is no head and shoulders: no break where a rising neckline climbs into the price, no label on lower highs in a fall',
    !found(B).pat.some(p => p.kind === 'hs') && !found(C).pat.some(p => p.kind === 'hs') && !one([100, 100, 117, 106, 123, 96, 112, 105], 'hs'), [kinds(B), kinds(C)]); }
{ const B = turns([100, 100, 110, 104, 118, 103, 110.3, 106]), at = n => found(flatTo(B.slice(), n, 106)).pat.find(p => p.kind === 'hs');
  ok('patterns (review): a head and shoulders gets as long as its own width to break after the right shoulder (candles 15 to 47, so up to candle 79), then it is dropped',
    at(0) && at(0).state === 'forming' && at(24) && at(24).state === 'forming' && !at(25), [!!at(0), !!at(24), !!at(25)]); }
{ const B = turns([100, 100, 110, 100, 110.2, 104]).slice(0, 32); Object.assign(B[31], { c: 99.5, l: 99.3 }); append(B, [101, 102, 102.5, 103, 103.1, 103.2, 103.3, 103.4, 103.5]);
  const p = found(B).pat.find(q => q.kind === 'dtop');
  ok('patterns (review): the second top\'s own candle can break the dip: its close comes after its high', p && p.state === 'broken' && p.brk === 31 && p.end === 31, p); }
{ const B = turns([100, 100, 110, 100, 104, 100, 110.1, 95, 94]), r = found(B).pat;
  ok('patterns (review): a double top with a small bounce inside its dip (a swing high in the lower half) is found; the descending triangle the first tops make, which broke up before the second top, is kept beside it',
    r.some(p => p.kind === 'dtop' && p.state === 'broken' && p.start === 15 && p.end === 47 && p.brk === 53) && r.some(p => p.kind === 'desc' && p.brk === 40) && !r.some(p => p.kind === 'dbot'), kinds(B));
  const raw = L.chartPatterns(B, L.swings(B, 4), L.indicators(B, 900).atr, 'raw');
  ok('patterns (review): all = \'raw\' lists every candidate before the choice of what to show, so a shape left out can be inspected (the double bottom 23–39, the same swings as the triangle, which broke later)',
    raw.some(p => p.kind === 'dbot' && p.start === 23 && p.brk === 43) && raw.length === 3, raw.map(p => p.kind + p.start)); }
{ const top = turns([130, 130, 100, 101, 110, 100, 110.2, 95, 94]), hs = turns([130, 130, 100, 101, 110, 103, 118, 104, 110.3, 98, 97]);
  ok('patterns (review): a top must follow a rise: the same double top and head and shoulders right after a fall from far higher are not labelled; after a rise they are; bottoms likewise',
    kinds(top) === 'none' && kinds(hs) === 'none' && kinds(turns(mirror([130, 130, 100, 101, 110, 100, 110.2, 95, 94]))) === 'none' && kinds(turns(mirror([130, 130, 100, 101, 110, 103, 118, 104, 110.3, 98, 97]))) === 'none' &&
    found(turns([90, 90, 100, 101, 110, 100, 110.2, 95, 94])).pat.some(p => p.kind === 'dtop') && found(turns([90, 90, 100, 110, 103, 118, 104, 110.3, 98, 97])).pat.some(p => p.kind === 'hs'), [kinds(top), kinds(hs)]); }
{ const wick = turns([110, 110, 110, 111]); wick[16].l = 100; append(wick, [110.7, 110.5, 110.55, 110.4, 110.5, 110.4, 110.5, 112, 112.1, 112.2, 112.3, 112.4, 112.5, 112.6]);
  const gap = append(turns([100, 100, 100.1]), [100.2, 100.3, 100.4, 100.5, 111.8, 110.4, 110.2, 110.15, 110.1, 110.05, 110, 110, 112.2, 112.3, 112.4, 112.5, 112.6, 112.7]);
  Object.assign(gap[20], { o: 111.9, h: 112, l: 111.7 }); Object.assign(gap[21], { o: 111.7, h: 111.8 }); gap.slice(20).forEach(b => { b.t += 172800; });
  const spike = []; let t = 1700000000; for (let i = 0; i < 20; i++) { spike.push({ t, o: 100, h: 100.3, l: 99.7, c: 100, v: 1 }); t += 900; }
  spike.push({ t, o: 100, h: 112.2, l: 100, c: 112, v: 1 }); t += 900; for (let i = 0; i < 10; i++) { const c = 111.5 - i * 0.1; spike.push({ t, o: c + 0.05, h: c + 0.2, l: c - 0.2, c, v: 1 }); t += 900; }
  ok('patterns (review): no flag from a pole that is one long wick (closes barely moved), one gap between sessions, or one spike candle: the rise is measured in closes and no candle makes more than half of it',
    kinds(wick) === 'none' && !found(gap).pat.some(p => /flag/.test(p.kind)) && !found(spike).pat.some(p => /flag/.test(p.kind)), [kinds(wick), kinds(gap), kinds(spike)]); }
{ const deep = turns([100, 100, 100, 109]).slice(0, 24); Object.assign(deep[23], { o: 108.8, h: 112, l: 108.6, c: 109 }); append(deep, [108.6, 108.4, 108.5, 108.2, 108.3, 108.1, 109.3, 110.5, 111]); deep[25].l = 106.5;
  const long = append(turns([100, 100, 100, 112]), [110, ...Array(30).fill(109.2)]), lf = kinds(long), lb = kinds(append(long, [113]));
  const ok30 = append(turns([100, 100, 100, 112]), [110, ...Array(29).fill(109.2)]), f30 = found(ok30).pat.find(p => p.kind === 'bflag'), b30 = found(append(ok30.slice(), [113])).pat.find(p => p.kind === 'bflag');
  ok('patterns (review): no flag whose pause dips more than 40% of the pole (a 45% wick counts), or lasts 31 candles; a 30-candle pause is still a flag and breaks on the next candle',
    !/flag/.test(kinds(deep)) && !/flag/.test(lf) && !/flag/.test(lb) && f30 && f30.state === 'forming' && f30.box.i1 - f30.box.i0 === 29 && b30 && b30.state === 'broken' && b30.brk === f30.box.i1 + 1, [kinds(deep), lf, lb, f30 && f30.box, b30 && b30.brk]); }
{ const B = turns([100, 100, 100, 100, 112]), seen = [];
  for (const c of [110.2, 109.9, 109.6, 109.4, 109.2, 109.5, 111.5, 114]) { append(B, [c]); const p = found(B).pat.find(q => q.kind === 'bflag'); seen.push(p ? p.state : '-'); }
  ok('patterns (review): a flag whose pause dips and then climbs back inside the box is not dropped before its break: the drift test is the slope of its first 6 closes, not the last close',
    seen.slice(5).join() === 'forming,forming,broken', seen.join()); }
{ const B = turns([100, 100, 92, 81, 80, 72, 61, 49, 59, 53, 59, 46]).slice(0, 84), r = found(B).pat;
  ok('patterns (review): shapes built from different swings are all kept however they overlap in time (a bear flag forming over 35–83 and a triangle inside it that broke at 82)',
    r.some(p => p.kind === 'rflag' && p.state === 'forming') && r.some(p => p.kind === 'asc' && p.brk === 82), kinds(B)); }
{ const B = turns([100, 100, 110, 101, 110, 104, 110.39, 107.5, 109.8]);
  ok('patterns (review): a flat edge is judged by its two points themselves (highs 0.39 apart are flat), not by its slope stretched over the whole triangle', found(B).pat.some(p => p.kind === 'asc'), kinds(B)); }
// which shapes are shown: patPick on hand-made shapes (only the fields it reads)
{ const S = (kind, start, end, brk, ptsI, gone) => ({ kind, start, end, brk, gone, pts: ptsI.map(i => ({ i, p: 0 })) }), ks = r => r.map(p => p.kind + p.start).join();
  ok('patterns (selection): two readings of the same swings (two defining points in common) are listed once, the longer while neither broke; shapes that share one swing are both kept',
    ks(L.patPick([S('desc', 15, 39, -1, [15, 23, 31, 39]), S('dbot', 23, 39, -1, [23, 31, 39])], 60, true)) === 'desc15' &&
    ks(L.patPick([S('desc', 15, 39, -1, [15, 23, 31, 39]), S('dtop', 39, 70, -1, [39, 55, 70])], 80, true)) === 'dtop39,desc15');
  ok('patterns (selection): of two rival readings the one that broke first stays (a later break of the other does not replace it); on the same candle, the one seen first',
    ks(L.patPick([S('hs', 10, 50, 60, [10, 20, 30, 40, 50]), S('sym', 30, 50, 55, [30, 40, 50, 45])], 70, true)) === 'sym30' &&
    ks(L.patPick([S('hs', 10, 50, 55, [10, 20, 30, 40, 50]), S('sym', 30, 49, 55, [30, 40, 49, 45])], 70, true)) === 'sym30');
  ok('patterns (selection): a shape whose last point came after the other\'s break is a later shape, not a rival: both are kept',
    ks(L.patPick([S('desc', 15, 39, 40, [15, 23, 31, 39]), S('dtop', 15, 47, 53, [15, 23, 47])], 60, true)) === 'dtop15,desc15');
  ok('patterns (selection): of two of one kind that overlap in time only the later stays; one that expired unbroken (gone 1) keeps that place and is then left out, so the older one does not come back; one never seen (gone 2) is ignored',
    ks(L.patPick([S('asc', 10, 40, 45, [10, 20, 30, 40]), S('asc', 30, 60, -1, [30, 50, 52, 60])], 70, true)) === 'asc30' &&
    ks(L.patPick([S('asc', 10, 40, 45, [10, 20, 30, 40]), S('asc', 30, 60, -1, [30, 50, 52, 60], 1)], 70, true)) === '' &&
    ks(L.patPick([S('asc', 10, 40, 45, [10, 20, 30, 40]), S('asc', 30, 60, -1, [30, 50, 52, 60], 2)], 70, true)) === 'asc10');
  ok('patterns (selection): a reading that lost to a rival still keeps an older forming shape of its kind from coming back, but never hides the shape that beat it, nor an older broken one unless it was itself on show first',
    ks(L.patPick([S('dtop', 15, 31, -1, [15, 23, 31]), S('dtop', 31, 47, -1, [31, 39, 47]), S('asc', 31, 55, -1, [31, 47, 39, 55])], 70, true)) === 'asc31' &&
    ks(L.patPick([S('sym', 813, 851, -1, [813, 835, 823, 851]), S('sym', 823, 855, -1, [835, 855, 823, 851])], 860, true)) === 'sym813' &&
    ks(L.patPick([S('dtop', 10, 30, 35, [10, 20, 30]), S('dtop', 30, 50, -1, [30, 40, 50]), S('asc', 28, 50, -1, [30, 50, 28, 45])], 55, true)) === 'asc28,dtop10' &&
    ks(L.patPick([S('dtop', 10, 30, 35, [10, 20, 30]), S('dtop', 30, 50, -1, [30, 40, 50]), S('asc', 30, 52, -1, [30, 50, 40, 52])], 58, true)) === 'asc30');
  ok('patterns (selection): a forming shape is shown while its last point is at most 150 candles old; a broken one for 30 candles after a break that came within 150 candles; latest first, three at most',
    ks(L.patPick([S('dtop', 0, 40, -1, [0, 20, 40])], 190, true)) === 'dtop0' && ks(L.patPick([S('dtop', 0, 40, -1, [0, 20, 40])], 191, true)) === '' &&
    ks(L.patPick([S('dtop', 0, 40, 100, [0, 20, 40])], 130, true)) === 'dtop0' && ks(L.patPick([S('dtop', 0, 40, 100, [0, 20, 40])], 131, true)) === '' && ks(L.patPick([S('dtop', 0, 40, 191, [0, 20, 40])], 200, true)) === '' &&
    ks(L.patPick([S('dtop', 0, 40, -1, [0, 20, 40]), S('asc', 50, 80, -1, [50, 60, 70, 80]), S('bflag', 90, 100, -1, [90, 95]), S('hs', 100, 130, -1, [100, 110, 120, 125, 130])], 140)) === 'hs100,bflag90,asc50'); }
const tlU = found(turns([100, 100, 106, 103, 110, 107, 114, 111, 118])).tl;
ok('trend lines: the line through two higher lows rises with them; here the lows at candles 23, 39 and 55 lie on one line, so the line from 23 to 55 with 3 touches; intact while no close is through it',
  tlU.length === 1 && tlU[0].kind === 'up' && tlU[0].state === 'intact' && tlU[0].i0 === 23 && tlU[0].i1 === 55 && tlU[0].touches === 3 && near(tlU[0].slope, 0.25) && tlU[0].p1 > tlU[0].p0, tlU);
const tlB = found(turns([100, 100, 106, 103, 110, 107, 114, 111, 118, 100, 99])).tl.find(t => t.kind === 'up');
ok('trend lines: a close through the line after its second point breaks it (a drop to 100 here)', tlB && tlB.state === 'broken' && tlB.brk > tlB.i1, tlB);
const tlD = found(turns(mirror([100, 100, 106, 103, 110, 107, 114, 111, 118]))).tl;
ok('trend lines: a falling market gives the down line through lower highs, with a negative slope', tlD.length === 1 && tlD[0].kind === 'down' && tlD[0].slope < 0 && tlD[0].p1 < tlD[0].p0, tlD);
ok('trend lines: two lows less than 8 candles apart make no line', found(turns([100, 100, 106, 103, 110, 107, 114, 111, 118], 3)).tl.length === 0);
{ const B = turns([100, 100, 106, 101, 111, 105, 112, 105, 114]), t1 = found(B).tl.filter(t => t.kind === 'up');
  const more = turns([100, 100, 106, 103, 110, 107, 114, 111, 124, 119, 125, 121, 121.5]), t2 = found(more).tl.filter(t => t.kind === 'up');
  ok('trend lines (review): the pair need not be neighbours: with lows at 23, 39 and 55 the line 23→55 holds while 23→39 broke, and that intact line is shown',
    t1.length === 1 && t1[0].i0 === 23 && t1[0].i1 === 55 && t1[0].state === 'intact', t1);
  ok('trend lines (review): when the newest line broke while an older one holds, both are shown: the intact one and the one that broke',
    t2.length === 2 && t2[0].state === 'intact' && t2[0].i1 === 55 && t2[1].state === 'broken' && t2[1].i0 === 71 && t2[1].i1 === 87 && t2[1].brk === 95, t2); }
{ const B = append(turns([100, 100, 106, 103, 110, 107, 114, 111, 118]), [115, 113, 111.5, 111.3, 115.6, 115.8, 116, 116.2, 116.4, 115.45, 115.6, 116.2, 116.5, 117, 117.4, 118, 118.5, 119, 119.6]);
  const at = n => { const X = B.slice(0, n), sw = L.swings(X, 4); return L.trendLines(X, sw, L.indicators(X, 900).atr, true).find(t => t.kind === 'up' && t.i0 === 39 && t.i1 === 55); }, e = at(73), l = at(B.length);
  const st = turns([100, 100, 106, 103, 110, 107, 114, 111, 118]), sw = L.swings(st, 4), atr = L.indicators(st, 900).atr;
  ok('trend lines (review): a broken line keeps the touches it had when it broke (a low on the line after the break is a retest, not a touch); all = true lists every candidate line, the chart the one it shows',
    e && l && e.brk === 65 && l.brk === 65 && e.touches === 2 && l.touches === 2 &&
    L.trendLines(st, sw, atr, true).map(t => t.i0 + '-' + t.i1).join() === '39-55,23-55,23-39' && L.trendLines(st, sw, atr).map(t => t.i0 + '-' + t.i1).join() === '23-55', [e, l]); }
// every prefix of the recorded fixture, candle by candle as the chart sees them: what is shown never jumps back in time
{ const SEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1H': 3600, '4H': 14400, '1D': 86400 }, bad = [];
  const pos = p => p.brk >= 0 ? p.brk : p.end, id = p => p.kind + ':' + p.start, onShow = new Set(), hidden = new Set();
  let calls = 0;
  for (const tf of Object.keys(snap.candles)) {
    let B = L.norm(snap.candles[tf].map(L.bqRow)); if (tf === '1D') B = L.mergeSundays(B);
    const I = L.indicators(B, SEC[tf] || 900), w = tf === '1D' ? 3 : 4; let prev = null;
    for (let n = 31; n <= B.length; n++) {
      const X = B.slice(0, n), atr = I.atr.slice(0, n), sw = L.swings(X, w), last = n - 1, pats = L.chartPatterns(X, sw, atr, true), tls = L.trendLines(X, sw, atr); calls++;
      if (L.chartPatterns(X, sw, atr).length > 3 || ['up', 'down'].some(k => tls.filter(t => t.kind === k).length > 2)) bad.push(tf + n + ' too many');
      for (const p of pats) {
        const nums = [p.key, p.height, p.target === null ? 0 : p.target, ...p.pts.flatMap(q => [q.i, q.p]), ...p.lines.flatMap(l => [l.i0, l.p0, l.i1, l.p1])];
        if (!nums.every(Number.isFinite) || p.start >= p.end || p.end > last || (p.brk >= 0 && (p.brk < p.end || p.brk > last)) || (p.state !== 'forming') !== (p.brk >= 0) || (p.state === 'failed') !== (p.fail > p.brk && p.fail <= last) || (p.state === 'failed' && !Number.isFinite(p.far)) || 'gone' in p) bad.push(tf + n + ' numbers ' + id(p));
        if (p.target != null && (p.brkDir > 0 ? p.target <= p.key : p.target >= p.key)) bad.push(tf + n + ' target side ' + id(p));
      }
      if (prev) {
        for (const q of prev.pats) {
          const m = pats.find(p => p.kind === q.kind && p.start === q.start && (p.end === q.end || /flag/.test(p.kind)));
          if (m && q.brk >= 0 && (m.brk !== q.brk || Math.abs(m.key - q.key) > 1e-9)) bad.push(tf + n + ' break moved ' + id(q));
          if (m && q.fail >= 0 && m.fail !== q.fail) bad.push(tf + n + ' failure moved or undone ' + id(q));
          if (!m && q.brk >= 0 && last - q.brk <= 30 && !pats.some(p => p.kind === q.kind && p.start <= q.end && q.start <= p.end && pos(p) >= pos(q))) bad.push(tf + n + ' broken shape vanished ' + id(q));
        }
        for (const p of pats) if (p.brk >= 0 && p.brk !== last && last > p.end + w + 1 && !prev.pats.some(q => q.kind === p.kind && q.start === p.start)) bad.push(tf + n + ' appeared already broken ' + id(p));
        for (const t of tls) { const was = prev.tls.find(q => q.kind === t.kind && q.i0 === t.i0 && q.i1 === t.i1); if (was && was.brk >= 0 && (t.brk !== was.brk || (t.touches !== was.touches && last - t.brk > w + 1))) bad.push(tf + n + ' line break moved ' + t.kind + t.i0); }
      }
      for (const p of L.chartPatterns(X, sw, atr)) { const k = tf + p.kind + ':' + p.start + (/flag/.test(p.kind) ? '' : '-' + p.end); if (hidden.has(k)) bad.push(tf + n + ' shown again ' + k); onShow.add(k); }
      for (const k of [...onShow]) if (k.startsWith(tf) && !L.chartPatterns(X, sw, atr).some(p => k === tf + p.kind + ':' + p.start + (/flag/.test(p.kind) ? '' : '-' + p.end))) { onShow.delete(k); hidden.add(k); }
      prev = { pats, tls };
    }
  }
  ok('patterns: on every prefix of the recorded fixture (' + calls + ' of them) the numbers are sound, a break never moves, a broken shape is not dropped before its 30 candles (unless a later one of its kind replaced it), none appears already broken long after its break, none comes back once hidden, and a broken line keeps its break, and its touches once a swing before the break can no longer be confirmed late',
    calls > 1400 && bad.length === 0, bad.slice(0, 8)); }
ok('patterns: every pattern has what the chart and the panel need (name, state, points, lines, key line) and a unit-tested constant set',
  [dt, hs, asc, bfb].every(p => p && PAT_KINDS.includes(p.kind) && p.pts.length >= 2 && p.lines.length >= 1 && isFinite(p.key) && isFinite(p.height) && p.start < p.end) &&
  L.PAT_H === 2 && L.PAT_EQ === 0.5 && L.PAT_AGE === 150 && L.PAT_BRK === 30 && L.PAT_FLAG === 0.4 && Object.keys(L.PAT_NAME).join() === PAT_KINDS.join());
// swing marks on the chart (chart review 10 Dec 2026): each swing against the last six of its kind, not only the one
// before it, so a high under the recent top is LH even when the high just before it was lower still
{ const H = (i, p) => ({ i, type: 'H', p }), Lo = (i, p) => ({ i, type: 'L', p });
  const sw = [H(1, 100), Lo(3, 90), H(5, 110), Lo(7, 95), H(9, 104), Lo(11, 88), H(13, 107), Lo(13, 92), H(15, 110), H(17, 115), Lo(19, 88)];
  const m = L.swingMarks(sw);
  ok('swing marks: HH tops the last six highs, LH stays under the recent top even after a lower high, EH/EL level with it, both marks on an outside bar',
    m.join() === ',,HH,HL,LH,LL,LH,HL,EH,HH,EL', m); }
// fair value gaps (chart review 10 Dec 2026): a gap price has not reached stays when the ATR grows past it, one price
// has trimmed goes once under 0.15 of the ATR it formed with
{ const bar = (i, o, h, l, c) => ({ t: i * 60, o, h, l, c, v: 1 });
  const B = [bar(0, 100, 101, 99, 100.5), bar(1, 100.5, 104, 100.5, 103.8), bar(2, 104, 106, 103, 105)];   // gap 101–103
  for (let i = 3; i < 12; i++) B.push(bar(i, 105, 106, 104, 105));
  const atr = B.map(() => 2);
  const keep = L.fvgs(B, atr.map((a, i) => i < 5 ? 2 : 40), 60);   // ATR jumps to 40: 0.15 × 40 = 6, more than the 2-dollar gap
  const C2 = B.slice(); C2.push(bar(12, 105, 105.5, 102.85, 105));   // price trims the gap to 101–102.85: 1.85 > 0.3 stays
  const trimmed = L.fvgs(C2, C2.map(() => 2), 60);
  const C3 = B.slice(); C3.push(bar(12, 105, 105.5, 101.2, 105));   // trimmed to 0.2 < 0.15 × 2: a sliver, gone
  const sliver = L.fvgs(C3, C3.map(() => 2), 60);
  ok('fair value gaps: an untouched gap stays as the ATR grows, a trimmed one goes once a sliver of the ATR it formed with',
    keep.length === 1 && keep[0].filled === 0 && trimmed.length === 1 && Math.abs(trimmed[0].top - 102.85) < 1e-9 && sliver.length === 0,
    { keep, trimmed: trimmed.map(g => [g.bot, g.top]), sliver: sliver.length }); }
done();
