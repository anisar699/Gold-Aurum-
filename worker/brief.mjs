// The market brief: a short read of the gold chart in English, shown at the top of the chart's Overview for every
// signed-in user. The Worker writes it (every BRIEF_MINUTES while the market is open, from the minute cron) from facts
// it works out itself with the chart's own functions (engine.gen.mjs): trend, RSI and the last structure break per
// timeframe, the nearest zones, the daily pivots, recent sweeps, the day's range. Nothing a user sends goes into it.
//
// An AI writes the text from those facts (a headline, a summary and the levels to watch): DeepSeek with the Worker
// secret DEEPSEEK_API_KEY (writeDeepSeek, JSON output), Claude with ANTHROPIC_API_KEY (write, structured output); with
// both, DeepSeek is asked first and Claude when DeepSeek's text cannot be used. Every price in the text must be one of
// the facts and the text must give no advice (guard); otherwise, or without a key, the brief is written from the same
// facts by rules (template).
// The Anthropic SDK is loaded only when Claude writes a brief (a dynamic import), so page and API requests do not pay for it.
import * as E from './engine.gen.mjs';

export const MODEL = 'claude-opus-5-5';
export const DEEPSEEK_MODEL = 'deepseek-flash';
export const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';
export const TFS = { '15m': 900, '1H': 3600, '4H': 14400, '1D': 86400 };
const r2 = v => Math.round(v * 100) / 100;
const NF = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmt = v => NF.format(v);
const iso = t => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const closed = B => { let n = B.length; while (n && B[n - 1].open) n--; return B.slice(0, n); };
const last = a => { for (let i = a.length - 1; i >= 0; i--) if (a[i] != null) return a[i]; return null; };

// the session by the UTC hour (gold trades around the clock on weekdays)
export function session(t) {
  const h = new Date(t * 1000).getUTCHours();
  return h < 7 ? 'Asia' : h < 12 ? 'London' : h < 16 ? 'London and New York overlap' : h < 21 ? 'New York' : 'late New York / early Asia';
}

