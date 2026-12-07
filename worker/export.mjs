// The admin's backup: the accounts and the USDT orders as CSV files that open in Excel or Google Sheets.
// No password hashes and no session data leave the server. A cell that a spreadsheet would read as a formula
// (starting with = + - @, a tab or a carriage return) gets a leading apostrophe, so a note or contact typed by a
// customer can never run as a formula on the admin's computer.

const iso = s => s == null || s === '' ? '' : new Date(s * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

export function cell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
// header + rows -> CSV text with a byte-order mark (Excel then reads it as UTF-8), lines ending in CRLF
export function csv(header, rows) {
  return '﻿' + [header, ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export const SQL = {
  users: 'SELECT id, username, role, expires, disabled, trial, note, created, last_login, last_ip, ref FROM users ORDER BY id',
  orders: `SELECT id, created, kind, username, contact, plan, usd, days, net, amount, received, status, txid, paid_at, access_to, note, ip, ref, ref_pct, ref_disc, credit
    FROM orders ORDER BY created`
};

function status(u, now) {
  if (u.disabled) return 'disabled';
  if (u.expires != null && u.expires <= now) return 'expired';
  return u.trial ? 'trial' : 'active';
}
export function usersCsv(rows, now) {
  return csv(['id', 'username', 'role', 'status', 'access_until', 'trial', 'note', 'created', 'last_sign_in', 'last_ip', 'partner'],
    rows.map(u => [u.id, u.username, u.role, status(u, now), u.expires == null ? 'no expiry' : iso(u.expires), u.trial ? 'yes' : 'no',
      u.note, iso(u.created), iso(u.last_login), u.last_ip, u.ref]));
}
export function ordersCsv(rows) {
  return csv(['created', 'order_id', 'kind', 'username', 'contact', 'plan', 'usd', 'days', 'network', 'amount', 'received', 'status',
    'transaction', 'paid_at', 'access_until', 'note', 'ip', 'partner', 'partner_share_pct', 'discount_pct', 'paid_from_balance'],
    rows.map(o => [iso(o.created), o.id, o.kind, o.username, o.contact, o.plan, o.usd, o.days, o.net === 'trc20' ? 'TRC20' : o.net === 'bep20' ? 'BEP20' : o.net,
      o.amount, o.received, o.status, o.txid, iso(o.paid_at), iso(o.access_to), o.note, o.ip, o.ref, o.ref_pct, o.ref_disc, o.credit]));
}
