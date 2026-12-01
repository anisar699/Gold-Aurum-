// The public performance record: after each cron run the server runs the chart's own setup analyzer
// (worker/engine.gen.mjs, generated from the page) on the stored candles of each mode, and records every setup
// whose signal candle closed after tracking began, with its outcome as the candles unfold. Like the page's
// journal: a published setup keeps its levels and rules, events are only appended, a finished trade is final.
// The record is rule-based and uses the assumed spread ($0.25), the default partial-close split (50/30/20) and
// breakeven after TP1: the same settings every chart starts with. No live spread or market-closed gate (the
// server sees closed candles only).

export const PERF_WINDOW = 500;          // execution candles analysed per run (5m ≈ 42 h, 15m ≈ 5 days)
export const PERF_TYPES = { A: true, B: true, C: true, D: false };
const SNAP_TF = { '5m': '5m', '15m': '15m', '1H': '1h', '4H': '4h', '1D': '1d' };

export const SQL = {
  schema: [
    `CREATE TABLE IF NOT EXISTS perf (
      id TEXT PRIMARY KEY, mode TEXT NOT NULL, type TEXT NOT NULL, d INTEGER NOT NULL, tf TEXT NOT NULL,
      sig INTEGER NOT NULL, entry REAL NOT NULL, sl REAL NOT NULL, tp1 REAL, tp2 REAL, tp3 REAL, grade TEXT,
      status TEXT NOT NULL, r REAL NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, filled INTEGER NOT NULL DEFAULT 0,
      exit_t INTEGER, rec TEXT NOT NULL, updated INTEGER NOT NULL)`,
    'CREATE INDEX IF NOT EXISTS perf_mode_sig ON perf (mode, sig)',
    'CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)'
  ],
  getSetting: 'SELECT v FROM settings WHERE k = ?1',
  putSetting: 'INSERT INTO settings (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = excluded.v',
  snaps: 'SELECT tf, body FROM snap WHERE tf IN (?1, ?2, ?3, ?4, ?5, ?6)',
  open: 'SELECT id, rec FROM perf WHERE mode = ?1 AND sig >= ?2',
  upsert: `INSERT INTO perf (id, mode, type, d, tf, sig, entry, sl, tp1, tp2, tp3, grade, status, r, done, filled, exit_t, rec, updated)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
    ON CONFLICT (id) DO UPDATE SET status = excluded.status, r = excluded.r, done = excluded.done, filled = excluded.filled,
      exit_t = excluded.exit_t, rec = excluded.rec, updated = excluded.updated`,
  list: 'SELECT mode, type, d, tf, sig, entry, sl, tp1, tp2, tp3, grade, status, r, done, filled, exit_t FROM perf WHERE sig >= ?1 ORDER BY sig DESC LIMIT 1000'
};

// candles of one stored snapshot (biquote shape) -> the engine's closed rows, oldest first
export function closedRows(E, tf, body) {
  let bars = [];
  try { bars = JSON.parse(body).bars || []; } catch { bars = []; }
  const B = E.norm(bars.map(E.bqRow)).filter(b => !b.open);
  return tf === '1D' ? E.mergeSundays(B) : B;
}

// a setup into its journal record, merged the way the page's journal merges (saJournal)
export function mergeRecord(E, rec, s) {
  let changed = false;
  if (!rec) { rec = E.saFreeze(s); changed = true; }
  if (rec.done) return { rec, changed };
  const last = rec.ev.reduce((m, x) => Math.max(m, x.t), -Infinity);
  for (const e of s.ev) {
    if (e.t >= last && !rec.ev.some(x => x.k === e.k && x.n === e.n && x.t === e.t)) { rec.ev.push(e); changed = true; }
  }
  if (rec.status !== s.status || rec.R !== s.R || rec.done !== s.done) {
    Object.assign(rec, { status: s.status, R: s.R, done: s.done, tp1: s.tp1, amb: s.amb, gap: s.gap, fill: s.fill != null ? true : null });
    changed = true;
  }
  return { rec, changed };
}
const exitT = rec => { let t = null; for (const e of rec.ev) if (/SL_HIT|BE|TP_HIT|TIMEOUT|EXPIRED|INVALIDATED/.test(e.k)) t = e.t; return rec.done ? t : null; };

