// Push alerts: the chart's alerts reach the signed-in device while the app is closed. The page sends its armed
// alerts with its push subscription (POST /api/push); a cron run every minute checks them and posts a Web Push
// message (webpush.mjs) to the device:
//   - price levels: the first minute candle that trades at or beyond a level after it was armed (its high for a level
//     above the price at arming, its low for one below). A level fires once and is then removed, as on the page.
//   - new BOS / CHoCH and new sweeps on the chart's timeframe: closed candles only, found by the page's own structure
//     rules (engine.gen.mjs, generated from the chart page).
// One device per account: a subscription belongs to the session that made it (users.sid), so it stops as soon as the
// account signs in elsewhere, signs out, expires or is disabled (the row is deleted on the next run).
// Pure functions (no I/O) so the Node tests run them; the Worker supplies the database, the candles and the sender.
import * as E from './engine.gen.mjs';

export const TF_SEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1H': 3600, '4H': 14400, '1D': 86400 };
export const TF_BQ = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1H': '1h', '4H': '4h', '1D': '1d' };
export const MAX_LEVELS = 24;     // as on the page
const MAX_FIRED = 12;             // the newest pushes kept for the page's alert log
const MAX_PER_RUN = 4;            // a device gets at most this many messages a minute
const STALE = 600;                // no new minute candle for 10 minutes: market closed or feed down, nothing is checked

export const SQL = {
  schema: [`CREATE TABLE IF NOT EXISTS push (uid INTEGER PRIMARY KEY, sid TEXT NOT NULL, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL,
    auth TEXT NOT NULL, alerts TEXT NOT NULL, state TEXT NOT NULL DEFAULT '{}', fired TEXT NOT NULL DEFAULT '[]', at INTEGER NOT NULL,
    sent INTEGER, fails INTEGER NOT NULL DEFAULT 0)`],
  get: 'SELECT endpoint, alerts, fired, at FROM push WHERE uid = ?1 AND sid = ?2',
  // a new subscription (or a new device) starts with fresh cursors; the same one keeps them
  put: `INSERT INTO push (uid, sid, endpoint, p256dh, auth, alerts, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
    ON CONFLICT (uid) DO UPDATE SET state = CASE WHEN push.endpoint = excluded.endpoint AND push.sid = excluded.sid THEN push.state ELSE '{}' END,
      fired = CASE WHEN push.sid = excluded.sid THEN push.fired ELSE '[]' END,
      sid = excluded.sid, endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth, alerts = excluded.alerts, at = excluded.at, fails = 0`,
  // the browser renewed its subscription (the service worker's pushsubscriptionchange): same alerts, new address
  renew: 'UPDATE push SET endpoint = ?3, p256dh = ?4, auth = ?5, fails = 0 WHERE uid = ?1 AND sid = ?2',
  del: 'DELETE FROM push WHERE uid = ?1',
  // the cron run's list, with what decides whether the session that subscribed is still the account's session
  all: `SELECT p.uid, p.sid, p.endpoint, p.p256dh, p.auth, p.alerts, p.state, p.fired, p.at, p.fails,
    u.sid AS usid, u.sid_at, u.disabled, u.expires FROM push p LEFT JOIN users u ON u.id = p.uid`,
  // the alerts are written back only if the page has not changed them meanwhile; cursors and the log always
  saveAlerts: 'UPDATE push SET alerts = ?2 WHERE uid = ?1 AND at = ?3',
  saveState: 'UPDATE push SET state = ?2, fired = ?3, sent = COALESCE(?4, sent), fails = ?5 WHERE uid = ?1',
  gone: 'DELETE FROM push WHERE uid = ?1 AND endpoint = ?2'
};

