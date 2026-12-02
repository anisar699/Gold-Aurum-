// Builds the Cloudflare site's static assets (wrangler.jsonc: assets.directory). The Worker serves them, after its
// session check where one is needed, by exact name:
//   OUTDIR/app.html       the live chart (web/xau-live.html), signed-in users
//   OUTDIR/home.html      the public landing page (web/home.html), at / for visitors who are not signed in
//   OUTDIR/pay.html       the USDT checkout (web/pay.html), at /pay and /pay/<order>
//   OUTDIR/login.html     sign-in and first-admin setup;  OUTDIR/admin.html  the admin page
//   OUTDIR/trial.html     the visitor's own free trial;  help.html  Help & Support;  legal.html  terms, privacy…
//   OUTDIR/offline.html   what the installed app shows without a connection (no script)
//   OUTDIR/manifest.webmanifest, sw.js, icons/, img/   the installable app and the landing page's pictures
//   OUTDIR/_headers       each page's security headers, for reference and the tests (the Worker sends the same
//                         headers itself, worked out from the page it serves: worker/security.mjs)
// Each page with a script must have exactly one inline <script>; the CSP allows it by its SHA-256.
// Build command: node web/tools/build_site.mjs  (output: dist)   usage: node web/tools/build_site.mjs [OUTDIR]
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIB, inlineScripts, pageHeaders } from '../../worker/security.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = resolve(process.argv[2] || join(root, 'dist'));
const PAGES = { 'app.html': 'xau-live.html', 'home.html': 'home.html', 'pay.html': 'pay.html', 'login.html': 'login.html', 'admin.html': 'admin.html', 'offline.html': 'offline.html', 'trial.html': 'trial.html', 'help.html': 'help.html', 'legal.html': 'legal.html' };
const NO_SCRIPT = ['offline.html', 'legal.html'];   // plain pages: no inline script
const FILES = ['manifest.webmanifest', 'sw.js'], DIRS = ['icons', 'img'];

// the chart's inline script is minified (names mangled, comments and spaces removed) so trial and demo visitors cannot
// read or copy it easily. Only the chart pages; the CSP hash is worked out from the minified page. Needs terser (a
// build dependency); if it is ever missing the build still succeeds, with the script left as it is.
const MINIFY = new Set(['app.html', 'demo.html']);
let terser = null;
try { terser = (await import('terser')).minify; } catch { console.warn('terser not available: the chart script is not minified'); }
async function minifyPage(html, label) {
  if (!terser) return html;
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error(label + ': no inline script to minify');
  const r = await terser(m[1], { compress: { passes: 2 }, mangle: true, format: { comments: false }, ecma: 2017 });
  if (r.error) throw new Error(label + ' minify: ' + r.error);
  return html.slice(0, m.index) + '<script>' + r.code + '</script>' + html.slice(m.index + m[0].length);
}

mkdirSync(out, { recursive: true });
if (existsSync(join(out, 'index.html'))) rmSync(join(out, 'index.html'));   // the chart used to be index.html
const rules = [];
for (const [name, srcName] of Object.entries(PAGES)) {
  let src = readFileSync(join(root, 'web', srcName), 'utf8');
  const inline = inlineScripts(src);
  if (inline.length > 1 || (inline.length === 0 && !NO_SCRIPT.includes(name))) throw new Error(srcName + ': expected exactly one inline <script>, found ' + inline.length);
  if (name === 'app.html' && !src.includes('<script src="' + LIB + '"')) throw new Error('the chart library URL changed: update LIB in worker/security.mjs');
  if (!src.includes('<head>')) throw new Error(srcName + ': the Worker adds its data to <head>, which is missing');
  if (MINIFY.has(name)) src = await minifyPage(src, name);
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
  demo = demo.replace('<title>', '<!--DEMOPAGE--><title>Live demo · ')
    .replace(/<meta name="robots"[^>]*>\s*/g, '');
  demo = region(demo, 'CONSTS', "var SYMBOL = 'XAUUSD', BQ = '', HUB = '';");
  demo = region(demo, 'ACCOUNT', 'var ACCOUNT = null;');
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
for (const f of FILES) cpSync(join(root, 'web', f), join(out, f));
for (const d of DIRS) { rmSync(join(out, d), { recursive: true, force: true }); cpSync(join(root, 'web', d), join(out, d), { recursive: true }); }
// the public files are served straight from the assets (wrangler.jsonc: the "!" patterns of run_worker_first),
// so these headers are the ones they get
rules.push('/img/*', '  Cache-Control: public, max-age=86400', '  X-Content-Type-Options: nosniff', '',
  '/icons/*', '  Cache-Control: public, max-age=604800', '  X-Content-Type-Options: nosniff', '',
  '/manifest.webmanifest', '  Content-Type: application/manifest+json', '  Cache-Control: no-cache', '',
  '/sw.js', '  Cache-Control: no-cache', '  X-Content-Type-Options: nosniff', '');
writeFileSync(join(out, '_headers'), rules.join('\n'));