// bars: { '1m'?, '15m', '1H', '4H', '1D' } (oldest first, the chart's parsing) -> the facts, or null without enough data
export function facts(bars, nowSec) {
  const B15 = bars['15m'] || [], D = bars['1D'] || [], M = bars['1m'] || [];
  if (B15.length < 60 || D.length < 20) return null;
  const tip = M.length && M[M.length - 1].t >= B15[B15.length - 1].t ? M[M.length - 1] : B15[B15.length - 1];
  const price = tip.c, at = tip.t;
  const today = E.tradingDay(nowSec), dl = D[D.length - 1], todayBar = E.tradingDay(dl.t) === today ? dl : null;
  const prev = todayBar ? D[D.length - 2] : dl;
  const out = { time: iso(nowSec), session: session(nowSec), price: r2(price), priceTime: iso(at),
    day: { prevClose: r2(prev.c), change: r2(price - prev.c), changePct: r2((price - prev.c) / prev.c * 100),
      high: todayBar ? r2(Math.max(todayBar.h, price)) : null, low: todayBar ? r2(Math.min(todayBar.l, price)) : null },
    timeframes: [], zones: [], sweeps: [], pivots: null, dailyATR: null };
  for (const [tf, sec] of Object.entries(TFS)) {
    const Bc = closed(bars[tf] || []);
    if (Bc.length < 60) continue;
    const c = Bc.map(b => b.c), e20 = last(E.ema(c, 20)), e50 = last(E.ema(c, 50)), e200 = last(E.ema(c, 200)), rs = last(E.rsi(c, 14));
    const atr = last(E.wilder(E.trueRange(Bc), 14)) || (Bc[Bc.length - 1].h - Bc[Bc.length - 1].l) || 1;
    const sn = sec >= 86400 ? 3 : 4, sw = E.swings(Bc, sn), st = E.structure(Bc, sw, sn), br = st.breaks[st.breaks.length - 1];
    // the chart's multi-timeframe table's rule (tfSummary in web/xau-live.html): up when EMA 20 is over EMA 50 and price
    // over EMA 200, down the other way round, else range. Chart review 10 Dec 2026: the brief called 4H "down" (price
    // under EMA 50 under EMA 200) while the table beside it said Range.
    const trend = e20 == null || e50 == null ? 'unknown' : e20 > e50 && (e200 == null || price > e200) ? 'up' :
      e20 < e50 && (e200 == null || price < e200) ? 'down' : 'range';
    out.timeframes.push({ tf, trend, ema20: e20 == null ? null : r2(e20), ema50: e50 == null ? null : r2(e50), ema200: e200 == null ? null : r2(e200), rsi14: rs == null ? null : Math.round(rs * 10) / 10,
      atr14: r2(atr), structure: st.trend > 0 ? 'bullish' : st.trend < 0 ? 'bearish' : 'none',
      lastBreak: br ? { kind: br.kind, direction: br.dir > 0 ? 'up' : 'down', level: r2(br.p), closedAt: iso(Bc[br.to].t + sec) } : null });
    if (tf === '1H' || tf === '4H') {
      const z = E.srZones(Bc, sw, atr, price);
      const R = z.filter(q => q.kind === 'R').sort((a, b) => a.bot - b.bot)[0], S = z.filter(q => q.kind === 'S').sort((a, b) => b.top - a.top)[0];
      if (R) out.zones.push({ tf, side: 'resistance', from: r2(R.bot), to: r2(R.top), tests: R.hits, flip: !!R.flip });
      if (S) out.zones.push({ tf, side: 'support', from: r2(S.bot), to: r2(S.top), tests: S.hits, flip: !!S.flip });
    }
    if (tf === '15m' || tf === '1H') {
      const s = E.sweeps(Bc, sw, sn).filter(x => x.i >= Bc.length - 24).pop();
      if (s) out.sweeps.push({ tf, side: s.side === 'buy' ? 'highs swept (buy-side liquidity)' : 'lows swept (sell-side liquidity)', level: r2(s.p), extreme: r2(s.ext), at: iso(Bc[s.i].t) });
    }
    if (tf === '1D') out.dailyATR = r2(atr);
  }
  const pv = E.pivotsFromDaily(D, nowSec, 900);
  if (pv && pv.mode === 'D') out.pivots = { P: r2(pv.P), R1: r2(pv.R1), S1: r2(pv.S1), R2: r2(pv.R2), S2: r2(pv.S2), prevDayHigh: r2(pv.PDH), prevDayLow: r2(pv.PDL) };
  return out;
}

