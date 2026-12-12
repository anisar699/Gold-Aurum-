// Accounts and sessions for the site (no I/O here, so the Node tests run the same code).
//
// - Passwords: PBKDF2-SHA256 with a random 16-byte salt, stored as "pbkdf2$<iterations>$<salt>$<hash>".
//   20,000 iterations take about 3 ms, inside the Workers Free plan's 10 ms CPU per request; the admin page
//   generates long random passwords by default, which is what really protects a leaked table.
//   The cost can be raised with the Worker variable PBKDF2_ITERATIONS (20,000 to 1,000,000; setCost, called for every
//   request): each account moves to it at its next correct sign-in (needsRehash), with no reset. Measured on 12 Dec 2026
//   (Node 22 WebCrypto, CPU per derivation): 20,000 4.7 ms, 40,000 6.4 ms, 60,000 9.4 ms, 100,000 17 ms, 600,000 116 ms.
//   A sign-in that upgrades a hash, or a password change, derives twice, so on the Free plan's 10 ms the default stays;
//   on Workers Paid (30 s) a value such as 600,000 fits (site audit 12 Dec 2026 #9).
// - Sessions: the cookie holds "<user id>.<random token>"; the users table keeps only the token's SHA-256 and
//   when it was issued. One session per user: a new login replaces the stored hash, so the older device's
//   cookie stops matching at once, and its open page is told over the session socket.
//   The exception is the admin role: an admin may be signed in on several devices (the owner's phone and laptop).
//   Each admin sign-in is also kept in admin_sessions (token hash, issued time; the newest MAX_ADMIN_SESSIONS), and a
//   cookie is accepted if it is the newest one in users.sid or is listed there. Signing out, a new password set by
//   another admin, disabling, expiring or removing the role ends all of them. An admin who changes their own password
//   keeps only the device they changed it on, with a new session (site audit 12 Dec 2026 #8).
import { sha256 } from './security.mjs';

export const PBKDF2_ITERATIONS = 20000;   // the default cost (see the top of this file)
const COST_MIN = 20000, COST_MAX = 1000000;
let cost = PBKDF2_ITERATIONS;
// the cost for new hashes: the Worker variable PBKDF2_ITERATIONS when it is a whole number in range, else the default
export function setCost(v) { const n = Number(v); cost = Number.isInteger(n) && n >= COST_MIN && n <= COST_MAX ? n : PBKDF2_ITERATIONS; return cost; }
export const passwordCost = () => cost;
export const SESSION_DAYS = 30;
export const COOKIE = 'aurum_session';
export const MAX_FAILS = 5;          // wrong passwords in a row before the account is locked for a while
export const LOCK_MINUTES = 15;
export const MAX_ADMIN_SESSIONS = 10;   // devices an admin may be signed in on at once; the oldest is dropped past this

