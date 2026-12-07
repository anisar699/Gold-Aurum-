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
//  - Notifications with push (worker/alerts.mjs): the page subscribes with the site's key and sends its armed alerts,
//    re-sends them when they change, lists what was pushed while it was closed and disarms the levels that fired,
//    unsubscribes when turned off; without the site's key, or without an account, alerts stay on the open page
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
    if (opts.push) {
      // the browser's push service is stood in for: a subscription object, a service worker registration
      await ctx.grantPermissions(['notifications']);
      if (opts.store) await ctx.addInitScript(o => { for (const k in o) localStorage.setItem('aurum.' + k, JSON.stringify(o[k])); }, opts.store);
      await ctx.addInitScript(() => {
        window.__push = { subscribed: 0, keyLen: 0, unsubscribed: 0 };
        const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/test', options: {},
          toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'P', auth: 'A' } }; }, unsubscribe() { window.__push.unsubscribed++; cur = null; return Promise.resolve(true); } };
        let cur = null;
        const reg = { showNotification: () => Promise.resolve(), pushManager: { getSubscription: () => Promise.resolve(cur),
          subscribe: o => { window.__push.subscribed++; window.__push.keyLen = o.applicationServerKey.length; window.__push.visible = o.userVisibleOnly; cur = sub; return Promise.resolve(sub); } } };
        Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: () => Promise.resolve(reg), ready: Promise.resolve(reg), getRegistration: () => Promise.resolve(reg), controller: null } });
        window.PushManager = window.PushManager || function () {};
        // headless Chromium reports "denied" here even with the permission granted
        Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'granted' });
      });
      await p.route('**/api/push', r => {
        const q = r.request(), b = q.postData() ? JSON.parse(q.postData()) : null;
        calls.push({ push: q.method(), body: b });
        if (q.method() === 'GET') return r.fulfill({ json: opts.push });
        return r.fulfill({ json: { ok: true } });
      });
    }
    if (opts.brief !== undefined) {
      await p.route('**/api/brief', r => { calls.push('brief'); return r.fulfill({ json: { ok: true, brief: opts.brief } }); });
      await p.route('**/api/admin/brief', r => { calls.push('brief:' + r.request().method()); return r.fulfill({ json: { ok: true, ran: 'ai', brief: opts.rewritten } }); });
    }
    if (opts.cot !== undefined) await p.route('**/api/cot', r => { calls.push('cot'); return r.fulfill({ json: { ok: true, cot: opts.cot } }); });
    if (opts.routes) await opts.routes(p);
    await p.goto(opts.url || base + '/');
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
  // security review 2026-12-08 #1: still no answer 10 minutes after the end date (a copy kept open away from the site,
  // or offline): the page signs out
  const NF2 = await open({ u: 'sara', role: 'user', exp: cnow - 700 }, { sessionAbort: true });
  await NF2.p.waitForURL(/\/login\?r=expired$/, { timeout: 8000 }).catch(() => {});
  ok('security review #1: with no answer from the server 10 minutes past the end date, the page signs out', /\/login\?r=expired$/.test(NF2.p.url()) && NF2.calls.includes('session'), NF2.p.url());
  await NF2.ctx.close();
  // ...and a copy of the signed-in chart saved to a file (File > Save page) closes at once, to the site's sign-in page
  const savedFile = require('node:path').join(__dirname, '../out/saved-copy.html');
  fs.mkdirSync(require('node:path').dirname(savedFile), { recursive: true });
  fs.writeFileSync(savedFile, src.replace('<head>', '<head>\n<meta name="aurum-account" content="' + JSON.stringify({ u: 'sara', role: 'user', exp: cnow + 86400 }).replace(/"/g, '&quot;') + '">'));
  const SC = await open(null, { url: 'file://' + savedFile, routes: p => p.route('https://xauusdterminal.com/**', r => r.fulfill({ contentType: 'text/html', body: '<title>login</title>' })) });
  await SC.p.waitForURL(/xauusdterminal\.com\/login/, { timeout: 15000 }).catch(() => {});
  ok('security review #1: a saved copy of the signed-in chart, opened from a file, goes to the site\'s sign-in page and says why',
    SC.p.url() === 'https://xauusdterminal.com/login?r=saved-copy' && SC.sockets.length === 0, SC.p.url());
  await SC.ctx.close();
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

  // ---- Notifications with push ----
  const KEY = 'B' + 'A'.repeat(86);   // a 65-byte key, base64url
  const PU = await open({ u: 'sara', role: 'user', exp: later }, { push: { ok: true, key: KEY, endpoint: null, alerts: null, fired: [] } });
  await PU.p.waitForFunction(() => window.LightweightCharts && !document.getElementById('acct').hidden, null, { timeout: 15000 });
  await PU.p.click('#tab-levels');
  await PU.p.click('#alNotify');
  await PU.p.waitForFunction(() => /On for this device/.test(document.getElementById('alPushState').textContent), null, { timeout: 5000 }).catch(() => {});
  const on1 = await PU.p.evaluate(() => ({ state: document.getElementById('alPushState').textContent, pressed: document.getElementById('alNotify').getAttribute('aria-pressed'), push: window.__push }));
  const posts = () => PU.calls.filter(c => c.push === 'POST');
  const first = posts()[0];
  ok('push: Notifications subscribes this browser with the site\'s key and sends the armed alerts (timeframe and zone included)',
    on1.pressed === 'true' && /On for this device/.test(on1.state) && on1.push.subscribed === 1 && on1.push.keyLen === 65 && on1.push.visible === true &&
    first && first.body.sub.endpoint === 'https://fcm.googleapis.com/fcm/send/test' && first.body.alerts.tf === '15m' && first.body.alerts.tz === 'UTC' &&
    first.body.alerts.bos === false && Array.isArray(first.body.alerts.levels), { on1, first });
  await PU.p.click('#alBos');
  await PU.p.waitForTimeout(1200);
  const second = posts()[1];
  ok('push: a change to the alerts is sent again shortly after', posts().length === 2 && second.body.alerts.bos === true, posts().map(c => c.body.alerts));
  await PU.p.click('#alNotify');
  await PU.p.waitForTimeout(400);
  const off = await PU.p.evaluate(() => ({ state: document.getElementById('alPushState').hidden, pressed: document.getElementById('alNotify').getAttribute('aria-pressed'), push: window.__push }));
  ok('push: turning Notifications off stops push on the site and unsubscribes the browser', off.pressed === 'false' && off.state && off.push.unsubscribed === 1 &&
    PU.calls.some(c => c.push === 'DELETE'), { off, calls: PU.calls.filter(c => c.push) });
  await PU.ctx.close();

  // reopened: what was pushed while the app was closed is listed, and the level that fired is disarmed
  const firedAt = Math.floor(Date.now() / 1000) - 120;
  const RE = await open({ u: 'sara', role: 'user', exp: later }, {
    store: { alerts: { levels: [{ p: 4123.5, dir: 1, name: 'R1 15m', at: Date.now() - 3600000 }, { p: 3900, dir: -1, name: 'S1', at: Date.now() - 3600000 }], bos: true, sweep: false, sound: true, notify: true } },
    push: { ok: true, key: KEY, endpoint: 'https://fcm.googleapis.com/fcm/send/test', fired: [
      { at: firedAt, title: 'R1 15m reached', body: 'XAU/USD rose to 4,123.50 · high 4,124.10 in the minute from 6 Dec, 10:02 UTC', lv: { p: 4123.5, dir: 1 } },
      { at: firedAt - 600, title: '15m BOS up', body: 'Close above 4,110.00 · 6 Dec, 09:45 UTC' }] } });
  await RE.p.waitForFunction(() => window.LightweightCharts && /On for this device/.test(document.getElementById('alPushState').textContent), null, { timeout: 15000 }).catch(() => {});
  const back = await RE.p.evaluate(() => ({ log: [...document.querySelectorAll('#alLog div')].map(d => d.textContent), chips: [...document.querySelectorAll('#alArmed .chip')].map(c => c.textContent),
    saved: JSON.parse(localStorage.getItem('aurum.alerts')).levels.map(x => x.p), seen: +localStorage.getItem('aurum.pushSeen') }));
  const rePost = RE.calls.filter(c => c.push === 'POST')[0];
  ok('push: on reopening, the pushes sent while the app was closed are listed and the fired level is disarmed; the rest is sent back',
    back.log.length === 2 && /R1 15m reached/.test(back.log[0]) && /sent while the app was closed/.test(back.log[0]) && /15m BOS up/.test(back.log[1]) &&
    back.saved.join() === '3900' && back.chips.length === 1 && back.seen === firedAt * 1000 && rePost && rePost.body.alerts.levels.map(x => x.p).join() === '3900' && rePost.body.alerts.bos === true, { back, rePost });
  await RE.ctx.close();
  const RE2 = await open({ u: 'sara', role: 'user', exp: later }, { store: { pushSeen: firedAt * 1000, alerts: { levels: [], bos: true, notify: true } },
    push: { ok: true, key: KEY, fired: [{ at: firedAt, title: 'R1 15m reached', body: 'x', lv: { p: 4123.5, dir: 1 } }] } });
  await RE2.p.waitForFunction(() => /On for this device/.test(document.getElementById('alPushState').textContent), null, { timeout: 15000 }).catch(() => {});
  ok('push: a push already listed once is not listed again', (await RE2.p.evaluate(() => document.querySelectorAll('#alLog div').length)) === 0);
  await RE2.ctx.close();

  // the site has no push key yet: alerts stay on the open page, and the page says so
  const NK = await open({ u: 'sara', role: 'user', exp: later }, { store: { alerts: { levels: [], notify: true } }, push: { ok: true, key: null, fired: [] } });
  await NK.p.waitForFunction(() => /not available on the site yet/.test(document.getElementById('alPushState').textContent), null, { timeout: 15000 }).catch(() => {});
  const nk = await NK.p.evaluate(() => ({ state: document.getElementById('alPushState').textContent, push: window.__push }));
  ok('push: without the site\'s key nothing is subscribed and the page says alerts need it open', /not available on the site yet/.test(nk.state) && nk.push.subscribed === 0 &&
    !NK.calls.some(c => c.push === 'POST'), nk);
  await NK.ctx.close();

  // ---- Market brief (worker/brief.mjs): shown at the top of Overview to signed-in customers ----
  const at = Math.floor(Date.now() / 1000) - 600;
  const BRIEF = { at, src: 'ai', price: 4123.45, headline: 'Gold holds above 4,120 after a quiet Asia', summary: 'Price is 4,123.45, up 0.4% on the day.',
    watch: ['Resistance 4,140.20 (1H zone)', 'Support 4,101.00 (daily pivot)'], note: 'should not show' };
  const MBU = await open({ u: 'sara', role: 'user', exp: later }, { brief: { ...BRIEF, note: undefined } });
  await MBU.p.waitForFunction(() => !document.getElementById('mbSec').hidden, null, { timeout: 15000 }).catch(() => {});
  const mbu = await MBU.p.evaluate(() => ({ hidden: document.getElementById('mbSec').hidden, head: document.getElementById('mbHead').textContent,
    sum: document.getElementById('mbSum').textContent, watch: [...document.querySelectorAll('#mbWatch li')].map(li => li.textContent),
    when: document.getElementById('mbWhen').textContent, note: document.getElementById('mbNote').textContent, run: !document.getElementById('mbRun').hidden,
    first: document.getElementById('pane-overview').firstElementChild.id }));
  ok('brief: a customer sees the market brief first in Overview, with its time, the AI mark, the levels to watch and the not-advice line; no rewrite button',
    !mbu.hidden && mbu.first === 'mbSec' && mbu.head === BRIEF.headline && mbu.sum === BRIEF.summary && mbu.watch.length === 2 && mbu.watch[0] === BRIEF.watch[0] &&
    /· AI$/.test(mbu.when) && /not financial advice/.test(mbu.note) && !/Admin/.test(mbu.note) && !mbu.run, mbu);
  await MBU.ctx.close();

  const MBN = await open({ u: 'sara', role: 'user', exp: later }, { brief: null });
  await MBN.p.waitForFunction(() => window.LightweightCharts, null, { timeout: 15000 });
  await MBN.p.waitForTimeout(800);
  ok('brief: with no brief written yet a customer sees no empty box', await MBN.p.evaluate(() => document.getElementById('mbSec').hidden) && MBN.calls.includes('brief'));
  await MBN.ctx.close();

  const MBA = await open({ u: 'admin', role: 'admin', exp: later }, { brief: { ...BRIEF, src: 'rules', note: 'guard: price 4150 is not in the facts' },
    rewritten: { ...BRIEF, headline: 'Rewritten headline', at: at + 500 } });
  await MBA.p.waitForFunction(() => !document.getElementById('mbSec').hidden, null, { timeout: 15000 }).catch(() => {});
  const mba1 = await MBA.p.evaluate(() => ({ when: document.getElementById('mbWhen').textContent, note: document.getElementById('mbNote').textContent, run: !document.getElementById('mbRun').hidden }));
  await MBA.p.click('#mbRun');
  await MBA.p.waitForFunction(() => document.getElementById('mbHead').textContent === 'Rewritten headline', null, { timeout: 5000 }).catch(() => {});
  const mba2 = await MBA.p.evaluate(() => document.getElementById('mbHead').textContent);
  ok('brief: an admin sees why the AI text was not used and can have the brief written again at once',
    !/AI$/.test(mba1.when) && /Admin: AI text not used \(guard: price 4150/.test(mba1.note) && mba1.run && mba2 === 'Rewritten headline' && MBA.calls.includes('brief:POST'), { mba1, mba2 });
  await MBA.ctx.close();

  // ---- COT (worker/cot.mjs): the big funds' weekly gold positions, at the end of Overview ----
  const wks = Array.from({ length: 52 }, (_, k) => [new Date(Date.parse('2025-12-09T00:00:00Z') + k * 7 * 86400000).toISOString().slice(0, 10), 150000 - k * 500, 30000 + k * 100]);
  const COTS = { d: wks[51][0], prev: wks[50][0], at: 1, oi: 349733, long: wks[51][1], short: wks[51][2], net: wks[51][1] - wks[51][2], netPct: 26.4, longShare: 80.9,
    dLong: -500, dShort: 100, dNet: -600, index1y: 0, index3y: 31, years: 3, high3y: { d: '2024-09-24', net: 219029 }, low3y: { d: '2024-02-13', net: 34176 },
    comm: -171590, dComm: 9210, small: 20352, weeks: wks };
  const CT = await open({ u: 'sara', role: 'user', exp: later }, { cot: COTS, brief: null });
  await CT.p.waitForFunction(() => !document.getElementById('cotSec').hidden && document.querySelectorAll('#cotHist path').length, null, { timeout: 15000 }).catch(() => {});
  const ct1 = await CT.p.evaluate(() => ({ net: document.getElementById('cotNet').textContent, k: document.getElementById('cotK').textContent, chg: document.getElementById('cotChg').textContent,
    cls: document.getElementById('cotChg').className, when: document.getElementById('cotWhen').textContent, bars: document.querySelectorAll('#cotHist path').length,
    now: document.querySelectorAll('#cotHist path.now').length, read: document.getElementById('cotRead').textContent, idx: document.getElementById('cotIdxV').textContent,
    meter: document.getElementById('cotMeter').getAttribute('aria-valuenow'), legL: document.getElementById('cotLegL').textContent, rows: document.querySelectorAll('#cotTbl tbody tr').length,
    row1: document.querySelector('#cotTbl tbody tr').textContent, facts: document.getElementById('cotFacts').textContent, last: document.getElementById('pane-overview').lastElementChild.id }));
  ok('cot: the big funds\' net position, its weekly change, the long / short split, a year of weekly bars, the 3-year meter, the hedgers and a 12-week table',
    ct1.last === 'cotSec' && ct1.k === 'Net long' && ct1.net === '89,400' && /^\u2212600 since 24 Nov$/.test(ct1.chg) && /down/.test(ct1.cls) && ct1.when === 'week to 1 Dec 2026 · CFTC' &&
    ct1.bars === 52 && ct1.now === 1 && /^Week to 1 Dec 2026: net long 89,400 \(long 124,500, short 35,100\)$/.test(ct1.read) && ct1.idx === '31 / 100' && ct1.meter === '31' && ct1.legL === 'Long 124,500 (\u2212500)' &&
    ct1.rows === 12 && /^1 Dec 2026124,50035,10089,400\u2212600$/.test(ct1.row1) && /Hedgersnet short 171,590 \(\+9,210\)/.test(ct1.facts), ct1);
  // the panel is the last one in Overview (what is above it changes with the hour and the fonts): Playwright's hover
  // brings it into view, waits for it to hold still and checks that the pointer reaches it, then points at the middle
  // of the first week's slot. If something covers the bars, its error names it in the details below.
  const hb = await CT.p.$eval('#cotHist', el => { const b = el.getBoundingClientRect(); return { w: b.width, h: b.height }; });
  let hovErr = null;
  await CT.p.locator('#cotHist').hover({ position: { x: Math.max(1, hb.w / 104), y: hb.h / 2 }, timeout: 5000 }).catch(e => { hovErr = String(e.message).split('\n').slice(0, 4).join(' '); });
  await CT.p.waitForFunction(() => document.querySelectorAll('#cotHist path.sel').length === 1, null, { timeout: 3000 }).catch(() => {});
  const hov = await CT.p.evaluate(() => {
    const b = document.getElementById('cotHist').getBoundingClientRect();
    return { read: document.getElementById('cotRead').textContent, sel: document.querySelectorAll('#cotHist path.sel').length,
      box: [b.left, b.top, b.width, b.height].map(Math.round), vh: innerHeight };
  });
  if (hovErr) hov.err = hovErr;
  const hb2 = await CT.p.$eval('#cotHist', el => { const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  await CT.p.mouse.move(hb2.x + hb2.w / 2, Math.max(0, hb2.y - 200));
  await CT.p.focus('#cotHist'); await CT.p.keyboard.press('Home'); await CT.p.keyboard.press('ArrowRight');
  const key = await CT.p.evaluate(() => document.getElementById('cotRead').textContent);
  ok('cot: pointing at a bar or moving with the arrow keys reads that week', /^Week to 9 Dec 2025: net long 120,000 \(long 150,000, short 30,000\)$/.test(hov.read) && hov.sel === 1 &&
    /^Week to 16 Dec 2025: net long 119,400/.test(key), { hov, key });
  await CT.p.setViewportSize({ width: 390, height: 844 }); await CT.p.waitForTimeout(400);
  const narrow = await CT.p.evaluate(() => ({ vb: document.getElementById('cotHist').getAttribute('viewBox'), w: Math.round(document.getElementById('cotHist').getBoundingClientRect().width), sw: document.documentElement.scrollWidth }));
  ok('cot: the bars are drawn again to the panel\'s width on a phone, without a side scroll', narrow.vb === '0 0 ' + narrow.w + ' 72' && narrow.sw <= 390, narrow);
  await CT.ctx.close();
  const CN = await open({ u: 'sara', role: 'user', exp: later }, { cot: null, brief: null });
  await CN.p.waitForFunction(() => window.LightweightCharts, null, { timeout: 15000 });
  await CN.p.waitForTimeout(800);
  ok('cot: before the first report is stored there is no empty panel', await CN.p.evaluate(() => document.getElementById('cotSec').hidden) && CN.calls.includes('cot'));
  await CN.ctx.close();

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
