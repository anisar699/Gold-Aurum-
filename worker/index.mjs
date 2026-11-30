// Aurum XAU Live on Cloudflare: the page is served from static assets (dist/); this Worker only answers
// what the assets do not, and keeps a candle history that outlives biquote's short windows.
//   scheduled (every 15 min): fetch each timeframe from biquote, compare the newest candles and an overlap of
//                             96 before them with D1, write only rows that are new or changed; once a day
//                             compare biquote's whole window (repair) and trim each timeframe to its KEEP rows
//   GET /api/history?tf=15m&limit=1200  -> stored candles in biquote's shape, newest first
//   GET /api/history/status            -> per timeframe: first and last stored candle, rows stored, and how
//                                         many are still marked open (one while the market trades, else 0)
// D1 free tier: a few rows written per run (new and corrected candles), about 700 read per run for the overlap,
// a few thousand read per page visit; well inside the limits.
import { SYMBOL, TFS, STEP, KEEP, SQL, parseRows, rowsToWrite, overlapFrom, toBiquote, readQuery } from './history.mjs';

const FETCH_MS = 8000;   // a stalled biquote answer must not hold the run (or a visitor's backfill) open
const BACKFILL_MS = 300000;   // an empty timeframe is backfilled at most once per 5 minutes per isolate
const backfill = new Map();   // tf -> when its backfill started

let schemaReady = false;
async function ensureSchema(env) { if (!schemaReady) { await env.DB.prepare(SQL.schema).run(); schemaReady = true; } }

export async function collect(env, only, trim) {
  await ensureSchema(env);
  const base = env.BIQUOTE || 'https://biquote.io/api', report = {};
  for (const tf of only || TFS) {
    try {
      const r = await fetch(`${base}/${SYMBOL}/ohlc?interval=${tf}&limit=1000`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_MS) });
      if (r.status === 429 || r.status === 503) { report[tf] = 'biquote asked to wait'; break; }   // try again next run
      if (!r.ok) { report[tf] = 'biquote HTTP ' + r.status; continue; }
      const rows = parseRows(await r.json(), tf);
      const latest = await env.DB.prepare('SELECT MAX(t) AS t FROM bars WHERE tf = ?1').bind(tf).first('t');
      // reconcile from the overlap (or, on the daily repair run, from the start of biquote's window)
      const from = overlapFrom(latest, STEP[tf], trim), stored = new Map();
      if (latest != null && rows.length) {
        const lo = Math.max(from, rows[0].t);
        const { results } = await env.DB.prepare('SELECT t, o, h, l, c, v, open FROM bars WHERE tf = ?1 AND t >= ?2').bind(tf, lo).all();
        results.forEach(r => stored.set(r.t, r));
      }
      const write = rowsToWrite(rows, stored, from);
      if (write.length) await env.DB.prepare(SQL.upsert).bind(tf, JSON.stringify(write.map(x => ({ ...x, open: x.open ? 1 : 0 })))).run();
      if (trim) await env.DB.prepare(SQL.trim).bind(tf, KEEP[tf]).run();
      report[tf] = write.length;
    } catch (e) {
      report[tf] = 'error: ' + (e && e.message);
    }
  }
  return report;
}

const json = (body, status = 200, maxAge = 60) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${maxAge}`,
    'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' }
});

async function history(url, env, ctx) {
  await ensureSchema(env);
  if (url.pathname === '/api/history/status') {
    const out = {}, { results } = await env.DB.prepare(SQL.status).all();
    for (const tf of TFS) {
      const r = results.find(x => x.tf === tf);
      out[tf] = r && r.last != null ? { first: new Date(r.first * 1000).toISOString(), last: new Date(r.last * 1000).toISOString(),
        rows: r.rows, open: r.open || 0 } : null;
    }
    return json(out, 200, 30);
  }
  const q = readQuery(url.searchParams);
  if (!q) return json({ error: 'use ?tf=1m|5m|15m|30m|1h|4h|1d&limit=1..5000' }, 400);
  const { results } = await env.DB.prepare('SELECT t, o, h, l, c, v, open FROM bars WHERE tf = ?1 ORDER BY t DESC LIMIT ?2').bind(q.tf, q.limit).all();
  // first request on an empty store: fill it in the background so the next visit has data (once at a time,
  // so a burst of visits does not start a burst of biquote requests)
  if (!results.length && !(Date.now() - (backfill.get(q.tf) || 0) < BACKFILL_MS)) {
    backfill.set(q.tf, Date.now());
    ctx.waitUntil(collect(env, [q.tf], false).catch(() => {}));
  }
  return json(toBiquote(results, q.tf));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'GET' && (url.pathname === '/api/history' || url.pathname === '/api/history/status')) {
      try { return await history(url, env, ctx); } catch (e) { return json({ error: 'history unavailable' }, 503, 0); }
    }
    return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
  async scheduled(event, env, ctx) {
    // the run in the first quarter hour of each UTC day also trims old rows
    const trim = new Date(event.scheduledTime).getUTCHours() === 0 && new Date(event.scheduledTime).getUTCMinutes() < 15;
    ctx.waitUntil(collect(env, null, trim).then(report => console.log('history', JSON.stringify(report))));
  }
};
