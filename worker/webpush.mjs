// Web Push from the Worker with WebCrypto only (no library): the message is encrypted for the browser's push
// subscription (RFC 8291, "aes128gcm" content coding of RFC 8188) and the request carries a VAPID signature
// (RFC 8292, an ES256 JWT) made with the site's own key pair.
//
// The key pair: the private key is the Worker secret VAPID_PRIVATE, a JSON Web Key (EC P-256, with d, x and y).
// The public key the browsers subscribe with is derived from its x and y, so nothing else needs to be kept.

const te = new TextEncoder();
export const b64u = buf => {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const unb64u = s => {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/'), pad = t.length % 4 ? '='.repeat(4 - t.length % 4) : '';
  const bin = atob(t + pad), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

// the site's key pair from the secret (null when it is missing or malformed)
export function readVapid(secret) {
  let j = null; try { j = typeof secret === 'string' ? JSON.parse(secret) : secret; } catch { return null; }
  if (!j || j.kty !== 'EC' || j.crv !== 'P-256' || !j.d || !j.x || !j.y) return null;
  try {
    const x = unb64u(j.x), y = unb64u(j.y);
    if (x.length !== 32 || y.length !== 32 || unb64u(j.d).length !== 32) return null;
    return { jwk: { kty: 'EC', crv: 'P-256', d: j.d, x: j.x, y: j.y }, publicKey: b64u(cat(new Uint8Array([4]), x, y)) };
  } catch { return null; }
}

// a push service the Worker may post to: the browsers' own services only (a subscription is data the page sends, so
// an arbitrary address would let anyone make the Worker post somewhere). `testOrigin` (the variable PUSH_TEST_ORIGIN, set
// only by the wrangler dev test) adds its stand-in push service.
const HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/, /(^|\.)push\.services\.mozilla\.com$/];
export function cleanSubscription(s, testOrigin) {
  if (!s || typeof s !== 'object' || typeof s.endpoint !== 'string' || s.endpoint.length > 1024 || !s.keys || typeof s.keys !== 'object') return null;
  let u; try { u = new URL(s.endpoint); } catch { return null; }
  const test = !!testOrigin && u.origin === testOrigin;
  if (!test && (u.protocol !== 'https:' || u.username || u.password || u.port || !HOSTS.some(re => re.test(u.hostname)))) return null;
  const p256dh = String(s.keys.p256dh || ''), auth = String(s.keys.auth || '');
  if (!/^[A-Za-z0-9_-]{80,100}={0,2}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}={0,2}$/.test(auth)) return null;
  try { if (unb64u(p256dh).length !== 65 || unb64u(p256dh)[0] !== 4 || unb64u(auth).length !== 16) return null; } catch { return null; }
  return { endpoint: u.href, p256dh: p256dh.replace(/=+$/, ''), auth: auth.replace(/=+$/, '') };
}

// RFC 8291: the body for one subscription. `fixed` (tests only) gives the sender's key pair and salt.
export async function encrypt(sub, payload, fixed) {
  const uaPublic = unb64u(sub.p256dh), authSecret = unb64u(sub.auth);
  const plain = cat(typeof payload === 'string' ? te.encode(payload) : payload, new Uint8Array([2]));   // the last (only) record
  const ua = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const as = fixed ? fixed.keys : await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: ua }, as.privateKey, 256);
  const hkdf = async (ikm, salt, info, bits) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info },
    await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bits));
  const ikm = await hkdf(secret, authSecret, cat(te.encode('WebPush: info\0'), uaPublic, asPublic), 256);
  const salt = fixed ? fixed.salt : crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt, te.encode('Content-Encoding: aes128gcm\0'), 128);
  const nonce = await hkdf(ikm, salt, te.encode('Content-Encoding: nonce\0'), 96);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
  const rs = new Uint8Array([0, 0, 16, 0]);   // record size 4096 (one record)
  return cat(salt, rs, new Uint8Array([asPublic.length]), asPublic, sealed);
}

// RFC 8292: "vapid t=<JWT>, k=<public key>" for the push service's origin; valid 12 hours
export async function vapidHeader(endpoint, vapid, subject, at = Math.floor(Date.now() / 1000)) {
  const head = b64u(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(te.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: at + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey('jwk', { ...vapid.jwk, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(head + '.' + claims));
  return 'vapid t=' + head + '.' + claims + '.' + b64u(sig) + ', k=' + vapid.publicKey;
}

// one message to one subscription. Answers 'sent', 'gone' (the browser dropped the subscription: delete it) or 'error'
export async function send(sub, message, vapid, subject, { ttl = 1800, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  try {
    const body = await encrypt(sub, JSON.stringify(message));
    const r = await fetchImpl(sub.endpoint, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs), headers: {
      authorization: await vapidHeader(sub.endpoint, vapid, subject), 'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream', ttl: String(ttl), urgency: 'high' } });
    if (r.status === 404 || r.status === 410) return 'gone';
    return r.ok ? 'sent' : 'error';
  } catch { return 'error'; }
}
