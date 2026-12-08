// The setup analyzer's backtest and its published result (docs/SETUP_ANALYZER.md, "Validation"):
//  - the Backtest view is the admin's only; a customer never gets it, even with it saved as the last view
//  - an MT5 "Export Bars" file is read in the broker's time zone (daylight saving followed), runs the analyzer at
//    $0.20 and $0.30 for both modes, and shows a row per type and mode with a verdict; Publish sends the summary
//  - the stored candles are read from /api/admin/bars a page at a time
//  - a published result tags each type Validated or Unvalidated per mode and turns the passing types on for a reader
//    who has not chosen types, only in the modes where they passed; a reader's own choice stays
//  - a result counts only for the rules it ran with, names the candles it came from (fingerprint), and the reader
//    refuses files that are not 5-minute candles (off the 5-minute grid, or 15-minute candles)
const fs = require('node:fs'), http = require('node:http');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), { ok, done } = require('../lib/check.js');
const snapshot = JSON.parse(fs.readFileSync(env.snapshot, 'utf8')), lwPath = env.lw();
const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
const frame = m => JSON.stringify(m) + '\x1e';

// a 5m random walk on weekdays, oldest first
function walk(n, t0) {
  let p = 2400, t = t0, seed = 7; const out = [], r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  while (out.length < n) {
    t += 300; const d = new Date(t * 1000), wd = d.getUTCDay();
    if (wd === 6 || (wd === 0 && d.getUTCHours() < 22) || (wd === 5 && d.getUTCHours() >= 21)) continue;
    const o = p; p += (r() - 0.5) * 3; out.push([t, o, Math.max(o, p) + r() * 1.5, Math.min(o, p) - r() * 1.5, p]);
  }
  return out;
}
const pad = x => String(x).padStart(2, '0');
// MT5 writes the broker's server time (here Europe/Athens: UTC+2, UTC+3 in summer) as "2025.07.01<TAB>10:05"
function mt5(rows) {
  const athens = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Athens', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  return '<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\n' + rows.map(([t, o, h, l, c]) => {
    const p = Object.fromEntries(athens.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
    return p.year + '.' + p.month + '.' + p.day + '\t' + p.hour + ':' + p.minute + '\t' + [o, h, l, c].map(x => x.toFixed(2)).join('\t') + '\t10';
  }).join('\n');
}

