// Builds the Cloudflare site's static assets (wrangler.jsonc: assets.directory) and the Worker's copy of the
// analysis engine. The Worker serves the assets, after its session check where one is needed, by exact name:
//   OUTDIR/app.html       the live chart (web/xau-live.html), signed-in users
//   OUTDIR/home.html      the public landing page (web/home.html), at / for visitors who are not signed in
//   OUTDIR/perf.html      the public performance record (web/perf.html), at /performance
//   OUTDIR/pay.html       the USDT checkout (web/pay.html), at /pay and /pay/<order>
//   OUTDIR/login.html     sign-in and first-admin setup;  OUTDIR/admin.html  the admin page
//   OUTDIR/offline.html   what the installed app shows without a connection (no script)
//   OUTDIR/manifest.webmanifest, sw.js, icons/, img/   the installable app and the landing page's pictures
//   OUTDIR/_headers       each page's security headers, for reference and the tests (the Worker sends the same
//                         headers itself, worked out from the page it serves: worker/security.mjs)
//   worker/engine.gen.mjs the page's analysis functions as a module, for the performance tracker (web/tools/engine.mjs)
// Each page with a script must have exactly one inline <script>; the CSP allows it by its SHA-256.
// Build command: node web/tools/build_site.mjs  (output: dist)   usage: node web/tools/build_site.mjs [OUTDIR]
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LIB, inlineScripts, pageHeaders } from '../../worker/security.mjs';
import { engineModule, ENGINE_FUNCTIONS, ENGINE_CONSTS } from './engine.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = resolve(process.argv[2] || join(root, 'dist'));
const PAGES = { 'app.html': 'xau-live.html', 'home.html': 'home.html', 'perf.html': 'perf.html', 'pay.html': 'pay.html', 'login.html': 'login.html', 'admin.html': 'admin.html', 'offline.html': 'offline.html', 'trial.html': 'trial.html', 'help.html': 'help.html', 'legal.html': 'legal.html' };
const NO_SCRIPT = ['offline.html', 'legal.html'];   // plain pages: no inline script
const FILES = ['manifest.webmanifest', 'sw.js'], DIRS = ['icons', 'img'];

mkdirSync(out, { recursive: true });
if (existsSync(join(out, 'index.html'))) rmSync(join(out, 'index.html'));   // the chart used to be index.html
const rules = [];
for (const [name, srcName] of Object.entries(PAGES)) {
  const src = readFileSync(join(root, 'web', srcName), 'utf8');
  const inline = inlineScripts(src);
  if (inline.length > 1 || (inline.length === 0 && !NO_SCRIPT.includes(name))) throw new Error(srcName + ': expected exactly one inline <script>, found ' + inline.length);
  if (name === 'app.html' && !src.includes('<script src="' + LIB + '"')) throw new Error('the chart library URL changed: update LIB in worker/security.mjs');
  if (!src.includes('<head>')) throw new Error(srcName + ': the Worker adds its data to <head>, which is missing');
  writeFileSync(join(out, name), src);
  const h = await pageHeaders(src);
  rules.push('/' + name, ...Object.entries(h).map(([k, v]) => '  ' + k + ': ' + v), '');
  console.log('built ' + join(out, name) + ' (' + src.length + ' bytes)');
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
const engine = engineModule(readFileSync(join(root, 'web', 'xau-live.html'), 'utf8'));
writeFileSync(join(root, 'worker', 'engine.gen.mjs'), engine);
// the generated module must load and export every function and constant (a failed check stops the build, so the
// live version stays as it is)
const gen = await import(pathToFileURL(join(root, 'worker', 'engine.gen.mjs')).href + '?t=' + Date.now());
const missing = ENGINE_FUNCTIONS.filter(n => typeof gen[n] !== 'function').concat(ENGINE_CONSTS.filter(n => gen[n] === undefined));
if (missing.length) throw new Error('worker/engine.gen.mjs is missing ' + missing.join(', '));
console.log('built worker/engine.gen.mjs (' + engine.length + ' bytes, ' + ENGINE_FUNCTIONS.length + ' functions checked)');
