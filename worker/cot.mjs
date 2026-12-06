// COT: how the big funds are positioned in gold, from the CFTC's weekly Commitments of Traders report (the
// disaggregated, futures-only report for COMEX gold, contract 088691). "Managed money" is the hedge funds and other
// large speculators; "producers and swap dealers" are the hedgers on the other side.
//
// Positions are as of Tuesday and published the following Friday at 15:30 New York time (Monday or later after a
// holiday). The Worker asks for the report once an hour (minute 37) only while a newer week is due and missing, keeps
// three years of weeks in the settings table under "cot", and the page reads a summary from GET /api/cot.

export const SOURCE = 'https://publicreporting.cftc.gov/resource/72hh-3qpy.json';
export const CODE = '088691';
export const WEEKS = 157;   // three years and the week before, for the change and the 3-year range
const COLS = { d: 'report_date_as_yyyy_mm_dd', oi: 'open_interest_all', mmL: 'm_money_positions_long_all', mmS: 'm_money_positions_short_all',
  mmX: 'm_money_positions_spread', pmL: 'prod_merc_positions_long', pmS: 'prod_merc_positions_short', swL: 'swap_positions_long_all',
  swS: 'swap__positions_short_all', nrL: 'nonrept_positions_long_all', nrS: 'nonrept_positions_short_all' };
const NUMS = Object.keys(COLS).filter(k => k !== 'd');
const RETRY = 3600;   // seconds between tries while a week is missing

export function url(limit = WEEKS, source = SOURCE) {
  const q = new URLSearchParams({ $select: Object.values(COLS).join(','), cftc_contract_market_code: CODE,
    $order: COLS.d + ' DESC', $limit: String(limit) });
  return source + '?' + q;
}

// the report's rows, checked, oldest first; null when the answer is not the report
export function parse(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 1000) return null;
  const out = new Map();
  for (const r of rows) {
    if (!r || typeof r !== 'object') return null;
    const m = /^(\d{4}-\d{2}-\d{2})(T00:00:00(\.000)?)?$/.exec(String(r[COLS.d] || ''));
    if (!m || isNaN(Date.parse(m[1] + 'T00:00:00Z'))) return null;
    const w = { d: m[1] };
    for (const k of NUMS) {
      const v = Number(r[COLS[k]]);
      if (!Number.isInteger(v) || v < 0 || v > 1e7) return null;
      w[k] = v;
    }
    if (!w.oi || w.mmL > w.oi || w.mmS > w.oi) return null;
    out.set(w.d, w);
  }
  return [...out.values()].sort((a, b) => a.d < b.d ? -1 : 1);
}

// stored weeks with newer ones laid over them (a corrected week replaces the old copy); the last WEEKS kept
export function merge(old, fresh) {
  const m = new Map((old || []).map(w => [w.d, w]));
  for (const w of fresh) m.set(w.d, w);
  return [...m.values()].sort((a, b) => a.d < b.d ? -1 : 1).slice(-WEEKS);
}

// the Tuesday of the newest report that should be out at `t` (Friday 20:30 UTC is after 15:30 in New York all year)
export function expected(t) {
  const fri = new Date(t * 1000); fri.setUTCHours(20, 30, 0, 0);
  fri.setUTCDate(fri.getUTCDate() - ((fri.getUTCDay() + 2) % 7));   // back to the latest Friday
  if (fri.getTime() > t * 1000) fri.setUTCDate(fri.getUTCDate() - 7);
  return new Date(fri.getTime() - 3 * 86400000).toISOString().slice(0, 10);
}

// should the Worker ask the CFTC now? `st` is the stored { at, tried, weeks }
export function due(st, t) {
  if (st && st.tried && t - st.tried < RETRY) return false;
  const newest = st && st.weeks && st.weeks.length ? st.weeks[st.weeks.length - 1].d : null;
  if (!newest) return true;
  // a holiday moves the report date to the Monday: a week dated the day before the Tuesday counts
  const want = Date.parse(expected(t) + 'T00:00:00Z') - 86400000;
  return Date.parse(newest + 'T00:00:00Z') < want;
}

// one try: the whole three years the first time, the last few weeks after that. Answers the new state and what happened.
export async function fetchWeeks(st, t, { fetchImpl = fetch, source = SOURCE, timeoutMs = 15000 } = {}) {
  const have = st && Array.isArray(st.weeks) ? st.weeks : [];
  const limit = have.length >= 100 ? 6 : WEEKS;
  try {
    const r = await fetchImpl(url(limit, source), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return { st: { ...(st || {}), tried: t }, said: 'cftc ' + r.status };
    const w = parse(await r.json());
    if (!w) return { st: { ...(st || {}), tried: t }, said: 'not the report' };
    const weeks = merge(have, w), before = have.length ? have[have.length - 1].d : null, newest = weeks[weeks.length - 1].d;
    return { st: { at: t, tried: t, weeks }, said: newest !== before ? 'new week ' + newest : 'no new week' };
  } catch (e) {
    return { st: { ...(st || {}), tried: t }, said: 'error: ' + (e && e.message) };
  }
}

const net = w => w.mmL - w.mmS;
const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
// where `v` sits between the lowest and highest of `xs`: 0 is the most short (least long), 100 the most long
const index = (v, xs) => { const lo = Math.min(...xs), hi = Math.max(...xs); return hi > lo ? Math.round((v - lo) / (hi - lo) * 100) : 50; };

// what the page shows: the latest week, its change, the 1- and 3-year ranges and a year of weeks for the bars
export function summary(st) {
  const W = st && Array.isArray(st.weeks) ? st.weeks : [];
  if (W.length < 2) return null;
  const last = W[W.length - 1], prev = W[W.length - 2], year = W.slice(-52), all = W.slice(-156);
  const n = net(last), comm = w => w.pmL + w.swL - w.pmS - w.swS;
  const peak = xs => xs.reduce((a, w) => net(w) > net(a) ? w : a), trough = xs => xs.reduce((a, w) => net(w) < net(a) ? w : a);
  return {
    d: last.d, prev: prev.d, at: st.at, oi: last.oi,
    long: last.mmL, short: last.mmS, net: n, netPct: pct(n, last.oi), longShare: pct(last.mmL, last.mmL + last.mmS),
    dLong: last.mmL - prev.mmL, dShort: last.mmS - prev.mmS, dNet: n - net(prev),
    index1y: index(n, year.map(net)), index3y: index(n, all.map(net)), years: Math.round(all.length / 52 * 10) / 10,
    high3y: { d: peak(all).d, net: net(peak(all)) }, low3y: { d: trough(all).d, net: net(trough(all)) },
    comm: comm(last), dComm: comm(last) - comm(prev), small: last.nrL - last.nrS,
    weeks: year.map(w => [w.d, w.mmL, w.mmS])
  };
}