(async () => {
  const src = fs.readFileSync(env.html, 'utf8').replace('  boot();/*/DEMO-INIT*/', '  window.review={S:S,SA:SA,renderSetups:renderSetups,btParseCsv:btParseCsv,saValTag:saValTag,saTypesFor:saTypesFor,saFillForm:saFillForm}; boot();/*/DEMO-INIT*/');
  if (!src.includes('window.review=')) throw new Error('could not expose the page internals');
  const RULES = src.match(/var SA_RULES = '([^']+)'/)[1];
  let account = null, site = null;
  const app = http.createServer((q, r) => {
    const u = q.url.split('?')[0];
    if (u === '/api/history') { r.setHeader('content-type', 'application/json'); return r.end('{"bars":[]}'); }
    r.setHeader('content-type', 'text/html');
    const meta = (k, v) => '\n<meta name="' + k + '" content="' + JSON.stringify(v).replace(/"/g, '&quot;') + '">';
    r.end(src.replace('<head>', '<head>' + meta('aurum-account', account) + (site ? meta('aurum-site', site) : '')));
  });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.address().port;
  const browser = await chromium.launch(), errors = [];
  const later = Math.floor(Date.now() / 1000) + 40 * 86400;

  async function open(acc, opts = {}) {
    account = acc; site = opts.site || null;
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, timezoneId: 'UTC' });
    if (opts.storage) await ctx.addInitScript(st => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); Object.entries(st).forEach(([k, v]) => localStorage.setItem(k, v)); } }, opts.storage);
    const p = await ctx.newPage(), calls = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await p.route(/biquote\.io\/api\//, r => { const k = KEYS[new URL(r.request().url()).searchParams.get('interval')]; return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } }); });
    await p.routeWebSocket(/biquote\.io/, ws => ws.onMessage(m => { const o = JSON.parse(String(m).slice(0, -1)); if (o.protocol) ws.send(frame({})); }));
    await p.routeWebSocket(/\/api\/session\/ws$/, ws => ws.onMessage(m => { if (m === 'ping') ws.send('pong'); }));
    await p.route('**/api/session', r => r.fulfill({ json: { ok: true } }));
    if (opts.routes) await opts.routes(p, calls);
    await p.goto(base + '/');
    await p.waitForFunction(() => window.review && review.SA && window.LightweightCharts, null, { timeout: 20000 });
    return { p, ctx, calls };
  }

  // ---- the CSV reader: MT5 server time with daylight saving, a header line, a duplicate and a broken row ----
  const U0 = await open({ u: 'sara', role: 'user', exp: later });
  const parsed = await U0.p.evaluate(() => review.btParseCsv('<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\n2026.07.01\t10:00\t2400\t2402\t2399\t2401\t5\n2026.07.01\t10:00\t2400\t2402\t2399\t2401\t5\n2026.01.05\t10:00\t2400\t2402\t2399\t2401\t5\n2026.01.05\t10:05\t2400\t2399\t2401\t2400\t5\n2026-02-02T10:00:00Z,2400,2402,2399,2401\n',
    'Europe/Athens').map(b => new Date(b.t * 1000).toISOString().slice(0, 16)));
  const offGrid = await U0.p.evaluate(() => { const r = review.btParseCsv('2026-02-02T14:00:00Z,2400,2402,2399,2401\n2026-02-02T14:02:00Z,2400,2402,2399,2401\n2026-02-02T14:05:00Z,2400,2402,2399,2401\n', '0'); return { n: r.length, off: r.offGrid }; });
  ok('a row off the 5-minute grid (14:02 UTC) is not taken as a 5m candle and is counted, so the run refuses the file', offGrid.n === 2 && offGrid.off === 1, offGrid);
  ok('an MT5 file in broker time: summer 10:00 = 07:00 UTC, winter 10:00 = 08:00 UTC; times with Z kept; duplicates and impossible candles dropped',
    JSON.stringify(parsed) === JSON.stringify(['2026-01-05T08:00', '2026-02-02T10:00', '2026-07-01T07:00']), parsed);

  // ---- a customer: no Backtest view, even when it was the saved view ----
  const U = await open({ u: 'sara', role: 'user', exp: later }, { storage: { 'aurum.saView': '"bt"', 'aurum.tab': '"setups"' } });
  const cust = await U.p.evaluate(() => ({ btn: !document.getElementById('saBtBtn').hidden, view: review.SA.view, types: review.SA.set.types }));
  ok('a customer has no Backtest view (a saved "bt" falls back to Active); with nothing published every type stays off', !cust.btn && cust.view === 'active' && !Object.values(cust.types).some(Boolean), cust);
  await U.ctx.close(); await U0.ctx.close();

  // ---- a published result: Validated per type and mode; passing types on for a reader who has not chosen ----
  const now = Math.floor(Date.now() / 1000);
  const val = { at: now - 3600, source: 'csv', label: 'MT5 file gold.csv', from: now - 700 * 86400, to: now - 86400, split: now - 200 * 86400, candles: 140000, data: '1a2b3c4d', rules: RULES,
    rows: [{ type: 'A', mode: 'scalp', n20: 260, n30: 251, exp20: 0.21, exp30: 0.14, pass: true }, { type: 'B', mode: 'scalp', n20: 90, n30: 88, exp20: 0.3, exp30: 0.2, pass: false }] };
  const R = await open({ u: 'sara', role: 'user', exp: later }, { site: { support: 'support@example.com', validation: val } });
  const tags = await R.p.evaluate(() => ({ types: review.SA.set.types, scalp: review.saTypesFor('scalp'), intraday: review.saTypesFor('intraday'), aS: review.saValTag({ type: 'A', mode: 'scalp' }), aI: review.saValTag({ type: 'A', mode: 'intraday' }), bS: review.saValTag({ type: 'B', mode: 'scalp' }) }));
  ok('a type that passed shows Validated with its holdout figures; the same type in the other mode and a type that failed show Unvalidated',
    />Validated</.test(tags.aS) && /251 trades, average \+0\.14R/.test(tags.aS) && />Unvalidated</.test(tags.aI) && /not passed a backtest yet/.test(tags.aI) && />Unvalidated</.test(tags.bS) && /Did not pass/.test(tags.bS), tags);
  // small fixes: "Unvalidated" is not a dead end: both tags and the caption lead to the methodology's section on how setups are tested
  const tagLinks = await R.p.evaluate(() => { const h = document.createElement('div'); h.innerHTML = review.saValTag({ type: 'A', mode: 'scalp' }) + review.saValTag({ type: 'A', mode: 'intraday' });
    const cap = document.querySelector('#saDisc a');
    return { tags: [...h.querySelectorAll('a.sa-tag')].map(a => [a.textContent, a.getAttribute('href'), a.target, a.rel]), cap: cap ? [cap.textContent, cap.getAttribute('href'), cap.target, cap.rel] : null }; });
  ok('the Validated and Unvalidated tags and the caption link to how setups are tested (the methodology), in a new tab, without handing the opener over',
    tagLinks.tags.length === 2 && tagLinks.tags.every(t => t[1] === '/methodology#setups' && t[2] === '_blank' && /noopener/.test(t[3])) && tagLinks.tags[0][0] === 'Validated' && tagLinks.tags[1][0] === 'Unvalidated' &&
    tagLinks.cap && tagLinks.cap[0] === 'How setups are tested' && tagLinks.cap[1] === '/methodology#setups' && tagLinks.cap[2] === '_blank' && /noopener/.test(tagLinks.cap[3]), tagLinks);
  ok('a reader who has not chosen types gets the validated ones switched on (A), the rest stay off', tags.types.A === 'val' && !tags.types.B && !tags.types.C && !tags.types.D, tags.types);
  ok('chart audit TA8: a type that passed only in Scalp runs in Scalp, not in Intraday', tags.scalp.A === true && tags.intraday.A === false && !tags.scalp.B && !tags.intraday.B, { scalp: tags.scalp, intraday: tags.intraday });
  const form = await R.p.evaluate(() => { review.saFillForm(); const el = document.querySelector('#saSet [name="tA"]'); return { checked: el.checked, ind: el.indeterminate, title: el.parentNode.title }; });
  ok('its Settings box shows it on in part (Scalp only)', form.checked && form.ind && /On in Scalp only/.test(form.title), form);
  await R.ctx.close();
  const R2 = await open({ u: 'sara', role: 'user', exp: later }, { site: { validation: val }, storage: { 'aurum.sa': JSON.stringify({ ver: 2, types: { A: false, B: false, C: true, D: false } }) } });
  ok('a reader\'s own choice of types is kept', await R2.p.evaluate(() => JSON.stringify(review.SA.set.types)) === JSON.stringify({ A: false, B: false, C: true, D: false }));
  await R2.p.evaluate(() => { review.SA.set.types.C = false; review.SA.view = 'active'; review.SA.out.scalp = review.SA.out.scalp || { setups: [], rejected: [], pools: [], n: 100, gate: {} }; review.SA.html = ''; review.renderSetups(); });
  const offNote = await R2.p.evaluate(() => { const b = document.querySelector('#saBody [data-act="types-val"]'); if (b) b.click(); return { btn: !!b, A: review.SA.set.types.A, B: review.SA.set.types.B }; });
  ok('with every type off, "Turn on the validated types" turns on exactly those, in the modes where they passed', offNote.btn && offNote.A === 'val' && !offNote.B, offNote);
  await R2.ctx.close();
  const R3 = await open({ u: 'sara', role: 'user', exp: later }, { site: { validation: Object.assign({}, val, { rules: 'older' }) } });
  const stale = await R3.p.evaluate(() => ({ types: review.SA.set.types, aS: review.saValTag({ type: 'A', mode: 'scalp' }), scalp: review.saTypesFor('scalp') }));
  ok('a result run with other rules counts for nothing: every type Unvalidated and off', />Unvalidated</.test(stale.aS) && !Object.values(stale.types).some(Boolean) && !stale.scalp.A, stale);
  await R3.ctx.close();

  // ---- the admin: an MT5 file, run, publish ----
  const rows = walk(9000, Date.UTC(2025, 5, 2) / 1000);
  const csvPath = env.out + '/backtest-mt5.csv'; fs.mkdirSync(env.out, { recursive: true }); fs.writeFileSync(csvPath, mt5(rows));
  const stored = walk(6500, Date.UTC(2025, 8, 1) / 1000).reverse();   // newest first, as the server pages them
  const Ad = await open({ u: 'owner', role: 'admin', exp: null }, { storage: { 'aurum.tab': '"setups"' }, routes: async (p, calls) => {
    await p.route('**/api/admin/bars**', r => { const u = new URL(r.request().url()), b = +u.searchParams.get('before') || Infinity; calls.push('bars:' + (u.searchParams.get('before') || '-'));
      return r.fulfill({ json: { ok: true, tf: '5m', rows: stored.filter(x => x[0] < b).slice(0, 5000) } }); });
    await p.route('**/api/admin/validation', r => { const q = r.request(); calls.push(q.method() + ':' + (q.postData() || ''));
      return r.fulfill({ json: { ok: true, validation: q.method() === 'POST' ? Object.assign({ at: 1 }, JSON.parse(q.postData())) : null } }); });
  } });
  const ap = Ad.p;
  ok('the admin has the Backtest view', await ap.evaluate(() => !document.getElementById('saBtBtn').hidden));
  await ap.click('#saViews [data-v="bt"]');
  await ap.click('#saBody [data-bt-src="csv"]');
  await ap.setInputFiles('#saBody input[data-bt="file"]', csvPath);
  await ap.selectOption('#saBody select[data-bt="tz"]', 'Europe/Athens');
  await ap.click('#saBody [data-bt-act="run"]');
  await ap.waitForFunction(() => document.querySelectorAll('#saBody .sa-btt tbody tr').length === 8 || (review.SA.bt.err && review.SA.bt.msg), null, { timeout: 60000 });
  const res = await ap.evaluate(() => ({ err: review.SA.bt.err && review.SA.bt.msg, rows: [...document.querySelectorAll('#saBody .sa-btt tbody tr')].map(r => r.textContent), head: document.querySelector('#saBody .sa-bt h3').textContent, r: review.SA.bt.res && { from: review.SA.bt.res.from, to: review.SA.bt.res.to, split: review.SA.bt.res.split, n: review.SA.bt.res.candles } }));
  ok('an MT5 file runs both modes at both spreads: a row per type and mode with a verdict (too few trades in a short file)',
    !res.err && res.rows.length === 8 && res.rows.every(t => /Passes|Too few trades|Loses after spread/.test(t)) && res.rows.some(t => /Too few trades/.test(t)) && /MT5 file backtest-mt5\.csv/.test(res.head), res);
  ok('the candles are read in UTC (the first one is the walk\'s first) and the holdout starts at 70% by default',
    res.r && res.r.from === rows[0][0] && res.r.to === rows[rows.length - 1][0] && res.r.split === rows[Math.floor(rows.length * 0.7)][0] && res.r.n === rows.length, { got: res.r, first: rows[0][0] });
  await ap.screenshot({ path: env.out + '/setups-backtest.png' });
  await ap.click('#saBody [data-bt-act="publish"]');
  await ap.waitForFunction(() => /Published\./.test(review.SA.bt.msg), null, { timeout: 5000 });
  const sent = JSON.parse(Ad.calls.find(c => c.startsWith('POST:')).slice(5));
  ok('Publish sends the summary: source, range, split, candles and a row per type and mode with N and average R at both spreads',
    sent.source === 'csv' && sent.from === rows[0][0] && sent.split === res.r.split && sent.candles === rows.length && sent.rows.length === 8 &&
    sent.rows.every(x => Number.isInteger(x.n20) && Number.isInteger(x.n30) && typeof x.exp20 === 'number' && typeof x.exp30 === 'number' && 'ABCD'.includes(x.type)), sent.rows[0]);
  ok('it names the candles (an 8-digit fingerprint) and the rules it ran with', /^[0-9a-f]{8}$/.test(sent.data) && sent.rules === RULES, { data: sent.data, rules: sent.rules });
  ok('after publishing, the view shows what is published now', await ap.evaluate(() => /Published now[\s\S]*MT5 file backtest-mt5\.csv/.test(document.getElementById('saBody').textContent)));

  // the stored archive, a page of 5000 at a time
  await ap.click('#saBody [data-bt-src="stored"]');
  await ap.fill('#saBody input[data-bt="split"]', '2025-10-01'); await ap.dispatchEvent('#saBody input[data-bt="split"]', 'change');
  await ap.click('#saBody [data-bt-act="run"]');
  await ap.waitForFunction(() => document.querySelectorAll('#saBody .sa-btt tbody tr').length === 8 || (review.SA.bt.err && review.SA.bt.msg), null, { timeout: 60000 });
  const st = await ap.evaluate(() => ({ err: review.SA.bt.err && review.SA.bt.msg, n: review.SA.bt.res && review.SA.bt.res.candles, split: review.SA.bt.res && review.SA.bt.res.split }));
  const pages = Ad.calls.filter(c => c.startsWith('bars:'));
  ok('the stored candles come from /api/admin/bars in pages (the next page starts before the oldest one), and the holdout date is used',
    !st.err && st.n === 6500 && pages.length === 2 && pages[0] === 'bars:-' && pages[1] === 'bars:' + stored[4999][0] && st.split === Date.UTC(2025, 9, 1) / 1000, { st, pages });
  // too few candles: a clear message, no table
  await ap.route('**/api/admin/bars**', r => r.fulfill({ json: { ok: true, tf: '5m', rows: stored.slice(0, 800) } }));
  await ap.click('#saBody [data-bt-act="run"]');
  await ap.waitForFunction(() => review.SA.bt.err, null, { timeout: 10000 });
  ok('too few candles stops with the reason', await ap.evaluate(() => /Only 800 5m candles/.test(review.SA.bt.msg) && !document.querySelector('#saBody .sa-btt')));
  // 15-minute candles sit on the 5-minute grid too, but are never 5 minutes apart
  const fifteen = walk(9000, Date.UTC(2025, 5, 2) / 1000).filter(x => x[0] % 900 === 0);
  await ap.route('**/api/admin/bars**', r => r.fulfill({ json: { ok: true, tf: '5m', rows: fifteen.slice().reverse() } }));
  await ap.evaluate(() => { review.SA.bt.err = false; review.SA.bt.msg = ''; });
  await ap.click('#saBody [data-bt-act="run"]');
  await ap.waitForFunction(() => review.SA.bt.err, null, { timeout: 10000 });
  ok('15-minute candles are refused with the reason', await ap.evaluate(() => /do not look like 5-minute candles/.test(review.SA.bt.msg)), { n: fifteen.length, msg: await ap.evaluate(() => review.SA.bt.msg) });
  await Ad.ctx.close();

  await browser.close(); app.close();
  done(errors);
})().catch(e => { console.error(e); process.exit(1); });
