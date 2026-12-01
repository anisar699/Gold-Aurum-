// USDT payments (TRC20 on Tron, BEP20 on BNB Smart Chain) straight to the admin's own wallet addresses, verified on
// the blockchain, with the account created (or renewed) automatically.
//
// - An order asks for the plan's price plus a unique fraction of a cent (e.g. 10.0347 USDT), so an incoming transfer
//   of exactly that amount identifies the order. Orders are open 60 minutes.
// - Tron: TronGrid's list of confirmed USDT transfers to the address. BNB Smart Chain: Transfer logs of the USDT
//   contract to the address (eth_getLogs on a public RPC), at least 15 blocks deep. No keys: only public data.
// - If an exchange took its fee from the amount (or the transfer was not seen in time), the customer pastes the
//   transaction ID: it must pay our address in USDT after the order was made, be unused, and pay at least the plan's
//   price; otherwise the order goes to the admin for review.
// - The site never holds a private key: it can see payments arriving, it cannot move money.
// The addresses must be non-custodial wallets (e.g. Binance Web3 Wallet): a transfer between two exchange accounts
// can be settled inside the exchange and never appear on the chain.

export const NETS = {
  trc20: { label: 'USDT · TRC20 (Tron)', short: 'TRC20', decimals: 6, token: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', explorer: 'https://tronscan.org/#/transaction/' },
  bep20: { label: 'USDT · BEP20 (BNB Smart Chain)', short: 'BEP20', decimals: 18, token: '0x55d398326f99059ff775485246999027b3197955', explorer: 'https://bscscan.com/tx/' }
};
export const ORDER_MINUTES = 60;        // an order is open this long
export const GRACE_MINUTES = 15;        // and still scanned this much longer (confirmations, the next cron run)
export const TXID_HOURS = 24;           // a transaction ID can be pasted this long after the order was made
export const BSC_CONFIRMATIONS = 15;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// ---------------------------------------------------------------- addresses and amounts --------------------
export function validAddress(net, a) {
  a = String(a || '').trim();
  if (net === 'trc20') return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a);
  if (net === 'bep20') return /^0x[0-9a-fA-F]{40}$/.test(a);
  return false;
}
// a Tron address's own checksum (base58check), so a mistyped address is caught before money is sent to it
export async function tronChecksumOk(a) {
  if (!validAddress('trc20', a)) return false;
  let n = 0n;
  for (const ch of a) n = n * 58n + BigInt(B58.indexOf(ch));
  const bytes = []; while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  if (bytes.length !== 25 || bytes[0] !== 0x41) return false;
  const body = new Uint8Array(bytes.slice(0, 21));
  const h1 = new Uint8Array(await crypto.subtle.digest('SHA-256', body)), h2 = new Uint8Array(await crypto.subtle.digest('SHA-256', h1));
  return h2[0] === bytes[21] && h2[1] === bytes[22] && h2[2] === bytes[23] && h2[3] === bytes[24];
}
export function validTxid(net, t) {
  t = String(t || '').trim();
  return net === 'trc20' ? /^[0-9a-fA-F]{64}$/.test(t) : /^0x[0-9a-fA-F]{64}$/.test(t);
}
// the plan's price plus k ten-thousandths (k 1..999: under 10 cents), as text with 4 decimals
export function amountFor(usd, k) { return ((Math.round(usd * 100) * 100 + k) / 10000).toFixed(4); }
export function pickAmount(usd, taken, rnd = Math.random) {
  for (let i = 0; i < 2000; i++) { const a = amountFor(usd, 1 + Math.floor(rnd() * 999)); if (!taken.has(a)) return a; }
  return null;
}
// "10.0347" -> base units of the token (BigInt)
export function toUnits(text, decimals) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(text).trim());
  if (!m) throw new Error('bad amount ' + text);
  const frac = (m[2] || '').padEnd(decimals, '0');
  if (frac.length > decimals) throw new Error('too many decimals');
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac || '0');
}
export function fromUnits(u, decimals) {
  u = BigInt(u); const d = 10n ** BigInt(decimals), i = u / d, f = (u % d).toString().padStart(decimals, '0').replace(/0+$/, '');
  return i.toString() + (f ? '.' + f.slice(0, 6) : '');
}

