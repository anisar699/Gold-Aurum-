// End-to-end check of the Cloudflare Worker under `wrangler dev` (local D1, local cron trigger) against a
// mock biquote. Downloads Wrangler through npx, so it is run on its own: npm run worker-dev
//  - the page is served from the assets with its security headers; unknown paths (and near-miss API paths) get 404
//  - a scheduled run stores every timeframe; the API returns it newest first in biquote's shape
//  - the next run writes the new candle, closes the one before it, and picks up a late correction 10 candles back
//  - /api/history/status reports the stored range and row counts; a bad timeframe is a 400
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const env = require('./lib/env.js'), { ok, done } = require('./lib/check.js');
const root = path.resolve(__dirname, '../..'), snap = JSON.parse(fs.readFileSync(env.snapshot, 'utf8'));
const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
const wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  execFileSync(process.execPath, [path.join(root, 'web/tools/build_site.mjs')]);
  let extra = null, fix = null;   // a new forming 15m candle and a late correction to an older one, on the second run
  const mock = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x'), k = KEYS[u.searchParams.get('interval')];
    if (!k) { r.statusCode = 404; return r.end('{}'); }
    const bars = snap.candles[k].slice();
    if (k === '15m' && fix) bars[fix.k] = { ...bars[fix.k], close: fix.close, high: Math.max(bars[fix.k].high, fix.close) };
    if (k === '15m' && extra) { bars[0] = { ...bars[0], isOpen: false }; bars.unshift(extra); }
    r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ symbol: 'XAUUSD', interval: u.searchParams.get('interval'), bars }));
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  const port = 8790 + Math.floor(Math.random() * 100), base = 'http://127.0.0.1:' + port;
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'aurum-d1-'));
  const dev = spawn('npx', ['-y', 'wrangler@4', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--test-scheduled', '--persist-to', state,
    '--var', 'BIQUOTE:http://127.0.0.1:' + mock.address().port + '/api'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = ''; dev.stdout.on('data', d => log += d); dev.stderr.on('data', d => log += d);
  const get = async (p, opts) => { const r = await fetch(base + p, opts); return { status: r.status, headers: r.headers, text: await r.text() }; };
  try {
    for (let i = 0; i < 90; i++) { try { await get('/'); break; } catch { await wait(1000); } }
    const page = await get('/');
    ok('the page is served from assets with its CSP', page.status === 200 && /Aurum XAU Live/.test(page.text) && /sha256-/.test(page.headers.get('content-security-policy') || ''));
    ok('an unknown path is a 404 from the Worker', (await get('/nope')).status === 404);
    ok('only the exact API paths answer (no /api/historyX or /api/history/other)', (await get('/api/historyX?tf=15m')).status === 404 && (await get('/api/history/other')).status === 404);
    ok('a bad timeframe is a 400', (await get('/api/history?tf=2h')).status === 400);

    await get('/__scheduled?cron=*/15+*+*+*+*');
    let h; for (let i = 0; i < 30; i++) { h = JSON.parse((await get('/api/history?tf=15m&limit=5000')).text); if (h.bars.length) break; await wait(500); }
    ok('a scheduled run stores the 15m window, newest first', h.bars.length === snap.candles['15m'].length && Date.parse(h.bars[0].openTime) > Date.parse(h.bars[1].openTime), h.bars.length);
    const st = JSON.parse((await get('/api/history/status')).text);
    ok('every timeframe is stored, status shows the range and the row count', ['1m', '5m', '15m', '30m', '1h', '4h', '1d'].every(k => st[k] && st[k].first < st[k].last &&
      st[k].rows > 30 && st[k].open >= 0 && st[k].open <= 1), st);

    const last = snap.candles['15m'][0], t = new Date(Date.parse(last.openTime) + 900000).toISOString();
    extra = { openTime: t, open: last.close, high: last.close + 2, low: last.close - 1, close: last.close + 1, tickVolume: 10, isOpen: true };
    fix = { k: 10, close: +(snap.candles['15m'][10].close + 0.5).toFixed(4) };   // a correction 10 candles back
    await get('/__scheduled?cron=*/15+*+*+*+*');
    let h2; for (let i = 0; i < 30; i++) { h2 = JSON.parse((await get('/api/history?tf=15m&limit=5000')).text); if (h2.bars.length > h.bars.length) break; await wait(500); }
    ok('the next run adds the new candle, marked as forming', h2.bars.length === h.bars.length + 1 && h2.bars[0].openTime === t && h2.bars[0].isOpen === true, h2.bars.slice(0, 2));
    ok('the previous candle is updated to closed', h2.bars[1].isOpen === false);
    const fixedRow = h2.bars.find(b => b.openTime === new Date(Date.parse(snap.candles['15m'][10].openTime)).toISOString());
    ok('a late correction to an older candle reaches the store (overlap reconciliation)', fixedRow && Math.abs(fixedRow.close - fix.close) < 1e-9, fixedRow);
    const lim = JSON.parse((await get('/api/history?tf=1m&limit=50')).text);
    ok('limit is honoured', lim.bars.length === 50);
    const cors = (await get('/api/history?tf=1d&limit=1')).headers;
    ok('API answers are JSON, shareable and short-cached', /json/.test(cors.get('content-type')) && cors.get('access-control-allow-origin') === '*' && /max-age=60/.test(cors.get('cache-control')));
  } finally {
    try { process.kill(-dev.pid); } catch {}
    mock.close(); fs.rmSync(state, { recursive: true, force: true });
  }
  if (process.exitCode) console.log(log.slice(-2000));
  done();
})().catch(e => { console.error(e); process.exit(1); });
