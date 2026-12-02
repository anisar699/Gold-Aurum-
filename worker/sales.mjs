// The admin's sales dashboard: money in (USDT received on paid orders, per UTC month), customers, and how free
// trials turn into sales. Read-only queries on the orders, users and trials tables.

const usdt = "CAST(COALESCE(received, amount) AS REAL)";
export const SQL = {
  months: `SELECT strftime('%Y-%m', paid_at, 'unixepoch') AS ym, COUNT(*) AS sales, COALESCE(SUM(${usdt}), 0) AS usdt,
      COALESCE(SUM(kind = 'new'), 0) AS new_accounts, COALESCE(SUM(kind = 'renew'), 0) AS renewals
    FROM orders WHERE status = 'paid' AND paid_at >= ?1 GROUP BY ym`,
  total: `SELECT COUNT(*) AS sales, COALESCE(SUM(${usdt}), 0) AS usdt FROM orders WHERE status = 'paid'`,
  // active accounts that are not trials (the admin's own accounts are not customers)
  customers: "SELECT COUNT(*) AS n FROM users WHERE role = 'user' AND disabled = 0 AND trial = 0 AND (expires IS NULL OR expires > ?1)",
  // free trials started since ?1, and how many of those usernames then paid
  trials: `SELECT COUNT(*) AS started, COALESCE(SUM(EXISTS (SELECT 1 FROM orders o WHERE o.status = 'paid' AND o.username = t.username AND o.paid_at >= t.created)), 0) AS paid
    FROM trials t WHERE t.created > ?1`,
  open: "SELECT COALESCE(SUM(status = 'pending'), 0) AS waiting, COALESCE(SUM(status = 'review'), 0) AS review FROM orders"
};

// "2026-12" for a unix time, and the n months up to it (oldest first)
export const ym = sec => new Date(sec * 1000).toISOString().slice(0, 7);
export function lastMonths(sec, n) {
  const d = new Date(sec * 1000), out = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  return out;
}
const zero = m => ({ ym: m, sales: 0, usdt: 0, new_accounts: 0, renewals: 0 });
const round = x => Math.round(x * 100) / 100;

// the query results -> what the dashboard shows
export function summary(now, monthRows, total, customers, trials, open) {
  const months = lastMonths(now, 6).map(m => { const r = monthRows.find(x => x.ym === m); return r ? { ...r, usdt: round(r.usdt) } : zero(m); });
  return {
    now, months, thisMonth: months[5], lastMonth: months[4],
    total: { sales: total.sales || 0, usdt: round(total.usdt || 0) },
    customers: customers || 0,
    trials30: { started: trials.started || 0, paid: trials.paid || 0, rate: trials.started ? trials.paid / trials.started : null },
    waiting: open.waiting || 0, review: open.review || 0
  };
}
