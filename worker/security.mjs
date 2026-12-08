// Security headers for the site's pages, shared by the Worker (which serves every page, after the login check)
// and by web/tools/build_site.mjs (which writes the same headers into dist/_headers for reference and tests).
// Each page allows exactly its own inline <script> by SHA-256, so the hash can never go stale: the Worker works
// it out from the page it is about to serve. Outside scripts and connections are allowed only on the pages that use
// them (the policy is worked out from what the page refers to): the chart library and the price feed on the chart,
// the QR library and Turnstile on the checkout, Google Fonts on the pages that link them. The admin page links no
// fonts, so it loads nothing from outside (security review 2026-12-08, #11); Cloudflare's own visitor-count script is
// allowed everywhere.

export const LIB = 'https://cdn.jsdelivr.net/npm/lightweight-charts@5.0.9/dist/lightweight-charts.standalone.production.js';
// the checkout's QR code (loaded with its integrity hash)
export const QRLIB = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
// Cloudflare Web Analytics, which Cloudflare adds to the pages on the site's own domain (visitor counts, no cookies)
export const INSIGHTS = 'https://static.cloudflareinsights.com';
// Cloudflare Turnstile (the checkout's check that a person makes the order): its script and its frame
export const TURNSTILE = 'https://challenges.cloudflare.com';
const FEED = ['https://biquote.io', 'wss://biquote.io'];
// Google Fonts: the stylesheet and the font files it names
const FONT_CSS = 'https://fonts.googleapis.com', FONT_FILES = 'https://fonts.gstatic.com';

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

// what a page refers to: which outside scripts, frames and connections its policy allows
export function needs(html) {
  html = String(html || '');
  return { lib: html.includes(LIB), qr: html.includes(QRLIB), turnstile: html.includes(TURNSTILE + '/turnstile/'),
    fonts: html.includes(FONT_CSS + '/css'),
    feed: html.includes('https://biquote.io'), socket: html.includes('/api/session/ws'),
    // the landing page embeds the demo in a same-origin frame; the demo page allows being framed by the site itself
    frames: html.includes('data-demo-embed'), demo: html.includes('<!--DEMOPAGE-->') };
}
// ws: the site's own socket origin (wss://host), allowed by name as well as by 'self' (older browsers), on the
// pages that open the session socket
export function csp(hashes, ws, need = { lib: true, qr: true, turnstile: false, feed: true, socket: true, fonts: true }) {
  const frameSrc = [need.frames && "'self'", need.turnstile && TURNSTILE].filter(Boolean);
  const scripts = [...hashes.map(h => `'sha256-${h}'`), need.lib && LIB, need.qr && QRLIB, need.turnstile && TURNSTILE, INSIGHTS].filter(Boolean);
  const connect = ["'self'", need.socket && ws, ...(need.feed ? FEED : []), need.turnstile && TURNSTILE, 'https://cloudflareinsights.com'].filter(Boolean);
  return [
    "default-src 'self'",
    `script-src ${scripts.join(' ')}`,
    `style-src 'self' 'unsafe-inline'${need.fonts ? ' ' + FONT_CSS : ''}`,
    `font-src 'self'${need.fonts ? ' ' + FONT_FILES : ''}`,
    `connect-src ${connect.join(' ')}`,
    ...(frameSrc.length ? [`frame-src ${frameSrc.join(' ')}`] : []),
    "img-src 'self' data: blob:",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    `frame-ancestors ${need.demo ? "'self'" : "'none'"}`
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
  const need = needs(html);
  // the demo page may be framed by the site's own pages; every other page refuses all framing
  return { 'Content-Security-Policy': csp(hashes, ws, need), ...HARDENING, 'X-Frame-Options': need.demo ? 'SAMEORIGIN' : 'DENY' };
}