// ---------------------------------------------------------------- chain data -------------------------------
// TronGrid's TRC20 transfer list -> [{ txid, units, ts }] of USDT into `addr`
export function parseTron(json, addr) {
  const rows = json && Array.isArray(json.data) ? json.data : [];
  return rows.filter(r => r && r.to === addr && r.type === 'Transfer' && r.token_info && r.token_info.address === NETS.trc20.token && /^\d+$/.test(String(r.value)))
    .map(r => ({ txid: String(r.transaction_id).toLowerCase(), units: BigInt(r.value), ts: Math.floor(r.block_timestamp / 1000) }));
}
const pad32 = addr => '0x' + '0'.repeat(24) + addr.slice(2).toLowerCase();
// eth_getLogs (or a receipt's logs) -> [{ txid, units, block }] of USDT into `addr`
export function parseBscLogs(logs, addr) {
  const to = pad32(addr);
  return (Array.isArray(logs) ? logs : []).filter(l => l && String(l.address).toLowerCase() === NETS.bep20.token && Array.isArray(l.topics) &&
    String(l.topics[0]).toLowerCase() === TRANSFER && String(l.topics[2]).toLowerCase() === to && /^0x[0-9a-fA-F]*$/.test(l.data))
    .map(l => ({ txid: String(l.transactionHash).toLowerCase(), units: BigInt(l.data === '0x' ? 0 : l.data), block: parseInt(l.blockNumber, 16) }));
}
// orders waiting for a payment + transfers seen -> [{ order, tx }]; each transfer pays one order, only one made
// before it arrived, never a transfer already used
export function matchOrders(orders, transfers, used) {
  const out = [], taken = new Set(used || []);
  for (const o of orders) {
    const want = toUnits(o.amount, NETS[o.net].decimals);
    const tx = transfers.find(t => !taken.has(t.txid) && t.units === want && (t.ts != null ? t.ts >= o.created - 120 : t.block >= (o.block || 0) - 5));
    if (tx) { taken.add(tx.txid); out.push({ order: o, tx }); }
  }
  return out;
}
// a payment found by transaction ID that brings exactly another order's unique amount (made after that order) belongs
// to that order, not to the one it was pasted into: anyone can see transfers to our address on the chain, and must not
// claim someone else's payment for their own order
export function exactOwner(orders, p) {
  return orders.find(o => toUnits(o.amount, NETS[o.net].decimals) === p.units &&
    (p.ts != null ? p.ts >= o.created - 120 : p.block != null && p.block >= (o.block || 0) - 5)) || null;
}

const TIMEOUT = 8000;
async function getJson(url, init) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
export function chainConfig(env) {
  return {
    tron: (env.TRON_API || 'https://api.trongrid.io').replace(/\/$/, ''),
    tronKey: env.TRONGRID_KEY || '',
    bsc: String(env.BSC_RPC || 'https://bsc-rpc.publicnode.com,https://bsc-dataseed.bnbchain.org').split(',').map(s => s.trim()).filter(Boolean)
  };
}
export async function tronTransfers(cfg, addr, minTs) {
  const u = `${cfg.tron}/v1/accounts/${addr}/transactions/trc20?only_to=true&only_confirmed=true&limit=200&contract_address=${NETS.trc20.token}&min_timestamp=${Math.max(0, minTs) * 1000}`;
  return parseTron(await getJson(u, { headers: cfg.tronKey ? { 'TRON-PRO-API-KEY': cfg.tronKey } : {} }), addr);
}
async function rpc(cfg, method, params) {
  let last;
  for (const url of cfg.bsc) {
    try {
      const j = await getJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      if (j.error) throw new Error(j.error.message || 'rpc error');
      return j.result;
    } catch (e) { last = e; }
  }
  throw last || new Error('no BSC RPC');
}
export const bscBlock = async cfg => parseInt(await rpc(cfg, 'eth_blockNumber', []), 16);
export async function bscTransfers(cfg, addr, fromBlock) {
  const latest = await bscBlock(cfg), to = latest - BSC_CONFIRMATIONS;
  if (to < fromBlock) return { latest, transfers: [] };
  const logs = await rpc(cfg, 'eth_getLogs', [{ fromBlock: '0x' + fromBlock.toString(16), toBlock: '0x' + to.toString(16), address: NETS.bep20.token, topics: [TRANSFER, null, pad32(addr)] }]);
  return { latest, transfers: parseBscLogs(logs, addr) };
}
// one transaction by its ID: what it paid into `addr` (0n if nothing), and whether it is final
export async function txPayment(cfg, net, addr, txid, sinceTs) {
  if (net === 'trc20') {
    const all = await tronTransfers(cfg, addr, sinceTs);
    const mine = all.filter(t => t.txid === txid.toLowerCase());
    return { found: mine.length > 0, units: mine.reduce((a, t) => a + t.units, 0n), final: true, ts: mine.length ? mine[0].ts : null };
  }
  const rc = await rpc(cfg, 'eth_getTransactionReceipt', [txid]);
  if (!rc) return { found: false, units: 0n, final: false };
  if (rc.status !== '0x1') return { found: true, units: 0n, final: true, failed: true };
  const mine = parseBscLogs(rc.logs, addr), block = parseInt(rc.blockNumber, 16), latest = await bscBlock(cfg);
  return { found: mine.length > 0, units: mine.reduce((a, t) => a + t.units, 0n), final: latest - block >= BSC_CONFIRMATIONS, block };
}

