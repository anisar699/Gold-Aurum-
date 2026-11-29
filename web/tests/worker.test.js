// The history Worker's pure helpers (worker/history.mjs): parsing biquote, choosing what to write, the API
// shape the page reads back, and query limits.
const { ok, done } = require('./lib/check.js');
const fs = require('node:fs'), path = require('node:path'), env = require('./lib/env.js');
(async () => {
  const H = await import(path.resolve(__dirname, '../../worker/history.mjs'));
  const snap = JSON.parse(fs.readFileSync(env.snapshot, 'utf8'));
  const bar = (iso, o, h, l, c, v, isOpen) => ({ openTime: iso, open: o, high: h, low: l, close: c, tickVolume: v, isOpen });
  const rows = H.parseRows({ bars: [
    bar('2026-11-27T10:15:00Z', 10, 12, 9, 11, 5, false),
    bar('2026-11-27T10:00:00Z', 10, 11, 9, 10.5, 4.6, false),
    bar('2026-11-27T10:15:00Z', 10, 12.5, 9, 11.2, 6, true),    // open duplicate of a closed bar: dropped
    bar('2026-11-27T10:07:00Z', 10, 11, 9, 10, 1, false),       // off the 15m grid
    bar('2026-11-27T10:30:00Z', 10, 9, 9, 10, 1, false),        // high below the close
    bar('2026-11-27T10:45:00Z', 0, 11, 9, 10, 1, false),        // no price
    bar('2026-11-27T11:00:00Z', 10, 11, 9, 10.8, -3, true)
  ] }, '15m');
  ok('parseRows keeps valid grid bars, oldest first, closed over open, volume >= 0 and whole',
    rows.length === 3 && rows.map(r => r.t).join() === [Date.parse('2026-11-27T10:00:00Z'), Date.parse('2026-11-27T10:15:00Z'), Date.parse('2026-11-27T11:00:00Z')].map(x => x / 1000).join() &&
    rows[1].c === 11 && rows[1].open === false && rows[0].v === 5 && rows[2].v === 0 && rows[2].open === true, rows);
  ok('parseRows rejects an unknown timeframe or a bad payload', H.parseRows({ bars: [] }, '2h').length === 0 && H.parseRows(null, '15m').length === 0);

  ok('nothing stored yet: the whole window is written', H.rowsToWrite(rows, null).length === 3);
  ok('only the last stored candle and newer ones are rewritten', H.rowsToWrite(rows, rows[1].t).map(r => r.t).join() === [rows[1].t, rows[2].t].join());
  ok('caught up: nothing older is rewritten', H.rowsToWrite(rows, rows[2].t + 900).length === 0);

  const real = H.parseRows({ bars: snap.candles['15m'] }, '15m');
  const api = H.toBiquote(real, '15m');
  ok('the API answers newest first in biquote\'s shape', api.symbol === 'XAUUSD' && api.interval === '15m' && api.bars.length === real.length &&
    Date.parse(api.bars[0].openTime) > Date.parse(api.bars[1].openTime) && 'tickVolume' in api.bars[0] && 'isOpen' in api.bars[0]);
  const back = H.parseRows(api, '15m');
  ok('stored candles read back exactly as written', JSON.stringify(back) === JSON.stringify(real), { n: real.length });
  ok('every biquote timeframe parses from the fixture', ['1m', '5m', '15m', '30m', '1H', '4H', '1D'].every(k => H.parseRows({ bars: snap.candles[k] }, k.toLowerCase()).length >= 100));

  const q = s => H.readQuery(new URLSearchParams(s));
  ok('query: known timeframe, default and clamped limits', q('tf=15m').limit === 1200 && q('tf=1D').tf === '1d' && q('tf=1h&limit=99999').limit === 5000 && q('tf=1h&limit=0').limit === 1 && q('tf=2h') === null && q('') === null);
  done();
})().catch(e => { console.error(e); process.exit(1); });
