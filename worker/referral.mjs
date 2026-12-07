// Partners: group owners and educators who bring customers. Each has a code (e.g. GOLDPRO) and a share of every
// payment from the customers they brought, for as long as those customers stay subscribed.
//
// - A visitor arrives by a partner's link: /r/GOLDPRO, or any page with ?ref=GOLDPRO. An active partner's code is kept
//   in a cookie for COOKIE_DAYS (the last link followed wins). The checkout fills it in, where the customer can change
//   or clear it, and a free trial started meanwhile records it on the trial account.
// - A customer belongs to the first partner their account got: at the free trial, or at the purchase that made the
//   account (or turned its trial into a paid one). Every later renewal of that account counts for the same partner,
//   whatever code is typed then. An account that was already a paying customer without a partner stays without one:
//   a code typed at its renewal is not used (the partner did not bring that customer).
// - Each order records its partner and the partner's share at the time of the order. The admin's Partners view adds up
//   the paid orders and records what was paid out to each partner; the money itself is sent by the owner.

export const COOKIE = 'aurum_ref';
export const COOKIE_DAYS = 30;
export const PCT_MAX = 90;   // a share above this is refused (a typo such as 300 instead of 30)

// a code as stored: 3–20 letters, digits, dash or underscore, upper case; '' when it is not one
export function cleanCode(c) {
  c = String(c == null ? '' : c).trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9_-]{2,19}$/.test(c) ? c : '';
}
// the code kept in the visitor's cookie ('' when none)
export function fromCookie(header) {
  const m = new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]*)').exec(String(header || ''));
  return m ? cleanCode(decodeURIComponent(m[1])) : '';
}
// the Set-Cookie header that keeps a code. Readable by the checkout page (not HttpOnly): it only names a partner.
export function cookie(code, secure) {
  return COOKIE + '=' + code + '; Max-Age=' + COOKIE_DAYS * 86400 + '; Path=/; SameSite=Lax' + (secure ? '; Secure' : '');
}
// a partner's share in percent, or null when it is not a valid one
export function cleanPct(p) {
  const n = Math.round(Number(p) * 100) / 100;
  return Number.isFinite(n) && n > 0 && n <= PCT_MAX ? n : null;
}
// a payout in USD, or null when it is not a valid amount
export function cleanUsd(v) {
  const n = Math.round(Number(v) * 100) / 100;
  return Number.isFinite(n) && n > 0 && n < 1e7 ? n : null;
}
const money = v => Math.round((Number(v) || 0) * 100) / 100;

export const SQL = {
  schema: [
    `CREATE TABLE IF NOT EXISTS partners (
      code TEXT PRIMARY KEY, name TEXT NOT NULL, pct REAL NOT NULL, active INTEGER NOT NULL DEFAULT 1,
      note TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS payouts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL, usd REAL NOT NULL, at INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '')`,
    'CREATE INDEX IF NOT EXISTS payouts_code ON payouts (code, at)'
  ],
  // the columns on older tables (a "duplicate column" error means they are there), then their indexes
  migrate: ['ALTER TABLE orders ADD COLUMN ref TEXT', 'ALTER TABLE orders ADD COLUMN ref_pct REAL', 'ALTER TABLE users ADD COLUMN ref TEXT'],
  indexes: ['CREATE INDEX IF NOT EXISTS orders_ref ON orders (ref, status)', 'CREATE INDEX IF NOT EXISTS users_ref ON users (ref)'],
  active: 'SELECT code, pct FROM partners WHERE code = ?1 AND active = 1',
  get: 'SELECT code, name, pct, active, note, created FROM partners WHERE code = ?1',
  add: 'INSERT INTO partners (code, name, pct, active, note, created) VALUES (?1, ?2, ?3, 1, ?4, ?5)',
  edit: 'UPDATE partners SET name = ?2, pct = ?3, active = ?4, note = ?5 WHERE code = ?1',
  // a free trial started from a partner's link: the new account is the partner's (unless it has one already)
  trialRef: 'UPDATE users SET ref = ?2 WHERE username = ?1 AND ref IS NULL',
  // every partner with what they brought: accounts, paid orders, the revenue, the share earned and what was paid out
  list: `SELECT p.code, p.name, p.pct, p.active, p.note, p.created,
      (SELECT COUNT(*) FROM users u WHERE u.ref = p.code) AS accounts,
      (SELECT COUNT(*) FROM users u WHERE u.ref = p.code AND u.trial = 1) AS trials,
      (SELECT COUNT(*) FROM orders o WHERE o.ref = p.code AND o.status = 'paid') AS orders,
      (SELECT COALESCE(SUM(o.usd), 0) FROM orders o WHERE o.ref = p.code AND o.status = 'paid') AS revenue,
      (SELECT COALESCE(SUM(o.usd * COALESCE(o.ref_pct, 0) / 100.0), 0) FROM orders o WHERE o.ref = p.code AND o.status = 'paid') AS earned,
      (SELECT COALESCE(SUM(y.usd), 0) FROM payouts y WHERE y.code = p.code) AS paid
    FROM partners p ORDER BY p.active DESC, p.created DESC`,
  // one partner's paid orders and payouts, newest first
  orders: `SELECT id, kind, username, plan, usd, ref_pct, paid_at FROM orders WHERE ref = ?1 AND status = 'paid' ORDER BY paid_at DESC LIMIT 200`,
  payouts: 'SELECT id, usd, at, note FROM payouts WHERE code = ?1 ORDER BY at DESC, id DESC LIMIT 200',
  payout: 'INSERT INTO payouts (code, usd, at, note) VALUES (?1, ?2, ?3, ?4)',
  // a payout recorded by mistake
  unpay: 'DELETE FROM payouts WHERE id = ?1 AND code = ?2'
};

// a list row as the admin page shows it (amounts in USD to the cent, what is still owed)
export function partnerRow(r) {
  const earned = money(r.earned), paid = money(r.paid);
  return { code: r.code, name: r.name, pct: r.pct, active: !!r.active, note: r.note || '', created: r.created,
    accounts: r.accounts || 0, trials: r.trials || 0, orders: r.orders || 0, revenue: money(r.revenue), earned, paid, owed: money(earned - paid) };
}

// the partner an order counts for, and its share. user: the account renewed ({ ref, trial }), or null for a new one.
// An account that has a partner keeps it (an inactive partner earns nothing more, but the order still shows as
// theirs); a paying account without one stays without; otherwise the active partner whose code was typed or followed.
// Returns { ref, pct } (both null for none) or { error } for a typed code that names no active partner.
export async function forOrder(db, user, typed) {
  if (user && user.ref) {
    const p = await db.prepare(SQL.get).bind(user.ref).first();
    return { ref: user.ref, pct: p && p.active ? p.pct : 0 };
  }
  if (!typed || (user && !user.trial)) return { ref: null, pct: null };
  const p = await db.prepare(SQL.active).bind(typed).first();
  return p ? { ref: p.code, pct: p.pct } : { error: 'That referral code is not recognised. Check it, or leave the box empty.' };
}
