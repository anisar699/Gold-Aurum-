// Refer & Earn: any customer can join and get their own referral link. Each payment a customer they brought makes
// earns them a bonus (20% unless the owner changes it) in a balance on the site. The balance pays for their own plan,
// in full or in part, or is withdrawn in USDT once it reaches the minimum (20 USDT unless the owner changes it).
//
// - A member is a partner (referral.mjs) tied to their account: the same code, link, cookie and attribution rules. The
//   customer they bring is theirs for good, and every later payment from that account earns the member the bonus at
//   the rate of its time. Member codes give the new customer no discount.
// - A bonus counts only once the order is paid (the payment confirmed on the chain, or approved by the owner), on the
//   USDT the customer paid (never on the part paid from a balance, so balances cannot feed each other). It is on hold
//   for HOLD_HOURS after the payment, then joins the balance that can be spent or withdrawn.
// - A member's own code never works on their own account. A new account made with it (another browser or device)
//   counts like any customer's: it brings a real payment.
// - The balance is worked out from the records each time, never stored: bonuses ready, less what orders took from it
//   (open, being checked or paid; an order that expires or is cancelled gives it back) and withdrawals (asked or
//   paid; a rejected one gives it back). Spending and withdrawing check it in the same statement that writes, so two
//   requests at the same moment cannot spend the same money.
// - Withdrawals are sent by the owner by hand: the member asks (one request at a time, at least the minimum, to a
//   USDT address), the owner sends it and marks it paid, or rejects it with a reason.
// - The owner can switch a member off (fraud): their code stops working, later payments earn nothing and the balance
//   can be neither spent nor withdrawn until they are switched back on.

export const HOLD_HOURS = 24;
export const DEFAULTS = { on: true, pct: 20, min: 20 };
const cents = v => Math.round((Number(v) || 0) * 100);
const usd = c => Math.round(Number(c) || 0) / 100;

// the program's settings from the admin, or { error }
export function cleanSettings(b) {
  if (!b || typeof b !== 'object') return { error: 'Bad settings' };
  const pct = Math.round(Number(b.pct) * 100) / 100, min = Math.round(Number(b.min) * 100) / 100;
  if (!(Number.isFinite(pct) && pct > 0 && pct <= 50)) return { error: 'Bonus: a percent above 0 and up to 50' };
  if (!(Number.isFinite(min) && min >= 1 && min <= 10000)) return { error: 'Minimum withdrawal: 1 to 10000 USDT' };
  return { value: { on: b.on !== false, pct, min } };
}
export function parseSettings(text) {
  try { const r = cleanSettings(JSON.parse(text)); return r.value || { ...DEFAULTS }; } catch { return { ...DEFAULTS }; }
}

