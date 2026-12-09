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
const found = (B, all = true) => { const I = L.indicators(B, 900), sw = L.swings(B, 4); return { pat: L.chartPatterns(B, sw, I.atr, all), tl: L.trendLines(B, sw, I.atr, all) }; };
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
ok('patterns: an ascending triangle (flat top, rising lows) forming, then broken up by a close beyond the top edge, the target is the widest height from the break',
  asc && asc.state === 'forming' && asc.dir === 1 && asc.brkDir === 0 && asc.lines.length === 2 && ascUp && ascUp.state === 'broken' && ascUp.brkDir === 1 && near(ascUp.height, 7.25) && near(ascUp.target, 117.34), { asc, ascUp });
ok('patterns: a descending triangle forming; a symmetrical triangle (falling highs over rising lows) has no side, here it broke down: a triangle reports whichever way it broke',
  desc && desc.state === 'forming' && desc.dir === -1 && sym && sym.dir === 0 && sym.state === 'broken' && sym.brkDir === -1 && near(sym.target, 99.25), { desc, sym });
const bf = one([100, 100, 100, 112, 109], 'bflag'), bfb = one([100, 100, 112, 109, 116], 'bflag'), rfb = one([120, 120, 108, 111, 104], 'rflag');
ok('patterns: a bull flag is a sharp rise then a shallow pause; broken by a close above the pause, the target is the pole\'s height from the break; the bear flag is its mirror',
  bf && bf.state === 'forming' && bf.target === null && near(bf.key, 112.2) && bfb && bfb.state === 'broken' && near(bfb.height, 12.4) && near(bfb.target, 124.6) && rfb && rfb.dir === -1 && rfb.brkDir === -1 && near(rfb.target, 95.4) && !!bfb.box, { bf, bfb, rfb });
ok('patterns: unequal tops, a dip that is too shallow, and a middle top that is not higher make no double top or head and shoulders',
  !one([100, 100, 110, 100, 112, 95, 94], 'dtop') && !one([100, 100, 110, 109.5, 110.2, 95, 94], 'dtop') && !one([100, 100, 110, 103, 110.2, 104, 110.3, 98, 97], 'hs'));
ok('patterns: a steady staircase up is no pattern (no flag, no top)', found(turns([100, 100, 106, 103, 110, 107, 114, 111, 118])).pat.length === 0);
ok('patterns: a double top that closes above its tops by half an ATR is dropped (the shape failed)', !one([100, 100, 110, 100, 110.2, 112, 114], 'dtop'));
const Bd = turns(dtB), tail = n => { const t0 = Bd[Bd.length - 1].t; return Array.from({ length: n }, (_, k) => ({ t: t0 + (k + 1) * 900, o: 94, h: 94.1, l: 93.9, c: 94, v: 100 })); };
ok('patterns: a broken pattern is shown while its break is at most 30 candles old (candle 37, so up to 67 candles in), then dropped', found(Bd.concat(tail(20))).pat.some(p => p.kind === 'dtop') && !found(Bd.concat(tail(21))).pat.some(p => p.kind === 'dtop'));   // the break is candle 37 of 48
ok('patterns: fewer than 31 candles give no pattern and no trend line', found(Bd.slice(0, 30)).pat.length === 0 && found(Bd.slice(0, 30)).tl.length === 0 && found([]).pat.length === 0);
ok('patterns: the same candles give the same answer twice, and at most 3 are shown unless all are asked for',
  JSON.stringify(found(Bd)) === JSON.stringify(found(Bd)) && L.chartPatterns(Bd, L.swings(Bd, 4), L.indicators(Bd, 900).atr).length <= 3);
const tlU = found(turns([100, 100, 106, 103, 110, 107, 114, 111, 118])).tl;
ok('trend lines: the line through the last two higher lows rises with them; touches count the swing lows on the line; intact while no close is through it',
  tlU.length === 1 && tlU[0].kind === 'up' && tlU[0].state === 'intact' && tlU[0].touches >= 2 && tlU[0].slope > 0 && tlU[0].p1 > tlU[0].p0 && tlU[0].i1 > tlU[0].i0, tlU);
const tlB = found(turns([100, 100, 106, 103, 110, 107, 114, 111, 118, 100, 99])).tl.find(t => t.kind === 'up');
ok('trend lines: a close through the line after its second point breaks it (a drop to 100 here)', tlB && tlB.state === 'broken' && tlB.brk > tlB.i1, tlB);
const tlD = found(turns(mirror([100, 100, 106, 103, 110, 107, 114, 111, 118]))).tl;
ok('trend lines: a falling market gives the down line through lower highs, with a negative slope', tlD.length === 1 && tlD[0].kind === 'down' && tlD[0].slope < 0 && tlD[0].p1 < tlD[0].p0, tlD);
ok('trend lines: two lows less than 8 candles apart make no line',
  found(turns([100, 100, 106, 103, 110, 107, 114, 111, 118], 3)).tl.length === 0 || found(turns([100, 100, 106, 103, 110, 107, 114, 111, 118], 3)).tl.every(t => t.i1 - t.i0 >= 8));
ok('patterns: every pattern has what the chart and the panel need (name, state, points, lines, key line) and a unit-tested constant set',
  [dt, hs, asc, bfb].every(p => p && PAT_KINDS.includes(p.kind) && p.pts.length >= 2 && p.lines.length >= 1 && isFinite(p.key) && isFinite(p.height) && p.start < p.end) &&
  L.PAT_H === 2 && L.PAT_EQ === 0.5 && L.PAT_AGE === 150 && L.PAT_BRK === 30 && L.PAT_FLAG === 0.4 && Object.keys(L.PAT_NAME).join() === PAT_KINDS.join());
done();