// every price the facts hold (what the text may name)
export function factPrices(f) {
  const out = [];
  (function walk(v, key) {
    if (typeof v === 'number') { if (v >= 100 && !/pct|rsi|atr|change|tests/i.test(key)) out.push(v); }
    else if (Array.isArray(v)) v.forEach(x => walk(x, key));
    else if (v && typeof v === 'object') for (const k in v) walk(v[k], k);
  })(f, '');
  return out;
}
const ADVICE = /\b(you should|we recommend|recommend(ed|s)?|consider (buying|selling)|go (long|short)|buy now|sell now|(enter|open) (a )?(long|short|position|trade)|take[- ]profit|stop[- ]loss|guarantee[ds]?|sure to|will (rise|fall|reach|hit|drop|rally))\b/i;
// words for a move up or down ("Gold rises", "slips 0.4%"), to check them against the day's change
const UPW = /\b(up|rise[sn]?|rising|rose|gain(s|ed|ing)?|higher|climb(s|ed|ing)?|advanc(e|es|ed|ing)|rall(y|ies|ied|ying)|jump(s|ed|ing)?|surg(e|es|ed|ing)|firm(s|ed|er|ing)?|rebound(s|ed|ing)?)\b/i;
const DNW = /\b(down|fall(s|ing|en)?|fell|drop(s|ped|ping)?|lower|declin(e|es|ed|ing)|slip(s|ped|ping)?|los(e|es|ing|t)|slid(e|es|ing)?|sink(s|ing)?|sank|tumbl(e|es|ed|ing)|weak(er|ens|ened|ening)?|eas(e|es|ed|ing)|retreat(s|ed|ing)?|sell-?off)\b/i;
// The day's direction (site audit F8): a clause that speaks of the day's move must not say the opposite of the facts.
// In the headline every clause counts; in the summary and the watch list, a clause with a percentage or "on the day".
// Only the part of a clause that is about the trend on a timeframe ("trend up on every timeframe") may go the other way:
// a clause is cut at the words that join two statements (as, while, but, and…), and a part is let through for the
// trend only when it says nothing about the day as well (site audit 12 Dec 2026 #7: "Gold rises today as the hourly
// trend turns" passed whole on a down day). A flat day (under 0.01%) is not checked. Signed percentages are checked
// in guard.
const DAYW = /\b(today|on the day|day's|session)\b|%/i;
const TRENDY = /trend|ema|timeframe|\b(1m|5m|15m|30m|1h|4h|1d|daily|weekly|hourly)\b|structure|bos|choch|rsi/i;
function direction(b, f) {
  const pct = f.day && Number.isFinite(f.day.changePct) ? f.day.changePct : 0;
  if (Math.abs(pct) < 0.01) return null;
  const wrong = pct > 0 ? DNW : UPW;
  // clauses end at a comma or full stop that is not inside a number ("3,768.91", "1.25%"), at ; : ! ? and at a dash
  const clauses = t => String(t).split(/,(?!\d)|\.(?!\d)|[;:!?\n]|\s[–—-]\s/);
  const parts = c => c.split(/\b(?:as|while|whereas|but|and|though|although|with|after|yet|even if)\b/i);
  const bad = c => parts(c).some(p => wrong.test(p) && (!TRENDY.test(p) || DAYW.test(p)));
  for (const c of clauses(b.headline)) if (bad(c)) return 'direction ' + c.trim();
  for (const c of clauses([b.summary].concat(b.watch).join('\n'))) if (/%|on the day|today's move|day's change/i.test(c) && bad(c)) return 'direction ' + c.trim();
  return null;
}
// a written brief is kept only if each price in it is one of the facts' (two decimals within a cent; a whole number
// within a dollar, for "about 4,120") or the round hundred just below or above the price ("holds above 3,800"), each
// percentage is the day's change, it says the day went the way it did, and it gives no advice
export function guard(b, f) {
  if (!b || typeof b.headline !== 'string' || typeof b.summary !== 'string' || !Array.isArray(b.watch)) return 'shape';
  const watch = b.watch.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim());
  if (!b.headline.trim() || b.headline.length > 140 || !b.summary.trim() || b.summary.length > 900 || watch.length < 1 || watch.length > 5 || watch.some(x => x.length > 240)) return 'length';
  const text = [b.headline, b.summary].concat(watch).join('\n');
  if (ADVICE.test(text)) return 'advice';
  const dir = direction({ headline: b.headline, summary: b.summary, watch }, f); if (dir) return dir;
  // dates and clock times are not prices
  const nums = text.replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}:\d{2}\b|\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?( \d{4})?\b/g, ' ');
  const P = factPrices(f);
  // a sign written before a percentage (+1.25%, -1.25%, −1.25% with the Unicode minus) must be the day's own; a minus
  // right after a digit is a range ("1.20-1.25%"), not a sign
  for (const m of nums.matchAll(/(?<![\d.,])([+\-\u2212])?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(\s*%)?/g)) {
    const v = +(m[2].replace(/,/g, '') + (m[3] || ''));
    if (m[4]) {
      if (Math.abs(Math.abs(v) - Math.abs(f.day.changePct)) > 0.051) return 'percent ' + m[0];
      if (m[1] && Math.abs(f.day.changePct) >= 0.01 && (m[1] === '+') !== (f.day.changePct > 0)) return 'percent sign ' + m[0];
      continue;
    }
    if (v < 500) continue;   // timeframes, RSI, counts, years
    const tol = m[3] ? 0.011 : 1.0;
    if (!m[3] && v % 100 === 0 && (v === Math.floor(f.price / 100) * 100 || v === Math.ceil(f.price / 100) * 100)) continue;
    if (!P.some(p => Math.abs(p - v) <= tol)) return 'price ' + m[0];
  }
  return null;
}

