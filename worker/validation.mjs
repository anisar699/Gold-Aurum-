// The setup analyzer's backtest result, published by the admin from the chart's Backtest view (Setups tab). The
// backtest itself runs in the admin's browser (the page's own analyzer over the stored 5m candles or an MT5 export);
// the Worker only stores the summary in D1 settings under "validation" and hands it to signed-in chart pages, which
// then tag each setup type "Validated" or "Unvalidated" per mode and switch the validated types on for new users.
// The pass rule is checked here again, so the tag always means the rule (spec 13.3): in the holdout period, at both
// spreads ($0.20 and $0.30), at least MIN_N filled trades and an average R above zero.
// A record names the data it came from (the candles' fingerprint) and the analyzer rules it ran with; the page counts
// it only for its own rules. Counts that cannot come from the stated range are refused: at least 2,000 candles, no
// more 5-minute candles than the range holds, and no more holdout trades than holdout candles.
export const MIN_N = 200;
const TYPES = ['A', 'B', 'C', 'D'], MODES = ['scalp', 'intraday'];
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const real = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const r3 = x => Math.round(x * 1000) / 1000;

export const passes = r => r.n20 >= MIN_N && r.n30 >= MIN_N && r.exp20 > 0 && r.exp30 > 0;

// admin input -> clean record, or { error }
export function cleanValidation(b, now) {
  if (!b || typeof b !== 'object') return { error: 'Bad backtest result' };
  const source = b.source === 'csv' ? 'csv' : b.source === 'stored' ? 'stored' : null;
  if (!source) return { error: 'Unknown data source' };
  const from = b.from, to = b.to, split = b.split, candles = b.candles;
  if (!int(from, 946684800, now + 86400) || !int(to, from, now + 86400) || !int(split, from, to)) return { error: 'Bad date range' };
  if (!int(candles, 2000, 5e6) || candles > Math.floor((to - from) / 300) + 1) return { error: 'Bad candle count' };
  const data = b.data, rules = b.rules;
  if (typeof data !== 'string' || !/^[0-9a-f]{8}$/.test(data)) return { error: 'Missing data fingerprint' };
  if (typeof rules !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z.\-]{0,31}$/.test(rules)) return { error: 'Missing rules version' };
  const holdout = Math.floor((to - split) / 300) + 1;
  if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > 8) return { error: 'Bad result rows' };
  const rows = [], seen = new Set();
  for (const r of b.rows) {
    if (!r || !TYPES.includes(r.type) || !MODES.includes(r.mode) || seen.has(r.type + r.mode)) return { error: 'Bad result row' };
    seen.add(r.type + r.mode);
    if (!int(r.n20, 0, holdout) || !int(r.n30, 0, holdout) || !real(r.exp20, -50, 50) || !real(r.exp30, -50, 50)) return { error: 'Bad numbers in a result row' };
    const x = { type: r.type, mode: r.mode, n20: r.n20, n30: r.n30, exp20: r3(r.exp20), exp30: r3(r.exp30) };
    x.pass = passes(x);
    rows.push(x);
  }
  const label = String(b.label || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 80);
  return { value: { at: now, source, label, from, to, split, candles, data, rules, rows } };
}

export function parseValidation(text) {
  if (!text) return null;
  try { const v = JSON.parse(text), c = cleanValidation(v, v.at || 0); return c.value ? { ...c.value, at: v.at } : null; } catch { return null; }
}