// ------------------------------------------------------------------------------------------------ input ------------
const validTz = tz => { try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return true; } catch { return false; } };
// the page's alerts -> what is kept (null when the shape is wrong)
export function cleanAlerts(a, nowMs = Date.now()) {
  if (!a || typeof a !== 'object') return null;
  const levels = (Array.isArray(a.levels) ? a.levels : []).filter(x => x && typeof x.p === 'number' && isFinite(x.p) && x.p > 0 && x.p < 1e6 && (x.dir === 1 || x.dir === -1))
    .slice(-MAX_LEVELS).map(x => ({ p: Math.round(x.p * 100) / 100, dir: x.dir, name: String(x.name || 'Level').replace(/[\u0000-\u001f]/g, ' ').slice(0, 60),
      at: typeof x.at === 'number' && isFinite(x.at) && x.at > 0 && x.at <= nowMs + 60000 ? Math.floor(x.at) : nowMs }));
  const tf = Object.prototype.hasOwnProperty.call(TF_SEC, a.tf) ? a.tf : '15m';
  const tz = typeof a.tz === 'string' && a.tz.length <= 64 && /^[A-Za-z0-9_+\-/]+$/.test(a.tz) && validTz(a.tz) ? a.tz : 'UTC';
  return { levels, bos: a.bos === true, sweep: a.sweep === true, tf, tz };
}
export const armed = a => !!(a && (a.levels.length || a.bos || a.sweep));
const parse = (s, d) => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : d; } catch { return d; } };

// ------------------------------------------------------------------------------------------------ candles ----------
// a provider answer -> bars on the chart's terms (the page's own parsing; daily bars fold Sunday into Monday)
export function prepBars(tf, payload) {
  const sec = TF_SEC[tf], rows = payload && Array.isArray(payload.bars) ? payload.bars : [];
  const B = E.norm(rows.map(E.bqRow)).filter(b => b.t % sec === 0);
  return tf === '1D' ? E.mergeSundays(B) : B;
}
// closed candles only: a trailing candle the provider still marks open is left out
export function closedBars(B) { let n = B.length; while (n && B[n - 1].open) n--; return B.slice(0, n); }

// ------------------------------------------------------------------------------------------------ wording ----------
const NF = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmt = p => NF.format(p);
const fmts = new Map();
export function when(sec, tz, tf) {
  if (tf === '1D') return new Date(sec * 1000).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' });
  let f = fmts.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }); if (fmts.size > 50) fmts.clear(); fmts.set(tz, f); }
  return f.format(new Date(sec * 1000));
}
// the title is the page's own (its notification tag is built from it, so the same alert shown by an open page and by
// a push replaces one notification instead of adding a second)
const msg = (title, body, at, lv) => ({ t: title, b: body, tag: 'xauusd-' + title, at: at * 1000, ...(lv ? { lv } : {}) });

// ------------------------------------------------------------------------------------------------ checks -----------
// levels against minute candles (oldest first, the forming one included): a candle that starts after the minute the
// level was armed in and reaches it. Returns the messages and the levels left armed.
export function checkLevels(alerts, M) {
  const out = [], keep = [];
  for (const x of alerts.levels) {
    const from = Math.floor(x.at / 60000) * 60;
    const c = M.find(b => b.t > from && (x.dir === 1 ? b.h >= x.p : b.l <= x.p));
    if (!c) { keep.push(x); continue; }
    out.push(msg(x.name + ' reached', 'XAU/USD ' + (x.dir === 1 ? 'rose to ' : 'fell to ') + fmt(x.p) + ' · ' + (x.dir === 1 ? 'high ' + fmt(c.h) : 'low ' + fmt(c.l)) +
      ' in the minute from ' + when(c.t, alerts.tz, '1m'), c.t, { p: x.p, dir: x.dir }));
  }
  return { msgs: out, levels: keep };
}
// what the page draws for one timeframe: its structure breaks and sweeps on closed candles
export function structureOf(tf, B) {
  const sec = TF_SEC[tf], Bc = closedBars(B), sn = sec >= 86400 ? 3 : 4;
  const sw = E.swings(Bc, sn), st = E.structure(Bc, sw, sn), swp = E.sweeps(Bc, sw, sn);
  return { tf, sec, B: Bc, newest: Bc.length ? Bc[Bc.length - 1].t : null, breaks: st.breaks, sweeps: swp };
}
// new breaks and sweeps since the device's cursor (the newest closed candle seen). The first look only sets the
// cursor, as on the page; a candle that closed long ago (a feed that comes back after a gap) is not announced.
export function checkEvents(alerts, cursor, S, nowSec) {
  if (S.newest == null) return { msgs: [], cursor };
  if (cursor == null) return { msgs: [], cursor: S.newest };
  const out = [], fresh = k => { const t = S.B[k].t; return t > cursor && t + S.sec >= nowSec - S.sec - 600; };
  if (alerts.bos) S.breaks.forEach(b => {
    if (fresh(b.to)) out.push(msg(S.tf + ' ' + b.kind + (b.dir > 0 ? ' up' : ' down'), 'Close ' + (b.dir > 0 ? 'above ' : 'below ') + fmt(b.p) + ' · ' + when(S.B[b.to].t, alerts.tz, S.tf), S.B[b.to].t));
  });
  if (alerts.sweep) S.sweeps.forEach(s => {
    if (fresh(s.i)) out.push(msg(S.tf + (s.side === 'buy' ? ' highs swept' : ' lows swept'), 'Wick through ' + fmt(s.p) + ', closed back inside · ' + when(S.B[s.i].t, alerts.tz, S.tf), S.B[s.i].t));
  });
  return { msgs: out, cursor: Math.max(cursor, S.newest) };
}
// does this device need its timeframe's candles this run? Only once a newer candle should have closed (judged from the
// newest minute candle), and a timeframe whose candle is late is asked again after a short wait, not every minute
export function needsBars(alerts, state, feedT, nowSec) {
  if (!(alerts.bos || alerts.sweep)) return false;
  const sec = TF_SEC[alerts.tf], cur = state.tf === alerts.tf ? state.c : null;
  if (state.tf === alerts.tf && state.k && nowSec - state.k < (sec >= 3600 ? 120 : 55)) return false;
  return cur == null || Math.floor(feedT / sec) * sec - sec > cur;
}

