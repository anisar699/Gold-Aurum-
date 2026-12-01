// Security headers for the site's pages, shared by the Worker (which serves every page, after the login check)
// and by web/tools/build_site.mjs (which writes the same headers into dist/_headers for reference and tests).
// Each page allows exactly its own inline <script> by SHA-256, so the hash can never go stale: the Worker works
// it out from the page it is about to serve.

export const LIB = 'https://cdn.jsdelivr.net/npm/lightweight-charts@5.0.9/dist/lightweight-charts.standalone.production.js';
// the checkout's QR code (loaded with its integrity hash)
export const QRLIB = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
// Cloudflare Web Analytics, which Cloudflare adds to the pages on the site's own domain (visitor counts, no cookies)
export const INSIGHTS = 'https://static.cloudflareinsights.com';

// the contents of every inline <script> (one without a src attribute)
export function inlineScripts(html) {
  return [...String(html).matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
}

export async function sha256(text, encoding = 'base64') {
  const buf = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  if (encoding === 'hex') return [...buf].map(b => b.toString(16).padStart(2, '0')).join('');
  let s = ''; for (const b of buf) s += String.fromCharCode(b);
  return btoa(s);
}

// ws: the site's own socket origin (wss://host), allowed by name as well as by 'self' (older browsers)
export function csp(hashes, ws) {
  return [
    "default-src 'self'",
    `script-src ${hashes.map(h => `'sha256-${h}'`).join(' ')} ${LIB} ${QRLIB} ${INSIGHTS}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    `connect-src 'self'${ws ? ' ' + ws : ''} https://biquote.io wss://biquote.io https://cloudflareinsights.com`,
    "img-src 'self' data: blob:",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; ');
}

export const HARDENING = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'X-Frame-Options': 'DENY'
};

// the site's other addresses (the workers.dev address, www.) send page visits to the main domain, same path; API
// calls and the session socket are left alone, so a page already open on an old address keeps working until reloaded
export function canonicalRedirect(url, method, canonical) {
  if (!canonical || url.hostname === canonical || (method !== 'GET' && method !== 'HEAD')) return null;
  if (!(url.hostname === 'www.' + canonical || url.hostname.endsWith('.workers.dev'))) return null;
  if (url.pathname.startsWith('/api/')) return null;
  return 'https://' + canonical + url.pathname + url.search;
}

export async function pageHeaders(html, ws) {
  const hashes = await Promise.all(inlineScripts(html).map(s => sha256(s)));
  return { 'Content-Security-Policy': csp(hashes, ws), ...HARDENING };
}
