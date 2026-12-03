// Pure helpers for the candle history kept in D1 (no I/O, so they run under Node tests as well).
// Rows are { t (unix seconds), o, h, l, c, v, open }. The API answers in biquote's own shape, so the page
// parses stored history with the same code it uses for biquote.

export const SYMBOL = 'XAUUSD';
export const TFS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
export const STEP = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
// rows kept per timeframe. 5m, 15m, 1h and 4h keep about two years: the archive the setup backtest runs on
// (biquote serves only its newest 1,000 candles, so history older than the first collection cannot be fetched later)
export const KEEP = { '1m': 5000, '5m': 150000, '15m': 50000, '30m': 5000, '1h': 13000, '4h': 4000, '1d': 2000 };

// SQL for D1 (SQLite), kept here so the Node tests run the same statements against SQLite
export const SQL = {
  schema: 'CREATE TABLE IF NOT EXISTS bars (tf TEXT NOT NULL, t INTEGER NOT NULL, o REAL NOT NULL, h REAL NOT NULL, ' +
    'l REAL NOT NULL, c REAL NOT NULL, v INTEGER NOT NULL DEFAULT 0, open INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tf, t)) WITHOUT ROWID',
  // one statement per timeframe: the new rows travel as a single JSON parameter (D1 allows 100 bound values)
  upsert: "INSERT INTO bars (tf, t, o, h, l, c, v, open) SELECT ?1, json_extract(value, '$.t'), json_extract(value, '$.o'), " +
    "json_extract(value, '$.h'), json_extract(value, '$.l'), json_extract(value, '$.c'), json_extract(value, '$.v'), json_extract(value, '$.open') " +
    'FROM json_each(?2) WHERE true ON CONFLICT (tf, t) DO UPDATE SET o = excluded.o, h = excluded.h, l = excluded.l, c = excluded.c, ' +
    'v = excluded.v, open = excluded.open',
  // keep exactly the newest ?2 rows: everything older than the ?2-th newest goes
  trim: 'DELETE FROM bars WHERE tf = ?1 AND t < (SELECT t FROM bars WHERE tf = ?1 ORDER BY t DESC LIMIT 1 OFFSET ?2 - 1)',
  // every timeframe's range in one query (the primary key makes it an index walk)
  status: 'SELECT tf, MIN(t) AS first, MAX(t) AS last, COUNT(*) AS rows, SUM(open) AS open FROM bars GROUP BY tf',
  // the page's usual request (the newest SNAP_N candles of a timeframe) is kept ready as one row, so a visit reads
  // 1 row per timeframe instead of SNAP_N (D1 Free allows 5 million rows read a day)
  snapSchema: 'CREATE TABLE IF NOT EXISTS snap (tf TEXT PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL) WITHOUT ROWID',
  snapGet: 'SELECT at, body FROM snap WHERE tf = ?1',
  // a snapshot never replaces one whose newest candle is later (two writers at once, audit R1: the cron run and a
  // visitor's backfill); ISO times of one format compare as text
  snapPut: `INSERT INTO snap (tf, at, body) VALUES (?1, ?2, ?3) ON CONFLICT (tf) DO UPDATE SET at = excluded.at, body = excluded.body
    WHERE COALESCE(json_extract(excluded.body, '$.bars[0].openTime'), '') >= COALESCE(json_extract(snap.body, '$.bars[0].openTime'), '')`,
  newest: 'SELECT t, o, h, l, c, v, open FROM bars WHERE tf = ?1 ORDER BY t DESC LIMIT ?2'
};
export const SNAP_N = 1200;