// ---------------------------------------------------------------- orders -----------------------------------
export const SQL = {
  schema: [
    `CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, username TEXT NOT NULL COLLATE NOCASE, pass TEXT, contact TEXT NOT NULL DEFAULT '',
      plan TEXT NOT NULL, usd REAL NOT NULL, days INTEGER NOT NULL, net TEXT NOT NULL, address TEXT NOT NULL, amount TEXT NOT NULL,
      block INTEGER, status TEXT NOT NULL, created INTEGER NOT NULL, txid TEXT UNIQUE, received TEXT, paid_at INTEGER,
      user_id INTEGER, access_to INTEGER, note TEXT NOT NULL DEFAULT '', ip TEXT)`,
    'CREATE INDEX IF NOT EXISTS orders_status ON orders (status, net, created)'
  ],
  create: `INSERT INTO orders (id, kind, username, pass, contact, plan, usd, days, net, address, amount, block, status, created, ip)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'pending', ?13, ?14)`,
  get: 'SELECT * FROM orders WHERE id = ?1',
  // amounts still in use on a network (open orders and the last day's: a late payment must not match a new order)
  amounts: 'SELECT amount FROM orders WHERE net = ?1 AND created > ?2',
  // a new account's name is held by its open order, and by one being applied or waiting for the admin's check
  reserved: "SELECT 1 FROM orders WHERE username = ?1 AND kind = 'new' AND (status IN ('paying', 'review') OR (status = 'pending' AND created > ?2)) LIMIT 1",
  // the other orders on the same address that a payment could belong to (amounts are unique for 25 hours)
  others: "SELECT * FROM orders WHERE net = ?1 AND address = ?2 AND id != ?3 AND status IN ('pending', 'expired') AND created > ?4",
  open: "SELECT * FROM orders WHERE status = 'pending' AND net = ?1 AND created > ?2 ORDER BY created",
  usedTx: 'SELECT txid FROM orders WHERE txid IS NOT NULL AND net = ?1 AND created > ?2',
  // the one step that decides an order: only a pending (or expired) order is claimed, so a payment is applied once
  claim: "UPDATE orders SET status = 'paying', txid = ?2, received = ?3, paid_at = ?4 WHERE id = ?1 AND status IN ('pending', 'expired', 'review')",
  // the password hash is needed until the account exists (an order the admin checks keeps it for the approval)
  done: "UPDATE orders SET status = ?2, user_id = ?3, access_to = ?4, note = ?5, pass = CASE WHEN ?2 = 'paid' THEN NULL ELSE pass END WHERE id = ?1",
  expire: "UPDATE orders SET status = 'expired' WHERE status = 'pending' AND created <= ?1",
  // an order left half-applied (the database failed in between) goes to the admin's check instead of staying stuck
  unstick: "UPDATE orders SET status = 'review', note = 'interrupted while applying the payment: check the account before approving' WHERE id = ?1 AND status = 'paying' AND (paid_at IS NULL OR paid_at < ?2)",
  pendingCount: "SELECT COUNT(*) AS n FROM orders WHERE status = 'pending'",
  list: `SELECT id, kind, username, contact, plan, usd, days, net, amount, status, created, txid, received, paid_at, access_to, note
    FROM orders WHERE (?1 = 'all' OR status = ?1) ORDER BY created DESC LIMIT ?2 OFFSET ?3`
};

// what the customer's page may see of an order (no password hash, no address of the customer)
export function publicOrder(o, now) {
  const n = NETS[o.net];
  return { id: o.id, kind: o.kind, username: o.username, plan: o.plan, usd: o.usd, days: o.days, net: o.net, netLabel: n.label, address: o.address,
    amount: o.amount, status: o.status === 'paying' ? 'pending' : o.status, created: o.created, closes: o.created + ORDER_MINUTES * 60, now,
    txid: o.txid || null, explorer: o.txid ? n.explorer + o.txid : null, received: o.received || null, accessTo: o.access_to || null,
    txidUntil: o.created + TXID_HOURS * 3600 };
}