// one run over every subscription. rows: the SQL.all rows; M: minute candles (oldest first) or null; tfs: {tf: structureOf}
// sessionOk(row) says whether the subscribing session is still the account's. Returns what to send and write per row.
export function plan(rows, M, tfs, nowSec, sessionOk) {
  const feedT = M && M.length ? M[M.length - 1].t : null, live = feedT != null && nowSec - feedT <= STALE;
  return rows.map(r => {
    if (!sessionOk(r)) return { uid: r.uid, drop: true };
    const alerts = cleanAlerts(parse(r.alerts, null), r.at * 1000) || { levels: [], bos: false, sweep: false, tf: '15m', tz: 'UTC' };
    const state = parse(r.state, {}), fired = Array.isArray(parse(r.fired, [])) ? parse(r.fired, []) : [];
    if (!armed(alerts) || !live) return { uid: r.uid, idle: true };
    let msgs = [], levels = alerts.levels;
    if (levels.length) { const L = checkLevels(alerts, M); msgs = msgs.concat(L.msgs); levels = L.levels; }
    const next = { ...state };
    const S = (alerts.bos || alerts.sweep) && tfs[alerts.tf];
    if (S) {
      const ev = checkEvents(alerts, state.tf === alerts.tf ? state.c : null, S, nowSec);
      msgs = msgs.concat(ev.msgs); next.tf = alerts.tf; next.c = ev.cursor; next.k = nowSec;
    }
    msgs = msgs.slice(0, MAX_PER_RUN);
    const log = msgs.map(m => ({ at: Math.floor(m.at / 1000), title: m.t, body: m.b, ...(m.lv ? { lv: m.lv } : {}) })).concat(fired).slice(0, MAX_FIRED);
    return { uid: r.uid, endpoint: r.endpoint, sub: { endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth }, msgs, at: r.at, fails: r.fails || 0,
      alerts: levels.length !== alerts.levels.length ? { ...alerts, levels } : null, state: next, fired: log };
  });
}
// the timeframes this run must fetch
export function tfsNeeded(rows, M, nowSec, sessionOk) {
  const feedT = M && M.length ? M[M.length - 1].t : null, need = new Set();
  if (feedT == null || nowSec - feedT > STALE) return [];
  for (const r of rows) {
    if (!sessionOk(r)) continue;
    const a = cleanAlerts(parse(r.alerts, null), r.at * 1000);
    if (a && needsBars(a, parse(r.state, {}), feedT, nowSec)) need.add(a.tf);
  }
  return [...need];
}