export async function perfStart(db, now) {
  const v = await db.prepare(SQL.getSetting).bind('perf_start').first('v');
  if (v != null) return +v;
  await db.prepare(SQL.putSetting).bind('perf_start', String(now)).run();
  return now;
}

// one run for one mode: { analysed, recorded, changed }
export async function trackMode(db, E, modeId, zc, now) {
  const start = await perfStart(db, now);
  const m = E.saMode(modeId), need = [m.ex, m.liq, m.bias, '1H', '4H', '1D'];
  const { results } = await db.prepare(SQL.snaps).bind(...need.map(k => SNAP_TF[k])).all();
  const S = {};
  for (const k of need) { const r = results.find(x => x.tf === SNAP_TF[k]); S[k] = r ? closedRows(E, k, r.body) : []; }
  const B = S[m.ex].slice(-PERF_WINDOW);
  if (B.length < 40) return { analysed: B.length, recorded: 0, changed: 0 };
  const from = B[0].t;
  const frozen = {};
  for (const r of (await db.prepare(SQL.open).bind(modeId, from - 86400).all()).results) { try { frozen[r.id] = JSON.parse(r.rec); } catch {} }
  const set = Object.assign(E.saDefaults(), { types: { ...PERF_TYPES } });
  const L = S[m.liq].filter(b => b.t >= from - 3 * 86400);
  const out = E.saRun({ m, B, L, X: S[m.bias], H1: S['1H'], H4: S['4H'], D: S['1D'], set, frozen, zc });
  const writes = [];
  let recorded = 0;
  for (const s of out.setups) {
    if (!(s.sig >= start)) continue;   // only setups decided after tracking began
    recorded++;
    const { rec, changed } = mergeRecord(E, frozen[s.id] ? JSON.parse(JSON.stringify(frozen[s.id])) : null, s);
    if (!changed) continue;
    writes.push(db.prepare(SQL.upsert).bind(s.id, modeId, s.type, s.d, s.tf, s.sig, rec.entry, rec.sl, rec.tps[0], rec.tps[1], rec.tps[2], rec.grade,
      rec.status, rec.R || 0, rec.done ? 1 : 0, rec.fill ? 1 : 0, exitT(rec), JSON.stringify(rec), now));
  }
  if (writes.length) await db.batch(writes);
  return { analysed: B.length, recorded, changed: writes.length };
}

// the public summary: overall, per mode, per mode and type; recent finished trades (no open setups: those are
// for signed-in users)
function agg(rows) {
  const t = rows.filter(r => r.done && r.filled), n = t.length;
  const win = t.reduce((a, r) => a + Math.max(0, r.r), 0), loss = -t.reduce((a, r) => a + Math.min(0, r.r), 0);
  const tp1 = t.filter(r => /^TP/.test(r.status) || (r.status === 'BE' && r.r > 0)).length;
  return { n, tp1, tp1Rate: n ? tp1 / n : null, totalR: +t.reduce((a, r) => a + r.r, 0).toFixed(2), avgR: n ? +(t.reduce((a, r) => a + r.r, 0) / n).toFixed(3) : null,
    pf: loss ? +(win / loss).toFixed(2) : null, wins: t.filter(r => r.r > 0).length, losses: t.filter(r => r.r < 0).length };
}
export function summary(rows, start, now) {
  const modes = {};
  for (const mode of ['scalp', 'intraday']) {
    const R = rows.filter(r => r.mode === mode), types = {};
    for (const ty of ['A', 'B', 'C']) types[ty] = agg(R.filter(r => r.type === ty));
    modes[mode] = { ...agg(R), types, open: R.filter(r => !r.done).length };
  }
  const recent = rows.filter(r => r.done && r.filled).slice(0, 30).map(r => ({ mode: r.mode, type: r.type, d: r.d, tf: r.tf, sig: r.sig, entry: r.entry, sl: r.sl,
    tp1: r.tp1, grade: r.grade, status: r.status, r: +(+r.r).toFixed(2), exit: r.exit_t }));
  return { start, updated: now, all: agg(rows), modes, recent, settings: { spread: 0.25, split: [50, 30, 20], breakeven: true, types: ['A', 'B', 'C'] } };
}
