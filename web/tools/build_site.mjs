// Builds the Cloudflare site's static assets (wrangler.jsonc: assets.directory). The Worker serves them, after
// its session check, by exact name:
//   OUTDIR/app.html     the live chart (web/xau-live.html)
//   OUTDIR/login.html   sign-in and first-admin setup (web/login.html)
//   OUTDIR/admin.html   the admin page (web/admin.html)
//   OUTDIR/_headers     each page's security headers, for reference and the tests (the Worker sends the same
//                       headers itself, worked out from the page it serves: worker/security.mjs)
// Each page must have exactly one inline <script>; the CSP allows it by its SHA-256.
// Build command: node web/tools/build_site.mjs  (output: dist)   usage: node web/tools/build_site.mjs [OUTDIR]
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIB, inlineScripts, pageHeaders } from '../../worker/security.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = resolve(process.argv[2] || join(root, 'dist'));
const PAGES = { 'app.html': 'xau-live.html', 'login.html': 'login.html', 'admin.html': 'admin.html' };

mkdirSync(out, { recursive: true });
if (existsSync(join(out, 'index.html'))) rmSync(join(out, 'index.html'));   // the chart used to be index.html
const rules = [];
for (const [name, srcName] of Object.entries(PAGES)) {
  const src = readFileSync(join(root, 'web', srcName), 'utf8');
  const inline = inlineScripts(src);
  if (inline.length !== 1) throw new Error(srcName + ': expected exactly one inline <script>, found ' + inline.length);
  if (name === 'app.html' && !src.includes('<script src="' + LIB + '"')) throw new Error('the chart library URL changed: update LIB in worker/security.mjs');
  if (!src.includes('<head>')) throw new Error(srcName + ': the Worker adds the account to <head>, which is missing');
  writeFileSync(join(out, name), src);
  const h = await pageHeaders(src);
  rules.push('/' + name, ...Object.entries(h).map(([k, v]) => '  ' + k + ': ' + v), '');
  console.log('built ' + join(out, name) + ' (' + src.length + ' bytes, ' + h['Content-Security-Policy'].match(/'sha256-[^']+'/)[0] + ')');
}
writeFileSync(join(out, '_headers'), rules.join('\n'));