// a member's code from their username (letters and digits, upper case); n: a number added when that code is taken
export function codeFor(username, n) {
  let c = String(username || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').replace(/^[_-]+/, '').slice(0, 14);
  if (c.length < 3) c = (c + 'REF').slice(0, 14);
  return n ? c + n : c;
}

// USD to the cent, at least the minimum and at most what is there; null when not a valid amount
export function cleanAmount(v) {
  const n = Math.round(Number(v) * 100) / 100;
  return Number.isFinite(n) && n > 0 && n < 1e6 ? n : null;
}

// how much of a plan's price a balance pays: all of it when it can, otherwise what there is (whole cents), leaving at
// least 1 USDT to pay on the chain (a smaller transfer costs more in network fees than it is worth)
export function creditFor(price, available) {
  const p = cents(price), a = Math.max(0, cents(available));
  if (a >= p) return usd(p);
  if (a > 0 && p - a >= 100) return usd(a);
  return a > 0 && p > 100 ? usd(p - 100) : 0;
}

// the balance in cents of member ?U, with bonuses ready when paid at or before ?R: the same expression is used by every
// statement that spends it, so the check and the write are one step
// (its own table names: it sits inside queries that name partners p and orders o)
const ready = (u, r) => `(SELECT COALESCE(SUM(ROUND(ro.usd * COALESCE(ro.ref_pct, 0))), 0) FROM orders ro JOIN partners rp ON rp.code = ro.ref
    WHERE rp.user_id = ${u} AND ro.status = 'paid' AND ro.paid_at <= ${r})`;
const spent = u => `(SELECT COALESCE(SUM(ROUND(so.credit * 100)), 0) FROM orders so WHERE so.credit_user = ${u} AND so.status IN ('pending', 'paying', 'review', 'paid'))`;
const out = u => `(SELECT COALESCE(SUM(ROUND(ow.usd * 100)), 0) FROM withdrawals ow WHERE ow.user_id = ${u} AND ow.status IN ('pending', 'paid'))`;
export const AVAIL = (u, r) => `(${ready(u, r)} - ${spent(u)} - ${out(u)})`;
const activeMember = u => `EXISTS (SELECT 1 FROM partners am WHERE am.user_id = ${u} AND am.active = 1)`;
// the condition an order paying ?C from member ?U's balance must meet (bonuses ready at ?R): ?C null or 0, no balance used
export const CREDIT_OK = (c, u, r) => `(COALESCE(${c}, 0) = 0 OR (${activeMember(u)} AND ${AVAIL(u, r)} >= ROUND(${c} * 100)))`;

export const SQL = {
  schema: [
    `CREATE TABLE IF NOT EXISTS withdrawals (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, usd REAL NOT NULL, net TEXT NOT NULL, address TEXT NOT NULL,
      status TEXT NOT NULL, at INTEGER NOT NULL, done_at INTEGER, note TEXT NOT NULL DEFAULT '')`,
    'CREATE INDEX IF NOT EXISTS withdrawals_user ON withdrawals (user_id, status)',
    'CREATE INDEX IF NOT EXISTS withdrawals_status ON withdrawals (status, at)'
  ],
  // columns on older tables ("duplicate column" means they are there), then their indexes
  migrate: ['ALTER TABLE partners ADD COLUMN user_id INTEGER', 'ALTER TABLE orders ADD COLUMN credit REAL', 'ALTER TABLE orders ADD COLUMN credit_user INTEGER'],
  indexes: ['CREATE UNIQUE INDEX IF NOT EXISTS partners_user ON partners (user_id) WHERE user_id IS NOT NULL',
    'CREATE INDEX IF NOT EXISTS orders_credit ON orders (credit_user, status)'],
  // ?1 member account, ?2 bonuses paid at or before this are ready (now - HOLD_HOURS)
  me: `SELECT p.code, p.active, p.pct, p.created,
      (SELECT COUNT(*) FROM users u WHERE u.ref = p.code) AS joined,
      (SELECT COUNT(DISTINCT o.username) FROM orders o WHERE o.ref = p.code AND o.status = 'paid' AND o.usd > 0) AS buyers,
      (SELECT COUNT(*) FROM orders o WHERE o.ref = p.code AND o.status = 'paid' AND o.usd > 0) AS orders,
      ${ready('p.user_id', '?2')} AS ready_c,
      (SELECT COALESCE(SUM(ROUND(o.usd * COALESCE(o.ref_pct, 0))), 0) FROM orders o WHERE o.ref = p.code AND o.status = 'paid' AND o.paid_at > ?2) AS held_c,
      (SELECT MIN(o.paid_at) FROM orders o WHERE o.ref = p.code AND o.status = 'paid' AND o.paid_at > ?2 AND o.usd * COALESCE(o.ref_pct, 0) > 0) AS next_at,
      ${spent('p.user_id')} AS spent_c, ${out('p.user_id')} AS out_c
    FROM partners p WHERE p.user_id = ?1`,
  // the member's bonuses, newest first (the customer's name shortened on their page)
  bonuses: `SELECT o.id, o.username, o.kind, o.plan, o.usd, o.ref_pct, o.paid_at FROM orders o JOIN partners p ON p.code = o.ref
    WHERE p.user_id = ?1 AND o.status = 'paid' AND o.usd > 0 ORDER BY o.paid_at DESC LIMIT 100`,
  withdrawals: 'SELECT id, usd, net, address, status, at, done_at, note FROM withdrawals WHERE user_id = ?1 ORDER BY at DESC, id DESC LIMIT 50',
  // what the balance paid for, newest first
  spends: `SELECT id, plan, credit, status, created FROM orders WHERE credit_user = ?1 AND credit > 0 AND status IN ('pending', 'paying', 'review', 'paid')
    ORDER BY created DESC LIMIT 50`,
  join: "INSERT INTO partners (code, name, pct, active, note, created, discount, user_id) VALUES (?1, ?2, ?3, 1, 'Refer & Earn member', ?4, 0, ?5)",
  codeTaken: 'SELECT 1 FROM partners WHERE code = ?1',
  member: 'SELECT code, active, pct FROM partners WHERE user_id = ?1',
  // the balance of member ?1 (bonuses ready when paid at or before ?2), in cents
  avail: `SELECT ${AVAIL('?1', '?2')} AS c`,
  // a withdrawal: written only while there is no other one waiting, the member is on and the balance covers it
  // (?1 member, ?2 USD, ?3 network, ?4 address, ?5 now, ?6 bonuses ready when paid at or before this)
  withdraw: `INSERT INTO withdrawals (user_id, usd, net, address, status, at) SELECT ?1, ?2, ?3, ?4, 'pending', ?5
    WHERE NOT EXISTS (SELECT 1 FROM withdrawals WHERE user_id = ?1 AND status = 'pending') AND ${activeMember('?1')} AND ${AVAIL('?1', '?6')} >= ROUND(?2 * 100)`,
  // a renewal paid in full from the balance: written as an order being applied, only when the balance covers it
  // (?1 id, ?2 username, ?3 plan, ?4 days, ?5 now, ?6 ip, ?7 USD, ?8 member, ?9 ready cutoff)
  creditOrder: `INSERT INTO orders (id, kind, username, pass, contact, plan, usd, days, net, address, amount, block, status, created, ip, credit, credit_user, paid_at, received)
    SELECT ?1, 'renew', ?2, NULL, '', ?3, 0, ?4, 'balance', '', '0', NULL, 'paying', ?5, ?6, ?7, ?8, ?5, '0'
    WHERE ${activeMember('?8')} AND ${AVAIL('?8', '?9')} >= ROUND(?7 * 100)`,
  // the admin's view: every member with their numbers (?1 ready cutoff)
  list: `SELECT p.code, p.active, p.pct, p.created, p.user_id, u.username, u.disabled,
      (SELECT COUNT(*) FROM users x WHERE x.ref = p.code) AS joined,
      (SELECT COUNT(*) FROM orders o WHERE o.ref = p.code AND o.status = 'paid' AND o.usd > 0) AS orders,
      (SELECT COALESCE(SUM(ROUND(o.usd * COALESCE(o.ref_pct, 0))), 0) FROM orders o WHERE o.ref = p.code AND o.status = 'paid') AS earned_c,
      (SELECT COALESCE(SUM(ROUND(o.usd * COALESCE(o.ref_pct, 0))), 0) FROM orders o WHERE o.ref = p.code AND o.status = 'paid' AND o.paid_at > ?1) AS held_c,
      ${spent('p.user_id')} AS spent_c, ${out('p.user_id')} AS out_c
    FROM partners p LEFT JOIN users u ON u.id = p.user_id WHERE p.user_id IS NOT NULL ORDER BY earned_c DESC, p.created DESC LIMIT 500`,
  requests: `SELECT w.id, w.user_id, u.username, p.code, w.usd, w.net, w.address, w.status, w.at, w.done_at, w.note FROM withdrawals w
    LEFT JOIN users u ON u.id = w.user_id LEFT JOIN partners p ON p.user_id = w.user_id
    ORDER BY (w.status = 'pending') DESC, w.at DESC LIMIT 200`,
  withdrawal: 'SELECT * FROM withdrawals WHERE id = ?1',
  markPaid: "UPDATE withdrawals SET status = 'paid', done_at = ?2, note = ?3 WHERE id = ?1 AND status = 'pending'",
  reject: "UPDATE withdrawals SET status = 'rejected', done_at = ?2, note = ?3 WHERE id = ?1 AND status = 'pending'",
  setActive: 'UPDATE partners SET active = ?2 WHERE user_id = ?1',
  // a new bonus rate for every member (each paid order keeps the rate it was made with)
  setPct: 'UPDATE partners SET pct = ?1 WHERE user_id IS NOT NULL',
  // a bonus taken back by the owner (a refund, a payment found wrong): the order stays the member's, at 0%
  unbonus: 'UPDATE orders SET ref_pct = 0 WHERE id = ?1 AND ref = (SELECT code FROM partners WHERE user_id = ?2)'
};

// a member's numbers as their page shows them: what they brought, the bonus on hold, the balance, spent and withdrawn
export function summary(r, settings, now) {
  if (!r) return null;
  const readyC = Number(r.ready_c) || 0, spentC = Number(r.spent_c) || 0, outC = Number(r.out_c) || 0, available = readyC - spentC - outC;
  return { code: r.code, active: !!r.active, pct: r.pct, joined: r.joined || 0, buyers: r.buyers || 0, orders: r.orders || 0,
    held: usd(r.held_c), available: usd(Math.max(0, available)), spent: usd(spentC), withdrawn: usd(outC), earned: usd(readyC + (Number(r.held_c) || 0)),
    nextReady: r.next_at ? r.next_at + HOLD_HOURS * 3600 : null, min: settings.min, canWithdraw: !!r.active && available >= cents(settings.min) };
}
export function memberRow(r) {
  const earned = Number(r.earned_c) || 0, held = Number(r.held_c) || 0, spentC = Number(r.spent_c) || 0, outC = Number(r.out_c) || 0;
  return { code: r.code, active: !!r.active, pct: r.pct, created: r.created, userId: r.user_id, username: r.username || '(deleted account)', disabled: !!r.disabled,
    joined: r.joined || 0, orders: r.orders || 0, earned: usd(earned), held: usd(held), spent: usd(spentC), withdrawn: usd(outC),
    available: usd(earned - held - spentC - outC) };
}
// a customer's name on the member's page: enough to recognise a friend, not the whole username
export function shortName(u) {
  u = String(u || '');
  return u.length <= 3 ? u[0] + '**' : u.slice(0, 3) + '*'.repeat(Math.min(5, u.length - 3));
}
