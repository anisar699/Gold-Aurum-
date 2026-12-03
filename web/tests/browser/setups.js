// The setup analyzer in the page (spec acceptance 9 and 10): position boxes and liquidity bands drawn at the right
// prices, labels that never overlap, finished setups faded, a tap on a box opening its details, the panel views,
// "Copy levels", and alerts that fire once and never again after a reload. Screenshots go to tests/out.
const fs = require('node:fs'), path = require('node:path');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), serve = require('../lib/serve.js'), { ok, done } = require('../lib/check.js');
const snapshot = JSON.parse(fs.readFileSync(env.snapshot, 'utf8')), lwPath = env.lw();
const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
const frame = m => JSON.stringify(m) + '\x1e';
const tick = (mid, ms) => ({ symbol: 'XAUUSD', mid, bid: mid - 0.07, ask: mid + 0.07, timestamp: new Date(ms).toISOString() });

(async () => {
  fs.mkdirSync(env.out, { recursive: true });
  const app = await serve('S,SA,saAlerts,saFind,setLayers,overlay,candle,chart,selectTab,renderSetups');
  const browser = await chromium.launch();
  const errors = [];
  // the dark theme: the box and band checks below look for its colours
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 820 }, timezoneId: 'UTC', colorScheme: 'dark' });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.url.replace(/\/$/, '') });
  await ctx.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {   // first visit only: the reload below keeps what the page stored
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('aurum.tf', '"15m"'); localStorage.setItem('aurum.tab', '"setups"'); localStorage.setItem('aurum.saMode', '"intraday"');
      localStorage.setItem('aurum.layers', JSON.stringify({ seth: true }));
      // types are opt-in (none validated yet): switch on A, B and C as a user would
      localStorage.setItem('aurum.sa', JSON.stringify({ ver: 2, types: { A: true, B: true, C: true, D: false } }));
    }
    window.__fills = []; window.__texts = [];
    const P = CanvasRenderingContext2D.prototype, fr = P.fillRect, ft = P.fillText;
    P.fillRect = function (x, y, w, h) { const m = this.getTransform(); window.__fills.push({ s: String(this.fillStyle), x: x * m.a + m.e, y: y * m.d + m.f, w: w * m.a, h: h * m.d }); return fr.apply(this, arguments); };
    P.fillText = function (t, x, y) { const m = this.getTransform(), w = this.measureText(t).width; if (this.textBaseline === 'top' && this.textAlign === 'left') window.__texts.push({ t: String(t), x0: x * m.a + m.e, y0: y * m.d + m.f, w: w * m.a, h: 11 * m.d }); return ft.apply(this, arguments); };
  });
  const sockets = [];
  async function open() {
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push(e.message));
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await p.route(/biquote\.io\/api\//, r => {
      const k = KEYS[new URL(r.request().url()).searchParams.get('interval')];
      return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } });
    });
    await p.routeWebSocket(/biquote\.io/, ws => {
      sockets.push(ws);
      ws.onMessage(payload => {
        const m = JSON.parse(String(payload).slice(0, -1));
        if (m.protocol) ws.send(frame({}));
        if (m.target === 'Subscribe') ws.send(frame({ type: 1, target: 'ReceiveTick', arguments: [{ symbol: 'XAUUSD', ...snapshot.quote }] }));
      });
    });
    await p.goto(app.url);
    await p.waitForFunction(() => window.review && review.S.A && review.S.hubUp && review.SA.out.intraday && review.SA.out.intraday.setups.length > 0, null, { timeout: 30000 });
    return p;
  }
  const send = (target, arg) => sockets[sockets.length - 1].send(frame({ type: 1, target, arguments: [arg] }));

  const p = await open();
  // ---- chart: boxes and bands at the right prices, labels apart, finished setups faded ----
  await p.evaluate(() => { const s = review.SA.out.intraday.setups.at(-1); review.chart.timeScale().setVisibleLogicalRange({ from: review.S.bars['15m'].length - 160, to: review.S.bars['15m'].length + 8 }); window.__fills = []; window.__texts = []; review.overlay.refresh(); });
  await p.waitForTimeout(400);
  const geo = await p.evaluate(() => {
    const Y = v => review.candle.priceToCoordinate(v), out = review.SA.out.intraday;
    const shown = review.SA.hits.map(h => out.setups.find(s => s.id === h.id)).filter(Boolean);
    const box = shown.map(s => {
      const red = window.__fills.find(f => /^rgba\(239, ?83, ?80, ?/.test(f.s) && Math.abs(f.y - Math.min(Y(s.entry), Y(s.sl))) < 1.01 && Math.abs(f.h - Math.abs(Y(s.sl) - Y(s.entry))) < 1.01);
      const green = window.__fills.find(f => /^rgba\(38, ?166, ?154, ?/.test(f.s) && Math.abs(f.y - Math.min(Y(s.entry), Y(s.tps[0]))) < 1.01 && Math.abs(f.h - Math.abs(Y(s.tps[0]) - Y(s.entry))) < 1.01);
      return { id: s.id, done: s.done, red: red && red.s, green: green && green.s };
    });
    const pools = out.pools.filter(q => q.state === 'ACTIVE').slice(0, 30);
    const bands = window.__fills.filter(f => /^rgba\(255, ?138, ?101, ?0\.(09|1|2)/.test(f.s));
    const bandsOk = bands.length > 0 && bands.every(f => pools.some(q => Math.abs(f.y - Math.min(Y(q.hi), Y(q.lo))) < 1.01));
    const words = window.__texts.filter(t => /^(Entry|SL|TP[123]) [\d,]+\.\d\d|^(LONG|SHORT) · /.test(t.t));
    // one entry per label (the chart may paint twice)
    const seen = new Set(), T = window.__texts.filter(t => { const k = t.t + '|' + t.x0.toFixed(1) + '|' + t.y0.toFixed(1); if (seen.has(k)) return false; seen.add(k); return true; });
    const overlap = [];
    T.forEach((a, i) => T.forEach((b, j) => { if (j > i && a.x0 < b.x0 + b.w && a.x0 + a.w > b.x0 && a.y0 < b.y0 + b.h && a.y0 + a.h > b.y0) overlap.push([a.t, b.t]); }));
    return { box, bandsOk, bands: bands.length, words: words.map(w => w.t), overlap };
  });
  ok('every drawn setup has its red box from entry to SL and green box from entry to TP1', geo.box.length >= 2 && geo.box.every(b => b.red && b.green), geo.box);
  ok('finished setups are faded (box opacity × 0.4)', geo.box.filter(b => b.done).length > 0 && geo.box.filter(b => b.done).every(b => +b.red.match(/([\d.]+)\)$/)[1] < 0.08), geo.box.map(b => b.done + ' ' + b.red));
  ok('liquidity bands sit on their pools\' price bands', geo.bandsOk, geo.bands);
  ok('setup labels are drawn (direction, entry, SL, targets) and no two chart labels overlap', geo.words.some(w => /^Entry /.test(w)) && geo.words.some(w => /^(LONG|SHORT) · /.test(w)) && geo.overlap.length === 0, { words: geo.words.slice(0, 8), overlap: geo.overlap.slice(0, 3) });
  await p.screenshot({ path: path.join(env.out, 'setups-chart.png') });

  // ---- a tap on a box opens that setup ----
  const hit = await p.evaluate(() => { const h = review.SA.hits.at(-1), r = document.getElementById('chart').getBoundingClientRect(); review.selectTab('overview'); return { id: h.id, x: r.left + (h.x0 + h.x1) / 2, y: r.top + h.y0 + 6 }; });
  await p.mouse.click(hit.x, hit.y);
  await p.waitForTimeout(400);
  const opened = await p.evaluate(id => ({ sel: review.SA.sel, tab: review.S.tab, card: !!document.querySelector('#saBody [data-id="' + id + '"]') }), hit.id);
  ok('tapping a position box opens its details in the Setups tab', opened.sel === hit.id && opened.tab === 'setups' && opened.card, opened);
  await p.screenshot({ path: path.join(env.out, 'setups-details.png') });

  // ---- panel: views, copy levels, disclaimer ----
  await p.click('#saViews [data-v="liq"]');
  const liq = await p.evaluate(() => ({ h: [...document.querySelectorAll('#saBody h3')].map(e => e.textContent), rows: document.querySelectorAll('#saBody .sa-row').length }));
  ok('the Liquidity view lists BSL above and SSL below with rows', liq.h.length === 2 && /BSL/.test(liq.h[0]) && /SSL/.test(liq.h[1]) && liq.rows > 2, liq);
  const order = await p.evaluate(() => {
    const out = [];
    document.querySelectorAll('#saBody .sa-liq').forEach(box => {
      let list = null;
      box.childNodes.forEach(n => { if (n.tagName === 'H3') out.push(list = []); else if (n.classList && n.classList.contains('sa-row')) list.push(n.querySelector('.m').textContent.includes('active') ? 'A' : 'X'); });
    });
    return out.map(l => l.join(''));
  });
  ok('Liquidity lists the active pools nearest price before the swept and taken ones', order.length === 2 && order.every(l => /^A*X*$/.test(l)) && order.some(l => l.includes('A')), order);
  await p.click('#saBody .sa-row');
  ok('tapping a pool marks it on the chart', await p.evaluate(() => review.SA.hl != null && document.querySelector('#saBody .sa-row.hl') != null));
  await p.click('#saViews [data-v="hist"]');
  const hist = await p.evaluate(() => [...document.querySelectorAll('#saBody .sa-row')].map(e => e.textContent));
  ok('History lists setups with outcome and R, and rejected candidates with the reason', hist.some(t => /(TP\d ✓|SL ✗|Timeout|Breakeven|Expired)/.test(t)) && hist.some(t => /Rejected.*(Grade|Low R:R|SL too)/.test(t)), hist.slice(0, 4));
  const before = hist.length;
  await p.check('#saAllCand');
  const every = await p.evaluate(() => [...document.querySelectorAll('#saBody .sa-row')].map(e => e.textContent));
  ok('History shows setups and grade-C candidates by default, every rejected candidate on request', every.length > before && every.some(t => /Rejected.*(Low R:R|SL too)/.test(t)) && !hist.some(t => /Rejected.*(Low R:R|SL too)/.test(t)), { before, after: every.length });
  await p.uncheck('#saAllCand');
  await p.click('#saViews [data-v="stats"]');
  ok('Stats says "Insufficient sample" below 30 trades', /Insufficient sample/.test(await p.textContent('#saBody')));
  await p.click('#saViews [data-v="hist"]');
  await p.click('#saBody .sa-row:not(.off)');
  await p.click('#saBody .sa-card [data-act="copy"]');
  const clip = await p.evaluate(() => navigator.clipboard.readText());
  ok('Copy levels puts the order on the clipboard', /^XAUUSD (BUY|SELL)( LIMIT)? @ \d+\.\d\d SL \d+\.\d\d TP1 \d+\.\d\d TP2 \d+\.\d\d TP3 \d+\.\d\d$/.test(clip), clip);
  ok('the disclaimer is on the panel', /not financial advice and not a guarantee/.test(await p.textContent('#saDisc')));

  // ---- Levels: support and resistance of every timeframe ----
  await p.evaluate(() => review.selectTab('levels'));
  await p.waitForTimeout(700);
  const sr = await p.evaluate(() => [...document.querySelectorAll('#srTf tbody tr')].map(r => ({ tf: r.cells[0].textContent, s: r.cells[1].querySelectorAll('.srp').length, r: r.cells[2] ? r.cells[2].querySelectorAll('.srp').length : 0,
    ok: [...r.querySelectorAll('.srp.S')].every(b => +b.dataset.p <= review.S.A.price) && [...r.querySelectorAll('.srp.R')].every(b => +b.dataset.p > review.S.A.price) })));
  ok('the Levels tab lists support and resistance for every timeframe, on the right side of price', sr.map(x => x.tf).join() === '1m,5m,15m,30m,1H,4H,1D' && sr.every(x => x.s + x.r > 0 && x.s <= 2 && x.r <= 2 && x.ok), sr);
  const lad = await p.evaluate(() => [...document.querySelectorAll('#ladder .row .t')].map(e => e.textContent));
  ok('the key levels name support and resistance with their timeframe, from more than one timeframe', new Set(lad.filter(t => /^(Support|Resistance|Flip)/.test(t)).map(t => (t.match(/(1m|5m|15m|30m|1H|4H|1D)/) || [])[1])).size >= 2, lad);
  const lv = await p.evaluate(() => { const b = document.querySelector('#srTf .srp'); return { p: +b.dataset.p, n: b.dataset.n }; });
  await p.click('#srTf .srp[data-p="' + lv.p + '"]');
  const armedSr = await p.evaluate(p => ({ al: review.SA && document.querySelectorAll('#alArmed .chip').length, pressed: document.querySelector('#srTf .srp[data-p="' + p + '"]').getAttribute('aria-pressed') }), lv.p);
  ok('tapping a timeframe level arms an alert there', armedSr.al === 1 && armedSr.pressed === 'true', armedSr);
  await p.click('#srTf .srp[data-p="' + lv.p + '"]');
  ok('tapping it again cancels the alert', (await p.evaluate(() => document.querySelectorAll('#alArmed .chip').length)) === 0);
  await p.screenshot({ path: path.join(env.out, 'levels-sr.png') });

  // ---- alerts: once, and never again after a reload ----
  for (let k = 0; k < 3; k++) { send('ReceiveTick', tick(3650 + k * 0.2, Date.now() + k)); await p.waitForTimeout(80); }
  await p.waitForFunction(() => document.getElementById('status').dataset.s === 'live');
  const FAKE = "({ setups: [{ id: 'iAL-test', mode: 'intraday', type: 'A', d: 1, tf: '15m', grade: 'B', entry: 2000, sl: 1995, tps: [2006, 2012, 2018], rr: [1.2, 2.4, 3.6], limit: false, ev: [{ k: 'CREATED', t: T, p: 2000 }] }] })";
  const first = await p.evaluate(F => {
    const now = Date.now() / 1000, make = T => eval(F); review.SA.boot = now - 60; review.SA.wm.intraday = now - 60; review.SA.set.alerts.intraday = true;
    const n0 = document.querySelectorAll('#alLog div').length;
    review.saAlerts('intraday', make(now - 5)); const n1 = document.querySelectorAll('#alLog div').length;
    review.saAlerts('intraday', make(now - 5)); const n2 = document.querySelectorAll('#alLog div').length;
    return { n0, n1, n2, text: document.getElementById('alLog').textContent, wm: JSON.parse(localStorage.getItem('aurum.saWm')).intraday };
  }, FAKE);
  ok('a new setup alerts once with its levels', first.n1 === first.n0 + 1 && first.n2 === first.n1 && /15m LONG · Sweep Reversal \(B\).*Entry 2,000\.00 · SL 1,995\.00 · TP1 2,006\.00 \(1\.2R\)/.test(first.text), first);
  // a journal record from earlier visits that is outside the loaded candles, and one that was tampered with
  await p.evaluate(() => {
    const J = JSON.parse(localStorage.getItem('aurum.saJournal') || '{}'); J.intraday = J.intraday || {};
    J.intraday.iAL1700000000 = { id: 'iAL1700000000', mode: 'intraday', type: 'A', d: 1, tf: '15m', t: 1700000900, sig: 1700000000, entry: 2000, sl: 1995, tps: [2006, 2012, 2018],
      tpn: ['BSL · PDH', 'BSL · PWH', 'R-target 3R'], limit: false, sp: 0.25, score: 70, grade: 'B', checks: [['HTF bias', 20, true]], via: 'SSL · Asia L 1996.00', ev: [{ k: 'CREATED', t: 1700000900, p: 2000 }, { k: 'FILLED', t: 1700000900, p: 2000 }, { k: 'TP_HIT', n: 1, t: 1700001800, p: 2006 }], status: 'TP1', R: 0.6, done: false, fill: true };
    J.intraday.iBLbad = { id: 'iBLbad', mode: 'intraday', type: 'B', d: 1, tf: '15m', t: 1700000000, entry: 2000, sl: 1995, tps: [2006, 2012, 2018], grade: '<img src=x onerror="window.__xss=1">', score: 70, ev: [] };
    localStorage.setItem('aurum.saJournal', JSON.stringify(J));
  });
  await p.close();
  const q = await open();
  const old = await q.evaluate(() => {
    review.selectTab('setups'); review.SA.view = 'hist'; review.SA.html = ''; review.renderSetups();
    const rows = [...document.querySelectorAll('#saBody .sa-row')].map(e => e.dataset.id);
    let card = null; try { review.SA.sel = 'iAL1700000000'; review.SA.html = ''; review.renderSetups(); card = document.querySelector('#saBody .sa-card[data-id="iAL1700000000"]'); } catch (e) { card = 'error: ' + e.message; }
    return { listed: rows.includes('iAL1700000000'), card: card && card.textContent ? card.textContent.slice(0, 400) : String(card), bad: !!review.SA.J.intraday.iBLbad, xss: !!window.__xss || !!document.querySelector('#saBody img') };
  });
  ok('a journaled setup outside the loaded candles still opens its card (targets and R from the record)', old.listed && /TP1/.test(old.card) && /\+1\.20R/.test(old.card), old);
  ok('a tampered journal record is dropped, nothing from it reaches the page', !old.bad && !old.xss, old);
  const why = await q.evaluate(() => {
    const c = () => document.querySelector('#saBody .sa-card[data-id="iAL1700000000"]'), d = c().querySelector('details.sa-why');
    const life = [...c().querySelectorAll('.sa-life li')].map(li => li.className + ':' + li.textContent);
    const r = { open: d.open, text: d.textContent, life };
    d.open = false; d.dispatchEvent(new Event('toggle'));
    review.SA.html = ''; review.renderSetups();
    r.after = c().querySelector('details.sa-why').open;
    return r;
  });
  ok('an open setup explains itself: what price did, what cancels it, each target, and that the grade is a checklist, not a chance of winning',
    why.open && /Price ran the sell-side liquidity \(Asia L 1996\.00\), closed back above it/.test(why.text) && /What cancels it/.test(why.text) &&
    /Wrong if a 15m candle trades to the stop 1,995\.00/.test(why.text) && /After TP1 the stop moves to the entry 2,000\.00/.test(why.text) &&
    /TP1 2,006\.00 · BSL · PDH/.test(why.text) && /not the chance of winning/.test(why.text), why.text.slice(0, 300));
  ok('its life is shown step by step with times and prices (levels locked at publishing), then what comes next',
    /^ok:Published · levels locked/.test(why.life[0]) && /^ok:Entry filled/.test(why.life[1]) && /^good:TP1 hit · stop to entry.*2,006\.00/.test(why.life[2]) &&
    /^next:TP2.*2,012\.00/.test(why.life[3]) && /^next stop:Stop.*2,000\.00 \(entry\)/.test(why.life[why.life.length - 1]), why.life);
  ok('"Why this setup" stays closed after the panel is rebuilt, once the reader closed it', why.after === false);
  // audit D05: a finished result recorded live is final; the replay of (corrected) candles cannot replace it, and
  // replays are labelled and counted apart
  const fin = await q.evaluate(() => {
    const done = review.SA.out.intraday.setups.filter(x => x.done && x.fill != null && x.status !== 'SL'), s = done[done.length - 1];
    if (!s) return { none: true };
    review.SA.J.intraday[s.id] = Object.assign({}, s, { ev: s.ev.slice(0, 2).concat([{ k: 'SL_HIT', t: s.ev[1].t + 900, p: s.sl }]), status: 'SL', R: -1, done: true, live: true });
    review.SA.view = 'hist'; review.SA.sel = null; review.SA.html = ''; review.renderSetups();
    const rows = [...document.querySelectorAll('#saBody .sa-row:not(.off)')], row = rows.find(e => e.dataset.id === s.id), other = rows.find(e => e.dataset.id !== s.id);
    review.SA.view = 'stats'; review.SA.html = ''; review.renderSetups();
    const heads = [...document.querySelectorAll('#saBody h3.sa-sth')].map(h => h.textContent), f = review.saFind(s.id);
    review.SA.view = 'hist'; review.SA.html = ''; review.renderSetups();
    return { id: s.id, replay: { status: s.status, R: s.R }, row: row && row.textContent, other: other && other.textContent, heads, found: f && { R: f.R, status: f.status, replay: !!f.replay } };
  });
  ok('a finished result recorded live is shown even when the replay of the candles says otherwise; replays are labelled, and Stats counts the two apart (audit D05)',
    !fin.none && fin.replay.R !== -1 && fin.found.R === -1 && fin.found.status === 'SL' && !fin.found.replay && /SL ✗ −1\.0R/.test(fin.row) && /Recorded live/.test(fin.row) &&
    /Replay/.test(fin.other || '') && fin.heads[0] === 'Recorded live on this device' && fin.heads[1] === 'Replay of the loaded candles', fin);
  for (let k = 0; k < 3; k++) { send('ReceiveTick', tick(3650 + k * 0.2, Date.now() + k)); await q.waitForTimeout(80); }
  await q.waitForFunction(() => document.getElementById('status').dataset.s === 'live');
  const again = await q.evaluate(([F, T]) => {
    review.SA.set.alerts.intraday = true;
    review.saAlerts('intraday', eval(F));
    return { log: document.querySelectorAll('#alLog div').length, journal: Object.keys(JSON.parse(localStorage.getItem('aurum.saJournal') || '{}').intraday || {}).length };
  }, [FAKE, first.wm]);
  ok('after a reload the same setup does not alert again', again.log === 0, again);
  await q.close();
  await browser.close(); app.close();
  done(errors);
})().catch(e => { console.error(e); process.exitCode = 1; });
