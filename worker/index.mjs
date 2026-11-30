// Aurum XAU Live on Cloudflare: the page is served from static assets (dist/); this Worker only answers
// what the assets do not, and keeps a candle history that outlives biquote's short windows.
//   scheduled (every 15 min): fetch each timeframe from biquote, write only the new candles into D1, and
//                             once a day trim each timeframe to its KEEP rows
//   GET /api/history?tf=15m&limit=1200  -> stored candles in biquote's shape, newest first
//   GET /api/history/status            -> per timeframe: first and last stored candle, rows stored, and how
//                                         many are still marked open (one while the market trades, else 0)
// D1 free tier: about 20 rows written per run and a few thousand read per page visit, well inside limits.
import { SYMBOL, TFS, KEEP, parseRows, rowsToWrite, toBiquote, readQuery } from './history.mjs';

const SCHEMA = 'CREATE TABLE IF NOT EXISTS bars (tf TEXT NOT NULL, t INTEGER NOT NULL, o REAL NOT NULL, h REAL NOT NULL, ' +
  'l REAL NOT NULL, c REAL NOT NULL, v INTEGER NOT NULL DEFAULT 0, open INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tf, t)) WITHOUT ROWID';
// one statement per timeframe: the new rows travel as a single JSON parameter (D1 allows 100 bound values)
const UPSERT = "INSERT INTO bars (tf, t, o, h, l, c, v, open) SELECT ?1, json_extract(value, '$.t'), json_extract(value, '$.o'), " +
  "json_extract(value, '$.h'), json_extract(value, '$.l'), json_extract(value, '$.c'), json_extract(value, '$.v'), json_extract(value, '$.open') " +
  'FROM json_each(?2) WHERE true ON CONFLICT (tf, t) DO UPDATE SET o = excluded.o, h = excluded.h, l = excluded.l, c = excluded.c, ' +
  'v = excluded.v, open = excluded.open';
const TRIM = 'DELETE FROM bars WHERE tf = ?1 AND t < (SELECT t FROM bars WHERE tf = ?1 ORDER BY t DESC LIMIT 1 OFFSET ?2)';

let schemaReady = false;
async function ensureSchema(env) { if (!schemaReady) { await env.DB.prepare(SCHEMA).run(); schemaReady = true; } }

export async function collect(env, only, trim) {
  await ensureSchema(env);
  const base = env.BIQUOTE || 'https://biquote.io/api', report = {};
  for (const tf of only || TFS) {
    try {
      const r = await fetch(`${base}/${SYMBOL}/ohlc?interval=${tf}&limit=1000`, { headers: { accept: 'application/json' } });
      if (r.status === 429 || r.status === 503) { report[tf] = 'biquote asked to wait'; break; }   // try again next run
      if (!r.ok) { report[tf] = 'biquote HTTP ' + r.status; continue; }
      const rows = parseRows(await r.json(), tf);
      const latest = await env.DB.prepare('SELECT MAX(t) AS t FROM bars WHERE tf = ?1').bind(tf).first('t');
      const write = rowsToWrite(rows, latest);
      if (write.length) await env.DB.prepare(UPSERT).bind(tf, JSON.stringify(write.map(x => ({ ...x, open: x.open ? 1 : 0 })))).run();
      if (trim) await env.DB.prepare(TRIM).bind(tf, KEEP[tf]).run();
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
    const out = {};
    for (const tf of TFS) {
      const r = await env.DB.prepare('SELECT MIN(t) AS first, MAX(t) AS last, COUNT(*) AS rows, SUM(open) AS open FROM bars WHERE tf = ?1').bind(tf).first();
      out[tf] = r && r.last != null ? { first: new Date(r.first * 1000).toISOString(), last: new Date(r.last * 1000).toISOString(),
        rows: r.rows, open: r.open || 0 } : null;
    }
    return json(out, 200, 30);
  }
  const q = readQuery(url.searchParams);
  if (!q) return json({ error: 'use ?tf=1m|5m|15m|30m|1h|4h|1d&limit=1..5000' }, 400);
  const { results } = await env.DB.prepare('SELECT t, o, h, l, c, v, open FROM bars WHERE tf = ?1 ORDER BY t DESC LIMIT ?2').bind(q.tf, q.limit).all();
  // first request on an empty store: fill it in the background so the next visit has data
  if (!results.length) ctx.waitUntil(collect(env, [q.tf], false));
  return json(toBiquote(results, q.tf));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname.startsWith('/api/history')) {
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
