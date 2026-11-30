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

  const asStored = list => new Map(list.map(r => [r.t, { o: r.o, h: r.h, l: r.l, c: r.c, v: r.v, open: r.open ? 1 : 0 }]));
  ok('nothing stored yet: the whole window is written', H.rowsToWrite(rows, new Map(), H.overlapFrom(null, 900)).length === 3);
  ok('caught up: unchanged rows are not rewritten', H.rowsToWrite(rows, asStored(rows), H.overlapFrom(rows[2].t, 900)).length === 0);
  const fixed = rows.map(r => r.t === rows[0].t ? { ...r, c: 10.25 } : r);
  ok('a late correction to a candle before the newest stored one is written (audit finding 7)',
    H.rowsToWrite(fixed, asStored(rows), H.overlapFrom(rows[2].t, 900)).map(r => r.t).join() === String(rows[0].t));
  const missing = asStored(rows); missing.delete(rows[1].t);
  ok('a row published late (missing from the store) is written', H.rowsToWrite(rows, missing, H.overlapFrom(rows[2].t, 900)).map(r => r.t).join() === String(rows[1].t));
  const reopened = rows.map(r => r.t === rows[1].t ? { ...r, open: true, c: 99 } : r);
  ok('a closed stored candle is never reopened by an open provider row', H.rowsToWrite(reopened, asStored(rows), H.overlapFrom(rows[2].t, 900)).length === 0);
  const closing = asStored(rows); closing.get(rows[2].t).open = 1;
  ok('the forming candle stored open is rewritten when it closes', H.rowsToWrite(rows.map(r => ({ ...r, open: false })), closing, H.overlapFrom(rows[2].t, 900)).map(r => r.t).join() === String(rows[2].t));
  ok('the overlap is bounded (96 candles before the newest); the daily repair reaches the whole window',
    H.overlapFrom(1e6, 900) === 1e6 - 96 * 900 && H.overlapFrom(1e6, 900, true) === -Infinity && H.rowsToWrite([{ ...rows[0], t: 1e6 - 97 * 900 }], new Map(), H.overlapFrom(1e6, 900)).length === 0);

  const real = H.parseRows({ bars: snap.candles['15m'] }, '15m');
  const api = H.toBiquote(real, '15m');
  ok('the API answers newest first in biquote\'s shape', api.symbol === 'XAUUSD' && api.interval === '15m' && api.bars.length === real.length &&
    Date.parse(api.bars[0].openTime) > Date.parse(api.bars[1].openTime) && 'tickVolume' in api.bars[0] && 'isOpen' in api.bars[0]);
  const back = H.parseRows(api, '15m');
  ok('stored candles read back exactly as written', JSON.stringify(back) === JSON.stringify(real), { n: real.length });
  ok('every biquote timeframe parses from the fixture', ['1m', '5m', '15m', '30m', '1H', '4H', '1D'].every(k => H.parseRows({ bars: snap.candles[k] }, k.toLowerCase()).length >= 100));

  const q = s => H.readQuery(new URLSearchParams(s));
  ok('query: known timeframe, default and clamped limits', q('tf=15m').limit === 1200 && q('tf=1D').tf === '1d' && q('tf=1h&limit=99999').limit === 5000 && q('tf=1h&limit=0').limit === 1 && q('tf=2h') === null && q('') === null);
  // ---- the D1 statements on SQLite (report 2 L-01): trim keeps exactly KEEP rows; status is one query ----
  let sqlite = null; try { sqlite = require('node:sqlite'); } catch { console.log('SKIP the SQL checks need Node 22.5+ (node:sqlite)'); }
  if (sqlite) {
    const db = new sqlite.DatabaseSync(':memory:');
    db.exec(H.SQL.schema);
    const put = (tf, n, open) => db.prepare(H.SQL.upsert).run(tf, JSON.stringify(Array.from({ length: n }, (_, k) => ({ t: 1e9 + k * 60, o: 1, h: 2, l: 0.5, c: 1.5, v: 3, open: open && k === n - 1 ? 1 : 0 }))));
    put('1m', 25, true); put('5m', 4, false);
    db.prepare(H.SQL.trim).run('1m', 10);
    const n1 = db.prepare("SELECT COUNT(*) AS n, MIN(t) AS lo FROM bars WHERE tf = '1m'").get();
    ok('trim keeps exactly the newest KEEP rows (not KEEP + 1)', n1.n === 10 && n1.lo === 1e9 + 15 * 60, n1);
    db.prepare(H.SQL.trim).run('5m', 10);
    ok('trim leaves a timeframe with fewer rows than KEEP alone', db.prepare("SELECT COUNT(*) AS n FROM bars WHERE tf = '5m'").get().n === 4);
    const rows = db.prepare(H.SQL.status).all().map(r => ({ ...r }));
    ok('status: one grouped query gives every stored timeframe\'s range, rows and open count',
      rows.length === 2 && rows.find(r => r.tf === '1m').rows === 10 && rows.find(r => r.tf === '1m').open === 1 && rows.find(r => r.tf === '5m').open === 0, rows);
  }
  {
    const src = fs.readFileSync(path.resolve(__dirname, '../../worker/index.mjs'), 'utf8');
    ok('biquote requests from the Worker time out (report 2 M-01)', /AbortSignal\.timeout\(FETCH_MS\)/.test(src));
    ok('the empty-store backfill is started once at a time per timeframe', /backfill\.get\(q\.tf\)/.test(src) && /backfill\.set\(q\.tf/.test(src));
    ok('only /api/history and /api/history/status are API paths (exact match)', /url\.pathname === '\/api\/history' \|\| url\.pathname === '\/api\/history\/status'/.test(src) && !/startsWith\('\/api\/history'\)/.test(src));
  }
  done();
})().catch(e => { console.error(e); process.exit(1); });
