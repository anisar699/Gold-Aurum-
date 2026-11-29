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
ok('confluence keeps only the shared part of overlapping zones', conf.length === 1 && conf[0].bot === 3605 && conf[0].top === 3610, conf);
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
done();
