// Builds the Cloudflare site (Workers static assets via wrangler.jsonc, or Pages): OUTDIR/index.html is the
// live page, OUTDIR/_headers its security headers.
// The Content-Security-Policy allows the page's one inline script by its SHA-256, so the hash is worked out
// on every build and can never go stale. Build command: node web/tools/build_site.mjs  (output: dist)
// usage: node web/tools/build_site.mjs [OUTDIR]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = resolve(process.argv[2] || join(root, 'dist'));
const src = readFileSync(join(root, 'web', 'xau-live.html'), 'utf8');

const inline = [...src.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
if (inline.length !== 1) throw new Error('expected exactly one inline <script>, found ' + inline.length);
const hash = createHash('sha256').update(inline[0], 'utf8').digest('base64');
const LIB = 'https://cdn.jsdelivr.net/npm/lightweight-charts@5.0.9/dist/lightweight-charts.standalone.production.js';
if (!src.includes('<script src="' + LIB + '"')) throw new Error('the chart library URL changed: update LIB here');

const csp = [
  "default-src 'self'",
  `script-src 'sha256-${hash}' ${LIB}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "connect-src 'self' https://biquote.io wss://biquote.io",
  "img-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ');

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'index.html'), src);
writeFileSync(join(out, '_headers'), [
  '/*',
  '  Content-Security-Policy: ' + csp,
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: strict-origin-when-cross-origin',
  '  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()',
  ''
].join('\n'));
console.log('built ' + out + ' (index.html ' + src.length + ' bytes, inline script sha256-' + hash + ')');
