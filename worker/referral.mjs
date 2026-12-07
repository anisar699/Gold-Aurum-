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
// - A partner can have a discount for their customers (0% unless the owner sets one). It applies to an account's first
//   payment only (a new account, or a free trial turning paid) when the partner's code is in the checkout's code box.
//   Every renewal after that is at the plan's full price, whatever code is typed.
// - Each order records its partner, the partner's share and the discount at the time of the order; its price (usd) is
//   what the customer was asked to pay, and the share is worked out on it. The admin's Partners view adds up the paid
//   orders and records what was paid out to each partner; the money itself is sent by the owner.
// - Refer & Earn members (refer.mjs) are partners tied to their own account (user_id): the same rules, a bonus in a
//   balance on the site instead of payouts, no discount. Their own code never works on their own account.

export const COOKIE = 'aurum_ref';
export const COOKIE_DAYS = 30;
export const PCT_MAX = 90;   // a share or discount above this is refused (a typo such as 300 instead of 30)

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
// a customer discount in percent (0 for none), or null when it is not a valid one
export function cleanDisc(p) {
  if (p == null || p === '') return 0;
  const n = Math.round(Number(p) * 100) / 100;
  return Number.isFinite(n) && n >= 0 && n <= PCT_MAX ? n : null;
}
// a plan's price after a discount, to the cent
export function price(usd, disc) {
  return Math.round(Number(usd) * (100 - (Number(disc) || 0))) / 100;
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
      note TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, discount REAL NOT NULL DEFAULT 0, user_id INTEGER)`,
    `CREATE TABLE IF NOT EXISTS payouts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL, usd REAL NOT NULL, at INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '')`,
    'CREATE INDEX IF NOT EXISTS payouts_code ON payouts (code, at)'
  ],
  // the columns on older tables (a "duplicate column" error means they are there), then their indexes
  migrate: ['ALTER TABLE orders ADD COLUMN ref TEXT', 'ALTER TABLE orders ADD COLUMN ref_pct REAL', 'ALTER TABLE users ADD COLUMN ref TEXT',
    'ALTER TABLE orders ADD COLUMN ref_disc REAL', 'ALTER TABLE partners ADD COLUMN discount REAL NOT NULL DEFAULT 0'],
  indexes: ['CREATE INDEX IF NOT EXISTS orders_ref ON orders (ref, status)', 'CREATE INDEX IF NOT EXISTS users_ref ON users (ref)'],
  active: 'SELECT code, pct, discount, user_id FROM partners WHERE code = ?1 AND active = 1',
  get: 'SELECT code, name, pct, active, note, created, discount FROM partners WHERE code = ?1',
  add: 'INSERT INTO partners (code, name, pct, active, note, created, discount) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6)',
  edit: 'UPDATE partners SET name = ?2, pct = ?3, active = ?4, note = ?5, discount = ?6 WHERE code = ?1',
  // a free trial started from a partner's link: the new account is the partner's (unless it has one already)
  trialRef: 'UPDATE users SET ref = ?2 WHERE username = ?1 AND ref IS NULL',
  // every partner with what they brought: accounts, paid orders, the revenue, the share earned and what was paid out
  list: `SELECT p.code, p.name, p.pct, p.active, p.note, p.created, p.discount,
      (SELECT COUNT(*) FROM users u WHERE u.ref = p.code) AS accounts,
      (SELECT COUNT(*) FROM users u WHERE u.ref = p.code AND u.trial = 1) AS trials,
      (SELECT COUNT(*) FROM orders o WHERE o.ref = p.code AND o.status = 'paid') AS orders,
      (SELECT COALESCE(SUM(o.usd), 0) FROM orders o WHERE o.ref = p.code AND o.status = 'paid') AS revenue,
      (SELECT COALESCE(SUM(o.usd * COALESCE(o.ref_pct, 0) / 100.0), 0) FROM orders o WHERE o.ref = p.code AND o.status = 'paid') AS earned,
      (SELECT COALESCE(SUM(y.usd), 0) FROM payouts y WHERE y.code = p.code) AS paid
    FROM partners p WHERE p.user_id IS NULL ORDER BY p.active DESC, p.created DESC`,
  // one partner's paid orders and payouts, newest first
  orders: `SELECT id, kind, username, plan, usd, ref_pct, ref_disc, paid_at FROM orders WHERE ref = ?1 AND status = 'paid' ORDER BY paid_at DESC LIMIT 200`,
  payouts: 'SELECT id, usd, at, note FROM payouts WHERE code = ?1 ORDER BY at DESC, id DESC LIMIT 200',
  payout: 'INSERT INTO payouts (code, usd, at, note) VALUES (?1, ?2, ?3, ?4)',
  // a payout recorded by mistake
  unpay: 'DELETE FROM payouts WHERE id = ?1 AND code = ?2'
};

// a list row as the admin page shows it (amounts in USD to the cent, what is still owed)
export function partnerRow(r) {
  const earned = money(r.earned), paid = money(r.paid);
  return { code: r.code, name: r.name, pct: r.pct, discount: r.discount || 0, active: !!r.active, note: r.note || '', created: r.created,
    accounts: r.accounts || 0, trials: r.trials || 0, orders: r.orders || 0, revenue: money(r.revenue), earned, paid, owed: money(earned - paid) };
}

// the partner an order counts for, their share and the customer's discount. user: the account renewed ({ ref, trial }),
// or null for a new one; typed: the code in the checkout's box ('' for none).
// - An account that has a partner keeps it (an inactive partner earns nothing more, but the order still shows as
//   theirs); a paying account without one stays without; otherwise the active partner whose code was typed.
// - The discount: only on the account's first payment (a new account, or a trial turning paid), only when that
//   partner's own code is in the box, and only while the partner is active. A renewal of a paying account is at the
//   full price.
// - A Refer & Earn member's own code on their own account (user.id) is refused: nobody earns from their own payments.
// Returns { ref, pct, disc } (ref and pct null for none, disc 0 for none) or { error } for a typed code that names no
// active partner, or is the account's own.
export const OWN_CODE = 'That is your own referral code: it cannot be used on your own account. Leave the box empty.';
export async function forOrder(db, user, typed) {
  const first = !user || !!user.trial, p = typed ? await db.prepare(SQL.active).bind(typed).first() : null;
  if (p && user && p.user_id != null && p.user_id === user.id) return { error: OWN_CODE };
  if (user && user.ref) {
    const q = await db.prepare(SQL.get).bind(user.ref).first(), on = !!(q && q.active);
    return { ref: user.ref, pct: on ? q.pct : 0, disc: on && first && typed === user.ref ? q.discount || 0 : 0 };
  }
  if (!typed || !first) return { ref: null, pct: null, disc: 0 };
  return p ? { ref: p.code, pct: p.pct, disc: p.discount || 0 } : { error: 'That referral code is not recognised. Check it, or leave the box empty.' };
}