// the same facts written by rules: used without the key, and whenever the written brief does not pass the guard
export function template(f) {
  const tf = k => f.timeframes.find(x => x.tf === k), up = f.day.change >= 0;
  const trends = ['15m', '1H', '4H', '1D'].map(tf).filter(Boolean);
  const ups = trends.filter(x => x.trend === 'up').map(x => x.tf), dns = trends.filter(x => x.trend === 'down').map(x => x.tf);
  const list = a => a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a[0];
  const headline = 'Gold at ' + fmt(f.price) + ', ' + (up ? 'up ' : 'down ') + Math.abs(f.day.changePct).toFixed(2) + '% on the day' +
    (ups.length === trends.length && trends.length ? '; trend up on every timeframe' : dns.length === trends.length && trends.length ? '; trend down on every timeframe' : '');
  const s = [];
  if (ups.length || dns.length) s.push((ups.length ? 'The trend is up on ' + list(ups) : '') + (ups.length && dns.length ? ' and down on ' + list(dns) : dns.length ? 'The trend is down on ' + list(dns) : '') +
    ' (EMA 20 against EMA 50, price against EMA 200)' + (trends.length > ups.length + dns.length ? '; the rest is ranging.' : '.'));
  const b15 = tf('15m') && tf('15m').lastBreak;
  if (b15) s.push('On 15m the last structure break was a ' + b15.kind + ' ' + b15.direction + ' through ' + fmt(b15.level) + '.');
  if (f.day.high != null) s.push('Today\'s range is ' + fmt(f.day.low) + ' to ' + fmt(f.day.high) + ' in the ' + f.session + ' session.');
  const r = tf('1H') && tf('1H').rsi14;
  if (r != null) s.push('1H RSI is ' + r.toFixed(1) + (r >= 70 ? ', overbought.' : r <= 30 ? ', oversold.' : '.'));
  const watch = [];
  f.zones.filter(z => z.side === 'resistance').slice(0, 1).concat(f.zones.filter(z => z.side === 'support').slice(0, 1))
    .forEach(z => watch.push(z.tf + ' ' + z.side + ' ' + fmt(z.from) + ' – ' + fmt(z.to) + (z.flip ? ' (a flipped level)' : '') + (z.tests > 1 ? ', tested ' + z.tests + ' times' : '')));
  if (f.pivots) watch.push('Daily pivot ' + fmt(f.pivots.P) + ' (R1 ' + fmt(f.pivots.R1) + ', S1 ' + fmt(f.pivots.S1) + ')');
  const sw = f.sweeps[f.sweeps.length - 1];
  if (sw) watch.push(sw.tf + ' ' + sw.side + ' at ' + fmt(sw.level));
  if (!watch.length) watch.push('Previous day high ' + fmt(f.pivots ? f.pivots.prevDayHigh : f.price) + ' and low ' + fmt(f.pivots ? f.pivots.prevDayLow : f.price));
  return { headline, summary: s.join(' '), watch: watch.slice(0, 4) };
}

export const SYSTEM = [
  'You write the market brief shown at the top of a gold (XAU/USD) charting terminal. Its readers are retail traders.',
  'Use only the facts in the JSON you are given. Every price you write must be one of the prices in it, written with two decimals exactly as given (for example 4,123.40); do not round or estimate prices, and quote no percentage other than the day\'s change.',
  'A timeframe\'s trend is its trend field exactly as given, the same as the chart\'s own table: up, down, or range (no clear trend); never call a range timeframe up or down.',
  'Describe what the chart shows now: the trend on each timeframe, where price sits against the nearest zones and the daily pivots, the latest structure breaks and liquidity sweeps, and the levels worth watching.',
  'Do not give advice: never tell the reader to buy, sell, enter, exit or place orders, and do not predict where price will go. Do not mention news, events or anything that is not in the facts.',
  'Plain English, short sentences, no hype. headline: one line, at most 90 characters. summary: 2 to 4 sentences, at most 80 words. watch: 2 to 4 short lines, each naming one level or zone from the facts and what it is on the chart.'
].join('\n');
export const SCHEMA = { type: 'object', additionalProperties: false, required: ['headline', 'summary', 'watch'],
  properties: { headline: { type: 'string' }, summary: { type: 'string' }, watch: { type: 'array', items: { type: 'string' } } } };

