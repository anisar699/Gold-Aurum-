// Pure helpers for the candle history kept in D1 (no I/O, so they run under Node tests as well).
// Rows are { t (unix seconds), o, h, l, c, v, open }. The API answers in biquote's own shape, so the page
// parses stored history with the same code it uses for biquote.

export const SYMBOL = 'XAUUSD';
export const TFS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
export const STEP = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
// rows kept per timeframe: 1m about 3.5 trading days, 1H about 7 months, 1D over 5 years
export const KEEP = { '1m': 5000, '5m': 5000, '15m': 5000, '30m': 5000, '1h': 5000, '4h': 3000, '1d': 2000 };

// A biquote OHLC response -> clean rows, oldest first: valid prices, a time on the timeframe's grid, one row
// per time (a closed candle wins over an open one).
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

// Only what is new since the last stored candle needs writing: that candle itself (it may have been open)
// and everything after it. With nothing stored yet, the whole window is written once.
export function rowsToWrite(rows, latestStored) {
  if (latestStored == null || !Number.isFinite(+latestStored)) return rows;
  return rows.filter(r => r.t >= +latestStored);
}

// Stored rows (any order) -> biquote's response shape, newest first, as the page expects.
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
