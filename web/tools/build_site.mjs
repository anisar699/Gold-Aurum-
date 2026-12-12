// Builds the Cloudflare site's static assets (wrangler.jsonc: assets.directory). The Worker serves them, after its
// session check where one is needed, by exact name:
//   OUTDIR/app.html       the live chart (web/xau-live.html), signed-in users
//   OUTDIR/home.html      the public landing page (web/home.html), at / for visitors who are not signed in
//   OUTDIR/pay.html       the USDT checkout (web/pay.html), at /pay and /pay/<order>
//   OUTDIR/login.html     sign-in and first-admin setup;  OUTDIR/admin.html  the admin page
//   OUTDIR/trial.html     the visitor's own free trial;  help.html  Help & Support;  legal.html  terms, privacy…
//   OUTDIR/refer.html     Refer & Earn (web/refer.html), at /refer: a customer's own link, bonuses and balance
//   OUTDIR/learn.html, learn-<slug>.html   the Learn guides (web/learn/, worker/learn.mjs), at /learn and /learn/<slug>
//   OUTDIR/offline.html   what the installed app shows without a connection (no script)
//   OUTDIR/manifest.webmanifest, sw.js, icons/, img/, fonts/   the installable app, the landing page's pictures and its heading font
//   OUTDIR/_headers       each page's security headers, for reference and the tests (the Worker sends the same
//                         headers itself, worked out from the page it serves: worker/security.mjs)
// Each page with a script must have exactly one inline <script>; the CSP allows it by its SHA-256.
// Build command: node web/tools/build_site.mjs  (output: dist)   usage: node web/tools/build_site.mjs [OUTDIR]
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIB, inlineScripts, pageHeaders } from '../../worker/security.mjs';
import { writeEngine } from './gen_engine.mjs';
import { ldScript, homeData, faqData } from '../../worker/seo.mjs';
import { SUPPORT_EMAIL } from '../../worker/site.mjs';
import { buildLearn, homeCards } from './learn_pages.mjs';
import { PLANS_MARK, SUB_MARK, PRICE_MARK, FOOT_MAIL_MARK, FAQ_MAIL_MARK } from '../../worker/plans.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = resolve(process.argv[2] || join(root, 'dist'));
const PAGES = { 'app.html': 'xau-live.html', 'home.html': 'home.html', 'pay.html': 'pay.html', 'login.html': 'login.html', 'admin.html': 'admin.html', 'offline.html': 'offline.html', 'trial.html': 'trial.html', 'help.html': 'help.html', 'legal.html': 'legal.html', 'refer.html': 'refer.html', 'notfound.html': 'notfound.html' };
const NO_SCRIPT = ['offline.html', 'legal.html', 'notfound.html'];   // plain pages: no inline script
const FILES = ['manifest.webmanifest', 'sw.js'], DIRS = ['icons', 'img', 'fonts'];
// the site's main address (wrangler.jsonc: CANONICAL_HOST), for the structured data's full URLs
const conf = JSON.parse(readFileSync(join(root, 'wrangler.jsonc'), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n'));
const BASE = 'https://' + conf.vars.CANONICAL_HOST;
// what search engines read about a page (worker/seo.mjs): the landing page names the site, Help lists its questions
const LD = { 'home.html': () => homeData(BASE, SUPPORT_EMAIL), 'help.html': src => faqData(src) };

// the chart's inline script is minified (names mangled, comments and spaces removed) so trial and demo visitors cannot
// read or copy it easily. Only the chart pages; the CSP hash is worked out from the minified page. Needs terser (the
// root package.json, installed by "npm ci"): without it the build stops (audit C4: the tests must check the page that
// is served). AURUM_ALLOW_UNMINIFIED=1 builds without it on purpose (a quick local look only).
const MINIFY = new Set(['app.html', 'demo.html']);
let terser = null;
try { terser = (await import('terser')).minify; } catch {
  if (process.env.AURUM_ALLOW_UNMINIFIED !== '1') throw new Error('terser is missing: run "npm ci" in the repository root first (or set AURUM_ALLOW_UNMINIFIED=1 for an unminified local build)');
  console.warn('terser not available: the chart script is not minified (AURUM_ALLOW_UNMINIFIED=1)');
}
async function minifyPage(html, label) {
  if (!terser) return html;
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error(label + ': no inline script to minify');
  const r = await terser(m[1], { compress: { passes: 2 }, mangle: true, format: { comments: false }, ecma: 2017 });
  if (r.error) throw new Error(label + ' minify: ' + r.error);
  return html.slice(0, m.index) + '<script>' + r.code + '</script>' + html.slice(m.index + m[0].length);
}

// the Worker's copy of the chart's structure rules (push alerts) is regenerated from the page before Wrangler bundles it
writeEngine();
mkdirSync(out, { recursive: true });
if (existsSync(join(out, 'index.html'))) rmSync(join(out, 'index.html'));   // the chart used to be index.html
const rules = [];
for (const [name, srcName] of Object.entries(PAGES)) {
  let src = readFileSync(join(root, 'web', srcName), 'utf8');
  const inline = inlineScripts(src);
  if (inline.length > 1 || (inline.length === 0 && !NO_SCRIPT.includes(name))) throw new Error(srcName + ': expected exactly one inline <script>, found ' + inline.length);
  if (name === 'app.html' && !src.includes('<script src="' + LIB + '"')) throw new Error('the chart library URL changed: update LIB in worker/security.mjs');
  if (!src.includes('<head>')) throw new Error(srcName + ': the Worker adds its data to <head>, which is missing');
  // the landing page lists the Learn guides (web/tools/learn_pages.mjs)
  if (name === 'home.html') { if (!src.includes('<!--LEARN-->')) throw new Error('home.html: the <!--LEARN--> marker is missing'); src = src.replace('<!--LEARN-->', () => homeCards());
    // the places the Worker writes the plans and prices into (worker/plans.mjs)
    for (const mark of [PLANS_MARK, SUB_MARK, PRICE_MARK, FOOT_MAIL_MARK, FAQ_MAIL_MARK]) if (!src.includes(mark)) throw new Error('home.html: the Worker\'s plans marker is missing: ' + mark.slice(0, 50)); }
  if (MINIFY.has(name)) src = await minifyPage(src, name);
  if (LD[name]) {
    const data = LD[name](src);
    if (!data || !src.includes('</head>')) throw new Error(srcName + ': no structured data, or no </head> to put it in');
    src = src.replace('</head>', () => ldScript(data) + '\n</head>');
  }
  writeFileSync(join(out, name), src);
  const h = await pageHeaders(src);
  rules.push('/' + name, ...Object.entries(h).map(([k, v]) => '  ' + k + ': ' + v), '');
  console.log('built ' + join(out, name) + ' (' + src.length + ' bytes)');
}
// the public demo (/demo): the real chart on recorded candles, with the live feed, the account, the admin daily
// brief and the price provider's address removed. Built by replacing the marked regions of the chart page.
{
  const demoBoot = readFileSync(join(root, 'web', 'demo-boot.js'), 'utf8').replace(/\s+$/, '');
  const region = (s, name, value) => {
    const re = new RegExp('/\\*DEMO-' + name + '\\*/[\\s\\S]*?/\\*/DEMO-' + name + '\\*/');
    if (!re.test(s)) throw new Error('demo: marker DEMO-' + name + ' not found in the chart page');
    return s.replace(re, value);
  };
  let demo = readFileSync(join(root, 'web', 'xau-live.html'), 'utf8');
  demo = demo.replace('<title>', '<!--DEMOPAGE--><meta name="description" content="Try the XAUUSD Terminal gold chart on recorded candles: key levels, smart-money structure, estimated liquidity zones and rule-based setups, no account needed.">\n<title>Demo · recorded candles · ')
    .replace(/<meta name="robots"[^>]*>\s*/g, '');
  // the recorded-mode words are in the page itself, before any data arrives (audit U2): never "Live spot feed"
  const fixed = [['<span id="srcNote">Live spot feed</span>', '<span id="srcNote">Demo · recorded candles</span>'],
    ['<span id="statusText">Connecting</span>', '<span id="statusText">Loading</span>'],
    ['<span id="loadingText">Connecting to the gold feed…</span>', '<span id="loadingText">Loading the demo…</span>'],
    // the page's main heading, for screen readers and search engines (the chart's header shows the same words as text)
    ['<body>\n<div class="term">', '<body>\n<h1 style="position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0">XAUUSD Terminal demo: the gold (XAU/USD) chart on recorded candles</h1>\n<div class="term">']];
  for (const [from, to] of fixed) { if (!demo.includes(from)) throw new Error('demo: label not found in the chart page: ' + from); demo = demo.replace(from, to); }
  demo = region(demo, 'CONSTS', "var SYMBOL = 'XAUUSD', BQ = '', HUB = '';");
  demo = region(demo, 'ACCOUNT', 'var ACCOUNT = null;');
  demo = region(demo, 'STORE', "var STORE_KEY = 'aurum-demo.';");
  demo = region(demo, 'INIT', demoBoot + '\n  demoStart();');
  if (/biquote\.io/.test(demo)) throw new Error('demo: the price provider address is still in demo.html');
  if (inlineScripts(demo).length !== 1) throw new Error('demo: expected exactly one inline <script>');
  demo = await minifyPage(demo, 'demo.html');
  if (/biquote\.io/.test(demo)) throw new Error('demo: the price provider address survived minify');
  writeFileSync(join(out, 'demo.html'), demo);
  const dh = await pageHeaders(demo);
  rules.push('/demo.html', ...Object.entries(dh).map(([k, v]) => '  ' + k + ': ' + v), '');
  console.log('built ' + join(out, 'demo.html') + ' (' + demo.length + ' bytes)');
}
// the Learn guides and their list (worker/learn.mjs): plain pages, no script
for (const [name, html] of Object.entries(buildLearn(root, BASE))) {
  if (inlineScripts(html).length) throw new Error(name + ': a Learn page has no script');
  writeFileSync(join(out, name), html);
  const h = await pageHeaders(html);
  rules.push('/' + name, ...Object.entries(h).map(([k, v]) => '  ' + k + ': ' + v), '');
  console.log('built ' + join(out, name) + ' (' + html.length + ' bytes)');
}
for (const f of FILES) cpSync(join(root, 'web', f), join(out, f));
for (const d of DIRS) { rmSync(join(out, d), { recursive: true, force: true }); cpSync(join(root, 'web', d), join(out, d), { recursive: true }); }
// the public files are served straight from the assets (wrangler.jsonc: the "!" patterns of run_worker_first),
// so these headers are the ones they get
// (HSTS as well: browsers keep to https, security review 2026-12-08 #5; the Worker adds it to everything it serves)
const HSTS = '  Strict-Transport-Security: max-age=31536000; includeSubDomains';
rules.push('/img/*', '  Cache-Control: public, max-age=86400', '  X-Content-Type-Options: nosniff', HSTS, '',
  '/icons/*', '  Cache-Control: public, max-age=604800', '  X-Content-Type-Options: nosniff', HSTS, '',
  // a font's file name carries its version (barlow-condensed-700-v13.woff2): a new version is a new name
  '/fonts/*', '  Cache-Control: public, max-age=31536000, immutable', '  X-Content-Type-Options: nosniff', HSTS, '',
  '/manifest.webmanifest', '  Content-Type: application/manifest+json', '  Cache-Control: no-cache', HSTS, '',
  '/sw.js', '  Cache-Control: no-cache', '  X-Content-Type-Options: nosniff', HSTS, '',
  '/offline.html', '  X-Content-Type-Options: nosniff', HSTS, '');
writeFileSync(join(out, '_headers'), rules.join('\n'));