const enc = new TextEncoder();
function b64url(bytes) {
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, c => c.charCodeAt(0));
}
export function randomToken(bytes = 32) { return b64url(crypto.getRandomValues(new Uint8Array(bytes))); }
// a random whole number 0..n-1 (n up to 2^32)
export function randomInt(n) { return Math.floor(crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296 * n); }

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}
export async function hashPassword(password, iterations = cost) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${iterations}$${b64url(salt)}$${b64url(await derive(password, salt, iterations))}`;
}
// compares in time independent of where the first difference is
export function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}
export async function verifyPassword(password, stored) {
  const p = String(stored || '').split('$');
  if (p.length !== 4 || p[0] !== 'pbkdf2' || !(+p[1] > 0 && +p[1] <= COST_MAX)) return false;
  try { return sameBytes(await derive(password, fromB64url(p[2]), +p[1]), fromB64url(p[3])); } catch { return false; }
}
// a stored hash made with another iteration count (or another scheme) is replaced at the next correct sign-in, so a
// change of the cost reaches every account without a reset (site audit R2); a failed sign-in leaves it as it is
export function needsRehash(stored) {
  const p = String(stored || '').split('$');
  return p.length !== 4 || p[0] !== 'pbkdf2' || +p[1] !== cost;
}
// spends the same work as a real check, so an unknown username answers no faster than a wrong password
export async function dummyVerify(password) { await derive(String(password || ''), new Uint8Array(16), cost); }

export const tokenHash = token => sha256(token, 'hex');

// usernames: 3–32 of a-z, 0-9, dot, dash, underscore (case-insensitive)
export function cleanUsername(u) {
  u = String(u == null ? '' : u).trim();
  return /^[A-Za-z0-9._-]{3,32}$/.test(u) ? u : null;
}
export function passwordProblem(p) {
  p = String(p == null ? '' : p);
  if (p.length < 8) return 'Password must be at least 8 characters';
  if (p.length > 128) return 'Password must be at most 128 characters';
  return null;
}
// a password of `n` characters without look-alikes (no 0/O, 1/l/I)
export function generatePassword(n = 12) {
  const A = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint8Array(n * 2)); let s = '';
  for (let i = 0; s.length < n && i < r.length; i++) if (r[i] < 224) s += A[r[i] % A.length];   // 224 = 4 × 56: rejection keeps it uniform
  return s.length === n ? s : generatePassword(n);
}

export function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(part => {
    const i = part.indexOf('='); if (i < 0) return;
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k && !(k in out)) out[k] = v;
  });
  return out;
}
// "<id>.<token>" → { id, token }, or null
export function readSessionCookie(header) {
  const v = parseCookies(header)[COOKIE];
  const m = /^(\d{1,9})\.([A-Za-z0-9_-]{40,64})$/.exec(v || '');
  return m ? { id: +m[1], token: m[2] } : null;
}
export function sessionCookie(id, token, secure, maxAge = SESSION_DAYS * 86400) {
  return `${COOKIE}=${id}.${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
export function clearCookie(secure) { return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`; }

// why a stored user row does not give a session right now (null = it does)
//   row: { sid, sid_at, disabled, expires }, hash: the presented token's hash, now: unix seconds
export function sessionProblem(row, hash, now) {
  if (!row) return 'logged-out';
  if (row.disabled) return 'disabled';
  if (row.expires != null && row.expires <= now) return 'expired';
  if (!row.sid) return 'logged-out';
  if (!sameBytes(enc.encode(row.sid), enc.encode(hash || ''))) return 'other-device';
  if (!(row.sid_at > now - SESSION_DAYS * 86400)) return 'timeout';
  return null;
}
export const REASONS = {
  'logged-out': 'You are signed out.',
  'other-device': 'Your account was signed in on another device, so this one was signed out.',
  'expired': 'Your access has expired. Renew it to keep using the terminal.',
  'disabled': 'Your account is disabled. Contact the admin.',
  'timeout': 'Your session ended after 30 days. Please sign in again.',
  'password': 'Your password was changed. Please sign in again.',
  'admin': 'The admin signed you out.'
};

// an expiry from the admin page: unix seconds in the future (or null for no expiry)
export function cleanExpiry(v, now) {
  if (v === null || v === '' || v === undefined) return { ok: true, value: null };
  const n = Number(v);
  if (!Number.isFinite(n) || n !== Math.floor(n)) return { ok: false };
  if (n > now + 20 * 366 * 86400) return { ok: false };
  return { ok: true, value: n };
}

// ---- D1 (SQLite) statements for accounts; the Node tests run them against SQLite as well ----
const LIST_WHERE = `WHERE (?1 = '' OR username LIKE ?1 ESCAPE '\\' OR note LIKE ?1 ESCAPE '\\' OR ref LIKE ?1 ESCAPE '\\')
    AND (?2 = 'all'
      OR (?2 = 'active' AND disabled = 0 AND (expires IS NULL OR expires > ?3))
      OR (?2 = 'expiring' AND disabled = 0 AND expires > ?3 AND expires <= ?3 + 604800)
      OR (?2 = 'expired' AND disabled = 0 AND expires <= ?3)
      OR (?2 = 'disabled' AND disabled = 1)
      OR (?2 = 'trial' AND trial = 1))`;
export const SQL = {
  schema: [
    `CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      pass TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      expires INTEGER,
      disabled INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      created INTEGER NOT NULL,
      sid TEXT, sid_at INTEGER,
      last_login INTEGER, last_ip TEXT, last_ua TEXT,
      fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER, ref TEXT,
      trial INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS logins (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, t INTEGER NOT NULL,
      ip TEXT, ua TEXT, ok INTEGER NOT NULL, why TEXT)`,
    'CREATE INDEX IF NOT EXISTS logins_user_t ON logins (user_id, t)',
    'CREATE TABLE IF NOT EXISTS admin_sessions (user_id INTEGER NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, hash)) WITHOUT ROWID'
  ],
  // columns added after the first release: run once on an older table (a "duplicate column" error means done)
  migrate: ['ALTER TABLE users ADD COLUMN trial INTEGER NOT NULL DEFAULT 0'],
  byId: 'SELECT id, username, role, expires, disabled, sid, sid_at, trial FROM users WHERE id = ?1',
  // the signed-in customer changes their own password (after checking the current one, with the same lock as sign-in)
  passCheck: 'SELECT pass, fails, locked_until FROM users WHERE id = ?1',
  // one password attempt (sign-in, password change, a withdrawal), counted before the password is checked: one
  // statement, so parallel attempts cannot all read the same count (security review 2026-12-08, #2). The MAX_FAILS-th
  // attempt locks the account for LOCK_MINUTES (?3 MAX_FAILS, ?4 the lock in seconds); a locked account gets no row
  // back, so the attempt is refused before its password is checked
  attempt: `UPDATE users SET fails = CASE WHEN fails + 1 >= ?3 THEN 0 ELSE fails + 1 END,
      locked_until = CASE WHEN fails + 1 >= ?3 THEN ?2 + ?4 ELSE locked_until END
    WHERE id = ?1 AND (locked_until IS NULL OR locked_until <= ?2) RETURNING fails, locked_until`,
  // the password was right: the attempts before it no longer count (nor a lock this very attempt set)
  passOk: 'UPDATE users SET fails = 0, locked_until = NULL WHERE id = ?1 AND (fails > 0 OR locked_until IS NOT NULL)',
  setPassword: 'UPDATE users SET pass = ?2, fails = 0, locked_until = NULL WHERE id = ?1',
  // the same password, hashed again with today's settings; only if nobody changed it in the meantime
  rehash: 'UPDATE users SET pass = ?2 WHERE id = ?1 AND pass = ?3',
  byName: 'SELECT id, username, pass, role, expires, disabled, fails, locked_until FROM users WHERE username = ?1',
  admins: "SELECT COUNT(*) AS n FROM users WHERE role = 'admin'",
  create: 'INSERT INTO users (username, pass, role, expires, note, created, trial) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)',
  signIn: 'UPDATE users SET sid = ?2, sid_at = ?3, last_login = ?3, last_ip = ?4, last_ua = ?5, fails = 0, locked_until = NULL WHERE id = ?1',
  // an admin's own list of signed-in devices (see the top of this file)
  adminAdd: 'INSERT OR REPLACE INTO admin_sessions (user_id, hash, at) VALUES (?1, ?2, ?3)',
  // ?1 user, ?2 oldest issue time still valid, ?3 how many to keep: drops the expired and all but the newest ?3
  adminPrune: 'DELETE FROM admin_sessions WHERE user_id = ?1 AND (at <= ?2 OR hash NOT IN (SELECT hash FROM admin_sessions WHERE user_id = ?1 ORDER BY at DESC LIMIT ?3))',
  adminHas: 'SELECT at FROM admin_sessions WHERE user_id = ?1 AND hash = ?2',
  adminDel: 'DELETE FROM admin_sessions WHERE user_id = ?1 AND hash = ?2',
  adminClear: 'DELETE FROM admin_sessions WHERE user_id = ?1',
  signOut: 'UPDATE users SET sid = NULL WHERE id = ?1',
  // a new session for the device the user is on (after an admin changes their own password)
  rotate: 'UPDATE users SET sid = ?2, sid_at = ?3 WHERE id = ?1',
  signOutIf: 'UPDATE users SET sid = NULL WHERE id = ?1 AND sid = ?2',
  logLogin: 'INSERT INTO logins (user_id, t, ip, ua, ok, why) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
  logins: 'SELECT t, ip, ua, ok, why FROM logins WHERE user_id = ?1 ORDER BY t DESC LIMIT 50',
  trimLogins: 'DELETE FROM logins WHERE t < ?1',
  // the account's own copy of its last sign-in IP and browser follows the same 90 days (audit R2); the time stays
  trimLastSeen: 'UPDATE users SET last_ip = NULL, last_ua = NULL WHERE last_login < ?1 AND (last_ip IS NOT NULL OR last_ua IS NOT NULL)',
  remove: ['DELETE FROM logins WHERE user_id = ?1', 'DELETE FROM users WHERE id = ?1'],
  // the admin list: ?1 search pattern ('' = all), ?2 status, ?3 now, ?4 signed-in cutoff, ?5 limit, ?6 offset
  list: `SELECT id, username, role, expires, disabled, note, created, last_login, last_ip, last_ua, locked_until, trial, ref,
      (sid IS NOT NULL AND sid_at > ?4) AS signed_in FROM users ${LIST_WHERE} ORDER BY id DESC LIMIT ?5 OFFSET ?6`,
  count: `SELECT COUNT(*) AS n FROM users ${LIST_WHERE}`,
  stats: `SELECT COUNT(*) AS total,
      COALESCE(SUM(disabled = 0 AND (expires IS NULL OR expires > ?1)), 0) AS active,
      COALESCE(SUM(disabled = 0 AND expires > ?1 AND expires <= ?1 + 604800), 0) AS expiring,
      COALESCE(SUM(disabled = 0 AND expires <= ?1), 0) AS expired,
      COALESCE(SUM(disabled = 1), 0) AS disabled,
      COALESCE(SUM(trial = 1 AND disabled = 0 AND (expires IS NULL OR expires > ?1)), 0) AS trials,
      COALESCE(SUM(sid IS NOT NULL AND sid_at > ?2), 0) AS signed_in FROM users`
};
// a search box's text -> a LIKE pattern that matches it literally anywhere
export function likePattern(q) {
  q = String(q == null ? '' : q).trim().slice(0, 64);
  return q ? '%' + q.replace(/[\\%_]/g, m => '\\' + m) + '%' : '';
}
