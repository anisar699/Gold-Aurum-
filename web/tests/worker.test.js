// The history Worker's pure helpers (worker/history.mjs): parsing biquote, choosing what to write, the API
// shape the page reads back, and query limits.
const { ok, done } = require('./lib/check.js');
const fs = require('node:fs'), path = require('node:path'), env = require('./lib/env.js');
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
    const add = (u, exp, extra = {}) => db.prepare(Au.SQL.create).run(u, 'x', extra.role || 'user', exp, extra.note || '', now);
    add('boss', null, { role: 'admin' }); add('ali', now + 86400 * 30, { note: 'Ali 0300' }); add('sara', now + 3 * 86400); add('old', now - 10); add('off', null);
    db.prepare("UPDATE users SET disabled = 1 WHERE username = 'off'").run();
    db.prepare(Au.SQL.signIn).run(2, 'hash', now - 60, '1.2.3.4', 'ua');
    let dup = null; try { add('ALI', null); } catch (e) { dup = e.message; }
    ok('usernames are unique regardless of case', /UNIQUE/.test(dup || ''), dup);
    ok('sign-in looks up the name regardless of case', db.prepare(Au.SQL.byName).get('Ali').username === 'ali');
    const list = st => db.prepare(Au.SQL.list).all('', st, now, cut, 50, 0).map(r => r.username).join();
    ok('the admin list filters: active, expiring in 7 days, expired, disabled', list('all') === 'off,old,sara,ali,boss' && list('active') === 'sara,ali,boss' &&
      list('expiring') === 'sara' && list('expired') === 'old' && list('disabled') === 'off', { all: list('all'), active: list('active') });
    ok('search covers the username and the note', db.prepare(Au.SQL.list).all(Au.likePattern('0300'), 'all', now, cut, 50, 0).map(r => r.username).join() === 'ali' &&
      db.prepare(Au.SQL.count).get(Au.likePattern('a'), 'all', now).n === 2);
    const st = { ...db.prepare(Au.SQL.stats).get(now, cut) };
    ok('stats: total, active, expiring, expired, disabled, signed in', st.total === 5 && st.active === 3 && st.expiring === 1 && st.expired === 1 && st.disabled === 1 && st.signed_in === 1, st);
    db.prepare(Au.SQL.logLogin).run(2, now, 'ip', 'ua', 1, null);
    Au.SQL.remove.forEach(q => db.prepare(q).run(2));
    ok('deleting an account removes its sign-in records', db.prepare('SELECT COUNT(*) AS n FROM logins').get().n === 0 && !db.prepare(Au.SQL.byId).get(2));
  }
  done();
})().catch(e => { console.error(e); process.exit(1); });
