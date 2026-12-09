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
done();