// apply a payment to its order: a new account (with the password the customer chose) or a renewal. Returns the
// order's final status. `A` is the accounts module (worker/auth.mjs).
export async function fulfil(db, A, o, tx, now, opts = {}) {
  const n = NETS[o.net], received = fromUnits(tx.units, n.decimals);
  const c = await db.prepare(SQL.claim).bind(o.id, tx.txid || null, received, now).run();
  if (!(c.meta && c.meta.changes === 1)) return { status: 'taken' };   // someone else applied it already
  const finish = (status, userId, accessTo, note) => db.prepare(SQL.done).bind(o.id, status, userId, accessTo, note).run().then(() => ({ status, userId, accessTo, note }));
  // a failure half-way (e.g. the database briefly unreachable) leaves the order to the admin, never stuck as 'paying'
  try { return await apply(db, A, o, tx, now, opts, n, received, finish); }
  catch (e) { return finish('review', null, null, 'interrupted: ' + String(e && e.message).slice(0, 80)); }
}
async function apply(db, A, o, tx, now, opts, n, received, finish) {
  // enough paid? (the exact amount, or by transaction ID at least the plan's price less a cent)
  if (!opts.approved && tx.units < toUnits((Math.round(o.usd * 100) - 1) / 100 + '', n.decimals) && tx.units !== toUnits(o.amount, n.decimals)) {
    return finish('review', null, null, `received ${received} USDT, expected ${o.amount}`);
  }
  const span = o.days * 86400;
  if (o.kind === 'new') {
    if (await db.prepare('SELECT id FROM users WHERE username = ?1').bind(o.username).first()) return finish('review', null, null, 'username taken before the payment arrived');
    if (!o.pass) return finish('review', null, null, 'no password on the order');
    try {
      // the account's note says how it was bought and how to reach the customer (shown in the admin's account list)
      const note = (`paid ${o.plan} · ${n.short} ${received} USDT` + (o.contact ? ' · ' + o.contact : '')).slice(0, 200);
      const r = await db.prepare(A.SQL.create).bind(o.username, o.pass, 'user', now + span, note, now, 0).run();
      return finish('paid', r.meta && r.meta.last_row_id, now + span, '');
    } catch (e) { return finish('review', null, null, 'could not create the account: ' + String(e && e.message).slice(0, 80)); }
  }
  const u = await db.prepare('SELECT id, expires, disabled, role, note FROM users WHERE username = ?1').bind(o.username).first();
  if (!u) return finish('review', null, null, 'no such account to renew');
  if (u.disabled) return finish('review', u.id, null, 'the account is disabled');
  if (u.expires == null) return finish('review', u.id, null, 'the account has no expiry');
  const to = Math.max(now, u.expires) + span;
  // a contact given with a renewal is added to the account's note, unless it is there already
  const note = o.contact && !String(u.note || '').includes(o.contact) ? ((u.note ? u.note + ' · ' : '') + o.contact).slice(0, 200) : u.note || '';
  await db.prepare('UPDATE users SET expires = ?2, trial = 0, note = ?3 WHERE id = ?1').bind(u.id, to, note).run();
  return finish('paid', u.id, to, '');
}

// one network: find payments for its open orders (per receiving address, in case the admin changed it), apply
// them; returns how many orders were paid
export async function scan(db, A, cfg, net, now) {
  const since = now - (ORDER_MINUTES + GRACE_MINUTES) * 60;
  const open = (await db.prepare(SQL.open).bind(net, since).all()).results;
  if (!open.length) return 0;
  const used = (await db.prepare(SQL.usedTx).bind(net, now - 7 * 86400).all()).results.map(r => r.txid);
  let paid = 0;
  for (const address of [...new Set(open.map(o => o.address))]) {
    const orders = open.filter(o => o.address === address);
    const transfers = net === 'trc20' ? await tronTransfers(cfg, address, orders[0].created - 120)
      : (await bscTransfers(cfg, address, Math.min(...orders.map(o => o.block || 0)) - 5)).transfers;
    for (const { order, tx } of matchOrders(orders, transfers, used)) {
      used.push(tx.txid);
      if ((await fulfil(db, A, order, tx, now)).status === 'paid') paid++;
    }
  }
  return paid;
}