// A biquote OHLC response -> clean rows, oldest first: valid prices, a time on the timeframe's grid (a whole number
// of steps since 1970 UTC; the chart applies the same rule, onGrid in web/xau-live.html), one row per time (a closed
// candle wins over an open one).
export function parseRows(payload, tf) {
  const step = STEP[tf];
  if (!step || !payload || !Array.isArray(payload.bars)) return [];
  const byT = new Map();
  for (const b of payload.bars) {
    if (!b || typeof b !== 'object') continue;
    const ms = Date.parse(b.openTime), t = ms / 1000;
    const o = +b.open, h = +b.high, l = +b.low, c = +b.close, v = +b.tickVolume;
    if (!Number.isFinite(t) || t % step !== 0 || !(o > 0 && h > 0 && l > 0 && c > 0)) continue;
    if (h < Math.max(o, c, l) || l > Math.min(o, c, h)) continue;
    const row = { t, o, h, l, c, v: Number.isFinite(v) && v >= 0 ? Math.round(v) : 0, open: b.isOpen === true };
    const had = byT.get(t);
    if (!had || had.open || !row.open) byT.set(t, row);
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

// What a run writes: every provider row from `from` on that the store lacks or holds differently. A run
// reconciles the newest candles plus an overlap before the newest stored one (OVERLAP candles), so a late
// correction or a row published late is picked up; the daily repair run passes from = -Infinity for the whole
// window. A closed stored row is never reopened by an open provider row (weaker data).
//   rows: parseRows output; stored: Map t -> stored row ({ o, h, l, c, v, open }) for t >= from
export const OVERLAP = 96;
export function overlapFrom(latestStored, step, full) {
  if (full || latestStored == null || !Number.isFinite(+latestStored)) return -Infinity;
  return +latestStored - OVERLAP * step;
}
export function rowsToWrite(rows, stored, from) {
  const have = stored instanceof Map ? stored : new Map();
  const lo = from == null ? -Infinity : from;
  return rows.filter(r => {
    if (r.t < lo) return false;
    const s = have.get(r.t);
    if (!s) return true;
    if (r.open && !s.open) return false;
    return s.o !== r.o || s.h !== r.h || s.l !== r.l || s.c !== r.c || s.v !== r.v || !!s.open !== !!r.open;
  });
}

// Stored rows (any order) -> biquote's response shape, newest first, as the page expects.
// is a stored snapshot behind the table's newest row { t, o, h, l, c, open }? (a run that wrote its rows and
// stopped before the snapshot, audit R1)
export function snapBehind(body, top) {
  if (!top) return false;
  let b = null; try { b = JSON.parse(body).bars[0]; } catch {}
  return !b || Date.parse(b.openTime) / 1000 !== top.t || +b.close !== top.c || +b.high !== top.h || +b.low !== top.l || !!b.isOpen !== !!top.open;
}
export function toBiquote(rows, tf) {
  const bars = rows.slice().sort((a, b) => b.t - a.t).map(r => ({
    openTime: new Date(r.t * 1000).toISOString(), open: r.o, high: r.h, low: r.l, close: r.c, tickVolume: r.v, isOpen: !!r.open
  }));
  return { symbol: SYMBOL, interval: tf, source: 'aurum-history', bars };
}

// ?tf=15m&limit=1200 -> a known timeframe and a limit between 1 and 5000 (default 1200), or null.
export function readQuery(params) {
  const tf = String(params.get('tf') || '').toLowerCase();
  if (!TFS.includes(tf)) return null;
  const n = parseInt(params.get('limit') || '1200', 10);
  return { tf, limit: Math.min(5000, Math.max(1, Number.isFinite(n) ? n : 1200)) };
}

// biquote-shape bars -> rows
export function fromBiquote(bars) {
  return (Array.isArray(bars) ? bars : []).map(b => ({ t: Date.parse(b.openTime) / 1000, o: b.open, h: b.high, l: b.low, c: b.close, v: b.tickVolume, open: !!b.isOpen }))
    .filter(r => Number.isFinite(r.t));
}
// the snapshot after a run: the previous one with the rows this run wrote applied, newest n kept (JSON text)
export function mergeSnapshot(prevBody, write, tf, n = SNAP_N) {
  let prev = [];
  try { prev = fromBiquote(JSON.parse(prevBody).bars); } catch { prev = []; }
  const byT = new Map(prev.map(r => [r.t, r]));
  for (const r of write) byT.set(r.t, { t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v, open: !!r.open });
  return JSON.stringify(toBiquote([...byT.values()].sort((a, b) => b.t - a.t).slice(0, n), tf));
}