// the written text, kept when it is a json object that passes the guard
function use(t, f, model) {
  let b = null; try { b = JSON.parse(t); } catch { return { brief: null, why: 'not JSON' }; }
  const bad = guard(b, f);
  if (bad) return { brief: null, why: 'guard: ' + bad };
  return { brief: { headline: b.headline.trim(), summary: b.summary.trim(), watch: b.watch.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()).slice(0, 4) }, model };
}

// DeepSeek writes the brief (its chat completions API, JSON output, thinking off); null (with the reason) when it
// cannot be used. JSON output can come back blank, and the service can be busy: one more try then.
// `fetchImpl` and `url` are for the tests.
export const DEEPSEEK_SYSTEM = SYSTEM + '\nAnswer with one json object and nothing else, in this format:\n' +
  JSON.stringify({ headline: 'one line', summary: 'two to four sentences', watch: ['a level from the facts and what it is', 'another level'] });
export async function writeDeepSeek(f, apiKey, { fetchImpl = fetch, url = DEEPSEEK_URL, timeoutMs = 60000 } = {}) {
  const body = JSON.stringify({ model: DEEPSEEK_MODEL, thinking: { type: 'disabled' }, response_format: { type: 'json_object' }, max_tokens: 1500, temperature: 0.4,
    messages: [{ role: 'system', content: DEEPSEEK_SYSTEM }, { role: 'user', content: 'Facts (times in UTC), as json:\n' + JSON.stringify(f) }] });
  let why = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    let r, j;
    try {
      r = await fetchImpl(url, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs),
        headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json', accept: 'application/json' } });
    } catch (e) { why = 'deepseek: ' + String((e && e.message) || e).slice(0, 120); continue; }
    if (!r.ok) {
      let m = ''; try { const e = await r.json(); m = String((e && e.error && e.error.message) || '').slice(0, 120); } catch {}
      why = 'deepseek: ' + r.status + (m ? ' ' + m : '');
      if (r.status === 429 || r.status >= 500) continue;
      return { brief: null, why };   // a wrong key (401), no balance (402) or a bad request: no second try
    }
    try { j = await r.json(); } catch { why = 'deepseek: not JSON'; continue; }
    const ch = j && Array.isArray(j.choices) ? j.choices[0] : null;
    if (!ch) { why = 'deepseek: no answer'; continue; }
    if (ch.finish_reason === 'length') return { brief: null, why: 'deepseek: cut off' };
    if (ch.finish_reason === 'content_filter') return { brief: null, why: 'deepseek: refused' };
    const t = String((ch.message && ch.message.content) || '').trim();
    if (!t) { why = 'deepseek: ' + (ch.finish_reason === 'insufficient_system_resource' ? 'busy' : 'empty'); continue; }
    const u = use(t, f, j.model || DEEPSEEK_MODEL);
    return u.brief ? u : { brief: null, why: 'deepseek: ' + u.why };
  }
  return { brief: null, why };
}

// Claude writes the brief; null (with the reason) when it cannot be used. `client` is injected by the tests.
export async function write(f, apiKey, client) {
  let r;
  try {
    const c = client || new (await import('@anthropic-ai/sdk')).default({ apiKey, maxRetries: 1, timeout: 90000 });
    r = await c.beta.messages.create({
      model: MODEL, max_tokens: 4000,
      // a request the model declines is run again on the model the API picks for that kind of decline
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: 'user', content: 'Facts (times in UTC):\n' + JSON.stringify(f) }]
    });
  } catch (e) {
    return { brief: null, why: 'api: ' + (e && (e.status ? e.status + ' ' : '') + (e.message || e)).toString().slice(0, 160) };
  }
  if (r.stop_reason === 'refusal') return { brief: null, why: 'refused' };
  if (r.stop_reason === 'max_tokens') return { brief: null, why: 'cut off' };
  return use((r.content || []).filter(b => b.type === 'text').map(b => b.text).join(''), f, r.model || MODEL);
}

// the stored brief, as the page receives it
export function stored(f, text, src, nowSec, note, model) {
  return { at: nowSec, src, price: f.price, priceTime: f.priceTime, session: f.session, ...text, ...(model ? { model } : {}), ...(note ? { note } : {}) };
}
