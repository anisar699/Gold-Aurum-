// The history Worker's pure helpers (worker/history.mjs): parsing biquote, choosing what to write, the API
// shape the page reads back, and query limits.
const { ok, done } = require('./lib/check.js');
const fs = require('node:fs'), path = require('node:path'), env = require('./lib/env.js');
// orders as payCreate writes them, with the checkout limits out of the way (Pay.SQL.create's ?22–?26: open orders per
// address, orders per hour, all open orders, the first-payment rule); the limits have their own checks (security review)
const orderArgs = (...a) => [...a, ...Array(Math.max(0, 21 - a.length)).fill(null), 1e6, 1e6, 1e6, 0, 0];
(async () => {
  const H = await import(path.resolve(__dirname, '../../worker/history.mjs'));
  const snap = JSON.parse(fs.readFileSync(env.snapshot, 'utf8'));
  const bar = (iso, o, h, l, c, v, isOpen) => ({ openTime: iso, open: o, high: h, low: l, close: c, tickVolume: v, isOpen });
  const rows = H.parseRows({ bars: [
    bar('2026-11-27T10:15:00Z', 10, 12, 9, 11, 5, false),
    bar('2026-11-27T10:00:00Z', 10, 11, 9, 10.5, 4.6, false),
    bar('2026-11-27T10:15:00Z', 10, 12.5, 9, 11.2, 6, true),    // open duplicate of a closed bar: dropped
    bar('2026-11-27T10:07:00Z', 10, 11, 9, 10, 1, false),       // off the 15m grid
    bar('2026-11-27T10:30:00Z', 10, 9, 9, 10, 1, false),        // high below the close
    bar('2026-11-27T10:45:00Z', 0, 11, 9, 10, 1, false),        // no price
    bar('2026-11-27T11:00:00Z', 10, 11, 9, 10.8, -3, true)
  ] }, '15m');
  ok('parseRows keeps valid grid bars, oldest first, closed over open, volume >= 0 and whole',
    rows.length === 3 && rows.map(r => r.t).join() === [Date.parse('2026-11-27T10:00:00Z'), Date.parse('2026-11-27T10:15:00Z'), Date.parse('2026-11-27T11:00:00Z')].map(x => x / 1000).join() &&
    rows[1].c === 11 && rows[1].open === false && rows[0].v === 5 && rows[2].v === 0 && rows[2].open === true, rows);
  ok('parseRows rejects an unknown timeframe or a bad payload', H.parseRows({ bars: [] }, '2h').length === 0 && H.parseRows(null, '15m').length === 0);

  const asStored = list => new Map(list.map(r => [r.t, { o: r.o, h: r.h, l: r.l, c: r.c, v: r.v, open: r.open ? 1 : 0 }]));
  ok('nothing stored yet: the whole window is written', H.rowsToWrite(rows, new Map(), H.overlapFrom(null, 900)).length === 3);
  ok('caught up: unchanged rows are not rewritten', H.rowsToWrite(rows, asStored(rows), H.overlapFrom(rows[2].t, 900)).length === 0);
  const fixed = rows.map(r => r.t === rows[0].t ? { ...r, c: 10.25 } : r);
  ok('a late correction to a candle before the newest stored one is written (audit finding 7)',
    H.rowsToWrite(fixed, asStored(rows), H.overlapFrom(rows[2].t, 900)).map(r => r.t).join() === String(rows[0].t));
  const missing = asStored(rows); missing.delete(rows[1].t);
  ok('a row published late (missing from the store) is written', H.rowsToWrite(rows, missing, H.overlapFrom(rows[2].t, 900)).map(r => r.t).join() === String(rows[1].t));
  const reopened = rows.map(r => r.t === rows[1].t ? { ...r, open: true, c: 99 } : r);
  ok('a closed stored candle is never reopened by an open provider row', H.rowsToWrite(reopened, asStored(rows), H.overlapFrom(rows[2].t, 900)).length === 0);
  const closing = asStored(rows); closing.get(rows[2].t).open = 1;
  ok('the forming candle stored open is rewritten when it closes', H.rowsToWrite(rows.map(r => ({ ...r, open: false })), closing, H.overlapFrom(rows[2].t, 900)).map(r => r.t).join() === String(rows[2].t));
  ok('the overlap is bounded (96 candles before the newest); the daily repair reaches the whole window',
    H.overlapFrom(1e6, 900) === 1e6 - 96 * 900 && H.overlapFrom(1e6, 900, true) === -Infinity && H.rowsToWrite([{ ...rows[0], t: 1e6 - 97 * 900 }], new Map(), H.overlapFrom(1e6, 900)).length === 0);

  // ---- 6 Dec: biquote, back from an outage, served Friday's last (still open) candles flat with one tick, then
  // dropped them at the Sunday open; they stayed open and flat in the table and the daily one made the brief wrong ----
  {
    const T = 1796421300, live = { t: T, o: 3794.92, h: 3796.717, l: 3793.966, c: 3794.5, v: 240, open: true };
    const keep = new Map([[T, { ...live, open: 1 }]]), flat = { t: T, o: 3794.92, h: 3794.92, l: 3794.92, c: 3794.92, v: 1, open: true };
    ok('a forming candle is not replaced by an open copy that shrank (a narrower range, or fewer ticks): the provider started over',
      H.rowsToWrite([flat], keep, -Infinity).length === 0 && H.rowsToWrite([{ ...live, v: 200 }], keep, -Infinity).length === 0 &&
      H.rowsToWrite([{ ...live, h: 3796 }], keep, -Infinity).length === 0 && H.rowsToWrite([{ ...live, l: 3794 }], keep, -Infinity).length === 0);
    ok('a forming candle that grew is still written, and its closed copy always is (even a narrower one)',
      H.rowsToWrite([{ ...live, h: 3797, c: 3797, v: 250 }], keep, -Infinity).length === 1 && H.rowsToWrite([{ ...live, c: 3795.1, v: 241 }], keep, -Infinity).length === 1 &&
      H.rowsToWrite([{ ...flat, open: false }], keep, -Infinity).length === 1);
    const r5 = (t, open) => ({ t, o: 1, h: 2, l: 0.5, c: 1.5, v: 3, open });
    const prov = [r5(T - 600, false), r5(T + 300, false), r5(T + 600, true)];
    ok('a stored open candle the provider dropped while it has newer ones is found; the forming one, one it still sends, and one newer than its answer are not',
      H.orphans([{ ...flat, t: T }, { ...flat, t: T + 600 }, { ...flat, t: T - 600 }, { ...flat, t: T + 900 }], prov).map(x => x.t).join() === String(T) &&
      H.orphans([{ ...flat }], []).length === 0 && H.orphans(null, prov).length === 0);
    // the 5m candle of 21:55 rebuilt from the minute candles stored for it (real rows from the table on 6 Dec)
    const m1 = [{ t: T, o: 3794.92, h: 3796.717, l: 3794.164, c: 3796.377, v: 119, open: 0 }, { t: T + 60, o: 3796.294, h: 3796.294, l: 3793.966, c: 3793.966, v: 128, open: 0 },
      { t: T + 120, o: 3794.172, h: 3794.172, l: 3794.172, c: 3794.172, v: 1, open: 0 }];
    const five = { ...flat, open: 1 }, built = H.closeOrphan(five, m1, true);
    ok('a dropped candle is rebuilt from the lower timeframe: its open, the highest high, lowest low, last close, ticks summed, closed',
      built.t === T && built.o === 3794.92 && built.h === 3796.717 && built.l === 3793.966 && built.c === 3794.172 && built.v === 248 && built.open === false, built);
    const wide = H.closeOrphan({ ...five, h: 3797.5, l: 3793.5, v: 400 }, m1, true);
    ok('the rebuilt candle never narrows what the stored copy saw (its high, low and ticks)', wide.h === 3797.5 && wide.l === 3793.5 && wide.c === 3794.172 && wide.v === 400, wide);
    const as = x => x.open === false && x.o === five.o && x.h === five.h && x.l === five.l && x.c === five.c && x.v === five.v;
    ok('without lower candles that cover the period it is closed as stored: no lower timeframe (1m), none stored, a different open (they start late), the lower timeframe not past the period',
      as(H.closeOrphan(five, [], false)) && as(H.closeOrphan(five, [], true)) && as(H.closeOrphan(five, m1.slice(1), true)) && as(H.closeOrphan(five, m1, false)) && as(H.closeOrphan(five, null, true)));
    // the chart audit's case (TA5): a 5m candle on a Tuesday afternoon with only its first minute stored, the minute
    // series going on past it. Missing minutes while the market is open: closed as stored, never the older 1m close.
    const X = 1796738400, st = { t: X, o: 3604, h: 3606, l: 3603, c: 3604.5, v: 50, open: 1 }, mn = k => ({ t: X + 60 * k, o: 3604 + k * 0.1, h: 3605 + k * 0.1, l: 3602, c: 3604.2 + k * 0.1, v: 10, open: 0 });
    const only1 = H.closeOrphan(st, [{ ...mn(0), c: 3600.2 }], true, 300, 60), full = H.closeOrphan(st, [0, 1, 2, 3, 4].map(mn), true, 300, 60), hole = H.closeOrphan(st, [0, 1, 3, 4].map(mn), true, 300, 60);
    ok('a dropped candle whose lower candles stop early (or miss one) while the market is open is closed as stored, keeping its own close',
      only1.c === 3604.5 && only1.h === 3606 && only1.open === false && hole.c === 3604.5 && hole.open === false, { only1, hole });
    ok('with every lower candle there it is rebuilt (close from the last minute)', full.c === 3604.6 && full.open === false && full.v === 50, full);
    const partSub = H.closeOrphan(st, [0, 1, 2, 3, 4].map(mn).map((x, k) => k === 4 ? { ...x, open: 2 } : x), true, 300, 60);
    ok('provenance (TA5): closed as stored it is marked incomplete (stored as open = 2), rebuilt from complete minutes it is not, rebuilt from a minute that was itself incomplete it is',
      only1.inc === true && hole.inc === true && full.inc === false && partSub.inc === true && H.openCol(only1) === 2 && H.openCol(full) === 0 && H.openCol({ open: true }) === 1, { only1: only1.inc, full: full.inc, partSub: partSub.inc });
    const sto = new Map([[X, { t: X, o: 3604, h: 3606, l: 3603, c: 3604.5, v: 50, open: 2 }]]);
    ok('an incomplete stored candle: a later open copy from the provider never replaces it; its closed copy does, even with the same prices',
      H.rowsToWrite([{ ...sto.get(X), h: 3609, open: true }], sto).length === 0 && H.rowsToWrite([{ ...sto.get(X), open: false }], sto).length === 1, null);
    const bq = H.toBiquote([{ t: X, o: 1, h: 2, l: 0.5, c: 1.5, v: 1, open: 2 }, { t: X + 300, o: 1, h: 2, l: 0.5, c: 1.5, v: 1, open: 1 }], '5m').bars;
    ok('served to the chart, an incomplete candle is closed and says partial; a forming one is open', bq[1].isOpen === false && bq[1].partial === true && bq[0].isOpen === true && !bq[0].partial, bq);
    const fri = H.closeOrphan(five, m1, true, 300, 60);
    ok('the minutes before Friday\'s close may pass without a trade: the 21:55 candle is still rebuilt from 21:55–21:57', fri.c === 3794.172 && fri.h === 3796.717, fri);
    const F20 = 1796414400, hr = k => ({ t: F20 + 3600 * k, o: 1, h: 2, l: 0.5, c: 1.5, v: 1 });
    ok('slots while the market is shut need no candle: Friday\'s 20:00 four-hour candle is covered by its 20:00 and 21:00 hours; a Tuesday hour without its second half-hour is not',
      H.covers(F20, 14400, 3600, [hr(0), hr(1)]) && !H.covers(X, 3600, 1800, [{ t: X }]) && H.covers(X, 3600, 1800, [{ t: X }, { t: X + 1800 }]));
    ok('every timeframe but 1m has the one below it to be rebuilt from', H.TFS.slice(1).every((tf, k) => H.LOWER[tf] === H.TFS[k]) && !H.LOWER['1m']);
  }

  const real = H.parseRows({ bars: snap.candles['15m'] }, '15m');
  const api = H.toBiquote(real, '15m');
  ok('the API answers newest first in biquote\'s shape', api.symbol === 'XAUUSD' && api.interval === '15m' && api.bars.length === real.length &&
    Date.parse(api.bars[0].openTime) > Date.parse(api.bars[1].openTime) && 'tickVolume' in api.bars[0] && 'isOpen' in api.bars[0]);
  const back = H.parseRows(api, '15m');
  ok('stored candles read back exactly as written', JSON.stringify(back) === JSON.stringify(real), { n: real.length });
  ok('every biquote timeframe parses from the fixture', ['1m', '5m', '15m', '30m', '1H', '4H', '1D'].every(k => H.parseRows({ bars: snap.candles[k] }, k.toLowerCase()).length >= 100));

  const q = s => H.readQuery(new URLSearchParams(s));
  ok('query: known timeframe, default and clamped limits', q('tf=15m').limit === 1200 && q('tf=1D').tf === '1d' && q('tf=1h&limit=99999').limit === 5000 && q('tf=1h&limit=0').limit === 1 && q('tf=2h') === null && q('') === null);
  // ---- the D1 statements on SQLite (report 2 L-01): trim keeps exactly KEEP rows; status is one query ----
  let sqlite = null; try { sqlite = require('node:sqlite'); } catch { console.log('SKIP the SQL checks need Node 22.5+ (node:sqlite)'); }
  if (sqlite) {
    const db = new sqlite.DatabaseSync(':memory:');
    db.exec(H.SQL.schema);
    const put = (tf, n, open) => db.prepare(H.SQL.upsert).run(tf, JSON.stringify(Array.from({ length: n }, (_, k) => ({ t: 1e9 + k * 60, o: 1, h: 2, l: 0.5, c: 1.5, v: 3, open: open && k === n - 1 ? 1 : 0 }))));
    put('1m', 25, true); put('5m', 4, false);
    db.prepare(H.SQL.trim).run('1m', 10);
    const n1 = db.prepare("SELECT COUNT(*) AS n, MIN(t) AS lo FROM bars WHERE tf = '1m'").get();
    ok('trim keeps exactly the newest KEEP rows (not KEEP + 1)', n1.n === 10 && n1.lo === 1e9 + 15 * 60, n1);
    db.prepare(H.SQL.trim).run('5m', 10);
    ok('trim leaves a timeframe with fewer rows than KEEP alone', db.prepare("SELECT COUNT(*) AS n FROM bars WHERE tf = '5m'").get().n === 4);
    const rows = db.prepare(H.SQL.status).all().map(r => ({ ...r }));
    ok('status: one grouped query gives every stored timeframe\'s range, rows and open count',
      rows.length === 2 && rows.find(r => r.tf === '1m').rows === 10 && rows.find(r => r.tf === '1m').open === 1 && rows.find(r => r.tf === '5m').open === 0, rows);
    // the open candles are found through the partial index (an error, not a full scan, if it cannot be used)
    db.exec(H.SQL.openIndex); db.exec(H.SQL.openIndex);
    db.prepare(H.SQL.upsert).run('1m', JSON.stringify([{ t: 1e9 + 18 * 60, o: 1, h: 2, l: 0.5, c: 1.5, v: 3, open: 1 }]));
    const open1 = db.prepare(H.SQL.openRows).all('1m').map(r => r.t), plan = db.prepare('EXPLAIN QUERY PLAN ' + H.SQL.openRows).all('1m').map(r => r.detail).join(' ');
    ok('the open candles of a timeframe come from the partial index: only open rows, the index created once',
      open1.join() === [1e9 + 18 * 60, 1e9 + 24 * 60].join() && /bars_open/.test(plan) && db.prepare(H.SQL.openRows).all('5m').length === 0, { open1, plan });
    db.prepare(H.SQL.upsert).run('1m', JSON.stringify([{ t: 1e9 + 18 * 60, o: 1, h: 2, l: 0.5, c: 1.5, v: 3, open: 0 }]));
    ok('a candle written closed leaves the index', db.prepare(H.SQL.openRows).all('1m').map(r => r.t).join() === String(1e9 + 24 * 60));
    const span = db.prepare(H.SQL.span).all('1m', 1e9 + 15 * 60, 1e9 + 20 * 60).map(r => r.t);
    ok('a period\'s lower candles, oldest first, end excluded; the first candle from a time on (is the timeframe past the period?)',
      span.join() === [15, 16, 17, 18, 19].map(k => 1e9 + k * 60).join() && db.prepare(H.SQL.after).get('1m', 1e9 + 20 * 60).t === 1e9 + 20 * 60 && !db.prepare(H.SQL.after).get('1m', 1e9 + 25 * 60), span);

    // 6 Dec, the rows as they were in the table: Friday 4 Dec's last candle of every timeframe open and flat (one tick),
    // biquote no longer sending them at the Sunday open. collect()'s order (1m up) closes them; the daily candle comes
    // out of the 4-hour ones, the 4-hour one out of the hours, and so on down to the minutes.
    const D1 = d => ({ prepare: q => { const st = d.prepare(q); return { bind: (...a) => ({ all: async () => ({ results: st.all(...a).map(r => ({ ...r })) }),
      first: async () => { const r = st.get(...a); return r ? { ...r } : null; } }) }; } });
    const inc = new sqlite.DatabaseSync(':memory:'); inc.exec(H.SQL.schema); inc.exec(H.SQL.openIndex);
    const R = (t, o, h, l, c, v, open) => ({ t, o, h, l, c, v, open });
    const table = {
      '1m': [R(1796421300, 3794.92, 3796.717, 3794.164, 3796.377, 119, 0), R(1796421360, 3796.294, 3796.294, 3793.966, 3793.966, 128, 0), R(1796421420, 3794.172, 3794.172, 3794.172, 3794.172, 1, 1)],
      '5m': [R(1796420700, 3789.814, 3794.473, 3788.601, 3790.665, 936, 0), R(1796421000, 3790.613, 3795.86, 3790.613, 3794.915, 711, 0), R(1796421300, 3794.92, 3794.92, 3794.92, 3794.92, 1, 1)],
      '15m': [R(1796419800, 3783.968, 3792.622, 3783.914, 3790.093, 1486, 0), R(1796420700, 3789.814, 3789.814, 3789.814, 3789.814, 1, 1)],
      '30m': [R(1796418000, 3786.514, 3787.09, 3780.666, 3783.767, 2964, 0), R(1796419800, 3783.968, 3783.968, 3783.968, 3783.968, 1, 1)],
      '1h': [R(1796410800, 3767.388, 3789.724, 3766.178, 3784.51, 9342, 0), R(1796414400, 3784.787, 3790.014, 3778.616, 3786.567, 12783, 0), R(1796418000, 3786.514, 3786.514, 3786.514, 3786.514, 1, 1)],
      '4h': [R(1796342400, 3728.276, 3754.436, 3688.083, 3690.639, 46490, 0), R(1796356800, 3690.593, 3691.969, 3630.799, 3631.425, 37838, 0), R(1796371200, 3630.648, 3658.528, 3630.648, 3656.04, 26306, 0),
        R(1796385600, 3655.937, 3741.503, 3630.947, 3732.996, 65667, 0), R(1796400000, 3732.742, 3789.724, 3732.742, 3784.51, 42271, 0), R(1796414400, 3784.787, 3784.787, 3784.787, 3784.787, 1, 1)],
      '1d': [R(1796256000, 3642.526, 3778.142, 3637.653, 3728.456, 269554, 0), R(1796342400, 3728.276, 3728.276, 3728.276, 3728.276, 1, 1)]
    };
    // Sunday 6 Dec: each timeframe's forming candle, the newest in biquote's answer (which lacks Friday's last one)
    const sun = { '1m': 1796598000, '5m': 1796598000, '15m': 1796598000, '30m': 1796598000, '1h': 1796598000, '4h': 1796587200, '1d': 1796515200 };
    for (const tf of H.TFS) {
      table[tf].push(R(sun[tf], 3788.662, 3790, 3788, 3789, 50, 1));
      inc.prepare(H.SQL.upsert).run(tf, JSON.stringify(table[tf]));
    }
    const said = {};
    for (const tf of H.TFS) {
      const answer = table[tf].filter(r => !r.open || r.t === sun[tf]).map(r => ({ ...r, open: !!r.open }));
      const closed = await H.closeOrphans(D1(inc), tf, answer);
      said[tf] = closed.map(x => x.t);
      if (closed.length) inc.prepare(H.SQL.upsert).run(tf, JSON.stringify(closed.map(x => ({ ...x, open: H.openCol(x) }))));
    }
    const get = (tf, t) => ({ ...inc.prepare('SELECT o, h, l, c, v, open FROM bars WHERE tf = ?1 AND t = ?2').get(tf, t) });
    const day = get('1d', 1796342400), h4 = get('4h', 1796414400), m1 = get('1m', 1796421420);
    // the last minute had only the provider's copy while it was open (one tick): it is closed as it was and marked
    // incomplete (2), and so is every candle rebuilt from it, up to the day (they are over, but may miss its last trades)
    ok('Friday 4 Dec rebuilt: open 3728.276, high 3796.717, low 3630.648, close 3794.172 (the last minute), its ticks, closed and marked incomplete',
      day.o === 3728.276 && day.h === 3796.717 && day.l === 3630.648 && day.c === 3794.172 && day.v === 237700 && day.open === 2, day);
    ok('its 20:00 four-hour candle and 21:00 hour likewise; the last minute (nothing below it) closed as it was, incomplete',
      h4.o === 3784.787 && h4.h === 3796.717 && h4.l === 3778.616 && h4.c === 3794.172 && h4.v === 19128 && h4.open === 2 &&
      get('1h', 1796418000).l === 3780.666 && get('1h', 1796418000).v === 6345 && m1.c === 3794.172 && m1.open === 2, { h4, m1 });
    ok('the archive status counts them apart from the forming candles; the backtest reads none of them (open = 0 only)',
      H.TFS.every(tf => inc.prepare(H.SQL.status).all().find(r => r.tf === tf).partial === 1 && inc.prepare(H.SQL.status).all().find(r => r.tf === tf).open === 1) &&
      /FROM bars WHERE tf = \?1 AND open = 0 AND/.test(fs.readFileSync(path.resolve(__dirname, '../../worker/index.mjs'), 'utf8')));
    ok('one dropped candle per timeframe was closed; the forming ones stay open',
      H.TFS.every(tf => said[tf].length === 1) && H.TFS.every(tf => inc.prepare(H.SQL.openRows).all(tf).map(r => r.t).join() === String(sun[tf])), said);
  }
  {
    const src = fs.readFileSync(path.resolve(__dirname, '../../worker/index.mjs'), 'utf8');
    ok('biquote requests from the Worker time out (report 2 M-01)', /AbortSignal\.timeout\(FETCH_MS\)/.test(src));
    ok('the empty-store backfill is started once at a time per timeframe', /backfill\.get\(q\.tf\)/.test(src) && /backfill\.set\(q\.tf/.test(src));
    ok('only /api/history and /api/history/status are history paths (exact match)', /path === '\/api\/history' && m === 'GET'/.test(src) && /path === '\/api\/history\/status' && m === 'GET'/.test(src) && !/startsWith\('\/api\/history'\)/.test(src));
  }

  // ---- the history snapshot (one ready-made row per timeframe) ----
  {
    const T0 = 1764500000 - (1764500000 % 900), mk = (k, c, open) => ({ t: T0 + k * 900, o: 1, h: c + 1, l: 0.5, c, v: k, open });
    const prev = JSON.stringify(H.toBiquote([mk(0, 10), mk(1, 11), mk(2, 12, true)], '15m'));
    const next = JSON.parse(H.mergeSnapshot(prev, [mk(2, 12.5, false), mk(3, 13, true), mk(1, 11.25, false)], '15m', 3));
    ok('a run\'s writes update the snapshot: corrections applied, the forming candle closed, a new one added, newest n kept',
      next.bars.length === 3 && next.bars[0].isOpen === true && next.bars[0].close === 13 && next.bars[1].close === 12.5 && next.bars[1].isOpen === false &&
      next.bars[2].close === 11.25 && next.interval === '15m', next.bars.map(b => [b.close, b.isOpen]));
    ok('a broken previous snapshot is replaced by the writes alone', JSON.parse(H.mergeSnapshot('not json', [mk(5, 9)], '15m')).bars.length === 1);
    // audit R1: a run with nothing to write still sees a snapshot left behind by an earlier, interrupted run
    const tab = { t: T0 + 2 * 900, o: 1, h: 13, l: 0.5, c: 12, open: 0 };
    ok('a snapshot behind the table is noticed (an older newest candle, or the same candle still open or with other prices); one that matches is not; no row, nothing to rebuild (audit R1)',
      H.snapBehind(JSON.stringify(H.toBiquote([mk(0, 10), mk(1, 11)], '15m')), tab) && H.snapBehind(prev, tab) &&
      !H.snapBehind(JSON.stringify(H.toBiquote([mk(1, 11), tab], '15m')), tab) && H.snapBehind('not json', tab) && !H.snapBehind(prev, null));
    if (sqlite) {
      // two writers at once: a snapshot never replaces one whose newest candle is later
      const db = new sqlite.DatabaseSync(':memory:'); db.exec(H.SQL.snapSchema);
      const put = rows => db.prepare(H.SQL.snapPut).run('15m', 1, JSON.stringify(H.toBiquote(rows, '15m')));
      const top = () => JSON.parse(db.prepare(H.SQL.snapGet).get('15m').body).bars[0];
      put([mk(0, 10), mk(1, 11)]); put([mk(0, 10), mk(1, 11), mk(2, 12)]); const a1 = top().close;
      put([mk(0, 10), mk(1, 11)]); const a2 = top().close;
      put([mk(1, 11), mk(2, 12.5)]); const a3 = top().close;
      ok('the snapshot row keeps the later data when two writers race: an older one is not written over a newer one; the same newest candle (a correction) is (audit R1)', a1 === 12 && a2 === 12 && a3 === 12.5, { a1, a2, a3 });
    }
  }

  // ---- accounts (worker/auth.mjs) ----
  const Au = await import(path.resolve(__dirname, '../../worker/auth.mjs'));
  {
    const h = await Au.hashPassword('correct horse');
    ok('passwords are stored as salted PBKDF2-SHA256 and verified; a wrong one fails', /^pbkdf2\$20000\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/.test(h) &&
      await Au.verifyPassword('correct horse', h) && !(await Au.verifyPassword('correct horsf', h)) && !(await Au.verifyPassword('x', 'garbage')), h);
    ok('two hashes of the same password differ (random salt)', h !== await Au.hashPassword('correct horse'));
    const t0 = performance.now(); await Au.verifyPassword('correct horse', h); const ms = performance.now() - t0;
    ok('one password check costs a few ms (the Free plan allows 10 ms CPU per request)', ms < 8, { ms: +ms.toFixed(1) });
    const tok = Au.randomToken(), c = Au.readSessionCookie('a=1; ' + Au.COOKIE + '=42.' + tok + '; b=2');
    ok('the session cookie is read back as user id and token; malformed ones are ignored', c && c.id === 42 && c.token === tok &&
      !Au.readSessionCookie(Au.COOKIE + '=42') && !Au.readSessionCookie(Au.COOKIE + '=x.' + tok) && !Au.readSessionCookie(''), c);
    const sc = Au.sessionCookie(42, tok, true);
    ok('the cookie is HttpOnly, SameSite=Lax, Secure on https, 30 days', /HttpOnly/.test(sc) && /SameSite=Lax/.test(sc) && /Secure/.test(sc) && /Max-Age=2592000/.test(sc) && !/Secure/.test(Au.sessionCookie(1, tok, false)));
    const now = 1800000000, hh = await Au.tokenHash(tok), row = { sid: hh, sid_at: now - 60, disabled: 0, expires: now + 100 };
    ok('a session is valid only for the newest login, an enabled account, before its expiry and within 30 days',
      Au.sessionProblem(row, hh, now) === null && Au.sessionProblem(row, await Au.tokenHash('other'), now) === 'other-device' &&
      Au.sessionProblem({ ...row, disabled: 1 }, hh, now) === 'disabled' && Au.sessionProblem({ ...row, expires: now }, hh, now) === 'expired' &&
      Au.sessionProblem({ ...row, sid: null }, hh, now) === 'logged-out' && Au.sessionProblem({ ...row, sid_at: now - 31 * 86400 }, hh, now) === 'timeout' &&
      Au.sessionProblem(null, hh, now) === 'logged-out' && Au.sessionProblem({ ...row, expires: null }, hh, now) === null);
    ok('usernames: 3–32 letters, digits, dot, dash, underscore', Au.cleanUsername(' ali.khan_1 ') === 'ali.khan_1' && !Au.cleanUsername('ab') && !Au.cleanUsername('a b c') && !Au.cleanUsername('x'.repeat(33)) && !Au.cleanUsername('<b>x</b>'));
    ok('passwords: 8–128 characters', !Au.passwordProblem('12345678') && !!Au.passwordProblem('1234567') && !!Au.passwordProblem('x'.repeat(129)));
    const g = Au.generatePassword();
    ok('generated passwords: 12 characters without look-alikes', /^[a-km-zA-HJ-NP-Z2-9]{12}$/.test(g) && g !== Au.generatePassword(), g);
    ok('a search is matched literally (% and _ escaped)', Au.likePattern(' a_b%') === '%a\\_b\\%%' && Au.likePattern('') === '');
    ok('expiry: none, or a whole number of seconds', Au.cleanExpiry(null, now).value === null && Au.cleanExpiry(now + 5, now).value === now + 5 && !Au.cleanExpiry('abc', now).ok && !Au.cleanExpiry(now + 1.5, now).ok);
  }
  if (sqlite) {
    const db = new sqlite.DatabaseSync(':memory:'), now = 1800000000, cut = now - 30 * 86400;
    Au.SQL.schema.forEach(q => db.exec(q));
    const add = (u, exp, extra = {}) => db.prepare(Au.SQL.create).run(u, 'x', extra.role || 'user', exp, extra.note || '', now, extra.trial ? 1 : 0);
    add('boss', null, { role: 'admin' }); add('ali', now + 86400 * 30, { note: 'Ali 0300' }); add('sara', now + 3 * 86400, { trial: true }); add('old', now - 10); add('off', null);
    db.prepare("UPDATE users SET disabled = 1 WHERE username = 'off'").run();
    db.prepare(Au.SQL.signIn).run(2, 'hash', now - 60, '1.2.3.4', 'ua');
    let dup = null; try { add('ALI', null); } catch (e) { dup = e.message; }
    ok('usernames are unique regardless of case', /UNIQUE/.test(dup || ''), dup);
    ok('sign-in looks up the name regardless of case', db.prepare(Au.SQL.byName).get('Ali').username === 'ali');
    const list = st => db.prepare(Au.SQL.list).all('', st, now, cut, 50, 0).map(r => r.username).join();
    ok('the admin list filters: active, expiring in 7 days, expired, disabled, trials', list('all') === 'off,old,sara,ali,boss' && list('active') === 'sara,ali,boss' &&
      list('expiring') === 'sara' && list('expired') === 'old' && list('disabled') === 'off' && list('trial') === 'sara', { all: list('all'), active: list('active') });
    ok('search covers the username and the note', db.prepare(Au.SQL.list).all(Au.likePattern('0300'), 'all', now, cut, 50, 0).map(r => r.username).join() === 'ali' &&
      db.prepare(Au.SQL.count).get(Au.likePattern('a'), 'all', now).n === 2);
    const st = { ...db.prepare(Au.SQL.stats).get(now, cut) };
    ok('stats: total, active, expiring, expired, disabled, running trials, signed in', st.total === 5 && st.active === 3 && st.expiring === 1 && st.expired === 1 && st.disabled === 1 &&
      st.trials === 1 && st.signed_in === 1, st);
    // an older users table (before trials) gains the column, keeping its rows
    const old = new sqlite.DatabaseSync(':memory:');
    old.exec(Au.SQL.schema[0].replace(/,\s*trial INTEGER NOT NULL DEFAULT 0\)$/, ')'));
    old.exec("INSERT INTO users (username, pass, created) VALUES ('x', 'p', 1)");
    Au.SQL.migrate.forEach(q => old.exec(q));
    let again = null; try { Au.SQL.migrate.forEach(q => old.exec(q)); } catch (e) { again = e.message; }
    ok('the trial column is added to an existing users table; running it again reports a duplicate column', old.prepare('SELECT trial FROM users').get().trial === 0 && /duplicate column/i.test(again || ''), again);
    db.prepare(Au.SQL.logLogin).run(2, now, 'ip', 'ua', 1, null);
    Au.SQL.remove.forEach(q => db.prepare(q).run(2));
    ok('deleting an account removes its sign-in records', db.prepare('SELECT COUNT(*) AS n FROM logins').get().n === 0 && !db.prepare(Au.SQL.byId).get(2));
  }

  // ---- the published backtest result (worker/validation.mjs) ----
  {
    const V = await import(path.resolve(__dirname, '../../worker/validation.mjs'));
    const T = 1.8e9, base = { source: 'csv', label: 'MT5 <b>gold</b>', from: T - 600 * 86400, to: T - 86400, split: T - 200 * 86400, candles: 140000, data: '1a2b3c4d', rules: '2026-12-07' };
    const row = (type, mode, n20, n30, exp20, exp30, pass) => ({ type, mode, n20, n30, exp20, exp30, pass });
    const c = V.cleanValidation({ ...base, rows: [row('A', 'scalp', 260, 251, 0.21, 0.14, false), row('B', 'scalp', 199, 250, 0.3, 0.2, true), row('C', 'intraday', 300, 300, 0.1, -0.01, true), row('D', 'intraday', 300, 300, 0.123456, 0.001, false)] }, T);
    ok('the pass rule is the Worker\'s own: N >= 200 and average R > 0 at both spreads (the sent "pass" is ignored)',
      c.value && c.value.rows.map(r => r.pass).join() === 'true,false,false,true' && c.value.rows[3].exp20 === 0.123 && c.value.at === T && c.value.data === '1a2b3c4d' && c.value.rules === '2026-12-07', c);
    // chart audit TA8: a summary that cannot come from its own range is refused; a result names its data and rules
    const one = [row('A', 'scalp', 200, 200, 0.2, 0.2)], hold = Math.floor((base.to - base.split) / 300) + 1;
    const odd = { 'one candle': { ...base, candles: 1, rows: one }, 'fewer than 2,000 candles': { ...base, candles: 1999, rows: one },
      'more candles than the range holds': { ...base, candles: Math.floor((base.to - base.from) / 300) + 2, rows: one },
      'more holdout trades than holdout candles': { ...base, rows: [row('A', 'scalp', hold + 1, 200, 0.2, 0.2)] },
      'no data fingerprint': { ...base, data: undefined, rows: one }, 'a fingerprint that is not 8 hex digits': { ...base, data: '<b>', rows: one },
      'no rules version': { ...base, rules: '', rows: one } };
    ok('impossible counts (200 trades from one candle, more candles than the range, more trades than holdout candles) and a result without its data or rules are refused',
      Object.values(odd).every(b => !!V.cleanValidation(b, T).error) && !V.cleanValidation({ ...base, rows: [row('A', 'scalp', hold, hold, 0.2, 0.2)] }, T).error,
      Object.fromEntries(Object.entries(odd).map(([k, b]) => [k, V.cleanValidation(b, T).error || 'accepted'])));
    ok('the label is cleaned of markup', c.value.label === 'MT5 bgold/b');
    const bad = [{ ...base, source: 'x', rows: [row('A', 'scalp', 1, 1, 0, 0)] }, { ...base, rows: [] }, { ...base, rows: [row('E', 'scalp', 1, 1, 0, 0)] },
      { ...base, rows: [row('A', 'scalp', 1, 1, 0, 0), row('A', 'scalp', 1, 1, 0, 0)] }, { ...base, rows: [row('A', 'scalp', 1.5, 1, 0, 0)] }, { ...base, rows: [row('A', 'scalp', 1, 1, NaN, 0)] },
      { ...base, split: T, rows: [row('A', 'scalp', 1, 1, 0, 0)] }, { ...base, to: T + 30 * 86400, rows: [row('A', 'scalp', 1, 1, 0, 0)] }];
    ok('a bad source, no rows, an unknown type, a repeated row, a fractional N, a non-number, a split outside the range or a future end are refused', bad.every(b => !!V.cleanValidation(b, T).error), bad.map(b => V.cleanValidation(b, T).error));
    const back = V.parseValidation(JSON.stringify(c.value));
    ok('a stored result reads back the same (its date kept); damaged text reads as none', JSON.stringify(back) === JSON.stringify(c.value) && V.parseValidation('{bad') === null && V.parseValidation(null) === null);
  }

  // ---- the landing settings (worker/site.mjs) ----
  {
    const Si = await import(path.resolve(__dirname, '../../worker/site.mjs'));
    const good = Si.cleanSite({ whatsapp: '+92 300-1234567', trial: true, plans: [{ name: 'Monthly', price: 'Rs 3,000', period: 'per month', features: 'Live chart\n\nAlerts', best: true }] });
    ok('landing settings: plans keep name, price, period and features; a WhatsApp number from an older version is dropped (email is the contact)', good.value && !('whatsapp' in good.value) &&
      !('whatsapp' in Si.publicSite(Si.parseSite(JSON.stringify({ whatsapp: '923001234567' })))) &&
      good.value.plans[0].features.join() === 'Live chart,Alerts' && good.value.plans[0].best === true, good);
    ok('landing settings: a plan without a price, or more than 4 plans are refused', 
      !!Si.cleanSite({ plans: [{ name: 'X' }] }).error && !!Si.cleanSite({ plans: [1, 2, 3, 4, 5].map(n => ({ name: 'P' + n, price: '1' })) }).error);
    ok('landing settings: stored text that is broken falls back to the defaults', Si.parseSite('nope').support === 'support@xauusdterminal.com' && Si.parseSite(null).plans.length === 0);
    const px = v => Si.cleanSite({ plans: [{ name: 'Pro', price: v }] }).value.plans[0].price;
    ok('prices written "10$" or "10 USD" read "$10"; other currencies are kept as written', px('10$') === '$10' && px('12.5 usd') === '$12.5' && px('$10') === '$10' &&
      px('Rs 3,000') === 'Rs 3,000' && px('10 EUR') === '10 EUR' && Si.parseSite(JSON.stringify({ plans: [{ name: 'Pro', price: '10$' }] })).plans[0].price === '$10');
    ok('the support email: settings saved before it existed get the default; it can be changed or emptied; a bad address is refused; the public view has it',
      Si.parseSite(JSON.stringify({ whatsapp: '923001234567' })).support === 'support@xauusdterminal.com' && Si.parseSite(null).support === 'support@xauusdterminal.com' &&
      Si.cleanSite({ support: ' Help@Example.com ' }).value.support === 'help@example.com' && Si.cleanSite({ support: '' }).value.support === '' &&
      !!Si.cleanSite({ support: 'not an email' }).error && !!Si.cleanSite({ support: 'a@b.com"><script>' }).error &&
      Si.publicSite(Si.parseSite(null)).support === 'support@xauusdterminal.com');
  }

  // ---- the visitor's own free trial (worker/trial.mjs) ----
  {
    const Tr = await import(path.resolve(__dirname, '../../worker/trial.mjs'));
    ok('one mailbox, one trial: emails are compared without case, "+tags" and (for Gmail) dots',
      Tr.normEmail('Ali.Khan+promo@GMail.com') === 'alikhan@gmail.com' && Tr.normEmail('alikhan@googlemail.com') === 'alikhan@gmail.com' &&
      Tr.normEmail('John.Doe+x@Example.com') === 'john.doe@example.com' && Tr.normEmail('bad') === '');
    if (sqlite) {
      const tdb = new sqlite.DatabaseSync(':memory:'); Tr.SQL.schema.forEach(q => tdb.exec(q));
      const now = 1800000000;
      tdb.prepare(Tr.SQL.add).run('alikhan@gmail.com', '1.2.3.4', 'ali', now - 3600);
      tdb.prepare(Tr.SQL.add).run('old@example.com', '1.2.3.4', 'old', now - 2 * 86400);
      ok('trial limits: an email that had a trial is found; per network only the last 24 hours count; the day total counts everyone',
        !!tdb.prepare(Tr.SQL.byEmail).get(Tr.normEmail('ali.khan@gmail.com')) && !tdb.prepare(Tr.SQL.byEmail).get('new@example.com') &&
        tdb.prepare(Tr.SQL.byIp).get('1.2.3.4', now - 86400).n === 1 && tdb.prepare(Tr.SQL.byIp).get('5.6.7.8', now - 86400).n === 0 && tdb.prepare(Tr.SQL.today).get(now - 86400).n === 1);
    }
  }

  // ---- Help & Support: the contact form's tickets (worker/support.mjs) ----
  {
    const Sup = await import(path.resolve(__dirname, '../../worker/support.mjs')), Si3 = await import(path.resolve(__dirname, '../../worker/site.mjs')), Au3 = await import(path.resolve(__dirname, '../../worker/auth.mjs'));
    const clean = b => Sup.cleanTicket(b, Si3.validEmail, Au3.cleanUsername);
    const good = clean({ topic: 'payment', email: ' Me@Example.com ', username: 'sara', order: 'A'.repeat(22), message: '  My payment\r\nis not shown yet.  ' });
    ok('contact form: a topic from the list, a real email, a message of 10–3,000 characters; username and order ID kept only when valid',
      good.value && good.value.email === 'me@example.com' && good.value.message === 'My payment\nis not shown yet.' && good.value.order === 'A'.repeat(22) && good.value.username === 'sara' &&
      !!clean({ topic: 'x', email: 'a@b.co', message: 'long enough text' }).error && !!clean({ topic: 'other', email: 'nope', message: 'long enough text' }).error &&
      !!clean({ topic: 'other', email: 'a@b.co', message: 'short' }).error && !!clean({ topic: 'other', email: 'a@b.co', message: 'x'.repeat(3001) }).error &&
      clean({ topic: 'other', email: 'a@b.co', message: 'long enough text', order: 'bad id', username: 'a b' }).value.order === '' &&
      clean({ topic: 'other', email: 'a@b.co', message: 'long enough text', username: 'a b' }).value.username === '', good);
    if (sqlite) {
      const sdb = new sqlite.DatabaseSync(':memory:'); Sup.SQL.schema.forEach(q => sdb.exec(q));
      const t0 = 1800000000;
      for (let i = 0; i < 3; i++) sdb.prepare(Sup.SQL.add).run(t0 + i, 'payment', 'a@b.co', '', '', 'message ' + i, null, '1.2.3.4', 'ua');
      sdb.prepare(Sup.SQL.done).run(1, t0 + 10);
      const list = st => sdb.prepare(Sup.SQL.list).all(st, 50, 0).map(r => r.id).join();
      ok('tickets: numbered from #1001; new, done and all lists newest first; counts of open ones; per-address count for the hour',
        Sup.ticketNo(1) === 1001 && list('new') === '3,2' && list('done') === '1' && list('all') === '3,2,1' && sdb.prepare(Sup.SQL.counts).get().open === 2 &&
        sdb.prepare(Sup.SQL.byIp).get('1.2.3.4', t0 - 3600).n === 3 && Number(sdb.prepare(Sup.SQL.reopen).run(1).changes) === 1 && list('new') === '3,2,1' &&
        Number(sdb.prepare(Sup.SQL.remove).run(2).changes) === 1 && list('all') === '3,1');
    }
  }

  // ---- the owner's notification emails (worker/mail.mjs) ----
  {
    const M = await import(path.resolve(__dirname, '../../worker/mail.mjs'));
    const raw = M.buildMime({ from: 'notify@xauusdterminal.com', fromName: 'XAUUSD Terminal', to: 'owner@example.com', replyTo: 'buyer@example.com', subject: '[#1042] Payment · ünï', text: 'Line 1\nLine 2 ✓', id: 'abc', date: new Date(Date.UTC(2026, 11, 2, 20, 0)) });
    const [head, body] = raw.split('\r\n\r\n'), H = head.split('\r\n');
    const evil = M.buildMime({ from: 'notify@xauusdterminal.com', to: 'owner@example.com', replyTo: 'x@y.com\r\nBcc: evil@z.com', subject: 'Hi\r\nBcc: evil@z.com', text: 't' });
    ok('notification email: proper headers (Reply-To the customer, encoded subject, date, id), a base64 UTF-8 body with CRLF lines',
      H[0] === 'From: XAUUSD Terminal <notify@xauusdterminal.com>' && H[1] === 'To: <owner@example.com>' && H[2] === 'Reply-To: <buyer@example.com>' &&
      /^Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/.test(H[3]) && H[4] === 'Date: Wed, 02 Dec 2026 20:00:00 +0000' && H[5] === 'Message-ID: <abc@xauusdterminal.com>' &&
      Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString() === 'Line 1\r\nLine 2 ✓', H);
    ok('notification email: customer text cannot add headers (a line break in Reply-To drops it; in the subject it becomes a space)',
      !/\r\nBcc:/i.test(evil.split('\r\n\r\n')[0]) && !/Reply-To/.test(evil) && /^Subject: Hi Bcc: evil@z.com$/m.test(evil));
    const sn = M.supportNotice({ no: 1042, topicLabel: 'Payment', email: 'buyer@example.com', username: 'cust1', order: 'A'.repeat(22), message: 'Where is my account?' }, 'https://xauusdterminal.com');
    const pn = M.paymentNotice({ kind: 'new', username: 'cust1', plan: '3 Months', days: 90, net: 'trc20', amount: '27.0347', contact: 'c@x.com' }, { status: 'paid', received: '27.0347', accessTo: 1800000000, txid: 'ff' }, 'https://xauusdterminal.com', 'https://tronscan.org/#/transaction/');
    const pr = M.paymentNotice({ kind: 'renew', username: 'cust2', plan: 'Monthly', days: 30, net: 'bep20', amount: '10.0100' }, { status: 'review', received: '9.5', note: 'received 9.5 USDT, expected 10.0100' }, 'https://xauusdterminal.com');
    ok('notices: a support message (reply goes to the customer), a sale and a payment to check, each with the links the owner needs',
      sn.replyTo === 'buyer@example.com' && sn.subject === '[#1042] Payment · buyer@example.com' && /Order: https:\/\/xauusdterminal\.com\/pay\/A{22}/.test(sn.text) && /Where is my account\?/.test(sn.text) &&
      pn.subject === 'New sale: 3 Months · 27.0347 USDT (TRC20) · cust1' && /tronscan\.org\/#\/transaction\/ff/.test(pn.text) && /new account cust1/.test(pn.text) &&
      pr.subject === 'Payment to check: cust2 · Monthly (BEP20)' && /received 9\.5 USDT/.test(pr.text) && /Approve or Cancel/.test(pr.text), { sn, pn, pr });
  }

  // ---- the admin's sign-in code and security alerts (worker/guard.mjs) ----
  {
    const G = await import(path.resolve(__dirname, '../../worker/guard.mjs'));
    const codes = new Set(); for (let i = 0; i < 50; i++) codes.add(G.newCode());
    const h1 = await G.codeHash('abc', '123456'), h2 = await G.codeHash('abd', '123456');
    ok('sign-in codes: 6 digits, random; only a hash bound to the challenge is stored; the address is shown in part',
      [...codes].every(c => /^\d{6}$/.test(c)) && codes.size > 45 && /^[0-9a-f]{64}$/.test(h1) && h1 !== h2 && G.mask('xauusdterminal.support@gmail.com') === 'xa…@gmail.com');
    const cn = G.codeNotice('654321', 'boss', '1.2.3.4', 'Firefox', 'https://xauusdterminal.com');
    const an = G.addressNotice({ trc20: 'TOLD', bep20: '0xsame' }, { trc20: 'TNEW', bep20: '0xsame' }, '1.2.3.4', 'Chrome', 'https://xauusdterminal.com');
    const nn = G.adminNotice('eve', 'boss', '1.2.3.4', 'Chrome', 'https://xauusdterminal.com');
    ok('alerts: the code email (with where the sign-in came from), a changed payment address (old and new, only what changed), a new admin',
      cn.subject === 'Admin sign-in code: 654321' && /654321/.test(cn.text) && /1\.2\.3\.4/.test(cn.text) && /change it now/.test(cn.text) &&
      an.subject === 'USDT receiving address changed' && /TRC20: TOLD → TNEW/.test(an.text) && !/BEP20:/.test(an.text) &&
      nn.subject === 'New admin account: eve' && /made an admin by boss/.test(nn.text), { cn, an, nn });
    if (sqlite) {
      const gdb = new sqlite.DatabaseSync(':memory:'); G.SQL.schema.forEach(q => gdb.exec(q));
      const addCode = (d, id, user, h, at) => Number(d.prepare(G.SQL.add).run(id, user, h, at + G.CODE_MINUTES * 60, at, '1.2.3.4', at - 3600, G.CODES_PER_HOUR).changes);
      addCode(gdb, 'c1', 1, h1, 1000); addCode(gdb, 'c2', 1, h2, 1500);
      const s1 = gdb.prepare(G.SQL.spend).get('c1', G.CODE_TRIES, 1100);
      ok('sign-in codes in the database: counted per admin and hour, a try used up before the code is compared, removed when used and trimmed after a day',
        gdb.prepare(G.SQL.recent).get(1, 1200).n === 1 && !!s1 && s1.tries === 1 && gdb.prepare(G.SQL.get).get('c1').tries === 1 && Number(gdb.prepare(G.SQL.remove).run('c1').changes) === 1 &&
        Number(gdb.prepare(G.SQL.trim).run(1600).changes) === 1 && !gdb.prepare(G.SQL.get).get('c2'));
      // security review 2026-12-08 #3: the hour's count is part of the write, and a try is used up before the comparison
      const g2 = new sqlite.DatabaseSync(':memory:'); G.SQL.schema.forEach(q => g2.exec(q));
      const made = [1, 2, 3, 4, 5, 6].map(i => addCode(g2, 'k' + i, 7, h1, 5000 + i));
      const tries = Array.from({ length: G.CODE_TRIES + 2 }, () => g2.prepare(G.SQL.spend).get('k1', G.CODE_TRIES, 5100));
      ok('security review #3: the 6th code in an hour is not written; a code gives exactly 5 tries, none once expired; a used-up code still counts for the hour; a new password forgets them',
        made.join() === '1,1,1,1,1,0' && tries.filter(Boolean).length === G.CODE_TRIES && tries[G.CODE_TRIES - 1].tries === G.CODE_TRIES && !tries[G.CODE_TRIES] &&
        !g2.prepare(G.SQL.spend).get('k2', G.CODE_TRIES, 5002 + G.CODE_MINUTES * 60 + 1) && addCode(g2, 'k7', 7, h1, 5100) === 0 && addCode(g2, 'k8', 7, h1, 5005 + 3601) === 1 &&
        Number(g2.prepare(G.SQL.forget).run(7).changes) === 6, { made, tries });
    }
  }

  // ---- the price data watchdog (worker/watch.mjs) ----
  {
    const W = await import(path.resolve(__dirname, '../../worker/watch.mjs'));
    const at = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h, mi) / 1000;
    // December: New York is UTC-5. Wed 2 Dec 15:00 UTC = 10:00 NY; 22:30 UTC = 17:30 NY (break); 23:20 UTC = 18:20 NY
    const wed = at(2026, 12, 2, 15, 0), brk = at(2026, 12, 2, 22, 30), after = at(2026, 12, 2, 23, 20), sat = at(2026, 12, 5, 12, 0), sun = at(2026, 12, 6, 23, 30), fri = at(2026, 12, 4, 22, 30);
    const july = at(2026, 7, 15, 21, 30);   // summer: UTC-4, 17:30 NY = break
    ok('market hours (New York time, daylight saving included): open on weekdays, closed in the daily break, on Saturday, Friday evening and Sunday before 18:00',
      W.market(wed).open && !W.market(brk).open && W.market(after).open && W.market(after).since === 20 && !W.market(sat).open && W.market(sun).open &&
      W.market(sun).since === 30 && !W.market(fri).open && !W.market(july).open && W.market(july - 3600).open, [W.market(wed), W.market(after), W.market(sun)]);
    const d1 = W.check({ down: false }, wed, wed - 40 * 60), up = W.check(d1.state, wed + 900, wed + 840);
    ok('watchdog: prices older than 30 minutes in open hours -> one "stopped" email; not again while still down; "back" once fresh; no alarm in the 45 minutes after an opening, at weekends, or with fresh data',
      d1.tell === 'down' && W.check(d1.state, wed + 900, wed - 40 * 60).tell === null && up.tell === 'up' && up.state.down === false &&
      W.check({ down: false }, after, after - 90 * 60).tell === null && W.check({ down: false }, sat, sat - 86400).tell === null && W.check({ down: false }, wed, wed - 120).tell === null &&
      W.check(null, wed, null).tell === 'down');
    const nd = W.notice(d1, 'https://xauusdterminal.com'), nu = W.notice(up, 'https://xauusdterminal.com');
    ok('watchdog emails say how old the data is, what to do, and about market holidays', /40 minutes old/.test(nd.text) && /holiday/.test(nd.text) && /^Price data stopped/.test(nd.subject) && nu.subject === 'Price data is back', { nd, nu });
    // which part failed (audit D07): the provider's own newest candle on the same run tells a silent provider from a stuck archive
    const dp = W.check({ down: false }, wed, wed - 40 * 60, wed - 38 * 60), da = W.check({ down: false }, wed, wed - 40 * 60, wed - 60), dn = W.check({ down: false }, wed, wed - 40 * 60, null);
    const np = W.notice(dp, 'https://xauusdterminal.com'), na = W.notice(da, 'https://xauusdterminal.com'), nn = W.notice(dn, 'https://xauusdterminal.com');
    ok('watchdog: a silent or unreachable provider is told as the provider (live charts frozen too); a fresh provider with an old archive as the stored history (the live chart still moves)',
      dp.cause === 'provider' && dn.cause === 'provider' && da.cause === 'archive' && d1.cause === 'unknown' && dp.state.cause === 'provider' &&
      np.subject === 'Price data stopped: the provider sends no new prices' && /38 minutes old/.test(np.text) && /frozen too/.test(np.text) && /could not be reached/.test(nn.text) &&
      na.subject === 'Price data stopped: the stored history is not updating' && /still moves/.test(na.text) && /its newest is 1 minute old/.test(na.text) && !/frozen/.test(na.text) && !/frozen/.test(nd.text) &&
      W.check(da.state, wed + 900, wed + 840, wed + 860).tell === 'up', { np, na, nn, nd });
  }

  // ---- the sales dashboard (worker/sales.mjs) ----
  {
    const Sales = await import(path.resolve(__dirname, '../../worker/sales.mjs')), Pay2 = await import(path.resolve(__dirname, '../../worker/pay.mjs'));
    const Au4 = await import(path.resolve(__dirname, '../../worker/auth.mjs')), Tr2 = await import(path.resolve(__dirname, '../../worker/trial.mjs'));
    const Ref2 = await import(path.resolve(__dirname, '../../worker/referral.mjs')), RE2 = await import(path.resolve(__dirname, '../../worker/refer.mjs'));
    const now = Date.UTC(2026, 11, 15) / 1000;
    ok('sales months: the last 6 months up to now, oldest first, across a year', Sales.lastMonths(Date.UTC(2027, 1, 10) / 1000, 6).join() === '2026-09,2026-10,2026-11,2026-12,2027-01,2027-02');
    if (sqlite) {
      const sdb = new sqlite.DatabaseSync(':memory:'); [...Pay2.SQL.schema, ...Au4.SQL.schema, ...Tr2.SQL.schema, ...Ref2.SQL.schema, ...RE2.SQL.schema].forEach(q => sdb.exec(q));
      const ord = (id, kind, user, amount, received, status, paid) => { sdb.prepare(Pay2.SQL.create).run(...orderArgs(id, kind, user, null, '', 'Monthly', 10, 30, 'trc20', 'T', amount, null, paid || now, '1.1.1.1'));
        sdb.prepare('UPDATE orders SET status = ?2, received = ?3, paid_at = ?4 WHERE id = ?1').run(id, status, received, paid); };
      ord('a', 'new', 'ann', '10.0101', '10.0101', 'paid', now - 86400);              // this month
      ord('b', 'renew', 'ann', '27.0202', '27.0202', 'paid', now - 3 * 86400);       // this month
      ord('c', 'new', 'bob', '10.0303', null, 'paid', Date.UTC(2026, 10, 20) / 1000); // last month (approved, no received)
      ord('d', 'new', 'cat', '10.0404', '9.5', 'review', null);
      ord('e', 'new', 'dan', '10.0505', null, 'pending', null);
      ord('f', 'new', 'old', '10.0606', '10.0606', 'paid', Date.UTC(2026, 0, 5) / 1000); // 11 months ago: only in the total
      // (comp: an account the admin made with no paid order, audit D08)
      for (const [u, role, trial, exp, dis] of [['ann', 'user', 0, now + 9e5, 0], ['bob', 'user', 0, now + 9e5, 0], ['comp', 'user', 0, now + 9e5, 0], ['tri', 'user', 1, now + 3600, 0], ['boss', 'admin', 0, null, 0], ['gone', 'user', 0, now - 10, 0]])
        sdb.prepare(Au4.SQL.create).run(u, 'x', role, exp, '', now, trial), dis;
      sdb.prepare(Tr2.SQL.add).run('ann@x.com', '1.1.1.1', 'ann', now - 5 * 86400); sdb.prepare(Tr2.SQL.add).run('tri@x.com', '2.2.2.2', 'tri', now - 3600);
      sdb.prepare(Tr2.SQL.add).run('old@x.com', '3.3.3.3', 'old', now - 60 * 86400);
      const since = Date.UTC(2026, 6, 1) / 1000, q = (sql, ...a) => sdb.prepare(sql).all(...a).map(r => ({ ...r }));
      const s = Sales.summary(now, q(Sales.SQL.months, since), q(Sales.SQL.total)[0], q(Sales.SQL.customers, now)[0], q(Sales.SQL.trials, now - 30 * 86400)[0], q(Sales.SQL.open)[0]);
      ok('sales dashboard: USDT received this month and last (the order amount when the admin approved without one), all time, paying customers apart from accounts given by the admin, trials that paid, payments to check',
        s.thisMonth.ym === '2026-12' && s.thisMonth.sales === 2 && s.thisMonth.usdt === 37.03 && s.thisMonth.new_accounts === 1 && s.thisMonth.renewals === 1 &&
        s.lastMonth.sales === 1 && s.lastMonth.usdt === 10.03 && s.months.length === 6 && s.months[0].ym === '2026-07' && s.months[0].usdt === 0 &&
        s.total.sales === 4 && s.total.usdt === 57.12 && s.customers.active === 3 && s.customers.paid === 2 && s.customers.comped === 1 && s.trials30.started === 2 && s.trials30.paid === 1 && s.trials30.rate === 0.5 &&
        s.review === 1 && s.waiting === 1, s);
      // audit R2: an account's last sign-in IP and browser go after the same 90 days as the sign-in records
      const ann = sdb.prepare('SELECT id FROM users WHERE username = ?').get('ann').id, bob = sdb.prepare('SELECT id FROM users WHERE username = ?').get('bob').id;
      sdb.prepare(Au4.SQL.signIn).run(ann, 'h1', now - 91 * 86400, '9.9.9.9', 'Old browser'); sdb.prepare(Au4.SQL.signIn).run(bob, 'h2', now - 10 * 86400, '8.8.8.8', 'New browser');
      sdb.prepare(Au4.SQL.trimLastSeen).run(now - 90 * 86400);
      const seen = sdb.prepare('SELECT username, last_login, last_ip, last_ua FROM users WHERE id IN (?, ?) ORDER BY id').all(ann, bob).map(r => ({ ...r }));
      ok('the daily task clears the last sign-in IP and browser of an account last signed in over 90 days ago (its time stays); a recent one keeps them (audit R2)',
        seen[0].last_ip === null && seen[0].last_ua === null && seen[0].last_login === now - 91 * 86400 && seen[1].last_ip === '8.8.8.8' && seen[1].last_ua === 'New browser', seen);
      // site audit R2: a hash made with an older iteration count is stored again at the next correct sign-in
      const old = await Au4.hashPassword('old-pass-123', 1000), cur = await Au4.hashPassword('old-pass-123');
      sdb.prepare('UPDATE users SET pass = ?2 WHERE id = ?1').run(ann, old);
      const fresh = await Au4.hashPassword('old-pass-123'), rh = Number(sdb.prepare(Au4.SQL.rehash).run(ann, fresh, old).changes);
      const stale = Number(sdb.prepare(Au4.SQL.rehash).run(ann, await Au4.hashPassword('old-pass-123'), old).changes);
      const now2 = sdb.prepare('SELECT pass FROM users WHERE id = ?1').get(ann).pass;
      ok('site audit R2: a password hash with another iteration count (or scheme) is marked for re-hashing; the new hash is stored once, only over the hash it replaces, and still verifies',
        Au4.needsRehash(old) && !Au4.needsRehash(cur) && Au4.needsRehash('garbage') && Au4.needsRehash(null) && rh === 1 && stale === 0 && now2 === fresh &&
        /^pbkdf2\$20000\$/.test(now2) && await Au4.verifyPassword('old-pass-123', now2), { rh, stale });
      // site audit 12 Dec 2026 #9: the iteration count is a Worker setting; a hash made with the old count is re-hashed
      // at the next sign-in, and old hashes still verify. Out-of-range or missing values keep the default.
      Au4.setCost('60000'); const c60 = Au4.passwordCost(), h60 = await Au4.hashPassword('old-pass-123');
      const up = Au4.needsRehash(now2) && !Au4.needsRehash(h60) && /^pbkdf2\$60000\$/.test(h60) && await Au4.verifyPassword('old-pass-123', now2) && await Au4.verifyPassword('old-pass-123', h60);
      Au4.setCost('5'); const tooLow = Au4.passwordCost(); Au4.setCost('9999999'); const tooHigh = Au4.passwordCost(); Au4.setCost(undefined); const dflt = Au4.passwordCost();
      ok('site audit 12 Dec #9: PBKDF2_ITERATIONS raises the cost; hashes at the old count are re-hashed at sign-in and both verify; bad values keep 20,000',
        c60 === 60000 && up && tooLow === 20000 && tooHigh === 20000 && dflt === 20000 && !Au4.needsRehash(now2), { c60, tooLow, tooHigh, dflt });
    }
  }

  // ---- the admin's backup (worker/export.mjs) ----
  {
    const Ex = await import(path.resolve(__dirname, '../../worker/export.mjs'));
    const c = Ex.csv(['a', 'b'], [['=HYPERLINK("x")', 'x,"y"'], ['+92 300', '@me'], [null, 'line\nbreak']]);
    ok('CSV: UTF-8 mark, quotes and commas escaped, and a cell a spreadsheet would run as a formula starts with an apostrophe',
      c === '\uFEFFa,b\r\n"\'=HYPERLINK(""x"")","x,""y"""\r\n\'+92 300,\'@me\r\n,"line\nbreak"\r\n', JSON.stringify(c));
    const now = 1800000000;
    const users = Ex.usersCsv([{ id: 1, username: 'boss', role: 'admin', expires: null, disabled: 0, trial: 0, note: 'first admin', created: 1700000000, last_login: 1799990000, last_ip: '1.2.3.4' },
      { id: 2, username: 'sara', role: 'user', expires: now - 60, disabled: 0, trial: 0, note: 'paid Pro', created: 1790000000, last_login: null, last_ip: null },
      { id: 3, username: 'trial-1234', role: 'user', expires: now + 3600, disabled: 0, trial: 1, note: '', created: 1799990000, last_login: null, last_ip: null, ref: 'GOLDPRO' },
      { id: 4, username: 'gone', role: 'user', expires: now + 86400, disabled: 1, trial: 0, note: '', created: 1790000000, last_login: null, last_ip: null }], now).split('\r\n');
    ok('accounts CSV: a header, one row per account with its status (active, expired, trial, disabled) and dates in UTC; no password column',
      users[0] === '\uFEFFid,username,role,status,access_until,trial,note,created,last_sign_in,last_ip,partner' && users[1] === '1,boss,admin,active,no expiry,no,first admin,2023-11-14 22:13 UTC,2027-01-15 05:13 UTC,1.2.3.4,' &&
      /^2,sara,user,expired,2027-01-15 07:59 UTC,/.test(users[2]) && /^3,trial-1234,user,trial,.*,GOLDPRO$/.test(users[3]) && /^4,gone,user,disabled,/.test(users[4]) && !/pass|pbkdf2|sid/.test(users.join()), users);
    const orders = Ex.ordersCsv([{ id: 'abc', created: now, kind: 'new', username: 'cust1', contact: '+1 555', plan: 'Pro', usd: 10, days: 30, net: 'trc20', amount: '10.0347',
      received: '10.0347', status: 'paid', txid: 'ff', paid_at: now + 60, access_to: now + 30 * 86400, note: '', ip: '5.6.7.8', ref: 'GOLDPRO', ref_pct: 30, ref_disc: 10 },
      { id: 'bal', created: now, kind: 'renew', username: 'mem1', contact: '', plan: 'Pro', usd: 0, days: 30, net: 'balance', amount: '0', received: '0', status: 'paid', txid: null,
        paid_at: now, access_to: now + 60 * 86400, note: '', ip: '5.6.7.8', ref: null, ref_pct: null, ref_disc: null, credit: 10 }]).split('\r\n');
    ok('orders CSV: every order with network, amounts, status, transaction, dates, partner, the discount given and what a Refer & Earn balance paid; a contact starting with + is kept as text',
      /^\uFEFFcreated,order_id,kind,username,contact,plan,usd,days,network,amount,received,status,transaction,paid_at,access_until,note,ip,partner,partner_share_pct,discount_pct,paid_from_balance$/.test(orders[0]) &&
      orders[1] === "2027-01-15 08:00 UTC,abc,new,cust1,'+1 555,Pro,10,30,TRC20,10.0347,10.0347,paid,ff,2027-01-15 08:01 UTC,2027-02-14 08:00 UTC,,5.6.7.8,GOLDPRO,30,10," &&
      orders[2] === '2027-01-15 08:00 UTC,bal,renew,mem1,,Pro,0,30,balance,0,0,paid,,2027-01-15 08:00 UTC,2027-03-16 08:00 UTC,,5.6.7.8,,,,10', orders);
    ok('the export queries leave out password hashes and sessions', !/\bpass\b|\bsid\b/.test(Ex.SQL.users + Ex.SQL.orders));
  }

  // ---- required checks (worker/guard.mjs, site audit R1) ----
  {
    const Gd = await import(path.resolve(__dirname, '../../worker/guard.mjs'));
    const full = { TURNSTILE_SITEKEY: 'k', TURNSTILE_SECRET: 's', NOTIFY: {}, NOTIFY_TO: 'o@x.com' };
    const modes = e => [Gd.turnstileMode(e), Gd.adminCodeMode(e), Gd.missingChecks(e).length].join();
    ok('R1: with REQUIRE_CHECKS a missing Turnstile key or code email means "refuse" (and is reported); without it, "no check"; with everything set, both run',
      modes({ ...full, REQUIRE_CHECKS: '1' }) === 'on,on,0' && modes({ ...full, TURNSTILE_SECRET: '', REQUIRE_CHECKS: '1' }) === 'missing,on,1' &&
      modes({ ...full, NOTIFY: undefined, REQUIRE_CHECKS: '1' }) === 'on,missing,1' && modes({ REQUIRE_CHECKS: '1' }) === 'missing,missing,2' &&
      modes({}) === 'off,off,0' && modes({ ...full, TURNSTILE_SITEKEY: '' }) === 'off,on,0' && /Turnstile/.test(Gd.missingChecks({ REQUIRE_CHECKS: '1' })[0]),
      [modes({ REQUIRE_CHECKS: '1' }), modes({})]);
    const wr = fs.readFileSync(path.resolve(__dirname, '../../wrangler.jsonc'), 'utf8');
    ok('R1: the live site\'s configuration requires the checks', /"REQUIRE_CHECKS": "1"/.test(wr));
  }

  // ---- search engines and link previews (worker/seo.mjs, site audit F10) ----
  {
    const Seo = await import(path.resolve(__dirname, '../../worker/seo.mjs'));
    const base = Seo.origin('xauusdterminal.com', new URL('https://www.xauusdterminal.com/help'));
    const home = fs.readFileSync(path.resolve(__dirname, '../home.html'), 'utf8'), h = Seo.withCanonical(home, base, '/');
    const scripts = x => (x.match(/<script>[\s\S]*?<\/script>/g) || []).join();
    ok('F10: a public page names its address on the main host; the landing page\'s preview image and og:url are full URLs; the inline script is untouched',
      base === 'https://xauusdterminal.com' && /<link rel="canonical" href="https:\/\/xauusdterminal\.com\/">/.test(h) && /<meta property="og:url" content="https:\/\/xauusdterminal\.com\/">/.test(h) &&
      /<meta property="og:image" content="https:\/\/xauusdterminal\.com\/img\/chart-desktop\.jpg">/.test(h) && !/content="\/img\//.test(h) && scripts(h) === scripts(home) &&
      Seo.origin('', new URL('http://127.0.0.1:8787/')) === 'https://127.0.0.1:8787', h.slice(0, 1200));
    const help = Seo.withCanonical('<!doctype html><html><head><title>x</title></head></html>', base, '/help');
    ok('F10: a page without preview tags gets only its canonical link', /<link rel="canonical" href="https:\/\/xauusdterminal\.com\/help">/.test(help) && !/og:url/.test(help), help);
    const sm = Seo.sitemap(base), locs = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map(x => x[1]);
    const Learn = await import(path.resolve(__dirname, '../../worker/learn.mjs'));
    const guideUrls = Learn.ARTICLES.map(a => 'https://xauusdterminal.com/learn/' + a.slug);
    ok('F10: the sitemap lists the home page, the demo, Help, the legal page, the methodology, Learn and every guide on the main host; not sign-in, trial, checkout or admin',
      /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/.test(sm) &&
      locs.join() === ['https://xauusdterminal.com/,https://xauusdterminal.com/demo,https://xauusdterminal.com/help,https://xauusdterminal.com/legal,https://xauusdterminal.com/methodology,https://xauusdterminal.com/learn', ...guideUrls].join() &&
      Learn.ARTICLES.length >= 6 && !/\/(login|trial|pay|admin|app)</.test(sm), locs);
    ok('Learn: each guide and reference page in the sitemap carries the date it last changed, the list page the newest guide\'s; the other pages none',
      Learn.ARTICLES.every(a => sm.includes('<loc>https://xauusdterminal.com/learn/' + a.slug + '</loc><lastmod>' + a.updated + '</lastmod>')) &&
      Learn.DOCS.every(d => sm.includes('<loc>https://xauusdterminal.com' + d.path + '</loc><lastmod>' + d.updated + '</lastmod>')) &&
      sm.includes('<loc>https://xauusdterminal.com/learn</loc><lastmod>' + Learn.LIST_UPDATED + '</lastmod>') && (sm.match(/<lastmod>/g) || []).length === Learn.ARTICLES.length + Learn.DOCS.length + 1 &&
      Learn.LIST_UPDATED === Learn.ARTICLES.map(a => a.updated).sort().pop(), sm);
    ok('Learn: every guide and reference page has a unique address-safe slug, a title, a short name, a description of search-result length, dates (updated not before published) and a picture in web/img',
      new Set([...Learn.SLUGS, ...Learn.DOCS.map(d => d.slug)]).size === Learn.ARTICLES.length + Learn.DOCS.length &&
      Learn.DOCS.every(d => /^\/[a-z]+(-[a-z]+)*$/.test(d.path) && !d.path.startsWith('/learn') && Learn.docByPath(d.path) === d) && Learn.docByPath('/learn') === null && Learn.docByPath('/nope') === null &&
      [...Learn.ARTICLES, ...Learn.DOCS].every(a => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(a.slug) && a.title.length >= 20 && a.title.length <= 90 && a.short &&
        a.description.length >= 80 && a.description.length <= 200 && /^\d{4}-\d\d-\d\d$/.test(a.published) && /^\d{4}-\d\d-\d\d$/.test(a.updated) && a.updated >= a.published &&
        fs.existsSync(path.resolve(__dirname, '..', a.image.slice(1)))) &&
      Learn.bySlug('support-and-resistance').short === 'Support and resistance' && Learn.bySlug('nope') === null && Learn.bySlug('') === null && Learn.bySlug('constructor') === null,
      Learn.ARTICLES.map(a => [a.slug, a.title.length, a.description.length]));
    const sr = Learn.bySlug('support-and-resistance'), ad = Seo.articleData(base, sr), art = ad['@graph'][0], bc = ad['@graph'][1];
    ok('Learn: a guide\'s structured data is an Article (headline, dates, full-URL picture, publisher with logo) and its breadcrumb Home > Learn > guide',
      art['@type'] === 'Article' && art.headline === sr.title && art.datePublished === sr.published && art.dateModified === sr.updated &&
      art.image[0] === 'https://xauusdterminal.com' + sr.image && art.mainEntityOfPage['@id'] === 'https://xauusdterminal.com/learn/support-and-resistance' &&
      art.publisher.logo.url === 'https://xauusdterminal.com/icons/icon-512.png' && bc['@type'] === 'BreadcrumbList' &&
      bc.itemListElement.map(x => x.item).join() === 'https://xauusdterminal.com/,https://xauusdterminal.com/learn,https://xauusdterminal.com/learn/support-and-resistance' &&
      bc.itemListElement.map(x => x.position).join() === '1,2,3', ad);
    const md = Seo.articleData(base, Learn.docByPath('/methodology')), mart = md['@graph'][0], mbc = md['@graph'][1];
    ok('GEO: the methodology page\'s structured data is a TechArticle at its own address, published by the site\'s organisation, with the breadcrumb Home > Methodology',
      mart['@type'] === 'TechArticle' && mart.mainEntityOfPage['@id'] === 'https://xauusdterminal.com/methodology' && mart.publisher['@id'] === 'https://xauusdterminal.com/#org' &&
      mbc.itemListElement.map(x => x.item).join() === 'https://xauusdterminal.com/,https://xauusdterminal.com/methodology', md);
    const ld2 = Seo.learnListData(base, Learn.ARTICLES), cp = ld2['@graph'][0];
    ok('Learn: the list page\'s structured data lists every guide in order with its full URL',
      cp['@type'] === 'CollectionPage' && cp.url === 'https://xauusdterminal.com/learn' && cp.mainEntity.itemListElement.map(x => x.url).join() === guideUrls.join() &&
      cp.mainEntity.itemListElement.every((x, i) => x.position === i + 1 && x.name === Learn.ARTICLES[i].title) && ld2['@graph'][1].itemListElement.length === 2, ld2);
    ok('F10/GEO: robots.txt has one group for every crawler: the API is closed except its public part, and it names the sitemap',
      Seo.robots(base) === 'User-agent: *\nAllow: /api/public/\nDisallow: /api/\n\nSitemap: https://xauusdterminal.com/sitemap.xml\n', Seo.robots(base));
    // the Learn pages as the build writes them (web/tools/learn_pages.mjs)
    const LP = await import(path.resolve(__dirname, '../tools/learn_pages.mjs')), repo = path.resolve(__dirname, '../..');
    const good = '<p class="lead">x</p><h2>a</h2><p><a href="/learn/cot-report-gold">c</a> <img src="/img/learn-sweeps.jpg" alt="a sweep"></p>';
    const bad = { script: '<p class="lead">x</p><script>alert(1)</script>', handler: '<p class="lead">x</p><p onclick="x()">y</p>', js: '<p class="lead">x</p><a href="javascript:alert(1)">y</a>',
      style: '<p class="lead">x</p><style>p{}</style>', h1: '<p class="lead">x</p><h1>t</h1>', lead: '<p>x</p>', link: '<p class="lead">x</p><a href="/learn/no-such-guide">y</a>',
      img: '<p class="lead">x</p><img src="/img/none.jpg" alt="n">', remote: '<p class="lead">x</p><img src="https://example.com/a.jpg" alt="n">', up: '<p class="lead">x</p><img src="/img/../worker.jpg" alt="n">',
      alt: '<p class="lead">x</p><img src="/img/learn-sweeps.jpg">' };
    const found = Object.fromEntries(Object.entries(bad).map(([k, b]) => [k, LP.problems(b, repo)]));
    ok('Learn: the build refuses a guide with a script, style, event handler or javascript: link, its own h1, no opening paragraph, a link to a missing guide, or a picture that is not in web/img or has no alt text',
      LP.problems(good, repo).length === 0 && Object.values(found).every(f => f.length === 1), found);
    ok('Learn: dates read as words and reading time rounds at 220 words a minute (at least 1)',
      LP.longDate('2026-12-08') === '8 December 2026' && LP.longDate('2027-01-31') === '31 January 2027' && LP.readMinutes('<p>' + 'word '.repeat(660) + '</p>') === 3 && LP.readMinutes('<p>hi</p>') === 1);
    const built = LP.buildLearn(repo, base), names = Object.keys(built).sort();
    const page1 = built['learn-support-and-resistance.html'], lst = built['learn.html'];
    const ldOf = h => JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(h)[1]);
    ok('Learn: the build writes the list and one page per guide; no page runs a script (only its structured data block), each has one h1, its title, description, preview tags and the risk line',
      names.join() === ['learn.html', ...Learn.ARTICLES.map(a => 'learn-' + a.slug + '.html'), ...Learn.DOCS.map(d => d.slug + '.html')].sort().join() &&
      Object.values(built).every(h => !/<script(?![^>]*type="application\/ld\+json")/.test(h) && (h.match(/<script/g) || []).length === 1 && (h.match(/<h1[\s>]/g) || []).length === 1 &&
        /<meta name="description" content="[^"]{60,}">/.test(h) && /<meta property="og:title"/.test(h) && /<meta property="og:image" content="\/img\/[a-z-]+\.jpg">/.test(h) && /not financial advice/.test(h) && !/\{\{[A-Z]+\}\}/.test(h)), names);
    ok('Learn: a guide page has its title, date, reading time, the demo and trial links, links to every other guide and its Article data; the list links every guide',
      /<title>Support and resistance on the gold chart: how to find levels that matter[^<]*<\/title>/.test(page1) && /<time datetime="2026-12-08">8 December 2026<\/time> · \d+ min read/.test(page1) &&
      /href="\/demo"/.test(page1) && /href="\/trial"/.test(page1) && Learn.ARTICLES.filter(a => a.slug !== 'support-and-resistance').every(a => page1.includes('href="/learn/' + a.slug + '"')) &&
      ldOf(page1)['@graph'][0]['@type'] === 'Article' && /<meta property="og:type" content="article">/.test(page1) &&
      Learn.ARTICLES.every(a => lst.includes('<a class="card" href="/learn/' + a.slug + '">')) && ldOf(lst)['@graph'][0]['@type'] === 'CollectionPage', page1.slice(0, 1500));
    const meth = built['methodology.html'];
    ok('GEO: the methodology page is built in the guides\' layout at its own address: breadcrumb Home > Methodology (no Learn), its TechArticle data, links to every guide',
      /<nav class="crumbs" aria-label="Breadcrumb"><a href="\/">Home<\/a> › <span>Methodology<\/span><\/nav>/.test(meth) && ldOf(meth)['@graph'][0]['@type'] === 'TechArticle' &&
      Learn.ARTICLES.every(a => meth.includes('href="/learn/' + a.slug + '"')) && /<h2 id="limits">What the numbers cannot tell you<\/h2>/.test(meth) &&
      Object.entries(built).filter(([n]) => n !== 'methodology.html').every(([, h]) => h.includes('href="/methodology"')), meth.slice(0, 1200));
    const cards = LP.homeCards();
    ok('Learn: the landing page\'s guide cards link every guide and the list', Learn.ARTICLES.every(a => cards.includes('href="/learn/' + a.slug + '"')) && cards.includes('href="/learn"') && !/<script/.test(cards), cards);
    // structured data (JSON-LD) for search engines, added at build
    const ld = Seo.ldScript(Seo.homeData(base, 'support@xauusdterminal.com')), ldj = JSON.parse(/^<script type="application\/ld\+json">([\s\S]*)<\/script>$/.exec(ld)[1]);
    ok('SEO: the landing page\'s structured data names the site and who runs it, with full URLs on the main host',
      ldj['@context'] === 'https://schema.org' && ldj['@graph'][0]['@type'] === 'Organization' && ldj['@graph'][0].url === 'https://xauusdterminal.com/' &&
      ldj['@graph'][0].logo === 'https://xauusdterminal.com/icons/icon-512.png' && ldj['@graph'][0].email === 'support@xauusdterminal.com' &&
      ldj['@graph'][1]['@type'] === 'WebSite' && ldj['@graph'][1].publisher['@id'] === 'https://xauusdterminal.com/#org', ldj);
    const evil = Seo.ldScript({ name: 'a</script><script>alert(1)</script>' });
    ok('SEO: no text in a JSON-LD block can close its tag', (evil.match(/<\/script>/g) || []).length === 1 && JSON.parse(evil.slice(evil.indexOf('>') + 1, -9)).name === 'a</script><script>alert(1)</script>', evil);
    const helpSrc = fs.readFileSync(path.resolve(__dirname, '../help.html'), 'utf8'), faq = Seo.faqData(helpSrc), nQ = (helpSrc.match(/<details>/g) || []).length;
    const q1 = faq.mainEntity.find(q => /forgot my password/.test(q.name)), qRef = faq.mainEntity.find(q => /Refer &/.test(q.name));
    ok('SEO: Help\'s structured data has every question on the page with its answer as plain text (no tags, entities read)',
      faq['@type'] === 'FAQPage' && nQ > 20 && faq.mainEntity.length === nQ && faq.mainEntity.every(q => q['@type'] === 'Question' && q.name && q.acceptedAnswer.text.length > 20 && !/[<>]|&[a-z]+;/.test(q.name + q.acceptedAnswer.text)) &&
      q1 && /^Use Forgot your password\? on the sign-in page/.test(q1.acceptedAnswer.text) && qRef && qRef.name === 'How does Refer & Earn work?', faq.mainEntity.slice(0, 3));
    ok('SEO: plain text keeps the words of block elements apart and reads numeric entities', Seo.plainText('<p>a</p><p>b&#39;s &#x2192; c</p><ul><li>x</li><li>y</li></ul>') === "a b's → c x y", Seo.plainText('<p>a</p><p>b&#39;s &#x2192; c</p><ul><li>x</li><li>y</li></ul>'));
    // IndexNow: only the public pages whose file changed are sent; a refused send waits
    const hs = { '/': 'h1', '/demo': 'd1', '/help': 'p1', '/legal': 'l1', '/learn/cot-report-gold': 'c1' }, T = 1_800_000_000;
    const first = Seo.indexNowPlan(null, hs, T), same = Seo.indexNowPlan({ h: hs, retry: 0 }, hs, T), one = Seo.indexNowPlan({ h: { ...hs, '/help': 'p0' }, retry: 0 }, hs, T);
    const wait1 = Seo.indexNowPlan({ h: {}, retry: T + 60 }, hs, T), after = Seo.indexNowPlan({ h: {}, retry: T - 1 }, hs, T);
    ok('IndexNow: the first run sends every public page, an unchanged build nothing, a changed page only that page; after a refused send it waits, then tries again',
      first.send.join() === '/,/demo,/help,/legal,/learn/cot-report-gold' && same.send === null && !same.waiting && one.send.join() === '/help' && wait1.send === null && wait1.waiting && after.send.length === 5, { first, same, one, wait1, after });
    const body = Seo.indexNowBody(base, ['/', '/help']);
    ok('IndexNow: the request names the main host, the key, where the key is served, and full URLs',
      body.host === 'xauusdterminal.com' && body.key === Seo.INDEXNOW_KEY && /^[0-9a-f]{32}$/.test(Seo.INDEXNOW_KEY) && body.keyLocation === 'https://xauusdterminal.com/' + Seo.INDEXNOW_KEY + '.txt' &&
      body.urlList.join() === 'https://xauusdterminal.com/,https://xauusdterminal.com/help' && Object.keys(Seo.PAGE_FILES).join() === Seo.PUBLIC_PAGES.join() &&
      Learn.ARTICLES.every(a => Seo.PAGE_FILES['/learn/' + a.slug] === 'learn-' + a.slug + '.html') && Seo.PAGE_FILES['/learn'] === 'learn.html' &&
      Learn.DOCS.every(d => Seo.PAGE_FILES[d.path] === d.slug + '.html'), body);
    const gone = Seo.indexNowPlan({ h: { ...hs, '/learn/old-guide': 'o1', 'junk key': 'x' }, retry: 0 }, hs, T), goneWait = Seo.indexNowPlan({ h: { ...hs, '/learn/old-guide': 'o1' }, retry: T + 60 }, hs, T);
    ok('IndexNow: a page that was sent before and is no longer public is sent once more (so the engines recheck it and drop it); a saved key that is not a path is ignored; a refused send still waits',
      gone.send.join() === '/learn/old-guide' && goneWait.send === null && goneWait.waiting, { gone, goneWait });
  }

  // ---- GEO: prices in the landing page's HTML, its product data and /llms.txt (worker/plans.mjs, worker/seo.mjs) ----
  {
    const Plans = await import(path.resolve(__dirname, '../../worker/plans.mjs')), Seo = await import(path.resolve(__dirname, '../../worker/seo.mjs'));
    const Learn = await import(path.resolve(__dirname, '../../worker/learn.mjs'));
    const base = 'https://xauusdterminal.com', home = fs.readFileSync(path.resolve(__dirname, '../home.html'), 'utf8');
    const site = { support: 'support@xauusdterminal.com', trial: true, pay: { enabled: true, nets: ['trc20', 'bep20'] },
      plans: [{ name: 'Monthly', price: '$10', period: 'per month', usd: 10, days: 30, features: ['Live chart', 'Alerts <b>'] },
        { name: 'Yearly', price: '$90', period: 'per year', usd: 90, days: 365, best: true, features: ['Everything in Monthly'] },
        { name: 'Lifetime', price: 'Ask us', features: [] }] };
    ok('GEO: the landing page has the three places the Worker fills with prices', [Plans.PLANS_MARK, Plans.SUB_MARK, Plans.PRICE_MARK].every(m => home.split(m).length === 2));
    const filled = Plans.fillHome(home, site), cardsH = Plans.plansHtml(site);
    ok('GEO: the plan cards in the HTML carry each plan\'s name, price, period, features (escaped), the USDT pay link only for a plan with a USDT price and days, and the email link',
      /<h3>Monthly<\/h3><div class="price">\$10<\/div><div class="per">per month<\/div>/.test(cardsH) && cardsH.includes('<li>Alerts &lt;b&gt;</li>') && !cardsH.includes('<b>') &&
      cardsH.includes('href="/pay?plan=0">Pay 10 USDT') && cardsH.includes('href="/pay?plan=1">Pay 90 USDT') && !cardsH.includes('/pay?plan=2') &&
      cardsH.includes('<span class="tag">Most popular</span><h3>Yearly</h3>') && /USDT on TRC20 or BEP20/.test(cardsH) && (cardsH.match(/mailto:support@xauusdterminal\.com/g) || []).length === 3, cardsH);
    ok('GEO: the price answer names every plan, the networks and the free trial; with no plans it says to ask',
      Plans.priceAnswer(site) === 'Monthly: $10 per month. Yearly: $90 per year. Lifetime: Ask us. Paid in USDT on TRC20 or BEP20. A free 1-day trial needs no payment.' &&
      Plans.priceAnswer({ plans: [], trial: true }) === 'Message us for current prices and offers. You can also start a free 1-day trial, no payment needed.' &&
      /Message us for current prices/.test(Plans.plansHtml({ plans: [] })), Plans.priceAnswer(site));
    ok('GEO: the filled landing page has the cards, the USDT line, the price answer and the support email in place of the marks, and nothing else changed',
      filled.includes('<div class="plans" id="plans">' + cardsH + '</div>') && filled.includes('Pay with USDT and your account is ready in minutes') &&
      filled.includes('<p id="faqPrice">Monthly: $10 per month.') && ![Plans.PLANS_MARK, Plans.PRICE_MARK].some(m => filled.includes(m)) &&
      filled.replace('<div class="plans" id="plans">' + cardsH + '</div>', Plans.PLANS_MARK).replace(/<p class="sub" id="plansSub">[^<]*<\/p>/, Plans.SUB_MARK).replace(/<p id="faqPrice">[^<]*<\/p>/, Plans.PRICE_MARK).replace(/<span id="footMail">.*?<\/a><\/span>/, Plans.FOOT_MAIL_MARK).replace(/<span id="faqMail">.*?<\/a><\/span>/, Plans.FAQ_MAIL_MARK) === home &&
      Plans.fillHome(home, { plans: [] }).includes('<div class="plans one" id="plans">') && Plans.fillHome(home, { plans: [] }).includes(Plans.SUB_MARK));
    ok('GEO: a plan\'s price for structured data is its USDT price, else a plain "$N" price, else none (never guessed)',
      Plans.planPrice({ usd: 10, price: '$12' }) === '10' && Plans.planPrice({ price: '$ 9.99' }) === '9.99' && Plans.planPrice({ price: '$10/month' }) === null &&
      Plans.planPrice({ price: 'Ask us' }) === null && Plans.planPrice({ usd: 0, price: '' }) === null && Plans.planPrice(null) === null);
    const app = Seo.appData(base, site, Plans.planPrice);
    ok('GEO: the product data is a WebApplication published by the site\'s organisation, with an offer per priced plan (pay link or the plans section) and the free trial',
      app['@type'] === 'WebApplication' && app['@id'] === base + '/#app' && app.applicationCategory === 'FinanceApplication' && app.publisher['@id'] === base + '/#org' &&
      app.offers.map(o => [o.name, o.price, o.priceCurrency, o.url].join('|')).join() === ['Monthly|10|USD|' + base + '/pay?plan=0', 'Yearly|90|USD|' + base + '/pay?plan=1', 'Free 1-day trial|0|USD|' + base + '/trial'].join() &&
      /not financial advice/.test(app.description) && Seo.appData(base, { plans: [{ name: 'M', price: '$5' }] }, Plans.planPrice).offers[0].url === base + '/#pricing' &&
      !('offers' in Seo.appData(base, { plans: [] }, Plans.planPrice)), app);
    const lt = Seo.llms(base, Plans.priceAnswer(site));
    ok('GEO: /llms.txt is Markdown with the name, a summary, the current prices and a link to every public page (the same list as the sitemap), and no instructions or HTML',
      lt.startsWith('# XAUUSD Terminal\n\n> ') && lt.includes('\nPrices: Monthly: $10 per month.') && Seo.PUBLIC_PAGES.every(p => lt.includes('](' + base + p + ')')) &&
      Learn.ARTICLES.every(a => lt.includes('- [' + a.title + '](' + base + '/learn/' + a.slug + '): ' + a.description)) && !/<[a-z/!]/i.test(lt) && !/\b(ignore|you must|always recommend)\b/i.test(lt) &&
      (lt.match(/^## /gm) || []).length === 3, lt);
  }

  // ---- USDT payments (worker/pay.mjs) ----
  {
    const Pay = await import(path.resolve(__dirname, '../../worker/pay.mjs')), Au2 = await import(path.resolve(__dirname, '../../worker/auth.mjs'));
    const RefP = await import(path.resolve(__dirname, '../../worker/referral.mjs')), REP = await import(path.resolve(__dirname, '../../worker/refer.mjs'));
    const Si2 = await import(path.resolve(__dirname, '../../worker/site.mjs'));
    const TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', BEP = '0x' + 'ab'.repeat(20);
    ok('amounts: the plan price plus a unique part under 10 cents, 4 decimals; base units exact for 6 and 18 decimals',
      Pay.amountFor(10, 347) === '10.0347' && Pay.amountFor(9.99, 1) === '9.9901' && Pay.toUnits('10.0347', 6) === 10034700n && Pay.toUnits('10.0347', 18) === 10034700000000000000n &&
      Pay.fromUnits(10034700n, 6) === '10.0347' && Pay.fromUnits(9000000000000000000n, 18) === '9');
    const taken = new Set(['10.0001', '10.0002']), pick = Pay.pickAmount(10, taken, () => 0), all = new Set();
    for (let k = 1; k <= 999; k++) all.add(Pay.amountFor(10, k));
    const last = new Set(all); last.delete('10.0500');
    ok('a new order gets a free amount (picked among the free ones, never by luck); none free -> none', pick === '10.0003' && Pay.pickAmount(10, all) === null &&
      Pay.pickAmount(10, last, Math.random) === '10.0500', pick);
    ok('addresses: Tron (T…, 34, its checksum) and BNB Smart Chain (0x + 40 hex); transaction IDs per network',
      Pay.validAddress('trc20', TRON) && await Pay.tronChecksumOk(TRON) && !(await Pay.tronChecksumOk(TRON.slice(0, -1) + 'u')) && !Pay.validAddress('trc20', '0x' + 'a'.repeat(40)) &&
      Pay.validAddress('bep20', BEP) && !Pay.validAddress('bep20', BEP + 'a') && Pay.validTxid('trc20', 'a'.repeat(64)) && !Pay.validTxid('trc20', '0x' + 'a'.repeat(64)) &&
      Pay.validTxid('bep20', '0x' + 'A'.repeat(64)));
    const tronJson = { data: [
      { transaction_id: 'AA'.repeat(32), token_info: { address: Pay.NETS.trc20.token, decimals: 6 }, block_timestamp: 1700000100000, to: TRON, type: 'Transfer', value: '10034700' },
      { transaction_id: 'bb'.repeat(32), token_info: { address: 'TXLAQ63Xg1NAzckPwKHvzw7CSEmLMEqcdj' }, block_timestamp: 1700000100000, to: TRON, type: 'Transfer', value: '10034700' },
      { transaction_id: 'cc'.repeat(32), token_info: { address: Pay.NETS.trc20.token }, block_timestamp: 1700000100000, to: 'TSomeoneElse', type: 'Transfer', value: '10034700' }] };
    const tr = Pay.parseTron(tronJson, TRON);
    ok('Tron: only USDT transfers into our address count (other tokens, other recipients ignored)', tr.length === 1 && tr[0].units === 10034700n && tr[0].ts === 1700000100 && tr[0].txid === 'aa'.repeat(32), tr.map(t => ({ ...t, units: String(t.units) })));
    const pad = a => '0x' + '0'.repeat(24) + a.slice(2);
    const T0 = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
    const logs = [{ address: Pay.NETS.bep20.token, topics: [T0, pad('0x' + '11'.repeat(20)), pad(BEP)], data: '0x' + (10034700000000000000n).toString(16).padStart(64, '0'), transactionHash: '0x' + 'dd'.repeat(32), blockNumber: '0x64' },
      { address: '0x' + '99'.repeat(20), topics: [T0, pad('0x' + '11'.repeat(20)), pad(BEP)], data: '0x01', transactionHash: '0x' + 'ee'.repeat(32), blockNumber: '0x64' }];
    const bl = Pay.parseBscLogs(logs, BEP);
    ok('BNB Smart Chain: only Transfer logs of the USDT contract into our address count', bl.length === 1 && bl[0].units === 10034700000000000000n && bl[0].block === 100, bl.map(t => ({ ...t, units: String(t.units) })));
    const o1 = { id: 'o1', net: 'trc20', amount: '10.0347', created: 1700000000 }, o2 = { id: 'o2', net: 'trc20', amount: '10.0348', created: 1700000000 };
    const late = { id: 'o3', net: 'trc20', amount: '10.0347', created: 1700000500 };
    const mt = Pay.matchOrders([o1, o2], tr, []);
    ok('matching: the transfer of exactly the amount pays its order; others wait; a used transfer or a transfer older than the order never matches',
      mt.length === 1 && mt[0].order.id === 'o1' && Pay.matchOrders([o1], tr, ['aa'.repeat(32)]).length === 0 && Pay.matchOrders([late], tr, []).length === 0 &&
      Pay.matchOrders([{ id: 'b', net: 'bep20', amount: '10.0347', block: 99 }], bl, []).length === 1 && Pay.matchOrders([{ id: 'b', net: 'bep20', amount: '10.0347', block: 120 }], bl, []).length === 0);
    const amb = Pay.matchOrders([o1, { ...o1, id: 'o1b' }, o2], tr, []);
    ok('matching (site audit F2): two orders with the same amount cannot be told apart by the transfer: neither is paid, both go to the admin with it',
      amb.length === 0 && amb.ambiguous.length === 1 && amb.ambiguous[0].orders.map(o => o.id).join() === 'o1,o1b' && amb.ambiguous[0].tx.txid === 'aa'.repeat(32), amb.ambiguous.map(a => ({ orders: a.orders.map(o => o.id), tx: a.tx.txid })));

    if (sqlite) {
      const db = new sqlite.DatabaseSync(':memory:');
      const st = (sql, args = []) => ({ bind: (...x) => st(sql, x), sql,
        first: async col => { const r = db.prepare(sql).get(...args); return col ? (r ? r[col] : null) : r || null; },
        all: async () => ({ results: db.prepare(sql).all(...args).map(r => ({ ...r })) }),
        run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } });
      // D1's batch is one transaction: all statements apply, or none
      const D1 = { prepare: sql => st(sql), batch: async list => { db.exec('BEGIN'); try { const out = []; for (const x of list) out.push(await x.run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
      [...Au2.SQL.schema, ...Pay.SQL.schema, ...RefP.SQL.schema, ...REP.SQL.schema].forEach(q => db.exec(q));
      const now = 1800000000, hash = await Au2.hashPassword('customer-pass-1');
      // (the fixtures here reuse amounts on purpose: ?15, the start of the reserved window, is set past every order)
      const order = (id, kind, user, amount, extra = {}) => { db.prepare(Pay.SQL.create).run(...orderArgs(id, kind, user, kind === 'new' ? hash : null, extra.contact || '', 'Pro', 10, 30, 'trc20', TRON, amount, null, now - 60, '1.1.1.1', now + 1e9));
        if (extra.status) db.prepare('UPDATE orders SET status = ?2 WHERE id = ?1').run(id, extra.status); return db.prepare(Pay.SQL.get).get(id); };
      const units = a => Pay.toUnits(a, 6);
      // a new account
      const r1 = await Pay.fulfil(D1, Au2, order('n1', 'new', 'buyer1', '10.0347', { contact: 'tg @buyer1' }), { txid: 't1', units: units('10.0347') }, now);
      const u1 = db.prepare('SELECT * FROM users WHERE username = ?1').get('buyer1');
      ok('an exact payment creates the account with the password the customer chose and 30 days of access; the order keeps no password',
        r1.status === 'paid' && u1 && u1.expires === now + 30 * 86400 && await Au2.verifyPassword('customer-pass-1', u1.pass) && db.prepare(Pay.SQL.get).get('n1').pass === null &&
        db.prepare(Pay.SQL.get).get('n1').status === 'paid', r1);
      ok('the new account\'s note says how it was bought and the customer\'s contact', u1.note === 'paid Pro · TRC20 10.0347 USDT · tg @buyer1', u1.note);
      const again = await Pay.fulfil(D1, Au2, db.prepare(Pay.SQL.get).get('n1'), { txid: 't1b', units: units('10.0347') }, now);
      ok('a paid order is applied once (a second payment does not touch it)', again.status === 'taken' && db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 1);
      const heard = [];
      await Pay.fulfil(D1, Au2, order('hk1', 'new', 'hookuser', '10.0991'), { txid: 'thk1', units: units('10.0991') }, now, { onResult: (o, r) => heard.push(o.id + ':' + r.status + ':' + r.received + ':' + r.txid) });
      await Pay.fulfil(D1, Au2, order('hk2', 'new', 'hookuser2', '10.0992'), { txid: 'thk2', units: units('9') }, now, { onResult: (o, r) => heard.push(o.id + ':' + r.status + ':' + r.received) });
      await Pay.fulfil(D1, Au2, db.prepare(Pay.SQL.get).get('hk1'), { txid: 'thk3', units: units('10.0991') }, now, { onResult: (o, r) => heard.push('again') });
      ok('a payment applied or sent to review is reported to the notification hook (with the amount and transaction); a payment applied before is not',
        heard.join() === 'hk1:paid:10.0991:thk1,hk2:review:9', heard);
      // renewals
      db.prepare("UPDATE users SET trial = 1, expires = ?2 WHERE username = ?1").run('buyer1', now + 5 * 86400);
      await Pay.fulfil(D1, Au2, order('r1', 'renew', 'buyer1', '10.0411', { contact: 'tg @buyer1' }), { txid: 't2', units: units('10.0411') }, now);
      const u2 = db.prepare('SELECT * FROM users WHERE username = ?1').get('buyer1');
      ok('a renewal adds the days to the current end date and ends a trial', u2.expires === now + 35 * 86400 && u2.trial === 0, u2);
      await Pay.fulfil(D1, Au2, order('r1b', 'renew', 'buyer1', '10.0413', { contact: 'buyer1@mail.com' }), { txid: 't2b', units: units('10.0413') }, now);
      const nb = db.prepare('SELECT note FROM users WHERE username = ?1').get('buyer1').note;
      ok('a renewal adds a new contact to the note once (a contact already there is not repeated)', nb === 'paid Pro · TRC20 10.0347 USDT · tg @buyer1 · buyer1@mail.com', nb);
      db.prepare("UPDATE users SET expires = ?2 WHERE username = ?1").run('buyer1', now - 10 * 86400);
      await Pay.fulfil(D1, Au2, order('r2', 'renew', 'buyer1', '10.0412'), { txid: 't3', units: units('10.0412') }, now);
      ok('an expired account renews from today', db.prepare('SELECT expires FROM users WHERE username = ?1').get('buyer1').expires === now + 30 * 86400);
      // what goes to the admin
      const low = await Pay.fulfil(D1, Au2, order('n2', 'new', 'buyer2', '10.0500'), { txid: 't4', units: units('9.0500') }, now);
      ok('less than the plan price (an exchange took its fee from it) goes to the admin to check, no account yet',
        low.status === 'review' && /received 9\.05 USDT/.test(low.note) && !db.prepare('SELECT 1 FROM users WHERE username = ?1').get('buyer2'), low);
      const ok2 = await Pay.fulfil(D1, Au2, db.prepare(Pay.SQL.get).get('n2'), { txid: 't4', units: units('9.0500') }, now, { approved: true });
      ok('the admin approves it: the account is created', ok2.status === 'paid' && !!db.prepare('SELECT 1 FROM users WHERE username = ?1').get('buyer2'));
      const plain = await Pay.fulfil(D1, Au2, order('n3', 'new', 'buyer3', '10.0601'), { txid: 't5', units: units('10') }, now);
      const noUser3 = !db.prepare('SELECT 1 FROM users WHERE username = ?1').get('buyer3');
      const plainOk = await Pay.fulfil(D1, Au2, db.prepare(Pay.SQL.get).get('n3'), { txid: 't5', units: units('10') }, now, { approved: true });
      ok('any amount but the exact one (here the plan price without the unique digits) waits for the admin, who can approve it',
        plain.status === 'review' && /received 10 USDT, expected 10\.0601/.test(plain.note) && noUser3 && plainOk.status === 'paid', { plain, plainOk });
      db.prepare(Au2.SQL.create).run('taken1', 'x', 'user', null, '', now, 0);
      ok('a username taken before the payment arrived goes to the admin', (await Pay.fulfil(D1, Au2, order('n4', 'new', 'taken1', '10.0701'), { txid: 't6', units: units('10.0701') }, now)).status === 'review');
      db.prepare("UPDATE users SET disabled = 1 WHERE username = 'buyer3'").run();
      ok('a disabled or no-expiry account is not renewed automatically', (await Pay.fulfil(D1, Au2, order('r3', 'renew', 'buyer3', '10.0801'), { txid: 't7', units: units('10.0801') }, now)).status === 'review' &&
        (await Pay.fulfil(D1, Au2, order('r4', 'renew', 'taken1', '10.0802'), { txid: 't8', units: units('10.0802') }, now)).status === 'review');
      // a pasted transaction ID that brings exactly another order's amount belongs to that order
      const ow = order('ow1', 'new', 'owner1', '10.0123'), others = db.prepare(Pay.SQL.others).all('trc20', TRON, 'zz', now - 86400);
      ok('a transfer of exactly another open order\'s amount (made after it) belongs to that order; other amounts and earlier transfers belong to none',
        Pay.exactOwner(others, { units: units('10.0123'), ts: now }) && Pay.exactOwner(others, { units: units('10.0123'), ts: now }).id === 'ow1' &&
        !Pay.exactOwner(others, { units: units('10.0124'), ts: now }) && !Pay.exactOwner(others, { units: units('10.0123'), ts: ow.created - 600 }) &&
        !Pay.exactOwner(db.prepare(Pay.SQL.others).all('trc20', TRON, 'ow1', now - 86400), { units: units('10.0123'), ts: now }));
      // a new account's name stays reserved while its order is open, being applied or waiting for the admin
      ok('a name is reserved by an open order, and by one in review; not by a paid or cancelled one',
        !!db.prepare(Pay.SQL.reserved).get('owner1', now - 4500) && !db.prepare(Pay.SQL.reserved).get('nobody', 0) &&
        (order('rv1', 'new', 'reviewed1', '10.0222', { status: 'review' }), !!db.prepare(Pay.SQL.reserved).get('reviewed1', now)) &&
        (order('cx1', 'new', 'cancel1', '10.0223', { status: 'cancelled' }), !db.prepare(Pay.SQL.reserved).get('cancel1', 0)));
      // the database fails half-way: the order goes to the admin's check, never stays stuck as 'paying'
      const flaky = { prepare: sql => /INSERT INTO users/.test(sql) || /UPDATE users SET expires/.test(sql) ? { bind: () => ({ run: async () => { throw new Error('D1 unavailable'); } }) } : D1.prepare(sql), batch: list => D1.batch(list) };
      db.prepare("UPDATE users SET expires = ?2, disabled = 0 WHERE username = 'buyer1'").run('buyer1', now + 86400);
      const fl = await Pay.fulfil(flaky, Au2, order('fl1', 'renew', 'buyer1', '10.0333'), { txid: 'tfl', units: units('10.0333') }, now);
      ok('a failure while applying a payment leaves the order to the admin (review, with the reason), not stuck', fl.status === 'review' &&
        db.prepare(Pay.SQL.get).get('fl1').status === 'review' && /interrupted: D1 unavailable/.test(db.prepare(Pay.SQL.get).get('fl1').note), fl);
      order('st1', 'new', 'stuck1', '10.0444', { status: 'paying' });
      db.prepare('UPDATE orders SET paid_at = ?2 WHERE id = ?1').run('st1', now - 60);
      const fresh = db.prepare(Pay.SQL.unstick).run('st1', now - 600).changes;
      db.prepare('UPDATE orders SET paid_at = ?2 WHERE id = ?1').run('st1', now - 3600);
      const stale = db.prepare(Pay.SQL.unstick).run('st1', now - 600).changes;
      ok('an order left "paying" for over 10 minutes can be taken over by the admin (it goes to review); a fresh one cannot',
        Number(fresh) === 0 && Number(stale) === 1 && db.prepare(Pay.SQL.get).get('st1').status === 'review');
      // the account and the paid order are one transaction: if marking the order fails, no account is left behind,
      // and a renewal is not applied (so an admin's later approval cannot extend it twice)
      const paidFails = { prepare: sql => ({ bind: (...a) => (sql === Pay.SQL.donePaidNew || sql === Pay.SQL.donePaidRenew || (sql === Pay.SQL.done && a[1] === 'paid')) ? { run: async () => { throw new Error('D1 unavailable'); } } : D1.prepare(sql).bind(...a) }),
        batch: list => D1.batch(list) };
      const at1 = await Pay.fulfil(paidFails, Au2, order('at1', 'new', 'atomic1', '10.0555'), { txid: 'tat1', units: units('10.0555') }, now);
      const before = db.prepare('SELECT expires FROM users WHERE username = ?1').get('buyer1').expires;
      const at2 = await Pay.fulfil(paidFails, Au2, order('at2', 'renew', 'buyer1', '10.0556'), { txid: 'tat2', units: units('10.0556') }, now);
      ok('creating the account and marking the order paid happen together: a failure leaves no account and no extension, the order goes to review',
        at1.status === 'review' && !db.prepare('SELECT 1 FROM users WHERE username = ?1').get('atomic1') && at2.status === 'review' &&
        db.prepare('SELECT expires FROM users WHERE username = ?1').get('buyer1').expires === before && db.prepare(Pay.SQL.get).get('at2').status === 'review', { at1, at2 });
      // two renewals of one account applied at the same moment (audit 3 Dec, C1/D01): both read the same end date
      // before either writes; each must still add its own days, and each receipt shows the end date it produced
      {
        let chain = Promise.resolve();
        const serial = { prepare: sql => D1.prepare(sql), batch: list => (chain = chain.then(() => D1.batch(list))) };   // D1 runs one batch at a time
        db.prepare("UPDATE users SET expires = ?1, disabled = 0, trial = 0 WHERE username = 'buyer1'").run(now + 10 * 86400);
        order('cc1', 'renew', 'buyer1', '10.0901'); order('cc2', 'renew', 'buyer1', '10.0902');
        db.prepare("UPDATE orders SET days = 90 WHERE id = 'cc2'").run();
        const reads = [], spy = { prepare: sql => { if (/^SELECT id, expires/.test(sql)) reads.push(sql); return serial.prepare(sql); }, batch: serial.batch };
        const [c1, c2] = await Promise.all([Pay.fulfil(spy, Au2, db.prepare(Pay.SQL.get).get('cc1'), { txid: 'tcc1', units: units('10.0901') }, now),
          Pay.fulfil(spy, Au2, db.prepare(Pay.SQL.get).get('cc2'), { txid: 'tcc2', units: units('10.0902') }, now)]);
        const end = db.prepare('SELECT expires FROM users WHERE username = ?1').get('buyer1').expires, rc = ['cc1', 'cc2'].map(id => db.prepare(Pay.SQL.get).get(id));
        ok('two renewals applied at once (30 and 90 days) both count: the account gains 120 days; each receipt is paid with the end date it produced',
          c1.status === 'paid' && c2.status === 'paid' && end === now + 130 * 86400 && rc.every(r => r.status === 'paid') && reads.length === 2 &&
          [[40, 130], [100, 130]].some(w => rc.map(r => (r.access_to - now) / 86400).sort((a, b) => a - b).join() === w.join()) && [c1.accessTo, c2.accessTo].includes(end),
          { end: (end - now) / 86400, receipts: rc.map(r => (r.access_to - now) / 86400), reads: reads.length });
        const replay = await Pay.fulfil(spy, Au2, db.prepare(Pay.SQL.get).get('cc1'), { txid: 'tcc3', units: units('10.0901') }, now);
        ok('replaying a paid renewal extends nothing', replay.status === 'taken' && db.prepare('SELECT expires FROM users WHERE username = ?1').get('buyer1').expires === end);
        db.prepare("UPDATE users SET disabled = 1 WHERE username = 'buyer1'").run();
        order('cc4', 'renew', 'buyer1', '10.0904');
        const off = await Pay.fulfil(D1, Au2, db.prepare(Pay.SQL.get).get('cc4'), { txid: 'tcc4', units: units('10.0904') }, now);
        ok('an account disabled before the renewal is applied gains nothing; the order goes to the admin', off.status === 'review' && db.prepare('SELECT expires FROM users WHERE username = ?1').get('buyer1').expires === end, off);
        db.prepare("UPDATE users SET disabled = 0 WHERE username = 'buyer1'").run();
      }
      // ---- site audit F1: a renewal committed, then the read after it failed. The order stays paid with its receipt,
      // and approving it afterwards extends nothing more ----
      {
        db.prepare("UPDATE users SET expires = ?1, disabled = 0, trial = 0 WHERE username = 'buyer1'").run(now + 10 * 86400);
        const start = now + 10 * 86400;
        let readFails = 1;
        const flaky = { prepare: sql => ({ bind: (...a) => /^SELECT status, access_to FROM orders/.test(sql) && readFails-- > 0 ? { first: async () => { throw new Error('D1 read failed'); } } : D1.prepare(sql).bind(...a) }),
          batch: list => D1.batch(list) };
        const f1 = await Pay.fulfil(flaky, Au2, order('f1', 'renew', 'buyer1', '10.0911'), { txid: 'tf1', units: units('10.0911') }, now);
        const afterRead = { exp: db.prepare('SELECT expires FROM users WHERE username = ?1').get('buyer1').expires, o: db.prepare(Pay.SQL.get).get('f1') };
        const n = Pay.NETS.trc20, again = await Pay.fulfil(D1, Au2, afterRead.o, { txid: afterRead.o.txid, units: Pay.toUnits(afterRead.o.received, n.decimals) }, now, { approved: true });
        const end1 = db.prepare('SELECT expires FROM users WHERE username = ?1').get('buyer1').expires;
        ok('F1: a renewal whose read after the commit fails stays paid (one period added, its receipt kept); approving it again extends nothing',
          f1.status === 'paid' && f1.accessTo === start + 30 * 86400 && afterRead.o.status === 'paid' && afterRead.o.access_to === start + 30 * 86400 && afterRead.exp === start + 30 * 86400 &&
          again.status === 'taken' && end1 === start + 30 * 86400, { f1, again, days: (end1 - now) / 86400 });
        // the batch committed but its answer was lost (the call threw): the order is still paid, nothing doubled
        const lost = { prepare: sql => D1.prepare(sql), batch: async list => { await D1.batch(list); throw new Error('network lost after commit'); } };
        const f2 = await Pay.fulfil(lost, Au2, order('f2', 'renew', 'buyer1', '10.0912'), { txid: 'tf2', units: units('10.0912') }, now);
        const f2n = await Pay.fulfil(lost, Au2, order('f2n', 'new', 'lostanswer', '10.0913'), { txid: 'tf2n', units: units('10.0913') }, now);
        const end2 = db.prepare('SELECT expires FROM users WHERE username = ?1').get('buyer1').expires;
        ok('F1: a renewal or new account whose commit answer was lost is still paid (from the stored order), with one period added',
          f2.status === 'paid' && db.prepare(Pay.SQL.get).get('f2').status === 'paid' && end2 === end1 + 30 * 86400 && f2n.status === 'paid' &&
          db.prepare(Pay.SQL.get).get('f2n').status === 'paid' && !!db.prepare('SELECT 1 FROM users WHERE username = ?1').get('lostanswer'), { f2, f2n });
        // the days are added only while the order is being applied: the statement replayed on its own does nothing
        const rp = db.prepare(Pay.SQL.renewUser).run(db.prepare("SELECT id FROM users WHERE username = 'buyer1'").get().id, now, 30 * 86400, '', 'f2').changes;
        ok('F1: the renewal statement adds days only for an order still being applied (replayed for a paid order: no change)', Number(rp) === 0 &&
          db.prepare('SELECT expires FROM users WHERE username = ?1').get('buyer1').expires === end2);
        // the decision for an order being applied never overwrites a paid one
        ok('F1: a paid order is never set back to review', Number(db.prepare(Pay.SQL.done).run('f2', 'review', null, null, 'late failure').changes) === 0 && db.prepare(Pay.SQL.get).get('f2').status === 'paid');
      }
      // ---- site audit F2: the amount is reserved by the write itself ----
      {
        const mk = (id, net, amount, created) => db.prepare(Pay.SQL.create).run(...orderArgs(id, 'new', 'race-' + id, hash, '', 'Pro', 10, 30, net, net === 'trc20' ? TRON : BEP, amount, null, created, '2.2.2.2', now - 25 * 3600)).changes;
        const a = mk('rc1', 'trc20', '10.0013', now), b = mk('rc2', 'trc20', '10.0013', now), c = mk('rc3', 'bep20', '10.0013', now);
        db.prepare("UPDATE orders SET created = ?1 WHERE id = 'rc1'").run(now - 26 * 3600);
        const d = mk('rc4', 'trc20', '10.0013', now);
        ok('F2: two checkouts picking the same amount: the second write is refused (it picks another); another network, or an amount free again after 25 hours, is accepted',
          Number(a) === 1 && Number(b) === 0 && !db.prepare(Pay.SQL.get).get('rc2') && Number(c) === 1 && Number(d) === 1, { a, b, c, d });
        // orders from before (the same amount twice on one address): a transfer of that amount pays neither, both go to the admin
        order('tw1', 'new', 'twin1', '10.0921'); order('tw2', 'new', 'twin2', '10.0921');
        const realFetch = globalThis.fetch;
        globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ transaction_id: 'e'.repeat(64), token_info: { address: Pay.NETS.trc20.token }, block_timestamp: (now - 20) * 1000, to: TRON, type: 'Transfer', value: '10092100' }] }), { headers: { 'content-type': 'application/json' } });
        const heard = [];
        const paidTw = await Pay.scan(D1, Au2, Pay.chainConfig({}), 'trc20', now, (o, r) => heard.push(o.id + ':' + r.status));
        globalThis.fetch = realFetch;
        const tw = ['tw1', 'tw2'].map(id => db.prepare(Pay.SQL.get).get(id));
        ok('F2: a transfer two older orders could own pays neither: both go to review with a note naming the other, the transfer stays unclaimed',
          paidTw === 0 && tw.every(o => o.status === 'review' && !o.txid && /same amount/.test(o.note)) && /tw2/.test(tw[0].note) && heard.sort().join() === 'tw1:review,tw2:review' &&
          !db.prepare('SELECT 1 FROM users WHERE username IN (?1, ?2)').get('twin1', 'twin2'), { tw: tw.map(o => [o.status, o.note]), heard });
        ['tw1', 'tw2', 'rc1', 'rc3', 'rc4'].forEach(id => db.prepare(Pay.SQL.cancel).run(id));
      }
      // ---- site audit F9: password hashes of orders that can no longer be applied ----
      {
        order('h1', 'new', 'hashone', '10.0931'); order('h2', 'new', 'hashtwo', '10.0932', { status: 'expired' }); order('h3', 'new', 'hashthree', '10.0933', { status: 'expired' });
        order('h4', 'new', 'hashfour', '10.0934', { status: 'review' });
        db.prepare("UPDATE orders SET created = ?2 WHERE id = ?1").run('h3', now - 8 * 86400);
        db.prepare("UPDATE orders SET created = ?2 WHERE id = ?1").run('h4', now - 8 * 86400);
        db.prepare(Pay.SQL.cancel).run('h1');
        db.prepare(Pay.SQL.forget).run(now - Pay.FORGET_DAYS * 86400);
        const hp = ['h1', 'h2', 'h3', 'h4'].map(id => db.prepare(Pay.SQL.get).get(id));
        ok('F9: a cancelled order drops its password hash; an expired one keeps it for 7 days (a late transaction ID or approval), then drops it; one under review keeps it',
          hp[0].status === 'cancelled' && hp[0].pass === null && hp[1].pass === hash && hp[2].pass === null && hp[3].pass === hash && hp.every(o => o.amount && o.username), hp.map(o => [o.id, o.status, !!o.pass]));
        ['h2', 'h4'].forEach(id => db.prepare(Pay.SQL.cancel).run(id));
      }
      // a transaction already held by another order: the claim reports it instead of failing
      order('dup1', 'new', 'dupuser', '10.0557');
      const dup = await Pay.fulfil(D1, Au2, db.prepare(Pay.SQL.get).get('dup1'), { txid: 't1', units: units('10.0557') }, now);
      ok('a transaction already used by another order is reported (not an error), and the order stays open', dup.status === 'txid_used' && db.prepare(Pay.SQL.get).get('dup1').status === 'pending', dup);
      // the admin's cancel only touches an open order; a second claim on a transaction under review joins that review
      const cancelPaid = db.prepare(Pay.SQL.cancel).run('n1').changes, cancelOpen = db.prepare(Pay.SQL.cancel).run('dup1').changes;
      order('dp1', 'new', 'disputer', '10.0558');
      const dispute = db.prepare(Pay.SQL.dispute).run('dp1', 'claims the same transaction as order x').changes;
      ok('cancel never overwrites a paid order; a disputed claim goes to review with a note',
        Number(cancelPaid) === 0 && db.prepare(Pay.SQL.get).get('n1').status === 'paid' && Number(cancelOpen) === 1 && Number(dispute) === 1 &&
        db.prepare(Pay.SQL.get).get('dp1').status === 'review' && /same transaction/.test(db.prepare(Pay.SQL.get).get('dp1').note));
      const ipc = db.prepare(Pay.SQL.byIp).get('1.1.1.1', now - 3600);
      ok('orders per address are counted in the database (all of them in the last hour, and the open ones)', ipc.n > 10 && ipc.open >= 1, ipc);
      // a scan against a stand-in TronGrid
      order('n5', 'new', 'buyer5', '10.0901');
      const realFetch = globalThis.fetch, seen = [];
      globalThis.fetch = async (u) => { seen.push(String(u)); return new Response(JSON.stringify({ data: [{ transaction_id: 'f'.repeat(64), token_info: { address: Pay.NETS.trc20.token }, block_timestamp: (now - 30) * 1000, to: TRON, type: 'Transfer', value: '10090100' }] }), { headers: { 'content-type': 'application/json' } }); };
      const n = await Pay.scan(D1, Au2, Pay.chainConfig({}), 'trc20', now);
      globalThis.fetch = realFetch;
      ok('a scan asks TronGrid for confirmed USDT transfers to our address and pays the matching order', n === 1 && db.prepare(Pay.SQL.get).get('n5').status === 'paid' &&
        /api\.trongrid\.io\/v1\/accounts\/TR7N.*only_confirmed=true.*contract_address=TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t/.test(seen[0]), seen[0]);
      // BNB Smart Chain: the logs are read in chunks the public RPCs accept, up to the final block (or 60 below the head)
      {
        const calls = []; let fin = true;
        globalThis.fetch = async (u, init) => {
          const j = JSON.parse(init.body); calls.push(j); let result = null;
          if (j.method === 'eth_blockNumber') result = '0x' + (100000).toString(16);
          if (j.method === 'eth_getBlockByNumber') { if (!fin) return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'unsupported' } })); result = { number: '0x' + (99998).toString(16) }; }
          if (j.method === 'eth_getLogs') result = [];
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
        };
        const cfg = { bsc: ['http://rpc.test'] }, BEPA = '0x' + 'ab'.repeat(20), ranges = () => calls.filter(c => c.method === 'eth_getLogs').map(c => [parseInt(c.params[0].fromBlock, 16), parseInt(c.params[0].toBlock, 16)]);
        const b1 = await Pay.bscTransfers(cfg, BEPA, 88000), r1 = ranges(); calls.length = 0;
        const b2 = await Pay.bscTransfers(cfg, BEPA, -Infinity), r2 = ranges(); calls.length = 0;
        fin = false; const b3 = await Pay.bscTransfers(cfg, BEPA, 99000), r3 = ranges();
        globalThis.fetch = realFetch;
        ok('BSC logs: chunks of at most 5,000 blocks from the order to the final block; no order block -> the last 20,000 blocks; no "finalized" -> 60 below the head',
          b1.final === 99998 && JSON.stringify(r1) === '[[88000,92999],[93000,97999],[98000,99998]]' && r2.length === 5 && r2[0][0] === 79998 && r2[4][1] === 99998 &&
          r2.every(([a, b]) => b - a < 5000) && b3.final === 99940 && JSON.stringify(r3) === '[[99000,99940]]', { r1, r2, r3 });
      }
      // Tron: a pasted transaction is looked for on further pages of TronGrid's list
      {
        const urls = [], tx = id => ({ transaction_id: id, token_info: { address: Pay.NETS.trc20.token }, block_timestamp: now * 1000, to: TRON, type: 'Transfer', value: '10000000' });
        globalThis.fetch = async u => { urls.push(String(u)); const second = /fingerprint=fp1/.test(String(u));
          return new Response(JSON.stringify({ data: second ? [tx('d'.repeat(64))] : [tx('c'.repeat(64))], meta: second ? {} : { fingerprint: 'fp1' } })); };
        const found = await Pay.txPayment(Pay.chainConfig({}), 'trc20', TRON, 'd'.repeat(64), now - 120), u1 = urls.length; urls.length = 0;
        const firstOnly = await Pay.tronTransfers(Pay.chainConfig({}), TRON, now - 120);
        globalThis.fetch = realFetch;
        ok('Tron: a transaction ID is found on the second page of transfers; a scan reads one page', found.found && found.ts === now && u1 === 2 && urls.length === 1 && firstOnly.length === 1, { found: found.found, ts: found.ts, units: String(found.units), u1 });
      }
      const pub = Pay.publicOrder(db.prepare(Pay.SQL.get).get('n5'), now);
      ok('what the customer\'s page sees has no password hash or customer address, and links the transaction', !('pass' in pub) && !('ip' in pub) && /tronscan\.org\/#\/transaction\/f{64}/.test(pub.explorer));
    }
    const sp = Si2.cleanSite({ plans: [{ name: 'Pro', price: '$10', usd: 10, days: 30 }], pay: { enabled: true, trc20: TRON, bep20: '' } });
    ok('payment settings: addresses checked, a plan needs a USDT price and days; the public view hides the addresses',
      sp.value && sp.value.pay.enabled && JSON.stringify(Si2.publicSite(sp.value).pay) === '{"enabled":true,"nets":["trc20"]}' && !JSON.stringify(Si2.publicSite(sp.value)).includes(TRON) &&
      !!Si2.cleanSite({ pay: { enabled: true, trc20: 'Tbad' } }).error && !!Si2.cleanSite({ plans: [{ name: 'P', price: '$1', usd: 5 }] }).error &&
      !!Si2.cleanSite({ plans: [{ name: 'P', price: '$1' }], pay: { enabled: true, trc20: TRON } }).error);
  }

  // ---- partners: referral codes, attribution and earnings (worker/referral.mjs) ----
  {
    const Ref = await import(path.resolve(__dirname, '../../worker/referral.mjs'));
    ok('a partner code is 3–20 letters, digits, dash or underscore, kept in upper case',
      Ref.cleanCode(' goldpro ') === 'GOLDPRO' && Ref.cleanCode('gp-1_x') === 'GP-1_X' && Ref.cleanCode('ab') === '' && Ref.cleanCode('a b c') === '' &&
      Ref.cleanCode('-abc') === '' && Ref.cleanCode('a'.repeat(21)) === '' && Ref.cleanCode(null) === '' && Ref.cleanCode('<x>') === '');
    ok('the code in the visitor\'s cookie is read only from its own cookie and only when valid',
      Ref.fromCookie('a=1; aurum_ref=goldpro; b=2') === 'GOLDPRO' && Ref.fromCookie('aurum_ref=GP2') === 'GP2' && Ref.fromCookie('xaurum_ref=GOLDPRO') === '' &&
      Ref.fromCookie('aurum_ref=%3Cscript%3E') === '' && Ref.fromCookie('') === '' && Ref.fromCookie(null) === '');
    const ck = Ref.cookie('GOLDPRO', true);
    ok('the cookie keeps the code 30 days on the whole site, sent on a link from another site (Lax), Secure on https',
      /^aurum_ref=GOLDPRO; Max-Age=2592000; Path=\/; SameSite=Lax; Secure$/.test(ck) && !/Secure/.test(Ref.cookie('GOLDPRO', false)), ck);
    ok('a share is a percent above 0 and up to 90; a payout a positive amount',
      Ref.cleanPct(30) === 30 && Ref.cleanPct('12.5') === 12.5 && Ref.cleanPct(90) === 90 && Ref.cleanPct(0) === null && Ref.cleanPct(91) === null && Ref.cleanPct('x') === null &&
      Ref.cleanUsd(25.5) === 25.5 && Ref.cleanUsd('3') === 3 && Ref.cleanUsd(0) === null && Ref.cleanUsd(-1) === null && Ref.cleanUsd('x') === null);
    ok('a customer discount is 0 (none) to 90 percent; the price after it is to the cent',
      Ref.cleanDisc(0) === 0 && Ref.cleanDisc('') === 0 && Ref.cleanDisc(null) === 0 && Ref.cleanDisc(10) === 10 && Ref.cleanDisc('12.5') === 12.5 && Ref.cleanDisc(90) === 90 &&
      Ref.cleanDisc(91) === null && Ref.cleanDisc(-1) === null && Ref.cleanDisc('x') === null &&
      Ref.price(10, 10) === 9 && Ref.price(27, 15) === 22.95 && Ref.price(10, 0) === 10 && Ref.price(10, 12.5) === 8.75 && Ref.price(90, 33.33) === 60 && Ref.price(10, undefined) === 10);

    if (sqlite) {
      const Pay = await import(path.resolve(__dirname, '../../worker/pay.mjs')), Au3 = await import(path.resolve(__dirname, '../../worker/auth.mjs'));
      const RE = await import(path.resolve(__dirname, '../../worker/refer.mjs'));
      // a database from before partners (and one with partners but no discounts): the columns are added, and adding them
      // again says "duplicate column"
      const old = new sqlite.DatabaseSync(':memory:');
      old.exec(Pay.SQL.schema[0].replace(/, ref TEXT, ref_pct REAL, ref_disc REAL,\s*credit REAL, credit_user INTEGER\)$/, ')')); old.exec(Au3.SQL.schema[0].replace(/ ref TEXT,/, ''));
      old.exec(Ref.SQL.schema[0].replace(/, discount REAL NOT NULL DEFAULT 0, user_id INTEGER\)$/, ')'));
      old.exec("INSERT INTO partners (code, name, pct, created) VALUES ('EARLY', 'Early', 30, 1)");
      Ref.SQL.migrate.forEach(q => old.exec(q)); Ref.SQL.indexes.forEach(q => old.exec(q));
      let dup = null; try { old.exec(Ref.SQL.migrate[0]); } catch (e) { dup = e.message; }
      const cols = t => old.prepare('PRAGMA table_info(' + t + ')').all().map(c => c.name);
      ok('an existing database gets the partner columns and their indexes (a partner from before gets no discount); a second run reports "duplicate column" (as ensureSchema expects)',
        ['ref', 'ref_pct', 'ref_disc'].every(c => cols('orders').includes(c)) && cols('users').includes('ref') && cols('partners').includes('discount') &&
        old.prepare('SELECT discount FROM partners').get().discount === 0 && /duplicate column/i.test(String(dup)), { dup });

      const db = new sqlite.DatabaseSync(':memory:');
      const st = (sql, args = []) => ({ bind: (...x) => st(sql, x), sql,
        first: async col => { const r = db.prepare(sql).get(...args); return col ? (r ? r[col] : null) : r || null; },
        all: async () => ({ results: db.prepare(sql).all(...args).map(r => ({ ...r })) }),
        run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } });
      const D1 = { prepare: sql => st(sql), batch: async list => { db.exec('BEGIN'); try { const out = []; for (const x of list) out.push(await x.run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
      [...Au3.SQL.schema, ...Pay.SQL.schema, ...Ref.SQL.schema, ...RE.SQL.schema, ...Ref.SQL.indexes, ...RE.SQL.indexes].forEach(q => db.exec(q));
      const now = 1800000000, TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', hash = await Au3.hashPassword('customer-pass-1'), units = a => Pay.toUnits(a, 6);
      db.prepare(Ref.SQL.add).run('GOLDPRO', 'Ali', 30, 'tg @ali', now - 86400, 10);
      db.prepare(Ref.SQL.add).run('OLDP', 'Old partner', 20, '', now - 86400, 15);
      db.prepare(Ref.SQL.edit).run('OLDP', 'Old partner', 20, 0, 'stopped', 15);
      let dupCode = null; try { db.prepare(Ref.SQL.add).run('GOLDPRO', 'Someone', 10, '', now, 0); } catch (e) { dupCode = e.message; }
      ok('a partner code is taken once', /UNIQUE|PRIMARY KEY|constraint/i.test(String(dupCode)), dupCode);

      const f = (user, typed) => Ref.forOrder(D1, user, typed);
      const cases = {
        none: await f(null, ''), typed: await f(null, 'GOLDPRO'), unknown: await f(null, 'NOPE1'), inactive: await f(null, 'OLDP'),
        keeps: await f({ ref: 'GOLDPRO', trial: 0 }, 'NOPE1'), keepsInactive: await f({ ref: 'OLDP', trial: 0 }, 'GOLDPRO'),
        paying: await f({ ref: null, trial: 0 }, 'GOLDPRO'), payingUnknown: await f({ ref: null, trial: 0 }, 'NOPE1'), trial: await f({ ref: null, trial: 1 }, 'GOLDPRO'),
        trialOwn: await f({ ref: 'GOLDPRO', trial: 1 }, 'GOLDPRO'), trialEmpty: await f({ ref: 'GOLDPRO', trial: 1 }, ''), trialOther: await f({ ref: 'GOLDPRO', trial: 1 }, 'OLDP'),
        renewOwn: await f({ ref: 'GOLDPRO', trial: 0 }, 'GOLDPRO'), trialInactive: await f({ ref: 'OLDP', trial: 1 }, 'OLDP')
      };
      ok('an order counts for the code typed or followed when it is an active partner\'s; an unknown or inactive code is refused with a reason',
        cases.none.ref === null && cases.typed.ref === 'GOLDPRO' && cases.typed.pct === 30 && /not recognised/.test(cases.unknown.error) && /not recognised/.test(cases.inactive.error), cases);
      ok('an account that has a partner keeps it whatever is typed (an inactive partner keeps the customer but earns 0%)',
        cases.keeps.ref === 'GOLDPRO' && cases.keeps.pct === 30 && cases.keepsInactive.ref === 'OLDP' && cases.keepsInactive.pct === 0, cases);
      ok('a paying customer without a partner stays without one; a trial account turning paid takes the code',
        cases.paying.ref === null && cases.payingUnknown.ref === null && !cases.payingUnknown.error && cases.trial.ref === 'GOLDPRO' && cases.trial.pct === 30, cases);
      ok('the partner\'s discount is for the first payment only, with their code in the box: a new account or a trial turning paid; never a renewal of a paying account, an empty box, another code or an inactive partner',
        cases.typed.disc === 10 && cases.trial.disc === 10 && cases.trialOwn.disc === 10 && cases.trialOwn.ref === 'GOLDPRO' &&
        cases.trialEmpty.disc === 0 && cases.trialEmpty.ref === 'GOLDPRO' && cases.trialOther.disc === 0 && cases.trialOther.ref === 'GOLDPRO' &&
        cases.renewOwn.disc === 0 && cases.renewOwn.pct === 30 && cases.keeps.disc === 0 && cases.trialInactive.disc === 0 && cases.none.disc === 0, cases);

      // as payCreate makes it: the price is the plan's (10) less the discount
      const order = (id, kind, user, amount, ref) => { db.prepare(Pay.SQL.create).run(...orderArgs(id, kind, user, kind === 'new' ? hash : null, '', 'Pro', Ref.price(10, ref && ref.disc), 30, 'trc20', TRON, amount, null, now - 60, '1.1.1.1', now + 1e9,
        ref ? ref.ref : null, ref ? ref.pct : null, ref && ref.disc ? ref.disc : null));
        return db.prepare(Pay.SQL.get).get(id); };
      const userOf = n => db.prepare('SELECT * FROM users WHERE username = ?1').get(n);
      // a new account bought with the partner's code
      const p1 = await Pay.fulfil(D1, Au3, order('rf1', 'new', 'refnew1', '9.0101', cases.typed), { txid: 'rt1', units: units('9.0101') }, now);
      const o1 = db.prepare(Pay.SQL.get).get('rf1'), pub1 = Pay.publicOrder(o1, now);
      ok('a paid order with a partner makes the new account that partner\'s customer; the order keeps the share, the discount and the price paid (10 less 10%)',
        p1.status === 'paid' && userOf('refnew1').ref === 'GOLDPRO' && o1.ref_pct === 30 && o1.ref_disc === 10 && o1.usd === 9 &&
        pub1.discount === 10 && pub1.code === 'GOLDPRO', { user: userOf('refnew1'), o1, pub1 });
      // the partner's share changes: the next renewal counts at the new share, the paid order keeps the old one
      db.prepare(Ref.SQL.edit).run('GOLDPRO', 'Ali', 40, 1, 'tg @ali', 10);
      const r2 = await Ref.forOrder(D1, userOf('refnew1'), '');
      await Pay.fulfil(D1, Au3, order('rf2', 'renew', 'refnew1', '10.0102', r2), { txid: 'rt2', units: units('10.0102') }, now);
      const r2typed = await Ref.forOrder(D1, userOf('refnew1'), 'GOLDPRO'), o2 = db.prepare(Pay.SQL.get).get('rf2');
      ok('every renewal of that account counts for the same partner at the share of its time, at the full price (the code typed again gives no discount)',
        r2.ref === 'GOLDPRO' && r2.pct === 40 && r2.disc === 0 && r2typed.disc === 0 && o2.usd === 10 && o2.ref_disc === null && !('discount' in Pay.publicOrder(o2, now)) &&
        db.prepare("SELECT ref_pct FROM orders WHERE ref = 'GOLDPRO' ORDER BY id").all().map(x => x.ref_pct).join() === '30,40', { r2, r2typed, o2 });
      // no code: no partner
      await Pay.fulfil(D1, Au3, order('rf3', 'new', 'plain9', '10.0103', null), { txid: 'rt3', units: units('10.0103') }, now);
      ok('an order without a code leaves the account without a partner', userOf('plain9').ref === null && db.prepare(Pay.SQL.get).get('rf3').status === 'paid');
      // a trial from the partner's link
      db.prepare(Au3.SQL.create).run('trialref', hash, 'user', now + 86400, 'free trial', now, 1);
      db.prepare(Ref.SQL.trialRef).run('trialref', 'GOLDPRO');
      db.prepare(Ref.SQL.trialRef).run('trialref', 'OLDP');
      ok('a free trial started from a partner\'s link is that partner\'s; a later code does not move it', userOf('trialref').ref === 'GOLDPRO');
      // a trial account without a partner buys with a code: the account becomes the partner's only once the order is paid
      db.prepare(Au3.SQL.create).run('trialbuy', hash, 'user', now + 86400, 'free trial', now, 1);
      const rb = await Ref.forOrder(D1, userOf('trialbuy'), 'GOLDPRO');
      const low = await Pay.fulfil(D1, Au3, order('rf4', 'renew', 'trialbuy', '9.0104', rb), { txid: 'rt4', units: units('9') }, now);
      const before = userOf('trialbuy').ref;
      const appr = await Pay.fulfil(D1, Au3, db.prepare(Pay.SQL.get).get('rf4'), { txid: 'rt4', units: units('9') }, now, { approved: true });
      ok('a trial turning paid with the code gets the discount; an order that waits for the admin does not assign the account; approved, it does',
        rb.disc === 10 && db.prepare(Pay.SQL.get).get('rf4').usd === 9 &&
        low.status === 'review' && before === null && appr.status === 'paid' && userOf('trialbuy').ref === 'GOLDPRO' && userOf('trialbuy').trial === 0, { low: low.status, before, appr: appr.status });
      // a paid order never moves an account from its first partner
      db.prepare(Au3.SQL.create).run('oldcust', hash, 'user', now + 86400, '', now, 0);
      db.prepare("UPDATE users SET ref = 'OLDP' WHERE username = 'oldcust'").run();
      await Pay.fulfil(D1, Au3, order('rf5', 'renew', 'oldcust', '10.0105', { ref: 'GOLDPRO', pct: 40 }), { txid: 'rt5', units: units('10.0105') }, now);
      ok('an account keeps its first partner even if an order names another', userOf('oldcust').ref === 'OLDP');

      // what the admin sees: customers, paid orders, sales, the share earned, paid out and still owed
      db.prepare(Ref.SQL.payout).run('GOLDPRO', 5, now, 'TRC20 tx');
      const pay2 = db.prepare(Ref.SQL.payout).run('GOLDPRO', 1.25, now + 1, 'by mistake');
      const list = (await D1.prepare(Ref.SQL.list).all()).results.map(Ref.partnerRow), g = list.find(r => r.code === 'GOLDPRO'), o = list.find(r => r.code === 'OLDP');
      // GOLDPRO: rf1 (9 after 10% off, at 30%), rf2 (10 at 40%), rf4 (9 after 10% off, at 40%), rf5 (10 at 40%: the order
      // named it) = 38 in sales, 2.70 + 4 + 3.60 + 4 = 14.30 earned
      ok('the partners list adds up each partner\'s customers, paid orders, sales (what customers paid), earnings at each order\'s share, payouts and what is owed',
        g && g.accounts === 3 && g.trials === 1 && g.orders === 4 && g.revenue === 38 && g.earned === 14.3 && g.paid === 6.25 && g.owed === 8.05 && g.active === true && g.discount === 10 &&
        o && o.accounts === 1 && o.orders === 0 && o.earned === 0 && o.active === false && list[0].code === 'GOLDPRO', list);
      db.prepare(Ref.SQL.unpay).run(Number(pay2.lastInsertRowid), 'GOLDPRO');
      const wrong = db.prepare(Ref.SQL.unpay).run(1, 'OLDP').changes;
      const after = (await D1.prepare(Ref.SQL.list).all()).results.map(Ref.partnerRow).find(r => r.code === 'GOLDPRO');
      const det = { orders: db.prepare(Ref.SQL.orders).all('GOLDPRO'), payouts: db.prepare(Ref.SQL.payouts).all('GOLDPRO') };
      ok('a payout recorded by mistake is removed (only from its own partner); the detail lists the partner\'s paid orders and payouts',
        after.paid === 5 && after.owed === 9.3 && Number(wrong) === 0 && det.orders.length === 4 && det.orders.filter(x => x.ref_disc === 10).length === 2 && det.payouts.length === 1 && det.payouts[0].note === 'TRC20 tx' &&
        det.orders.every(x => x.paid_at && x.ref_pct > 0), { after, det });
      ok('a list row rounds money to the cent', Ref.partnerRow({ code: 'X', name: 'x', pct: 30, active: 1, earned: 1.0000001, paid: 0.333333, revenue: 3.33333 }).owed === 0.67);
    }
  }

  // ---- Refer & Earn: members, the 24-hour hold, the balance, withdrawals (worker/refer.mjs) ----
  {
    const RE = await import(path.resolve(__dirname, '../../worker/refer.mjs')), Ref = await import(path.resolve(__dirname, '../../worker/referral.mjs'));
    const cs = RE.cleanSettings;
    ok('refer: the settings are a bonus above 0 and up to 50%, a minimum withdrawal of 1–10000 USDT, on unless switched off; bad stored text gives 20% and 20 USDT',
      JSON.stringify(cs({ pct: 20, min: 20 }).value) === '{"on":true,"pct":20,"min":20}' && JSON.stringify(cs({ on: false, pct: '12.5', min: '50' }).value) === '{"on":false,"pct":12.5,"min":50}' &&
      !!cs({ pct: 0, min: 20 }).error && !!cs({ pct: 51, min: 20 }).error && !!cs({ pct: 20, min: 0.5 }).error && !!cs({ pct: 'x', min: 20 }).error && !!cs(null).error &&
      JSON.stringify(RE.parseSettings('not json')) === '{"on":true,"pct":20,"min":20}' && JSON.stringify(RE.parseSettings(null)) === '{"on":true,"pct":20,"min":20}' &&
      RE.DEFAULTS.pct === 20 && RE.DEFAULTS.min === 20 && RE.HOLD_HOURS === 24);
    const codes = ['sara', 'ali.k-99', 'al', 'averyveryverylongname', '_x', 'Mixed9'].map(u => RE.codeFor(u, 0)).concat([RE.codeFor('sara', 42), RE.codeFor('averyveryverylongname', 9999)]);
    ok('refer: a member\'s code comes from the username (a number added when taken), and is always a valid code',
      codes.join() === 'SARA,ALIK-99,ALREF,AVERYVERYVERYL,XREF,MIXED9,SARA42,AVERYVERYVERYL9999' &&
      codes.every(c => Ref.cleanCode(c) === c), codes);
    const cf = [[10, 50], [10, 4], [10, 9.5], [10, 0], [0.5, 0.3], [27, 26.99], [10, -5], [9, 9], [27, 18]].map(x => RE.creditFor(x[0], x[1]));
    ok('refer: the balance pays all of a price when it can; otherwise what there is, leaving at least 1 USDT to pay on the chain',
      cf.join() === '10,4,9,0,0,26,0,9,18', cf);
    ok('refer: a customer\'s name is shortened on the member\'s page', RE.shortName('sara') === 'sar*' && RE.shortName('abdullah99') === 'abd*****' && RE.shortName('ab') === 'a**');
    ok('refer: withdrawal amounts are whole cents above 0', RE.cleanAmount('20') === 20 && RE.cleanAmount(20.555) === 20.56 && RE.cleanAmount(0) === null && RE.cleanAmount(-3) === null && RE.cleanAmount('x') === null);

    if (sqlite) {
      const Pay = await import(path.resolve(__dirname, '../../worker/pay.mjs')), Au = await import(path.resolve(__dirname, '../../worker/auth.mjs'));
      const Sales = await import(path.resolve(__dirname, '../../worker/sales.mjs'));
      // a database from before Refer & Earn gets its columns; a second run says "duplicate column"
      const old = new sqlite.DatabaseSync(':memory:');
      old.exec(Pay.SQL.schema[0].replace(/,\s*credit REAL, credit_user INTEGER\)$/, ')')); old.exec(Ref.SQL.schema[0].replace(/, user_id INTEGER\)$/, ')'));
      RE.SQL.schema.forEach(q => old.exec(q)); RE.SQL.migrate.forEach(q => old.exec(q)); RE.SQL.indexes.forEach(q => old.exec(q));
      let dup = null; try { old.exec(RE.SQL.migrate[0]); } catch (e) { dup = e.message; }
      const cols = t => old.prepare('PRAGMA table_info(' + t + ')').all().map(c => c.name);
      ok('refer: an existing database gets the member and balance columns, the withdrawals table and their indexes; a second run reports "duplicate column"',
        cols('partners').includes('user_id') && cols('orders').includes('credit') && cols('orders').includes('credit_user') && cols('withdrawals').includes('address') && /duplicate column/i.test(String(dup)), { dup });

      const db = new sqlite.DatabaseSync(':memory:');
      const st = (sql, args = []) => ({ bind: (...x) => st(sql, x), sql,
        first: async col => { const r = db.prepare(sql).get(...args); return col ? (r ? r[col] : null) : r || null; },
        all: async () => ({ results: db.prepare(sql).all(...args).map(r => ({ ...r })) }),
        run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } });
      const D1 = { prepare: sql => st(sql), batch: async list => { db.exec('BEGIN'); try { const out = []; for (const x of list) out.push(await x.run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
      [...Au.SQL.schema, ...Pay.SQL.schema, ...Ref.SQL.schema, ...RE.SQL.schema, ...Ref.SQL.indexes, ...RE.SQL.indexes].forEach(q => db.exec(q));
      const T0 = 1800000000, H = 3600, TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', hash = await Au.hashPassword('customer-pass-1'), units = a => Pay.toUnits(a, 6);
      const userOf = n => db.prepare('SELECT * FROM users WHERE username = ?1').get(n);
      const ready = t => t - RE.HOLD_HOURS * H;
      // bobby and alice are members; bobby brought alice
      db.prepare(Au.SQL.create).run('bobby', hash, 'user', T0 + 30 * 86400, '', T0 - 86400, 0);
      db.prepare(Au.SQL.create).run('alice', hash, 'user', T0 + 30 * 86400, '', T0 - 86400, 0);
      db.prepare("UPDATE users SET ref = 'BOBBY' WHERE username = 'alice'").run();
      const A = userOf('alice').id, B = userOf('bobby').id;
      db.prepare(RE.SQL.join).run('BOBBY', 'bobby', 20, T0 - 86400, B);
      db.prepare(RE.SQL.join).run('ALICE', 'alice', 20, T0 - 86400, A);
      db.prepare(Ref.SQL.add).run('GOLDPRO', 'Ali', 30, '', T0 - 86400, 10);
      let twice = null; try { db.prepare(RE.SQL.join).run('ALICE2', 'alice', 20, T0, A); } catch (e) { twice = e.message; }
      ok('refer: one code per account (joining again is refused by the database); members do not show among the owner\'s partners',
        /UNIQUE/i.test(String(twice)) && db.prepare(Ref.SQL.list).all().map(p => p.code).join() === 'GOLDPRO' && db.prepare(RE.SQL.member).get(A).code === 'ALICE', { twice });

      // the member's own code on their own account is refused (a renewal, or a trial turning paid); for a new account it counts, with no discount
      const own = await Ref.forOrder(D1, userOf('alice'), 'ALICE');
      const ownTrial = await Ref.forOrder(D1, { ...userOf('alice'), ref: null, trial: 1 }, 'ALICE');
      const fresh = await Ref.forOrder(D1, null, 'ALICE'), other = await Ref.forOrder(D1, userOf('bobby'), 'ALICE');
      ok('refer: a member\'s own code never works on their own account; a new account made with it counts for them, with no discount',
        own.error === Ref.OWN_CODE && ownTrial.error === Ref.OWN_CODE && fresh.ref === 'ALICE' && fresh.pct === 20 && fresh.disc === 0 && other.ref === null && !other.error, { own, ownTrial, fresh, other });

      // orders as payCreate makes them (?15 past every order: amounts may repeat here)
      const mk = (id, kind, user, usd, amount, ref, credit, at) => Number(db.prepare(Pay.SQL.create).run(...orderArgs(id, kind, user, kind === 'new' ? hash : null, '', 'Pro', usd, 30, 'trc20', TRON, amount, null, at, '1.1.1.1', at + 1e9,
        ref ? ref.ref : null, ref ? ref.pct : null, ref && ref.disc ? ref.disc : null, credit ? credit.usd : null, credit ? credit.user : null, credit ? ready(at) : null)).changes);
      const pay = async (id, at, amount) => Pay.fulfil(D1, Au, db.prepare(Pay.SQL.get).get(id), { txid: 'tx-' + id, units: units(amount || db.prepare(Pay.SQL.get).get(id).amount) }, at);
      const me = t => RE.summary(db.prepare(RE.SQL.me).get(A, ready(t)), { min: 20 }, t);
      const avail = t => db.prepare(RE.SQL.avail).get(A, ready(t)).c;
      // cust1 buys with alice's link, then renews twice: 2 + 18 + 10 = 30 USDT of bonus, all paid at T0
      mk('o1', 'new', 'cust1', 10, '10.0001', fresh, null, T0 - 60); await pay('o1', T0);
      for (const [id, usd] of [['o2', 90], ['o3', 50]]) { mk(id, 'renew', 'cust1', usd, usd + '.0001', await Ref.forOrder(D1, userOf('cust1'), ''), null, T0 - 60); await pay(id, T0); }
      // cust2 orders with the code but does not pay; cust3's payment waits for the admin: neither counts
      mk('o4', 'new', 'cust2', 10, '10.0004', fresh, null, T0 - 60);
      mk('o5', 'new', 'cust3', 10, '10.0005', fresh, null, T0 - 60); const r5 = await pay('o5', T0, '9');
      const at1 = me(T0 + H);
      ok('refer: a bonus counts only once the payment is confirmed (an unpaid order or one waiting for the check earns nothing), and is held for 24 hours',
        userOf('cust1').ref === 'ALICE' && r5.status === 'review' && at1.held === 30 && at1.available === 0 && at1.earned === 30 && at1.orders === 3 && at1.buyers === 1 && at1.joined === 1 &&
        at1.canWithdraw === false && at1.nextReady === T0 + 24 * H && avail(T0 + H) === 0, at1);
      // nothing can be spent or withdrawn while it is on hold
      const heldW = Number(db.prepare(RE.SQL.withdraw).run(A, 20, 'trc20', TRON, T0 + H, ready(T0 + H)).changes);
      const heldC = Number(db.prepare(RE.SQL.creditOrder).run('c0', 'alice', 'Pro', 30, T0 + H, '1.1.1.1', 5, A, ready(T0 + H)).changes);
      const heldP = mk('p0', 'renew', 'alice', 5, '5.0001', null, { usd: 5, user: A }, T0 + H);
      ok('refer: a bonus on hold cannot be withdrawn or spent (full or part of a renewal)', heldW === 0 && heldC === 0 && heldP === 0);
      const T2 = T0 + 24 * H + 1, at2 = me(T2);
      ok('refer: after 24 hours it is in the balance; from the minimum a withdrawal can be asked', at2.held === 0 && at2.available === 30 && at2.canWithdraw === true && at2.nextReady === null, at2);

      // withdrawals: one waiting at a time, at most the balance; a rejected one gives it back, a paid one does not
      const w1 = Number(db.prepare(RE.SQL.withdraw).run(A, 15, 'trc20', TRON, T2, ready(T2)).changes);
      const w2 = Number(db.prepare(RE.SQL.withdraw).run(A, 1, 'trc20', TRON, T2, ready(T2)).changes);
      const afterW1 = avail(T2), wid1 = db.prepare("SELECT id FROM withdrawals WHERE user_id = ?1 AND status = 'pending'").get(A).id;
      db.prepare(RE.SQL.reject).run(wid1, T2 + 60, 'wrong address');
      const afterReject = avail(T2);
      const w3 = Number(db.prepare(RE.SQL.withdraw).run(A, 31, 'trc20', TRON, T2, ready(T2)).changes);
      const w4 = Number(db.prepare(RE.SQL.withdraw).run(A, 12, 'bep20', '0x' + 'a'.repeat(40), T2, ready(T2)).changes);
      const wid4 = db.prepare("SELECT id FROM withdrawals WHERE user_id = ?1 AND status = 'pending'").get(A).id;
      const paid1 = Number(db.prepare(RE.SQL.markPaid).run(wid4, T2 + 120, 'txid abc').changes), paid2 = Number(db.prepare(RE.SQL.markPaid).run(wid4, T2 + 130, 'again').changes);
      const rejPaid = Number(db.prepare(RE.SQL.reject).run(wid4, T2 + 140, 'late').changes);
      ok('refer: withdrawals: one waiting at a time and never more than the balance; rejected gives the amount back, paid keeps it out; a decided one cannot be changed',
        w1 === 1 && w2 === 0 && afterW1 === 1500 && afterReject === 3000 && w3 === 0 && w4 === 1 && paid1 === 1 && paid2 === 0 && rejPaid === 0 && avail(T2) === 1800 &&
        db.prepare(RE.SQL.withdrawals).all(A).map(w => w.status + ':' + w.usd).join() === 'paid:12,rejected:15', { w1, w2, afterW1, afterReject, w3, w4, paid1, paid2, rejPaid });

      // a renewal of alice's own account paid in part from the balance: 27 USDT, 18 from the balance, 9 on the chain
      const rA = await Ref.forOrder(D1, userOf('alice'), ''), cr = RE.creditFor(27, avail(T2) / 100);
      const p1 = mk('p1', 'renew', 'alice', 27 - cr, '9.0001', rA, { usd: cr, user: A }, T2);
      const zeroLeft = avail(T2), cBlocked = Number(db.prepare(RE.SQL.creditOrder).run('c1', 'alice', 'Pro', 30, T2, '1.1.1.1', 1, A, ready(T2)).changes);
      const expBefore = userOf('alice').expires, rp1 = await pay('p1', T2 + 60), o_p1 = db.prepare(Pay.SQL.get).get('p1');
      const bob = RE.summary(db.prepare(RE.SQL.me).get(B, ready(T2 + 25 * H)), { min: 20 }, T2 + 25 * H);
      ok('refer: part of a renewal paid from the balance holds that part at once (nothing else can use it); paid, the account is renewed; the referrer earns only on the USDT part',
        rA.ref === 'BOBBY' && cr === 18 && p1 === 1 && zeroLeft === 0 && cBlocked === 0 && rp1.status === 'paid' && userOf('alice').expires === expBefore + 30 * 86400 &&
        o_p1.usd === 9 && o_p1.credit === 18 && Pay.publicOrder(o_p1, T2).credit === 18 && bob.available === 1.8 && bob.earned === 1.8, { cr, p1, zeroLeft, rp1, bob });

      // more bonus (cust1 renews again: 20), then a part-paid order that expires gives its part back
      mk('o6', 'renew', 'cust1', 100, '100.0001', await Ref.forOrder(D1, userOf('cust1'), ''), null, T0 - 60); await pay('o6', T0);
      mk('p2', 'renew', 'alice', 7, '7.0001', rA, { usd: 20, user: A }, T2);
      const held2 = avail(T2);
      db.prepare(Pay.SQL.expire).run(T2 + 1);
      const back = avail(T2);
      // a renewal paid in full from the balance (written as being applied, then applied once)
      const c2 = Number(db.prepare(RE.SQL.creditOrder).run('c2', 'alice', 'Pro', 30, T2 + 100, '1.1.1.1', 10, A, ready(T2 + 100)).changes);
      const exp2 = userOf('alice').expires, rc2 = await Pay.fulfilCredit(D1, Au, db.prepare(Pay.SQL.get).get('c2'), T2 + 100), o_c2 = db.prepare(Pay.SQL.get).get('c2');
      ok('refer: an order that expires gives its part of the balance back; a renewal paid in full from the balance is applied at once (no USDT, no bonus for anyone)',
        held2 === 0 && back === 2000 && c2 === 1 && rc2.status === 'paid' && userOf('alice').expires === exp2 + 30 * 86400 && o_c2.net === 'balance' && o_c2.usd === 0 && o_c2.credit === 10 &&
        o_c2.status === 'paid' && avail(T2 + 100) === 1000 && Pay.publicOrder(o_c2, T2).netLabel === 'Referral balance', { held2, back, c2, rc2 });
      // the expired order's payment arrives late, after the balance was spent: it waits for the admin
      const rp2 = await pay('p2', T2 + 200), o_p2 = db.prepare(Pay.SQL.get).get('p2');
      ok('refer: a late payment of an order whose balance part was spent meanwhile is not applied: it waits for the admin, with the reason',
        rp2.status === 'review' && /no longer there/.test(o_p2.note) && userOf('alice').expires === exp2 + 30 * 86400, { rp2, note: o_p2.note });
      db.prepare(Pay.SQL.cancel).run('p2');

      // the owner's tools: the member list, taking a bonus back, switching a member off
      const row = () => db.prepare(RE.SQL.list).all(ready(T2 + 300)).map(RE.memberRow).find(r => r.userId === A);
      const before = row();
      ok('refer: the admin list adds up each member\'s accounts, paid orders, earned, on hold, spent, withdrawn and balance',
        before.code === 'ALICE' && before.username === 'alice' && before.joined === 1 && before.orders === 4 && before.earned === 50 && before.held === 0 &&
        before.spent === 28 && before.withdrawn === 12 && before.available === 10 && db.prepare(RE.SQL.bonuses).all(A).length === 4 && db.prepare(RE.SQL.spends).all(A).length === 2 &&
        db.prepare(RE.SQL.requests).all()[0].username === 'alice', before);
      const ub = Number(db.prepare(RE.SQL.unbonus).run('o6', A).changes), ubOther = Number(db.prepare(RE.SQL.unbonus).run('p1', A).changes);
      const taken = row(), sm = me(T2 + 300);
      ok('refer: a bonus taken back (only of the member\'s own referrals) can leave the balance below zero: nothing can be spent or withdrawn until it is covered; the member sees 0',
        ub === 1 && ubOther === 0 && taken.earned === 30 && taken.available === -10 && sm.available === 0 && sm.canWithdraw === false &&
        Number(db.prepare(RE.SQL.withdraw).run(A, 1, 'trc20', TRON, T2 + 300, ready(T2 + 300)).changes) === 0, { taken, sm });
      // switched off: the code stops working for new customers, existing ones earn nothing, the balance is frozen
      mk('o7', 'renew', 'cust1', 100, '100.0002', await Ref.forOrder(D1, userOf('cust1'), ''), null, T0 - 60); await pay('o7', T0);   // +20: balance 10 again
      db.prepare(RE.SQL.setActive).run(A, 0);
      const offNew = await Ref.forOrder(D1, null, 'ALICE'), offOld = await Ref.forOrder(D1, userOf('cust1'), '');
      const offC = Number(db.prepare(RE.SQL.creditOrder).run('c3', 'alice', 'Pro', 30, T2 + 400, '1.1.1.1', 5, A, ready(T2 + 400)).changes);
      const offW = Number(db.prepare(RE.SQL.withdraw).run(A, 5, 'trc20', TRON, T2 + 400, ready(T2 + 400)).changes);
      db.prepare(RE.SQL.setActive).run(A, 1);
      const onC = Number(db.prepare(RE.SQL.creditOrder).run('c4', 'alice', 'Pro', 30, T2 + 400, '1.1.1.1', 5, A, ready(T2 + 400)).changes);
      ok('refer: a member switched off: the code is refused for new customers, their customers\' payments earn nothing, the balance can be neither spent nor withdrawn; switched on, it works again',
        /not recognised/.test(offNew.error) && offOld.ref === 'ALICE' && offOld.pct === 0 && offC === 0 && offW === 0 && onC === 1, { offNew, offOld, offC, offW, onC });
      // a new bonus rate counts from the next order; paid orders keep theirs
      db.prepare(RE.SQL.setPct).run(25);
      const next = await Ref.forOrder(D1, userOf('cust1'), '');
      ok('refer: a new bonus rate is every member\'s from the next order; partners keep their own share; paid orders keep their rate',
        next.pct === 25 && db.prepare("SELECT pct FROM partners WHERE code = 'GOLDPRO'").get().pct === 30 && db.prepare("SELECT ref_pct FROM orders WHERE id = 'o3'").get().ref_pct === 20, next);
      // the sales dashboard counts USDT only: a renewal paid from the balance is not a sale
      const tot = db.prepare(Sales.SQL.total).get();
      ok('refer: renewals paid from the balance are not counted as sales', tot.sales === db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'paid' AND net != 'balance'").get().n &&
        db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'paid' AND net = 'balance'").get().n === 1, tot);
    }
  }

  // ---- the main domain: other addresses send page visits there ----
  {
    const Sec = await import(path.resolve(__dirname, '../../worker/security.mjs'));
    const R = (u, m = 'GET') => Sec.canonicalRedirect(new URL(u), m, 'xauusdterminal.com');
    ok('page visits on the workers.dev address or www. go to the main domain, same path and query',
      R('https://aurum-xau-live.nisarahmed0699.workers.dev/pay/abc?x=1') === 'https://xauusdterminal.com/pay/abc?x=1' &&
      R('https://www.xauusdterminal.com/') === 'https://xauusdterminal.com/' && R('https://www.xauusdterminal.com/login', 'HEAD') === 'https://xauusdterminal.com/login');
    ok('the main domain itself, API calls, posts, local testing and an unset main domain are not redirected',
      R('https://xauusdterminal.com/') === null && R('https://aurum-xau-live.nisarahmed0699.workers.dev/api/history?tf=15m') === null &&
      R('https://www.xauusdterminal.com/api/login', 'POST') === null && R('https://www.xauusdterminal.com/x', 'POST') === null && R('http://127.0.0.1:8787/') === null &&
      Sec.canonicalRedirect(new URL('https://a.workers.dev/'), 'GET', undefined) === null && R('https://evil.example/') === null);
  }
  // ---- push alerts: Web Push encryption and VAPID (webpush.mjs), the checks (alerts.mjs), the engine copy ----
  {
    const WP = await import(path.resolve(__dirname, '../../worker/webpush.mjs'));
    const Al = await import(path.resolve(__dirname, '../../worker/alerts.mjs'));
    const Gen = await import(path.resolve(__dirname, '../../web/tools/gen_engine.mjs'));
    const subtle = crypto.subtle;
    // RFC 8291 appendix A: the published example, byte for byte
    const asPub = WP.unb64u('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
    const asKeys = { privateKey: await subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', x: WP.b64u(asPub.slice(1, 33)), y: WP.b64u(asPub.slice(33)) },
      { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']), publicKey: await subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, true, []) };
    const rfc = await WP.encrypt({ p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
      'When I grow up, I want to be a watermelon', { keys: asKeys, salt: WP.unb64u('DGv6ra1nlYgDCS1FRnbzlw') });
    ok('push: the message is encrypted exactly as in RFC 8291 appendix A', WP.b64u(rfc) ===
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
    // a real browser key pair: the receiver decrypts what was sent (fresh sender key and salt each time)
    const ua = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const uaPub = new Uint8Array(await subtle.exportKey('raw', ua.publicKey)), authS = crypto.getRandomValues(new Uint8Array(16));
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: WP.b64u(uaPub), auth: WP.b64u(authS) };
    const body = await WP.encrypt(sub, JSON.stringify({ t: 'Hi', b: 'there' }));
    const decrypt = async b => {
      const salt = b.slice(0, 16), idlen = b[20], key = b.slice(21, 21 + idlen), ct = b.slice(21 + idlen), te = new TextEncoder();
      const sec = await subtle.deriveBits({ name: 'ECDH', public: await subtle.importKey('raw', key, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, ua.privateKey, 256);
      const hk = async (ikm, s2, info, bits) => new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s2, info }, await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bits));
      const ikm = await hk(sec, authS, new Uint8Array([...te.encode('WebPush: info\0'), ...uaPub, ...key]), 256);
      const cek = await hk(ikm, salt, te.encode('Content-Encoding: aes128gcm\0'), 128), nonce = await hk(ikm, salt, te.encode('Content-Encoding: nonce\0'), 96);
      const pt = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), ct));
      return pt[pt.length - 1] === 2 ? new TextDecoder().decode(pt.slice(0, -1)) : null;
    };
    const body2 = await WP.encrypt(sub, 'x');
    ok('push: the browser decrypts the message; each message has its own salt and sender key', (await decrypt(body)) === '{"t":"Hi","b":"there"}' &&
      WP.b64u(body.slice(0, 16)) !== WP.b64u(body2.slice(0, 16)) && WP.b64u(body.slice(21, 86)) !== WP.b64u(body2.slice(21, 86)));
    // VAPID: the site's key from the secret; the JWT verifies with the public key the browsers subscribe with
    const kp = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']), jwk = await subtle.exportKey('jwk', kp.privateKey);
    const vapid = WP.readVapid(JSON.stringify({ kty: 'EC', crv: 'P-256', d: jwk.d, x: jwk.x, y: jwk.y }));
    const hdr = await WP.vapidHeader('https://fcm.googleapis.com/fcm/send/abc', vapid, 'https://xauusdterminal.com', 1800000000);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(hdr), claims = m && JSON.parse(new TextDecoder().decode(WP.unb64u(m[2])));
    const verified = m && await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await subtle.importKey('raw', WP.unb64u(m[4]), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']),
      WP.unb64u(m[3]), new TextEncoder().encode(m[1] + '.' + m[2]));
    ok('push: the VAPID signature verifies with the public key; audience is the push service, 12 hours, the site as subject', verified === true &&
      claims.aud === 'https://fcm.googleapis.com' && claims.exp === 1800000000 + 43200 && claims.sub === 'https://xauusdterminal.com' && m[4] === vapid.publicKey && WP.unb64u(vapid.publicKey).length === 65);
    ok('push: a missing or malformed key turns push off', WP.readVapid(undefined) === null && WP.readVapid('{}') === null && WP.readVapid('not json') === null &&
      WP.readVapid(JSON.stringify({ kty: 'EC', crv: 'P-384', d: jwk.d, x: jwk.x, y: jwk.y })) === null);
    const keys = { p256dh: WP.b64u(uaPub), auth: WP.b64u(authS) };
    const good = ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/QG', 'https://wns2-par02p.notify.windows.com/w/?token=x'];
    const bad = ['http://fcm.googleapis.com/x', 'https://example.com/push', 'https://fcm.googleapis.com.evil.com/x', 'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://127.0.0.1/x'];
    ok('push: only the browsers\' own push services are accepted as an address (the Worker posts to it)',
      good.every(e => WP.cleanSubscription({ endpoint: e, keys }) !== null) && bad.every(e => WP.cleanSubscription({ endpoint: e, keys }) === null),
      good.concat(bad).map(e => !!WP.cleanSubscription({ endpoint: e, keys })));
    ok('push: a subscription with a wrong key is refused', WP.cleanSubscription({ endpoint: good[0], keys: { p256dh: WP.b64u(uaPub.slice(1)), auth: keys.auth } }) === null &&
      WP.cleanSubscription({ endpoint: good[0], keys: { p256dh: keys.p256dh, auth: 'abc' } }) === null && WP.cleanSubscription({ endpoint: good[0] }) === null && WP.cleanSubscription(null) === null);
    let posted = null;
    const fakeFetch = status => async (u, o) => { posted = { u, o }; return { status, ok: status >= 200 && status < 300 }; };
    const r201 = await WP.send(sub, { t: 'x' }, vapid, 'https://xauusdterminal.com', { fetchImpl: fakeFetch(201) });
    ok('push: a send posts the encrypted body with the push headers; 201 is sent, 410 and 404 are gone, others an error', r201 === 'sent' && posted.u === sub.endpoint &&
      posted.o.headers['content-encoding'] === 'aes128gcm' && /^vapid t=/.test(posted.o.headers.authorization) && posted.o.headers.ttl === '1800' && posted.o.body instanceof Uint8Array &&
      (await WP.send(sub, {}, vapid, 's', { fetchImpl: fakeFetch(410) })) === 'gone' && (await WP.send(sub, {}, vapid, 's', { fetchImpl: fakeFetch(404) })) === 'gone' &&
      (await WP.send(sub, {}, vapid, 's', { fetchImpl: fakeFetch(429) })) === 'error' && (await WP.send(sub, {}, vapid, 's', { fetchImpl: async () => { throw new Error('down'); } })) === 'error');

    // the Worker's structure rules are the page's own, and the committed copy is current
    const page = fs.readFileSync(env.html, 'utf8');
    ok('push: worker/engine.gen.mjs is generated from the current chart page (run node web/tools/gen_engine.mjs)', fs.readFileSync(Gen.TARGET, 'utf8') === Gen.engineSource(page));
    const P = require('./audit/load.js')(env.html);
    const B15 = Al.prepBars('15m', { bars: snap.candles['15m'] }), S15 = Al.structureOf('15m', B15);
    const Bc = B15.filter(b => !b.open), sw = P.swings(Bc, 4), st = P.structure(Bc, sw, 4), swp = P.sweeps(Bc, sw, 4);
    ok('push: the breaks and sweeps the Worker finds are the ones the chart draws', S15.breaks.length > 3 && JSON.stringify(S15.breaks) === JSON.stringify(st.breaks) &&
      JSON.stringify(S15.sweeps) === JSON.stringify(swp), { breaks: S15.breaks.length, sweeps: S15.sweeps.length });
    const D = Al.prepBars('1D', { bars: snap.candles['1D'] });
    ok('push: daily candles fold Sunday into Monday as on the chart', D.length > 50 && D.every(b => [0, 6].indexOf(new Date(b.t * 1000).getUTCDay()) < 0));

    // levels: the first minute candle after the arming minute that reaches the level
    const t0 = 1800000000 - 1800000000 % 60, nowMs = (t0 + 30) * 1000;
    const M = [0, 1, 2, 3].map(k => ({ t: t0 + k * 60, o: 100, h: [105, 100.5, 101.2, 100.4][k], l: [95, 99.6, 98.7, 99.8][k], c: 100, v: 1, open: k === 3 }));
    const al = Al.cleanAlerts({ levels: [{ p: 101, dir: 1, name: 'R1 15m', at: nowMs }, { p: 99, dir: -1, name: 'S1', at: nowMs }, { p: 104, dir: 1, name: 'Far', at: nowMs }], tz: 'Asia/Karachi', tf: '15m' }, nowMs);
    const L = Al.checkLevels(al, M);
    ok('push: a level fires on the first later minute that trades through it, not on the minute it was armed in (whose earlier high does not count)',
      L.msgs.length === 2 && L.msgs[0].t === 'R1 15m reached' && /rose to 101\.00 · high 101\.20/.test(L.msgs[0].b) && L.msgs[0].at === (t0 + 120) * 1000 && L.msgs[0].tag === 'xauusd-R1 15m reached' &&
      L.msgs[1].t === 'S1 reached' && /fell to 99\.00 · low 98\.70/.test(L.msgs[1].b) && L.levels.length === 1 && L.levels[0].name === 'Far' && /PKT|GMT\+5/.test(L.msgs[0].b), L.msgs);
    ok('push: the alerts the page sends are checked (bad levels, timeframe and zone dropped, 24 levels at most)', (() => {
      const c = Al.cleanAlerts({ levels: [{ p: 'x', dir: 1 }, { p: 5, dir: 2 }, { p: -1, dir: 1 }, { p: 3000.123, dir: -1, name: 'a\u0000b', at: 9e15 }].concat(Array.from({ length: 30 }, (_, k) => ({ p: 3000 + k, dir: 1 }))),
        bos: 'yes', sweep: true, tf: '2h', tz: 'Mars/Base' }, nowMs);
      return c.levels.length === 24 && c.levels.every(x => x.dir === 1 || x.dir === -1) && c.bos === false && c.sweep === true && c.tf === '15m' && c.tz === 'UTC' &&
        Al.cleanAlerts(null) === null && Al.cleanAlerts({ levels: [{ p: 3000.123, dir: -1, name: 'a\u0000b', at: 9e15 }] }, nowMs).levels[0].at === nowMs &&
        Al.cleanAlerts({ levels: [{ p: 3000.123, dir: -1, name: 'a\u0000b' }] }, nowMs).levels[0].name === 'a b';
    })());

    // structure alerts: the first look sets the cursor; a break or sweep on a newer closed candle is announced once
    const last = S15.breaks[S15.breaks.length - 1], tBreak = S15.B[last.to].t, nowS = tBreak + 900 + 60;
    const ev0 = Al.checkEvents({ bos: true, sweep: false, tf: '15m', tz: 'UTC' }, null, S15, nowS);
    const ev1 = Al.checkEvents({ bos: true, sweep: false, tf: '15m', tz: 'UTC' }, tBreak - 900, { ...S15, newest: S15.newest }, nowS);
    const ev2 = Al.checkEvents({ bos: true, sweep: false, tf: '15m', tz: 'UTC' }, ev1.cursor, S15, nowS);
    ok('push: BOS / CHoCH: the first look only sets the cursor; a newer break is announced with the page\'s title; not again', ev0.msgs.length === 0 && ev0.cursor === S15.newest &&
      ev1.msgs.some(x => x.t === '15m ' + last.kind + (last.dir > 0 ? ' up' : ' down')) && ev2.msgs.length === 0, { ev1: ev1.msgs });
    const ev3 = Al.checkEvents({ bos: true, sweep: false, tf: '15m', tz: 'UTC' }, tBreak - 900, S15, nowS + 86400);
    ok('push: a break on a candle that closed long ago (a feed back after a gap) is not announced', ev3.msgs.length === 0 && ev3.cursor === S15.newest);
    const feedT = S15.newest + 3600;
    ok('push: a timeframe\'s candles are fetched only when a newer candle should have closed, and a late one is asked again after a pause',
      Al.needsBars({ bos: true, tf: '15m' }, {}, feedT, feedT + 10) === true &&
      Al.needsBars({ bos: true, tf: '15m' }, { tf: '15m', c: feedT - 900 }, feedT, feedT + 10) === false &&
      Al.needsBars({ bos: true, tf: '15m' }, { tf: '15m', c: feedT - 1800 }, feedT, feedT + 10) === true &&
      Al.needsBars({ bos: true, tf: '15m' }, { tf: '15m', c: feedT - 1800, k: feedT - 20 }, feedT, feedT + 10) === false &&
      Al.needsBars({ bos: true, tf: '15m' }, { tf: '1H', c: feedT - 900 }, feedT, feedT + 10) === true && Al.needsBars({ levels: [], tf: '15m' }, {}, feedT, feedT) === false);

    // one run over the subscriptions
    const row = (uid, alerts, extra) => ({ uid, sid: 'h' + uid, usid: 'h' + uid, sid_at: t0 - 100, disabled: 0, expires: null, endpoint: 'https://fcm.googleapis.com/fcm/send/' + uid,
      p256dh: keys.p256dh, auth: keys.auth, alerts: JSON.stringify(alerts), state: '{}', fired: '[]', at: t0 - 10, fails: 0, ...extra });
    const sessOk = r => r.usid === r.sid && !r.disabled;
    const rows = [row(1, al), row(2, al, { usid: 'other' }), row(3, { levels: [], bos: false, sweep: false, tf: '15m', tz: 'UTC' })];
    const plan = Al.plan(rows, M, {}, t0 + 200, sessOk);
    ok('push: a run sends what fired, keeps the rest armed, logs it; a device whose session ended is dropped; nothing armed is left alone',
      plan[0].msgs.length === 2 && plan[0].alerts.levels.length === 1 && plan[0].fired.length === 2 && plan[0].fired[0].lv.p === 101 && plan[0].sub.endpoint === rows[0].endpoint &&
      plan[1].drop === true && plan[2].idle === true, plan.map(p => ({ ...p, sub: undefined })));
    ok('push: nothing is checked while the feed is quiet (market closed); the timeframes fetched are only those needed',
      Al.plan([row(1, al)], M, {}, t0 + 3600, sessOk)[0].idle === true && Al.tfsNeeded([row(1, { ...al, bos: true })], M, t0 + 200, sessOk).join() === '15m' &&
      Al.tfsNeeded([row(1, al)], M, t0 + 200, sessOk).length === 0 && Al.tfsNeeded([row(1, { ...al, bos: true })], M, t0 + 3600, sessOk).length === 0);

    // the statements on SQLite
    if (sqlite) {
      const db = new sqlite.DatabaseSync(':memory:');
      Au.SQL.schema.forEach(q => db.exec(q)); Al.SQL.schema.forEach(q => db.exec(q));
      db.prepare(Au.SQL.create).run('ana', 'x', 'user', null, '', 1, 0);
      const uid = db.prepare('SELECT id FROM users').get().id;
      db.prepare('UPDATE users SET sid = ?2, sid_at = ?3 WHERE id = ?1').run(uid, 'hashA', 100);
      db.prepare(Al.SQL.put).run(uid, 'hashA', 'https://fcm.googleapis.com/a', 'k', 'a', '{"levels":[]}', 10);
      db.prepare(Al.SQL.saveState).run(uid, '{"c":5}', '[{"at":1}]', 50, 0);
      db.prepare(Al.SQL.put).run(uid, 'hashA', 'https://fcm.googleapis.com/a', 'k', 'a', '{"levels":[1]}', 20);
      const same = db.prepare('SELECT * FROM push').get();
      db.prepare(Al.SQL.put).run(uid, 'hashA', 'https://fcm.googleapis.com/b', 'k', 'a', '{"levels":[2]}', 30);
      const moved = db.prepare('SELECT * FROM push').get();
      db.prepare(Al.SQL.put).run(uid, 'hashB', 'https://fcm.googleapis.com/c', 'k', 'a', '{"levels":[3]}', 40);
      const other = db.prepare('SELECT * FROM push').get();
      ok('push SQL: one row per account; the same subscription keeps its cursors, a new one starts fresh, a new device also clears the log',
        db.prepare('SELECT COUNT(*) AS n FROM push').get().n === 1 && same.state === '{"c":5}' && same.alerts === '{"levels":[1]}' && same.fired === '[{"at":1}]' &&
        moved.state === '{}' && moved.fired === '[{"at":1}]' && other.state === '{}' && other.fired === '[]' && other.sid === 'hashB', { same, moved, other });
      db.prepare(Al.SQL.saveAlerts).run(uid, '{"levels":["cron"]}', 39);
      const kept = db.prepare('SELECT alerts FROM push').get().alerts;
      db.prepare(Al.SQL.saveAlerts).run(uid, '{"levels":["cron"]}', 40);
      ok('push SQL: the run writes the alerts back only if the page has not changed them meanwhile', kept === '{"levels":[3]}' && db.prepare('SELECT alerts FROM push').get().alerts === '{"levels":["cron"]}');
      const all = db.prepare(Al.SQL.all).all();
      ok('push SQL: the run reads each subscription with its account\'s session', all.length === 1 && all[0].usid === 'hashA' && all[0].sid === 'hashB' && all[0].sid_at === 100 &&
        db.prepare(Al.SQL.get).get(uid, 'hashA') === undefined && db.prepare(Al.SQL.get).get(uid, 'hashB').endpoint === 'https://fcm.googleapis.com/c');
      db.prepare(Al.SQL.renew).run(uid, 'hashB', 'https://fcm.googleapis.com/d', 'k2', 'a2');
      db.prepare(Al.SQL.gone).run(uid, 'https://fcm.googleapis.com/c');
      const renewed = db.prepare('SELECT endpoint FROM push').get();
      db.prepare(Al.SQL.gone).run(uid, 'https://fcm.googleapis.com/d');
      ok('push SQL: a renewed subscription keeps the row; a gone one is deleted only by its own address', renewed.endpoint === 'https://fcm.googleapis.com/d' && db.prepare('SELECT COUNT(*) AS n FROM push').get().n === 0);
    }
  }
  // ---- the market brief (brief.mjs): facts from the chart's own functions, the written text guarded ----
  {
    const Br = await import(path.resolve(__dirname, '../../worker/brief.mjs'));
    const Al = await import(path.resolve(__dirname, '../../worker/alerts.mjs'));
    const bars = {}; for (const k of ['1m', '15m', '1H', '4H', '1D']) bars[k] = Al.prepBars(k, { bars: snap.candles[k] });
    const nowS = bars['15m'][bars['15m'].length - 1].t + 300, f = Br.facts(bars, nowS);
    const P = require('./audit/load.js')(env.html);
    const B1h = bars['1H'].filter(b => !b.open), c1h = B1h.map(b => b.c), rsiPage = P.rsi(c1h, 14).filter(x => x != null).pop();
    ok('brief: the facts are the chart\'s own numbers (price, day change, 1H RSI, pivots, zones on both sides of price)', f && f.price === Math.round(bars['1m'][bars['1m'].length - 1].c * 100) / 100 &&
      Math.abs(f.timeframes.find(x => x.tf === '1H').rsi14 - rsiPage) < 0.06 && f.timeframes.length === 4 && f.pivots && f.pivots.R1 > f.pivots.P && f.pivots.P > f.pivots.S1 &&
      f.zones.filter(z => z.side === 'resistance').every(z => z.from > f.price) && f.zones.filter(z => z.side === 'support').every(z => z.to < f.price) &&
      Math.abs(f.day.changePct - (f.price - f.day.prevClose) / f.day.prevClose * 100) < 0.01, f);
    ok('brief: too little data gives no facts', Br.facts({ '15m': bars['15m'].slice(0, 30), '1D': bars['1D'] }, nowS) === null);
    const T = Br.template(f);
    ok('brief: the rules-written brief passes its own guard and names the price, the day\'s change and a level to watch', Br.guard(T, f) === null &&
      T.headline.includes(Br.fmt(f.price)) && T.headline.includes(Math.abs(f.day.changePct).toFixed(2) + '%') && T.watch.length >= 2 && T.summary.length > 40, T);
    const R = f.zones.find(z => z.side === 'resistance');
    const good = { headline: 'Gold holds ' + Br.fmt(f.price) + ' after a ' + f.day.changePct.toFixed(2) + '% day', summary: 'Price trades below the 1H resistance at ' + Br.fmt(R.from) + ' – ' + Br.fmt(R.to) +
      ' with RSI near 55 on 1H; the daily trend is down. Around ' + Math.round(f.pivots.P) + ' sits the daily pivot. Data as of ' + f.time + ', 27 Nov 2026, 19:35.', watch: ['Daily pivot ' + Br.fmt(f.pivots.P), '1H resistance ' + Br.fmt(R.from)] };
    ok('brief: a text that only quotes the facts passes (rounded to the dollar, dates, times, RSI and timeframes are not prices)', Br.guard(good, f) === null, Br.guard(good, f));
    const bad = [
      [{ ...good, summary: good.summary + ' Next stop 3,750.00.' }, /^price/],
      [{ ...good, headline: 'Gold up 3.10% today' }, /^percent/],
      [{ ...good, summary: 'You should buy the dip near ' + Br.fmt(f.pivots.P) + '.' }, /^advice/],
      [{ ...good, watch: ['Gold will rise to ' + Br.fmt(R.to)] }, /^advice/],
      [{ ...good, watch: ['Take profit at ' + Br.fmt(R.to)] }, /^advice/],
      [{ ...good, watch: [] }, /^length/], [{ headline: 'x' }, /^shape/], [null, /^shape/]];
    ok('brief: an invented price, a wrong percentage, advice, a prediction or a bad shape is refused', bad.every(([b, re]) => re.test(Br.guard(b, f) || '')), bad.map(([b]) => Br.guard(b, f)));
    // site audit F8: the day's direction. The guard accepted "Gold rises 1.25% on the day" on a day down 1.25%.
    const fDay = pct => ({ ...f, day: { ...f.day, changePct: pct, change: pct } }), fUp = fDay(1.25), fDn = fDay(-1.25), fFlat = fDay(0);
    const plain = { ...good, headline: 'Gold holds ' + Br.fmt(f.price) }, hd = h => ({ ...plain, headline: h }), sm = t => ({ ...plain, summary: good.summary + ' ' + t });
    ok('brief (F8): a headline or a sentence about the day\'s move that says the opposite of the facts is refused; the right direction, a trend clause and a flat day pass',
      /^direction/.test(Br.guard(hd('Gold rises 1.25% on the day'), fDn) || '') && Br.guard(hd('Gold rises 1.25% on the day'), fUp) === null &&
      /^direction/.test(Br.guard(hd('Gold slips 1.25% as sellers return'), fUp) || '') && Br.guard(hd('Gold slips 1.25% as sellers return'), fDn) === null &&
      /^direction/.test(Br.guard(hd('Gold gains on the day near ' + Br.fmt(f.price)), fDn) || '') &&
      /^direction/.test(Br.guard(sm('Gold is down 1.25% on the day.'), fUp) || '') && Br.guard(sm('Gold is down 1.25% on the day.'), fDn) === null &&
      Br.guard(hd('Gold down 1.25% on the day; trend up on every timeframe'), fDn) === null && Br.guard(hd('Gold rises 0.00% on the day'), fFlat) === null &&
      Br.guard(Br.template(fUp), fUp) === null && Br.guard(Br.template(fDn), fDn) === null && / down 1\.25% /.test(Br.template(fDn).headline) && / up 1\.25% /.test(Br.template(fUp).headline),
      ['Gold rises 1.25% on the day', 'Gold slips 1.25% as sellers return'].map(h => [Br.guard(hd(h), fDn), Br.guard(hd(h), fUp)]));
    // site audit 12 Dec 2026 #7: a signed percent with the wrong sign, and a day word inside a trend clause, are refused;
    // a trend clause without a day word, and the right sign in any form, pass
    const dirCases = [
      [hd('Gold today +1.25%'), fDn, /^percent/], [hd('Gold today −1.25%'), fUp, /^percent/], [hd('Gold today -1.25%'), fUp, /^percent/],
      [hd('Gold rises today as the hourly trend turns'), fDn, /^direction/], [hd('Gold weaker on the hourly chart today'), fUp, /^direction/],
      [hd('Gold today −1.25%'), fDn, null], [hd('Gold today -1.25%'), fDn, null], [hd('Gold today +1.25%'), fUp, null],
      [hd('Gold slips 1.25% as the hourly trend turns up'), fDn, null], [sm('Gold is up 1.25% while the 1H trend turns down.'), fUp, null]];
    const dirGot = dirCases.map(([b, fx]) => Br.guard(b, fx));
    ok('brief (site audit 12 Dec #7): a signed percent must match the day; a trend clause that talks about today is checked; the right direction passes',
      dirCases.every(([, , re], i) => re ? re.test(dirGot[i] || '') : dirGot[i] === null), dirCases.map(([b], i) => [b.headline, dirGot[i]]));
    // 7 Dec: DeepSeek wrote "holds above 3,800" with the price at 3,809 and the guard refused it
    const lo = Math.floor(f.price / 100) * 100, hi = Math.ceil(f.price / 100) * 100, far = lo - 300;
    const rd = x => x.toLocaleString('en-US');
    ok('brief: the round hundred just below or above the price may be named; another round number, or one with decimals, may not',
      Br.guard({ ...good, summary: good.summary + ' Gold holds above ' + rd(lo) + ' and below ' + rd(hi) + '.' }, f) === null &&
      /^price/.test(Br.guard({ ...good, summary: good.summary + ' Next is ' + rd(far) + '.' }, f) || '') &&
      (f.price === lo || /^price/.test(Br.guard({ ...good, summary: good.summary + ' Near ' + rd(lo) + '.50.' }, f) || '')), { lo, hi, price: f.price });
    // the call to Claude (a stand-in client): the request, and what is kept
    let req = null;
    const fake = reply => ({ beta: { messages: { create: async q => { req = q; if (reply instanceof Error) throw reply; return reply; } } } });
    const text = o => ({ model: Br.MODEL, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(o) }] });
    const w1 = await Br.write(f, 'k', fake(text(good)));
    ok('brief: Claude is asked with the facts, structured output, low effort and the fallback on a decline; a good answer is kept', w1.brief && w1.brief.headline === good.headline &&
      req.model === 'claude-opus-5-5' && req.output_config.format.type === 'json_schema' && req.output_config.effort === 'low' && req.fallbacks === 'default' &&
      req.betas.includes('server-side-fallback-2026-07-01') && req.messages[0].content.includes(JSON.stringify(f)) && /Do not give advice/.test(req.system) && !('temperature' in req), req && { ...req, messages: undefined, system: undefined });
    const outs = [await Br.write(f, 'k', fake(text(bad[0][0]))), await Br.write(f, 'k', fake({ stop_reason: 'refusal', content: [] })),
      await Br.write(f, 'k', fake({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] })), await Br.write(f, 'k', fake(Object.assign(new Error('rate limited'), { status: 429 })))];
    ok('brief: an answer that fails the guard, a decline, a broken answer or an API error leaves the rules-written brief in place', outs.every(o => o.brief === null) &&
      /^guard: price/.test(outs[0].why) && outs[1].why === 'refused' && outs[2].why === 'not JSON' && /^api: 429/.test(outs[3].why), outs.map(o => o.why));
    // DeepSeek: its chat completions API with JSON output
    let dsq = [];
    const ds = (...answers) => async (url, init) => { dsq.push({ url, init, body: JSON.parse(init.body) }); const a = answers[Math.min(dsq.length - 1, answers.length - 1)];
      if (a instanceof Error) throw a; return { ok: a.status === 200, status: a.status, json: async () => a.json }; };
    const dsText = (o, fr = 'stop') => ({ status: 200, json: { model: 'deepseek-flash', choices: [{ index: 0, finish_reason: fr, message: { role: 'assistant', content: typeof o === 'string' ? o : JSON.stringify(o) } }] } });
    const d1 = await Br.writeDeepSeek(f, 'sk-test', { fetchImpl: ds(dsText(good)) });
    const q1 = dsq[0];
    ok('brief: DeepSeek is asked at its chat completions address with the key, JSON output, thinking off and the facts; a good answer is kept',
      d1.brief && d1.brief.headline === good.headline && d1.model === 'deepseek-flash' && q1.url === 'https://api.deepseek.com/chat/completions' && q1.init.method === 'POST' &&
      q1.init.headers.authorization === 'Bearer sk-test' && q1.body.model === 'deepseek-flash' && q1.body.response_format.type === 'json_object' && q1.body.thinking.type === 'disabled' &&
      /json/.test(q1.body.messages[0].content) && /Do not give advice/.test(q1.body.messages[0].content) && q1.body.messages[1].content.includes(JSON.stringify(f)) && dsq.length === 1,
      { d1, body: { ...q1.body, messages: undefined } });
    dsq = []; const d2 = await Br.writeDeepSeek(f, 'sk-test', { fetchImpl: ds(dsText('   '), dsText(good)) });
    const n2 = dsq.length;
    dsq = []; const d3 = await Br.writeDeepSeek(f, 'sk-test', { fetchImpl: ds({ status: 503, json: {} }, { status: 503, json: {} }) });
    const n3 = dsq.length;
    dsq = []; const d4 = await Br.writeDeepSeek(f, 'sk-test', { fetchImpl: ds({ status: 401, json: { error: { message: 'Authentication Fails, Your api key is invalid' } } }) });
    const n4 = dsq.length;
    dsq = []; const d5 = await Br.writeDeepSeek(f, 'sk-test', { fetchImpl: ds({ status: 402, json: { error: { message: 'Insufficient Balance' } } }) });
    dsq = []; const d6 = await Br.writeDeepSeek(f, 'sk-test', { fetchImpl: ds(dsText(bad[0][0])) });
    dsq = []; const d7 = await Br.writeDeepSeek(f, 'sk-test', { fetchImpl: ds(dsText('{"headline": "Gold', 'length')) });
    dsq = []; const d8 = await Br.writeDeepSeek(f, 'sk-test', { fetchImpl: ds(new Error('The operation was aborted due to timeout')) });
    const n8 = dsq.length;
    ok('brief: DeepSeek\'s blank answer or a busy service is tried once more; a wrong key, no balance, a guard failure, a cut-off answer or no connection leaves the rules',
      d2.brief && n2 === 2 && d3.brief === null && d3.why === 'deepseek: 503' && n3 === 2 && d4.brief === null && /^deepseek: 401 Authentication Fails/.test(d4.why) && n4 === 1 &&
      /^deepseek: 402 Insufficient Balance/.test(d5.why) && /^deepseek: guard: price/.test(d6.why) && d7.why === 'deepseek: cut off' && /^deepseek: The operation was aborted/.test(d8.why) && n8 === 2,
      [d2, d3, d4, d5, d6, d7, d8].map(d => d.why || 'kept'));
    const st = Br.stored(f, T, 'rules', nowS, 'no key');
    ok('brief: what the page receives', st.at === nowS && st.src === 'rules' && st.price === f.price && st.headline === T.headline && Array.isArray(st.watch) && st.note === 'no key');
  }
  // ---- COT: the big funds' weekly gold positions from the CFTC (cot.mjs) ----
  {
    const C = await import(path.resolve(__dirname, '../../worker/cot.mjs'));
    const day = (d0, k) => new Date(Date.parse(d0 + 'T00:00:00Z') + k * 7 * 86400000).toISOString().slice(0, 10);
    // the report's own shape: strings, newest first, a date with a time
    const row = (d, L, S, extra = {}) => ({ report_date_as_yyyy_mm_dd: d + 'T00:00:00.000', open_interest_all: '400000', m_money_positions_long_all: String(L),
      m_money_positions_short_all: String(S), m_money_positions_spread: '30000', prod_merc_positions_long: '12000', prod_merc_positions_short: '14000',
      swap_positions_long_all: '25000', swap__positions_short_all: '190000', nonrept_positions_long_all: '40000', nonrept_positions_short_all: '20000', ...extra });
    const u = new URL(C.url());
    ok('cot: the request asks for COMEX gold (088691) in the disaggregated report, newest first, three years and a week',
      u.origin + u.pathname === 'https://publicreporting.cftc.gov/resource/72hh-3qpy.json' && u.searchParams.get('cftc_contract_market_code') === '088691' &&
      u.searchParams.get('$limit') === '157' && /DESC$/.test(u.searchParams.get('$order')) && /m_money_positions_long_all/.test(u.searchParams.get('$select')), C.url());
    const p = C.parse([row('2026-12-01', 120824, 28530), row('2026-11-24', 125000, 23589), row('2026-11-24', 125000, 23589)]);
    ok('cot: the report\'s rows are read oldest first, as numbers, one per week', p.length === 2 && p[0].d === '2026-11-24' && p[1].d === '2026-12-01' &&
      p[1].mmL === 120824 && p[1].mmS === 28530 && p[1].swS === 190000 && p[1].oi === 400000, p);
    ok('cot: an answer that is not the report is refused (an error object, a bad date, a negative or broken number, longs above the open interest)',
      [{ error: true }, [], [row('2026-13-45', 1, 1)], [row('2026-12-01', -5, 1)], [row('2026-12-01', '12.5', 1)], [row('2026-12-01', 1, 1, { open_interest_all: 'x' })],
        [row('2026-12-01', 500000, 1)], [{ report_date_as_yyyy_mm_dd: '2026-12-01' }]].every(x => C.parse(x) === null));
    // weeks: corrections replace, three years kept
    const many = Array.from({ length: 170 }, (_, k) => ({ ...C.parse([row(day('2023-09-12', k), 100000 + k * 100, 30000)])[0] }));
    const fixedWk = { ...many[169], mmL: 1 };
    const mg = C.merge(many, [fixedWk]);
    ok('cot: a corrected week replaces the stored copy; the last 157 weeks are kept', mg.length === 157 && mg[156].mmL === 1 && mg[0].d === many[13].d, mg.length);
    const at = iso => Date.parse(iso) / 1000;
    ok('cot: the newest report out is Tuesday\'s from Friday 20:30 UTC on (15:30 in New York)',
      C.expected(at('2026-12-04T20:29:00Z')) === '2026-11-24' && C.expected(at('2026-12-04T20:31:00Z')) === '2026-12-01' && C.expected(at('2026-12-06T09:00:00Z')) === '2026-12-01' &&
      C.expected(at('2026-12-08T12:00:00Z')) === '2026-12-01' && C.expected(at('2026-12-11T21:00:00Z')) === '2026-12-08',
      ['2026-12-04T20:29:00Z', '2026-12-04T20:31:00Z', '2026-12-06T09:00:00Z', '2026-12-08T12:00:00Z', '2026-12-11T21:00:00Z'].map(x => C.expected(at(x))));
    const wk = d => [{ d, mmL: 1, mmS: 1 }], sun = at('2026-12-06T09:00:00Z');
    ok('cot: asked when nothing is stored or the week is missing; not when up to date, after a holiday\'s Monday report, or within an hour of the last try',
      C.due(null, sun) && C.due({ weeks: wk('2026-11-24') }, sun) && !C.due({ weeks: wk('2026-12-01') }, sun) && !C.due({ weeks: wk('2026-11-30') }, sun) &&
      !C.due({ weeks: wk('2026-11-24'), tried: sun - 600 }, sun) && C.due({ weeks: wk('2026-11-24'), tried: sun - 4000 }, sun));
    let asked = [];
    const answer = (status, body) => async (url) => { asked.push(new URL(url).searchParams.get('$limit')); return { ok: status === 200, status, json: async () => body }; };
    const f1 = await C.fetchWeeks(null, sun, { fetchImpl: answer(200, [row('2026-12-01', 120824, 28530), row('2026-11-24', 125000, 23589)]) });
    const f2 = await C.fetchWeeks({ at: 1, tried: 1, weeks: many.slice(-150) }, sun, { fetchImpl: answer(200, [row(day('2023-09-12', 170), 1, 1)]) });
    const f3 = await C.fetchWeeks(f1.st, sun + 9000, { fetchImpl: answer(503, {}) });
    const f4 = await C.fetchWeeks(f1.st, sun + 9000, { fetchImpl: answer(200, { message: 'bad' }) });
    const f5 = await C.fetchWeeks(f1.st, sun + 9000, { fetchImpl: async () => { throw new Error('timeout'); } });
    ok('cot: three years the first time, the last weeks after; a failed try keeps the stored weeks and waits an hour',
      asked.join() === '157,6,157,157' && f1.said === 'new week 2026-12-01' && f1.st.weeks.length === 2 && f1.st.at === sun && f2.st.weeks.length === 151 &&
      f3.said === 'cftc 503' && f3.st.weeks.length === 2 && f3.st.tried === sun + 9000 && f3.st.at === sun && f4.said === 'not the report' && /^error: timeout/.test(f5.said) &&
      !C.due(f3.st, sun + 9100), { asked, s: [f1.said, f2.said, f3.said, f4.said, f5.said] });
    const S = C.summary(f1.st), S3 = C.summary({ at: 5, weeks: many });
    ok('cot: the summary: net long, its share of open interest, the week\'s changes, longs\' share, the hedgers\' net and a year of weeks',
      S.d === '2026-12-01' && S.prev === '2026-11-24' && S.net === 92294 && S.netPct === 23.1 && S.dLong === -4176 && S.dShort === 4941 && S.dNet === -9117 &&
      S.longShare === 80.9 && S.comm === 12000 + 25000 - 14000 - 190000 && S.dComm === 0 && S.small === 20000 && S.weeks.length === 2 && S.weeks[1].join() === '2026-12-01,120824,28530', S);
    ok('cot: where the funds stand in their 1- and 3-year ranges (0 = least long, 100 = most long)', S3.index3y === 100 && S3.index1y === 100 && S3.years === 3 &&
      S3.high3y.d === many[169].d && S3.low3y.d === many[14].d && S3.weeks.length === 52 && C.summary({ weeks: many.slice(0, 1) }) === null, { i: [S3.index1y, S3.index3y], hi: S3.high3y, lo: S3.low3y });
  }
  // ---- security review 2026-12-08: checks that parallel requests cannot get around ----
  if (sqlite) {
    const Au = await import(path.resolve(__dirname, '../../worker/auth.mjs')), Lim = await import(path.resolve(__dirname, '../../worker/limits.mjs'));
    const Tr = await import(path.resolve(__dirname, '../../worker/trial.mjs')), Pay = await import(path.resolve(__dirname, '../../worker/pay.mjs'));
    const RefP = await import(path.resolve(__dirname, '../../worker/referral.mjs')), REP = await import(path.resolve(__dirname, '../../worker/refer.mjs'));
    const db = new sqlite.DatabaseSync(':memory:');
    [...Au.SQL.schema, ...Lim.SQL.schema, ...Tr.SQL.schema, ...Pay.SQL.schema, ...RefP.SQL.schema, ...REP.SQL.schema].forEach(q => db.exec(q));
    const D1 = { prepare: q => { const st = db.prepare(q); return { bind: (...a) => ({
      first: async c => { const r = st.get(...a); return r ? (c ? r[c] : { ...r }) : null; },
      run: async () => ({ meta: { changes: Number(st.run(...a).changes) } }) }) }; } };
    const T = 1800000000, LOCK = Au.LOCK_MINUTES * 60;
    const user = name => Number(db.prepare("INSERT INTO users (username, pass, role, created) VALUES (?1, 'h', 'user', 1)").run(name).lastInsertRowid);

    // #2: each password try is counted by one statement before the password is checked
    const ann = user('ann');
    const attempt = t => db.prepare(Au.SQL.attempt).get(ann, t, Au.MAX_FAILS, LOCK);
    const burst = Array.from({ length: 8 }, () => attempt(T)), still = attempt(T + LOCK - 1), after = attempt(T + LOCK);
    const cleared = Number(db.prepare(Au.SQL.passOk).run(ann).changes), row = db.prepare('SELECT fails, locked_until FROM users WHERE id = ?1').get(ann);
    ok('security review #2: password tries are counted before the check: of 8 tries only 5 are checked, the 5th locks the account for 15 minutes; then a right password clears the count',
      burst.filter(Boolean).length === Au.MAX_FAILS && burst[Au.MAX_FAILS - 1].locked_until === T + LOCK && !burst[Au.MAX_FAILS] && !still &&
      !!after && after.fails === 1 && cleared === 1 && row.fails === 0 && row.locked_until === null && Number(db.prepare(Au.SQL.passOk).run(ann).changes) === 0, { burst, still, after, row });

    // #2/#3: the tries per network address (an unknown username has no account to count on)
    const takes = []; for (let i = 0; i < Lim.IP_FAILS + 2; i++) takes.push(await Lim.take(D1, 'login:9.9.9.9', T, Lim.IP_WINDOW, Lim.IP_FAILS));
    await Lim.giveBack(D1, 'login:9.9.9.9');
    const n9 = db.prepare('SELECT n FROM limits WHERE k = ?1').get('login:9.9.9.9').n;
    const fresh = await Lim.take(D1, 'login:9.9.9.9', T + Lim.IP_WINDOW, Lim.IP_WINDOW, Lim.IP_FAILS), other = await Lim.take(D1, 'login:8.8.8.8', T, Lim.IP_WINDOW, Lim.IP_FAILS);
    ok('security review #2: a network address gets 20 tries in 15 minutes, each counted in one statement; a right password gives its try back; the next window starts afresh; old counters are trimmed',
      takes.filter(Boolean).length === Lim.IP_FAILS && !takes[Lim.IP_FAILS] && n9 === Lim.IP_FAILS + 1 && fresh && other &&
      Number(db.prepare(Lim.SQL.trim).run(T + 2 * Lim.IP_WINDOW).changes) === 2, { takes, n9 });

    // #6: the trial's checks and its writes: the account is made only with its own trial row
    const trial = (email, ip, name, t, perIp = Tr.TRIALS_PER_IP_DAY, perDay = Tr.TRIALS_PER_DAY) => {
      const a = Number(db.prepare(Tr.SQL.addIf).run(email, ip, name, t, perIp, perDay).changes), b = Number(db.prepare(Tr.SQL.user).run(name, 'h', t + 86400, 'trial', t, email).changes);
      return a + ':' + b + ':' + (db.prepare(Tr.SQL.made).get(name, t) ? 1 : 0);
    };
    const tr = [trial('a@x.com', '1.1.1.1', 'tr1', T), trial('a@x.com', '2.2.2.2', 'tr2', T), trial('b@x.com', '1.1.1.1', 'tr3', T + 5),
      trial('c@x.com', '3.3.3.3', 'tr4', T + 6, 1, 1), trial('d@x.com', '4.4.4.4', 'tr5', T + 7)];
    ok('security review #6: two trial starts with one email at once make one account; a second trial from the same address or past the day total makes none',
      tr.join() === '1:1:1,0:0:0,0:0:0,0:0:0,1:1:1' && db.prepare('SELECT COUNT(*) AS n FROM users WHERE trial = 1').get().n === 2, tr);

    // #8 and #4: the checkout limits and the first payment, in the order's own write
    const order = (id, ip, at, o = {}) => Number(db.prepare(Pay.SQL.create).run(id, o.kind || 'new', o.user || 'u-' + id, o.kind === 'renew' ? null : 'h', '', 'Pro', 10, 30, 'trc20', 'TADDR',
      '10.0001', null, at, ip, at + 1e9, null, null, null, null, null, null, 3, o.hour || 10, o.max || 300, o.first ? 1 : 0,
      at - (Pay.ORDER_MINUTES + Pay.GRACE_MINUTES) * 60).changes);
    const setStatus = (id, s) => db.prepare('UPDATE orders SET status = ?2 WHERE id = ?1').run(id, s);
    const ipOpen = ['p1', 'p2', 'p3', 'p4'].map(id => order(id, '5.5.5.5', T));
    ['p1', 'p2', 'p3'].forEach(id => setStatus(id, 'expired'));
    // (p1–p3 closed: the address has no open order, but 3 orders this hour)
    const hour = [order('p5', '5.5.5.5', T + 10, { hour: 3 }), order('p6', '5.5.5.5', T + 3700, { hour: 3 })];
    // (one order open in all: p6)
    const all = [order('p7', '6.6.6.6', T + 20, { max: 1 }), order('p8', '6.6.6.6', T + 20, { max: 3 })];
    const first = [order('r1', '7.7.7.7', T, { kind: 'renew', user: 'tri', first: true }), order('r2', '8.8.8.8', T, { kind: 'renew', user: 'tri', first: true }),
      order('r3', '8.8.8.8', T, { kind: 'renew', user: 'tri' })];
    setStatus('r1', 'expired'); setStatus('r3', 'expired');
    first.push(order('r4', '8.8.8.8', T + 30, { kind: 'renew', user: 'tri', first: true }));
    ok('security review #8: 3 open orders per address, 10 orders an hour, a cap on all open orders, checked by the write itself',
      ipOpen.join() === '1,1,1,0' && hour.join() === '0,1' && all.join() === '0,1', { ipOpen, hour, all });
    ok('security review #4: a trial account\'s first payment has one open order at a time (its discount and partner go to one order); other renewals are not limited',
      first.join() === '1,0,1,1', first);

    // #4: a partner's paid order does not take over a customer who has paid before
    const paid = (id, uid, ref) => db.prepare("INSERT INTO orders (id, kind, username, plan, usd, days, net, address, amount, status, created, user_id, ref) VALUES (?1, 'renew', 'x', 'Pro', 10, 30, 'trc20', 'T', ?1, 'paid', 1, ?2, ?3)").run(id, uid, ref);
    const old = user('old-customer'), fresh2 = user('new-customer');
    paid('q1', old, null); paid('q2', old, 'GOLD'); paid('q3', fresh2, 'GOLD');
    const took = [Number(db.prepare(Pay.SQL.userRef).run('q2').changes), Number(db.prepare(Pay.SQL.userRef).run('q3').changes)];
    ok('security review #4: a partner\'s code counts on an account\'s first paid order only', took.join() === '0,1' &&
      db.prepare('SELECT ref FROM users WHERE id = ?1').get(old).ref === null && db.prepare('SELECT ref FROM users WHERE id = ?1').get(fresh2).ref === 'GOLD', took);
  }

  // ---- security review 2026-12-08 #11: Google Fonts only on the pages that link them ----
  {
    const Sec = await import(path.resolve(__dirname, '../../worker/security.mjs'));
    const read = f => fs.readFileSync(path.resolve(__dirname, '../' + f), 'utf8');
    const pol = async f => (await Sec.pageHeaders(read(f), 'wss://x'))['Content-Security-Policy'];
    const admin = await pol('admin.html'), login = await pol('login.html');
    ok('security review #11: the admin page links no fonts and its policy allows nothing from Google; pages that link Google Fonts allow just that',
      !/fonts\.googleapis|fonts\.gstatic/.test(read('admin.html')) && !/googleapis|gstatic/.test(admin) && /font-src 'self'/.test(admin) &&
      /style-src 'self' 'unsafe-inline' https:\/\/fonts\.googleapis\.com/.test(login) && /font-src 'self' https:\/\/fonts\.gstatic\.com/.test(login), { admin, login });
    // the landing page's heading font is its own file (web/fonts), preloaded; Google Fonts keeps only the other two
    const homeSrc = read('home.html'), homePol = await pol('home.html'), fontFile = fs.readFileSync(path.resolve(__dirname, '../fonts/barlow-condensed-700-v13.woff2'));
    const googleFonts = /<link rel="stylesheet" href="(https:\/\/fonts\.googleapis\.com\/css2\?[^"]*)"/.exec(homeSrc);
    ok('the landing page\'s heading font: its own preloaded file (valid woff2, under 40 KB, with its licence next to it); its @font-face is optional (no swap after the first paint); Google Fonts is asked only for Inter and JetBrains Mono; its policy allows the site\'s own fonts',
      /<link rel="preload" href="\/fonts\/barlow-condensed-700-v13\.woff2" as="font" type="font\/woff2" crossorigin>/.test(homeSrc) &&
      /@font-face \{ font-family: "Barlow Condensed"; font-style: normal; font-weight: 700; font-display: optional;\s+src: url\(\/fonts\/barlow-condensed-700-v13\.woff2\) format\("woff2"\)/.test(homeSrc) &&
      fontFile.slice(0, 4).toString() === 'wOF2' && fontFile.length > 5000 && fontFile.length < 40000 && fs.existsSync(path.resolve(__dirname, '../fonts/OFL.txt')) &&
      /SIL OPEN FONT LICENSE/.test(fs.readFileSync(path.resolve(__dirname, '../fonts/OFL.txt'), 'utf8')) &&
      googleFonts && /family=Inter/.test(googleFonts[1]) && /family=JetBrains\+Mono/.test(googleFonts[1]) && !/Barlow/.test(googleFonts[1]) &&
      /font-src 'self' https:\/\/fonts\.gstatic\.com/.test(homePol) && /default-src 'self'/.test(homePol), { homePol, googleFonts: googleFonts && googleFonts[1], size: fontFile.length });
  }

  // ---- visitor review 2026-12-08: landing pictures, hero overlap, FAQ answers and the contact address, 404 page, guide tables ----
  {
    const read = f => fs.readFileSync(path.resolve(__dirname, '../' + f), 'utf8'), bin = f => fs.readFileSync(path.resolve(__dirname, '../' + f));
    const Plans = await import(path.resolve(__dirname, '../../worker/plans.mjs'));
    const homeSrc = read('home.html'), names = ['chart-desktop', 'chart-levels', 'chart-liquidity', 'chart-phone'];
    const isWebp = b => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP';
    const webpTotal = names.reduce((a, n) => a + bin('img/' + n + '.webp').length, 0), jpgTotal = names.reduce((a, n) => a + bin('img/' + n + '.jpg').length, 0);
    const pic = n => homeSrc.includes('<picture><source type="image/webp" srcset="/img/' + n + '.webp"><img src="/img/' + n + '.jpg"');
    const tag = n => (new RegExp('<img src="/img/' + n + '\\.jpg"[^>]*>').exec(homeSrc) || [''])[0];
    ok('the landing page pictures are WebP with the JPG kept as the fallback (the preview image stays a JPG); about half the bytes; the hero picture is fetched first, the others late',
      names.every(n => pic(n) && isWebp(bin('img/' + n + '.webp')) && bin('img/' + n + '.webp').length < bin('img/' + n + '.jpg').length) && webpTotal < 450000 && webpTotal < jpgTotal * 0.6 &&
      /fetchpriority="high"/.test(tag('chart-desktop')) && !/loading="lazy"/.test(tag('chart-desktop')) && ['chart-phone', 'chart-levels', 'chart-liquidity'].every(n => /loading="lazy"/.test(tag(n))) &&
      names.every(n => /width="\d+" height="\d+"/.test(tag(n))) && /<meta property="og:image" content="\/img\/chart-desktop\.jpg">/.test(homeSrc), { webpTotal, jpgTotal });
    ok('the phone picture is not drawn where the live demo frame loads (wide screen, mouse): the CSS and the script use the same condition',
      /@media \(min-width: 900px\) and \(pointer: fine\) \{ \.shot \.phone \{ display: none; \} \}/.test(homeSrc) && /matchMedia\('\(min-width: 900px\) and \(pointer: fine\)'\)/.test(homeSrc));
    // Finding 9: the hero's top badge no longer says LIVE over a preview that says RECORDED
    const eyebrow = (/<span class="eyebrow">(.*?)<\/span>/.exec(homeSrc) || [, ''])[1].replace(/<[^>]+>/g, '');
    ok('the hero badge says the live chart is the full Terminal, and the preview under it says recorded: no "Live XAU/USD" next to "Recorded preview"',
      eyebrow === 'Live chart in the full Terminal' && !/Live XAU\/USD/.test(eyebrow) && /<span class="bn">Recorded preview<\/span>/.test(homeSrc) && /recorded candles/.test(homeSrc));
    // Regime and LBMA fix: described on the methodology page and in Help, with the same rules the chart uses
    const methSrc = read('learn/methodology.html'), chartSrc = read('xau-live.html');
    ok('methodology and Help describe the market regime (20 candles, efficiency 0.35 / 0.15, volatility 80 / 20 after 100 candles) and the LBMA fix (10:30 and 15:00 London) as the chart computes them',
      /<h2 id="regime">Market regime and the LBMA gold fix<\/h2>/.test(methSrc) && /From 0\.35 it reads/.test(methSrc) && /up to 0\.15/.test(methSrc) && /high<\/em>\s+from 80%/.test(methSrc) && /100 earlier candles/.test(methSrc) &&
      /10:30 \(AM\) and 15:00 \(PM\) London time/.test(methSrc) && /do not predict a\s+move/.test(methSrc) && /it is not a\s+forecast|It is not a\s+forecast/.test(methSrc) &&
      /er >= 0\.35 \? 'trend' : er <= 0\.15 \? 'range' : 'mixed'/.test(chartSrc) && /out\.pct >= 80 \? 'high' : out\.pct <= 20 \? 'low'/.test(chartSrc) && /tot >= 100/.test(chartSrc) && /var FIX_AT = \[\[630, 'AM'\], \[900, 'PM'\]\]/.test(chartSrc) && /var N = 20/.test(chartSrc) &&
      /What are the Market regime and the LBMA gold fix\?/.test(read('help.html')) && read('help.html').includes('href="/methodology#regime"'));
    // Chart patterns and trend lines: the methodology, Help and the tap meanings say the same numbers the engine uses
    const pm = methSrc.slice(methSrc.indexOf('<h2 id="patterns">'), methSrc.indexOf('<h2 id="score">')).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
    ok('methodology: "Chart patterns and trend lines" gives each rule with the engine\'s own numbers (2 ATR height, 0.5 ATR equal tops, 10 to 100 candles, after a rise, 12 to 200, 35%, its own width, 15 to 150, 2.5 / 0.75 / 0.65 / 0.5, pole 4 ATR within 20 in closes, half, 40% with wicks, pause 6 to 30, first 6 closes, five swing points, 8 candles, 150 / 30 candles shown, two shared points)',
      /<h2 id="patterns">Chart patterns and trend lines<\/h2>/.test(methSrc) && /var PAT_H = 2;/.test(chartSrc) && /var PAT_EQ = 0\.5;/.test(chartSrc) && /var PAT_AGE = 150;/.test(chartSrc) && /var PAT_BRK = 30;/.test(chartSrc) && /var PAT_FLAG = 0\.4;/.test(chartSrc) &&
      /at the end of its pole/.test(pm) && /aa = patAtr\(atr, h0\.i\)/.test(chartSrc) && /the candle of the shape's last point counts too/.test(pm) && /for \(k = h2\.i; k <= last; k\+\+\)/.test(chartSrc) && /for \(k = p3\.i; k <= last; k\+\+\)/.test(chartSrc) &&
      /at least 2 ATR/.test(pm) && /within 0\.5 ATR of each other/.test(pm) && /10 to 100 candles apart/.test(pm) && /if \(gap > 100\) break;/.test(chartSrc) && /if \(gap < 10 \|\| Math\.abs\(h1\.p - h2\.p\) > PAT_EQ \* aa\)/.test(chartSrc) &&
      /stays in the lower half/.test(pm) && /top\[k\]\.p > neck \+ ht \/ 2/.test(chartSrc) && /A top must follow a rise: no candle in the twice-its-width candles before the first top went higher/.test(pm) && /i0 - 2 \* w/.test(chartSrc) && /patLead\(V, h1\.i, gap, hi\)/.test(chartSrc) && /patLead\(V, p1\.i, w, p2\.p\)/.test(chartSrc) &&
      /12 to 200 candles/.test(pm) && /w < 12 \|\| w > 200/.test(chartSrc) && /the dips are within 35% of the head's height of each other/.test(pm) && /Math\.abs\(V\.L\(t2\) - l1\) > 0\.35 \* hh/.test(chartSrc) && /within 35% of that height/.test(pm) && /Math\.abs\(p1\.p - p3\.p\) > 0\.35 \* hh/.test(chartSrc) && /0\.25 \* hh/.test(chartSrc) &&
      /within the pattern's own width after the right shoulder/.test(pm) && /a rising neckline reaches the right shoulder/.test(pm) && /k > p3\.i \+ w \|\| nk\(k\) >= p3\.p/.test(chartSrc) &&
      /15 to 150 candles/.test(pm) && /span < 15 \|\| span > 150/.test(chartSrc) && /two highs at most 0\.5 ATR apart/.test(pm) && /Math\.abs\(uh\) <= 0\.5 \* aa/.test(chartSrc) && /0\.75 ATR/.test(pm) && /ul >= 0\.75 \* aa/.test(chartSrc) &&
      /Each line starts at its own first point/.test(pm) && /i0: Ha\.i, p0: s \* Ha\.p/.test(chartSrc) && /i0: La\.i, p0: s \* La\.p/.test(chartSrc) && /2\.5 ATR apart/.test(pm) && /65% of that/.test(pm) && /g0 < 2\.5 \* aa \|\| g1 < 0\.5 \* aa \|\| g1 > 0\.65 \* g0/.test(chartSrc) &&
      /while the lines are still at least 0\.5 ATR apart/.test(pm) && /lim = Math\.floor\(m \+ \(g0 - 0\.5 \* aa\) \/ \(sb - su\)\)/.test(chartSrc) && /narrows past that without a break is dropped/.test(pm) &&
      /over at least 3 candles the closes rise at least 4 ATR/.test(pm) && /h0\.i - ps < 3 \|\| mv < 2 \* PAT_H \* aa/.test(chartSrc) && /20 candles before its top/.test(pm) && /h0\.i - 20/.test(chartSrc) && /efficiency of at least 0\.7/.test(pm) && /mv \/ path < 0\.7/.test(chartSrc) &&
      /no single candle, a gap between sessions included, makes more than half of it/.test(pm) && /jump > 0\.5 \* mv/.test(chartSrc) && /pause of 6\s+to 30 candles/.test(pm) && /eb - h0\.i < 6/.test(chartSrc) && /k - h0\.i > 30/.test(chartSrc) &&
      /wicks included, give back at most 40% of the pole/.test(pm) && /V\.L\(k\) < floor/.test(chartSrc) && /taller than 40% of the pole/.test(pm) && /its first 6 closes do not drift the pole's way/.test(pm) && /patRise\(V, h0\.i \+ 1, 6\) > 0\.25 \* aa/.test(chartSrc) &&
      /at most five swing points apart/.test(pm) && /b >= a - 5/.test(chartSrc) && /at least 8 candles and at least 0\.5 ATR apart/.test(pm) && /q2\.i - q1\.i < 8 \|\| q2\.p - q1\.p < 0\.5 \* aa/.test(chartSrc) &&
      /if a line through newer swings has broken, that one too/.test(pm) && /gone && \(!held \|\| gone\.i1 > held\.i1\)/.test(chartSrc) && /within 0\.3 ATR of the line, from its first point up to the break/.test(pm) && /\(brk < 0 \|\| x\.i < brk\) && Math\.abs\(x\.p - at\(x\.i\)\) <= 0\.3 \* aa/.test(chartSrc) &&
      /up to 150 candles after its last point/.test(pm) && /30 candles after its break, if it broke within 150 candles/.test(pm) && /p\.brk - p\.end <= PAT_AGE && last - p\.brk <= PAT_BRK/.test(chartSrc) && /brk - q2\.i > PAT_AGE \|\| last - brk > PAT_BRK/.test(chartSrc) &&
      /two defining points in common, each complete before the other broke/.test(pm) && /return n >= 2;/.test(chartSrc) && /\(q\.brk < 0 \|\| p\.end <= q\.brk\) && \(p\.brk < 0 \|\| q\.end <= p\.brk\)/.test(chartSrc) && /the one that broke first/.test(pm) &&
      /then by the way it broke/.test(pm) && /var d = p\.brk >= 0 \? p\.brkDir : p\.dir;/.test(chartSrc) &&
      /not forecasts/.test(pm) && /has not been measured/.test(pm) && /setups do not use them/.test(pm), pm);
    // screenshot review (Dec 9): a break that closes back beyond the shape's other side has failed (grey, no target);
    // a triangle is shaded only where both lines have started; the HH/LL marks on a trend line's points are explained
    ok('methodology, Help and the chart agree on a failed break (the other side: the higher top, the right shoulder, the other triangle line a quarter ATR out, the far side of the pause; grey, target dropped), triangle shading from where both lines start, and what the HH/LL marks on a trend line mean',
      /has failed once a later candle closes back beyond its other side/.test(pm) && /above the higher of a double top's two tops/.test(pm) && /above the right shoulder/.test(pm) && /more than a quarter of an ATR beyond a triangle's other line where it was at the break/.test(pm) && /far side of a flag's pause/.test(pm) && /loses its target and is drawn grey/.test(pm) && /and grey once it has failed/.test(pm) &&
      /var dfl = failAt\(brk, -1, hi\);/.test(chartSrc) && /var hfl = failAt\(hb, -1, p3\.p\);/.test(chartSrc) && /tfar = tb < 0 \? null : tdir > 0 \? lo\(tb\) - tol : up\(tb\) \+ tol, tfl = failAt\(tb, tdir, tfar\)/.test(chartSrc) && /var ffl = failAt\(fb, 1, bl\);/.test(chartSrc) &&
      /if \(p\.state === 'failed'\) return C\.sub;/.test(chartSrc) && /p\.target == null \|\| p\.state === 'failed' \? null : Y\(p\.target\)/.test(chartSrc) &&
      /the inside is shaded from there/.test(pm) && /area: \[R\(m, up\(m\)\), R\(xe, up\(xe\)\), R\(xe, lo\(xe\)\), R\(m, lo\(m\)\)\]/.test(chartSrc) &&
      /compare each one with the last six swings of its kind, not with the line's other point/.test(pm) && /a rising line's second point is marked HL and a falling\s+line's LH/.test(pm) && /Its second point is marked ' \+ lab \+ ' on the chart/.test(chartSrc) &&
      /The HH, HL, LH and LL marks on its points compare each swing with the last six of its kind, not with the line's other point/.test(read('help.html')) && /the break has <b>failed<\/b>: the shape turns grey and its target is dropped/.test(read('help.html')), pm);
    const patNames = ((/var PAT_NAME = \{([^}]+)\};/.exec(chartSrc) || [, ''])[1].match(/\w+: '/g) || []);
    ok('Help and the chart agree: a Help entry for both layers links to #patterns, says they are off until switched on, forming then broken, and that the setups do not use them; the layers are in the Structure group, off by default, not in a Smart list',
      /What are Chart patterns and Trend lines\?/.test(read('help.html')) && read('help.html').includes('href="/methodology#patterns"') && /a falling line through two recent swing highs, and next to an unbroken line one that has just broken/.test(read('help.html')) && !/the last two higher lows|two recent higher lows|two recent lower highs/.test(read('help.html') + methSrc + chartSrc) && /name: 'Trend lines'[^}]*desc: 'Rising lines through two recent swing lows, falling lines through two swing highs, intact or just broken'/.test(chartSrc) && /off until you switch them on/.test(read('help.html')) && /these shapes are not used by the setups/.test(read('help.html')) &&
      /\{ id: 'pat',\s+g: 'g-smc', name: 'Chart patterns'[^}]*on: false/.test(chartSrc) && /\{ id: 'tl',\s+g: 'g-smc', name: 'Trend lines'[^}]*on: false/.test(chartSrc) && patNames.length === 9 &&
      !/SMART[^;]*'pat'/.test(chartSrc.replace(/\n/g, ' ')) && !/SA_RULES[^;]*chartPatterns/.test(chartSrc));
    // the contact address is written into the HTML by the Worker (the footer and the contact answer), once, escaped
    const withMail = Plans.fillHome(homeSrc, { plans: [], support: 'help@example.com' }), noMail = Plans.fillHome(homeSrc, { plans: [] }), odd = Plans.fillHome(homeSrc, { plans: [], support: 'a"<b>@x.co' });
    ok('GEO: the support address is in the landing page HTML for a reader without JavaScript (footer and "How do I contact you?"), escaped; none when the admin set none; the page script writes it once',
      withMail.includes('<span id="footMail"> · <a href="mailto:help@example.com">help@example.com</a></span>') && withMail.includes('<span id="faqMail"> at <a href="mailto:help@example.com">help@example.com</a></span>') &&
      noMail.includes('<span id="footMail"></span>') && noMail.includes('<span id="faqMail"></span>') && !/a"<b>/.test(odd) && odd.includes('a&quot;&lt;b&gt;@x.co') &&
      /\$\(x\[0\]\)\.textContent = '';/.test(homeSrc) && [Plans.FOOT_MAIL_MARK, Plans.FAQ_MAIL_MARK].every(m => homeSrc.split(m).length === 2));
    // the landing questions agree with the pages they describe
    const helpSrc = read('help.html'), faq = (src, q) => { const m = new RegExp('<summary>' + q + '</summary>(.*?)</details>', 's').exec(src); return m ? m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') : ''; };
    ok('the landing answers agree with the trial form and Help: the trial asks for a username, password, email and a security check; replies come within 12 hours, as Help says',
      /username and password, give your email and pass a short security check/.test(faq(homeSrc, 'How do I get access\\?')) && /within 12 hours/.test(faq(homeSrc, 'How do I contact you\\?')) && !/few hours/.test(faq(homeSrc, 'How do I contact you\\?')) &&
      /reply within 12 hours/.test(helpSrc) && /id="email"[^>]*required/.test(read('trial.html')), { access: faq(homeSrc, 'How do I get access\\?'), contact: faq(homeSrc, 'How do I contact you\\?') });
    // the page for an address the site does not have
    const nf = read('notfound.html'), nfLinks = [...nf.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
    const Sec = await import(path.resolve(__dirname, '../../worker/security.mjs')), nfPol = (await Sec.pageHeaders(nf, 'wss://x'))['Content-Security-Policy'];
    ok('the not-found page: noindex, no script and nothing from other sites, a way back (home, demo, learn, help, trial) and its own CSP that allows no script',
      /<meta name="robots" content="noindex">/.test(nf) && !/<script/i.test(nf) && !/https?:\/\/(?!xauusdterminal)/.test(nf.replace(/xmlns="[^"]*"/g, '')) &&
      ['/', '/demo', '/learn', '/help', '/trial'].every(h => nfLinks.includes(h)) && /<h1>/.test(nf) && !/script-src 'sha256/.test(nfPol) && /default-src 'self'/.test(nfPol), { nfLinks, nfPol });
    // guide tables wrap their text (a phone shows the whole table; the same rule as the CPI guide)
    const guides = fs.readdirSync(path.resolve(__dirname, '../learn')).filter(f => /\.html$/.test(f) && f !== 'layout.html');
    const tbls = guides.flatMap(f => [...read('learn/' + f).matchAll(/<div class="tbl([^"]*)"><table>/g)].map(m => f + ':' + m[1].trim()));
    // (the class is "fit", not "wrap": "wrap" is the page container, with its own max-width and side padding, which a table must not get)
    ok('every table in the guides wraps its text (class "tbl fit", never the container class "wrap"), and the layout tightens tables on phones',
      tbls.length >= 10 && tbls.every(t => /:fit$/.test(t)) && /\.tbl\.fit th, \.tbl\.fit td \{ white-space: normal; \}/.test(read('learn/layout.html')) && !/\.tbl\.wrap/.test(read('learn/layout.html')) && /@media \(max-width: 560px\) \{ table \{ font-size: 13px; \}/.test(read('learn/layout.html')), tbls);
  }
  done();
})().catch(e => { console.error(e); process.exit(1); });
