// The chart page's account part (docs/ACCOUNTS.md), offline: the page is served with the account <meta> the
// Worker adds, and its session socket (/api/session/ws) is mocked.
//  - the status bar shows the account, its access date, and Admin only for admins
//  - a {type:'logout'} message from the server sends the page to the sign-in page with the reason
//  - a socket the server refuses: the page asks /api/session why and follows that
//  - an access date that has passed signs the page out, unless the server says the account was renewed meanwhile;
//    Sign out calls /api/logout
//  - the status bar (account, Renew, Password, Sign out) stays inside the frame when no notice is shown
//  - 3 days before the access ends a reminder offers the renewal ("×" hides it until the next day); a trial says so
//  - Password: the customer changes their own password (current one checked by the server), with a support link
//  - without the <meta> (the Claude copy, a local file) there is no account bar and no session socket
const fs = require('node:fs'), http = require('node:http');
const { chromium } = require('playwright');
const env = require('../lib/env.js'), { ok, done } = require('../lib/check.js');
const snapshot = JSON.parse(fs.readFileSync(env.snapshot, 'utf8')), lwPath = env.lw();
const KEYS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
const frame = m => JSON.stringify(m) + '\x1e';
(async () => {
  const src = fs.readFileSync(env.html, 'utf8');
  let account = null, site = null;
  const app = http.createServer((q, r) => {
    const u = q.url.split('?')[0];
    if (u === '/api/history') { r.setHeader('content-type', 'application/json'); return r.end('{"bars":[]}'); }
    r.setHeader('content-type', 'text/html');
    if (u === '/login') return r.end('<!doctype html><title>login</title><p id="login">sign in</p>');
    const meta = (k, v) => '\n<meta name="' + k + '" content="' + JSON.stringify(v).replace(/"/g, '&quot;') + '">';
    r.end(account ? src.replace('<head>', '<head>' + meta('aurum-account', account) + (site ? meta('aurum-site', site) : '')) : src);
  });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.address().port;
  const browser = await chromium.launch(), errors = [];

  async function open(acc, opts = {}) {
    account = acc; site = opts.site || null;
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'UTC' });
    const p = await ctx.newPage(), sockets = [], calls = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ path: lwPath, contentType: 'application/javascript' }));
    await p.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await p.route(/biquote\.io\/api\//, r => { const k = KEYS[new URL(r.request().url()).searchParams.get('interval')]; return r.fulfill({ json: k ? { bars: snapshot.candles[k] } : snapshot.quote, headers: { 'Access-Control-Allow-Origin': '*' } }); });
    await p.routeWebSocket(/biquote\.io/, ws => ws.onMessage(m => { const o = JSON.parse(String(m).slice(0, -1)); if (o.protocol) ws.send(frame({})); }));
    await p.routeWebSocket(/\/api\/session\/ws$/, ws => { sockets.push(ws); if (opts.refuse) ws.close({ code: 1006 }); else ws.onMessage(m => { calls.push('ws:' + m); if (m === 'ping') ws.send('pong'); }); });
    await p.route('**/api/session', r => { calls.push('session'); if (opts.sessionAbort) return r.abort();
      return r.fulfill({ status: opts.refuse ? 401 : opts.sessionStatus || 200, json: opts.refuse ? { ok: false, reason: opts.refuse } : opts.session || { ok: true } }); });
    // /api/logout answers in turn from opts.logout ('ok', '500' or 'drop'; the last one repeats)
    let lo = 0;
    await p.route('**/api/logout', r => { calls.push('logout:' + r.request().method()); const seq = opts.logout || ['ok'], mode = seq[Math.min(lo++, seq.length - 1)];
      if (mode === 'drop') return r.abort('connectionreset');
      return r.fulfill(mode === '500' ? { status: 500, json: { ok: false, error: 'Temporarily unavailable' } } : { json: { ok: true } }); });
    await p.route('**/api/account/password', r => { const b = JSON.parse(r.request().postData() || '{}'); calls.push('password:' + b.current + '>' + b.password);
      return r.fulfill(b.current === 'right-pass' ? { json: { ok: true } } : { status: 403, json: { ok: false, error: 'Your current password is not right' } }); });
    await p.goto(base + '/');
    return { p, ctx, sockets, calls };
  }
  const later = Math.floor(Date.now() / 1000) + 40 * 86400;

  // a user: account bar, no Admin link; the server signs the page out
  const U = await open({ u: 'sara', role: 'user', exp: later });
  await U.p.waitForFunction(() => window.LightweightCharts && !document.getElementById('acct').hidden, null, { timeout: 15000 });
  await U.p.waitForTimeout(500);
  const bar = await U.p.evaluate(() => ({ text: document.getElementById('acct').innerText, admin: !document.getElementById('acctAdmin').hidden,
    brief: !document.getElementById('briefWrap').hidden, install: !document.getElementById('installWrap').hidden }));
  ok('the status bar shows the account and its access date; no Admin link or Daily brief for a user; Install appears only when the browser offers it',
    /Signed in as sara · access until \d+ \w+ \d{4}/.test(bar.text) && !bar.admin && !bar.brief && !bar.install && U.sockets.length === 1, { bar, sockets: U.sockets.length });
  // back to the tab: an open socket is pinged at once (a half-open link is found in 15 s, not 45 s)
  await U.p.waitForTimeout(300);
  const pings0 = U.calls.filter(c => c === 'ws:ping').length;
  await U.p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await U.p.waitForTimeout(500);
  ok('coming back to the tab pings the session socket at once', U.calls.filter(c => c === 'ws:ping').length === pings0 + 1, U.calls);
  const sb = await U.p.evaluate(() => { const r = document.querySelector('.statusbar').getBoundingClientRect(), a = document.getElementById('signOut').getBoundingClientRect();
    return { top: Math.round(r.top), h: Math.round(r.height), bottom: Math.round(r.bottom), vh: innerHeight, signOut: Math.round(a.bottom), banner: !document.getElementById('renewBanner').hidden }; });
  ok('the status bar (account, Renew, Password, Sign out) is fully inside the window when no notice is shown; no renewal reminder 40 days ahead',
    sb.h >= 24 && sb.bottom <= sb.vh && sb.signOut <= sb.vh && !sb.banner, sb);
  U.sockets[0].send(JSON.stringify({ type: 'logout', reason: 'other-device' }));
  await U.p.waitForURL(/\/login\?r=other-device$/, { timeout: 5000 }).catch(() => {});
  ok('a logout message from the server sends the page to sign in, with the reason', /\/login\?r=other-device$/.test(U.p.url()), U.p.url());
  await U.ctx.close();

  // an admin: the Admin link; Sign out
  const D = await open({ u: 'boss', role: 'admin', exp: null });
  await D.p.waitForFunction(() => !document.getElementById('acct').hidden, null, { timeout: 15000 });
  const dbar = await D.p.evaluate(() => ({ text: document.getElementById('acct').innerText, admin: !document.getElementById('acctAdmin').hidden }));
  // the daily brief: an image and a message from the chart's analysis
  await D.p.waitForFunction(() => document.getElementById('loading').hidden && window.LightweightCharts, null, { timeout: 15000 });
  await D.p.waitForTimeout(2500);
  await D.p.click('#briefBtn');
  await D.p.waitForTimeout(400);
  const br = await D.p.evaluate(() => {
    const cv = document.getElementById('briefCanvas'), x = cv.getContext('2d'), px = x.getImageData(0, 0, cv.width, cv.height).data;
    let lit = 0; for (let i = 0; i < px.length; i += 4 * 97) if (px[i] + px[i + 1] + px[i + 2] > 300) lit++;
    const text = document.getElementById('briefText').value;
    document.querySelector('#briefSize [data-h="1920"]').click();
    return { open: !document.getElementById('brief').hidden, w: cv.width, lit, text, tall: cv.height };
  });
  ok('an admin\'s Daily brief draws a 1080 px image and a WhatsApp message with bias, levels and the disclaimer; the status size is 1080×1920',
    br.open && br.w === 1080 && br.lit > 200 && /\*Bias\*/.test(br.text) && /15m: (Up|Down|Range)/.test(br.text) && /\*Resistance\*: \d/.test(br.text) && /\*Support\*: \d/.test(br.text) &&
    /not financial advice/.test(br.text) && br.tall === 1920, { open: br.open, lit: br.lit, tall: br.tall, text: br.text.slice(0, 300) });
  await D.p.click('#briefClose');
  await D.p.click('#signOut');
  await D.p.waitForURL(/\/login\?r=logged-out$/, { timeout: 5000 }).catch(() => {});
  ok('an admin sees the Admin link and no access date; Sign out calls /api/logout and goes to sign in',
    dbar.admin && !/access until/.test(dbar.text) && D.calls.includes('logout:POST') && /\/login\?r=logged-out$/.test(D.p.url()), { dbar, calls: D.calls, url: D.p.url() });
  await D.ctx.close();

  // Sign out that the server does not confirm (an error, then a dropped connection): the page stays signed in and
  // says so, the button works again, and the next try that succeeds goes to sign in (audit C7)
  const O = await open({ u: 'sara', role: 'user', exp: later }, { logout: ['500', 'drop', 'ok'] });
  await O.p.waitForFunction(() => window.LightweightCharts && !document.getElementById('acct').hidden, null, { timeout: 15000 });
  const outTry = async () => { await O.p.click('#signOut'); await O.p.waitForFunction(() => !document.getElementById('signOut').disabled || !/\/$/.test(location.pathname), null, { timeout: 5000 }).catch(() => {}); await O.p.waitForTimeout(200);
    return O.p.evaluate(() => ({ path: location.pathname, toast: document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent, btn: document.getElementById('signOut').textContent, off: document.getElementById('signOut').disabled })); };
  const o1 = await outTry(), o2 = await outTry();
  await O.p.click('#signOut'); await O.p.waitForURL(/\/login\?r=logged-out$/, { timeout: 5000 }).catch(() => {});
  ok('Sign out waits for the server: after an error and after a dropped connection the page stays signed in, says "Not signed out" and can try again; the next success goes to sign in (audit C7)',
    o1.path === '/' && /Not signed out/.test(o1.toast) && o1.btn === 'Sign out' && !o1.off && o2.path === '/' && /Not signed out/.test(o2.toast) &&
    /\/login\?r=logged-out$/.test(O.p.url()) && O.calls.filter(c => c === 'logout:POST').length === 3, { o1, o2, url: O.p.url(), calls: O.calls });
  await O.ctx.close();

  // the server refuses the socket: the page asks why
  const R = await open({ u: 'sara', role: 'user', exp: later }, { refuse: 'disabled' });
  await R.p.waitForURL(/\/login\?r=disabled$/, { timeout: 8000 }).catch(() => {});
  ok('a refused session socket: the page asks /api/session and goes to sign in with its reason', /\/login\?r=disabled$/.test(R.p.url()) && R.calls.includes('session'), { url: R.p.url(), calls: R.calls });
  await R.ctx.close();

  // the access date has passed
  const E = await open({ u: 'sara', role: 'user', exp: Math.floor(Date.now() / 1000) - 60 }, { sessionStatus: 401, session: { ok: false, reason: 'expired' } });
  await E.p.waitForURL(/\/login\?r=expired$/, { timeout: 8000 }).catch(() => {});
  ok('an access date in the past: the page asks the server and signs out with its reason', /\/login\?r=expired$/.test(E.p.url()) && E.calls.includes('session'), { url: E.p.url(), calls: E.calls });
  await E.ctx.close();
  // this device's clock runs 5 minutes ahead: the server says 4 minutes are left, so the page stays
  const cnow = Math.floor(Date.now() / 1000);
  const SK = await open({ u: 'sara', role: 'user', exp: cnow - 60 }, { session: { ok: true, account: { u: 'sara', role: 'user', exp: cnow - 60 }, now: cnow - 300 } });
  await SK.p.waitForTimeout(2500);
  // no answer from the server (offline for a moment): the page stays and asks again later
  const NF = await open({ u: 'sara', role: 'user', exp: cnow - 60 }, { sessionAbort: true });
  await NF.p.waitForTimeout(2500);
  ok('a device clock running ahead, or no answer from the server, does not sign the page out early',
    new URL(SK.p.url()).pathname === '/' && SK.calls.includes('session') && new URL(NF.p.url()).pathname === '/' && NF.calls.includes('session'), { sk: SK.p.url(), nf: NF.p.url() });
  await SK.ctx.close(); await NF.ctx.close();
  // ...unless the account was renewed meanwhile (paid in another tab): the page keeps running with the new date
  const renewed = Math.floor(Date.now() / 1000) + 30 * 86400;
  const RN = await open({ u: 'sara', role: 'user', exp: Math.floor(Date.now() / 1000) - 60 }, { session: { ok: true, account: { u: 'sara', role: 'user', exp: renewed } } });
  await RN.p.waitForFunction(() => /access until/.test(document.getElementById('acct').innerText), null, { timeout: 8000 }).catch(() => {});
  await RN.p.waitForTimeout(1500);
  const rn = await RN.p.evaluate(() => ({ url: location.pathname, text: document.getElementById('acct').innerText }));
  const want = new Date(renewed * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  ok('a renewed account is not signed out at its old end date: the page shows the new date', rn.url === '/' && rn.text.includes('access until ' + want) && RN.calls.includes('session'), { rn, want });
  await RN.ctx.close();

  // the access ends in 2 days: a reminder with the renewal; "×" hides it until tomorrow (also after a reload)
  const soon = Math.floor(Date.now() / 1000) + 2 * 86400;
  const W = await open({ u: 'sara', role: 'user', exp: soon }, { site: { support: 'help@example.com' } });
  await W.p.waitForFunction(() => !document.getElementById('renewBanner').hidden, null, { timeout: 8000 }).catch(() => {});
  const wb = await W.p.evaluate(() => ({ text: document.getElementById('renewBanner').innerText, href: document.getElementById('renewGo').getAttribute('href'),
    sb: document.querySelector('.statusbar').getBoundingClientRect().bottom, vh: innerHeight }));
  await W.p.click('#renewX');
  const wHidden = await W.p.evaluate(() => document.getElementById('renewBanner').hidden);
  await W.p.reload(); await W.p.waitForFunction(() => !document.getElementById('acct').hidden, null, { timeout: 15000 }); await W.p.waitForTimeout(300);
  const wAfter = await W.p.evaluate(() => document.getElementById('renewBanner').hidden);
  ok('3 days or less before the end: a reminder with the end date and a Renew button to the checkout; "×" hides it until tomorrow, also after a reload',
    /Your access ends in 2 days \(\d+ \w+ \d{4}\)/.test(wb.text) && /Renew now/.test(wb.text) && wb.href === '/pay?renew=1' && wb.sb <= wb.vh && wHidden && wAfter, { wb, wHidden, wAfter });
  // the customer's own password
  await W.p.click('#pwBtn');
  const pw0 = await W.p.evaluate(() => ({ open: !document.getElementById('pwDlg').hidden, focus: document.activeElement.id, forgot: document.getElementById('pwForgot').innerText,
    mail: (document.querySelector('#pwForgot a') || {}).href || '' }));
  await W.p.fill('#pwCur', 'wrong-pass'); await W.p.fill('#pwNew', 'brand-new-pass'); await W.p.fill('#pwNew2', 'brand-new-pas');
  await W.p.click('#pwSave');
  const pwMismatch = await W.p.evaluate(() => document.getElementById('pwMsg').textContent);
  await W.p.fill('#pwNew2', 'brand-new-pass'); await W.p.click('#pwSave');
  await W.p.waitForFunction(() => /not right/.test(document.getElementById('pwMsg').textContent), null, { timeout: 5000 }).catch(() => {});
  const pwWrong = await W.p.evaluate(() => document.getElementById('pwMsg').textContent);
  await W.p.fill('#pwCur', 'right-pass'); await W.p.click('#pwSave');
  await W.p.waitForFunction(() => /is changed/.test(document.getElementById('pwMsg').textContent), null, { timeout: 5000 }).catch(() => {});
  const pwDone = await W.p.evaluate(() => ({ msg: document.getElementById('pwMsg').textContent, cleared: document.getElementById('pwCur').value === '' }));
  await W.p.keyboard.press('Escape');
  const pwClosed = await W.p.evaluate(() => document.getElementById('pwDlg').hidden);
  ok('Password: the box checks the new password twice, the server checks the current one, a success clears the form; Escape closes it',
    pw0.open && pw0.focus === 'pwCur' && /differ/.test(pwMismatch) && /not right/.test(pwWrong) && /is changed/.test(pwDone.msg) && pwDone.cleared && pwClosed &&
    W.calls.filter(c => c.startsWith('password:')).join() === 'password:wrong-pass>brand-new-pass,password:right-pass>brand-new-pass', { pw0, pwMismatch, pwWrong, pwDone, calls: W.calls });
  ok('Password: a forgotten current password leads to an email to support with the username', /Forgot your current password\? Email help@example\.com/.test(pw0.forgot) &&
    /^mailto:help@example\.com\?subject=Password%20reset%20for%20sara/.test(pw0.mail), pw0);
  await W.ctx.close();
  // a trial: hours left, and the button offers full access
  const TR = await open({ u: 'trial-1234', role: 'user', exp: Math.floor(Date.now() / 1000) + 5 * 3600, trial: 1 });
  await TR.p.waitForFunction(() => !document.getElementById('renewBanner').hidden, null, { timeout: 8000 }).catch(() => {});
  const tb = await TR.p.evaluate(() => ({ text: document.getElementById('renewBanner').innerText, forgot: document.getElementById('pwForgot').hidden }));
  ok('a trial account is told its free trial ends in hours, with "Get full access"; without a support email there is no support link',
    /Your free trial ends in 5 hours\./.test(tb.text) && /Get full access/.test(tb.text) && tb.forgot, tb);
  await TR.ctx.close();

  // no account (the Claude copy, a local file): nothing of the above
  const N = await open(null);
  await N.p.waitForFunction(() => window.LightweightCharts && document.getElementById('loading').hidden, null, { timeout: 15000 });
  await N.p.waitForTimeout(1000);
  const none = await N.p.evaluate(() => document.getElementById('acct').hidden);
  ok('without an account there is no account bar and no session socket', none && N.sockets.length === 0 && N.calls.length === 0, { hidden: none, sockets: N.sockets.length });
  await N.ctx.close();

  await browser.close(); app.close();
  done(errors);
})().catch(e => { console.error(e); process.exit(1); });
