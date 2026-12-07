// USDT payments (TRC20 on Tron, BEP20 on BNB Smart Chain) straight to the admin's own wallet addresses, verified on
// the blockchain, with the account created (or renewed) automatically.
//
// - An order asks for the plan's price plus a unique fraction of a cent (e.g. 10.0347 USDT), so an incoming transfer
//   of exactly that amount identifies the order. Orders are open 60 minutes.
// - Tron: TronGrid's list of confirmed USDT transfers to the address. BNB Smart Chain: Transfer logs of the USDT
//   contract to the address (eth_getLogs on a public RPC), at least 15 blocks deep. No keys: only public data.
// - If the transfer was not seen in time, the customer pastes the transaction ID: it must pay our address in USDT
//   after the order was made and be unused. Only the exact amount pays the order by itself. Any other amount (an
//   exchange took its fee from it, a round sum) goes to the admin for review: transfers to our address are public on
//   the chain, so a non-exact one cannot be tied to one customer without a person checking.
// - The site never holds a private key: it can see payments arriving, it cannot move money.
// The addresses must be non-custodial wallets (e.g. Binance Web3 Wallet): a transfer between two exchange accounts
// can be settled inside the exchange and never appear on the chain.
// - A Refer & Earn member can pay a renewal from their referral balance (refer.mjs): all of it (an order on the
//   'balance' network, applied at once) or part of it (the rest in USDT as usual). The balance an order uses is taken
//   in the statement that writes the order and checked again when a late payment applies it.
import { CREDIT_OK, AVAIL, HOLD_HOURS } from './refer.mjs';

export const NETS = {
  trc20: { label: 'USDT · TRC20 (Tron)', short: 'TRC20', decimals: 6, token: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', explorer: 'https://tronscan.org/#/transaction/' },
  bep20: { label: 'USDT · BEP20 (BNB Smart Chain)', short: 'BEP20', decimals: 18, token: '0x55d398326f99059ff775485246999027b3197955', explorer: 'https://bscscan.com/tx/' }
};
export const ORDER_MINUTES = 60;        // an order is open this long
export const GRACE_MINUTES = 15;        // and still scanned this much longer (confirmations, the next cron run)
export const TXID_HOURS = 24;           // a transaction ID can be pasted this long after the order was made
export const FORGET_DAYS = 7;           // an expired or cancelled order's password hash is kept this long at most
// BNB Smart Chain: a payment counts once its block is final (the "finalized" block tag, a few seconds behind the head
// with BSC's fast finality); an RPC without that tag falls back to this many blocks below the head (~30 s)
export const BSC_CONFIRMATIONS = 60;
const LOG_CHUNK = 5000;        // blocks per eth_getLogs call (public RPCs cap the range)
const LOG_SPAN = 20000;        // never look back further than this per scan (about 2.5 hours at 0.45 s per block)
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
// a random amount among those still free (null when all 999 are in use)
export function pickAmount(usd, taken, rnd = Math.random) {
  const free = [];
  for (let k = 1; k <= 999; k++) { const a = amountFor(usd, k); if (!taken.has(a)) free.push(a); }
  return free.length ? free[Math.floor(rnd() * free.length)] : null;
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
// Orders that share one amount on one address (possible only from before amounts were reserved atomically, site audit
// F2) cannot be told apart by the transfer: they are left out, and returned as out.ambiguous ([{ orders, tx }]) for
// the admin to decide.
export function matchOrders(orders, transfers, used) {
  const out = [], taken = new Set(used || []), count = new Map();
  out.ambiguous = [];
  for (const o of orders) { const k = o.net + '|' + o.address + '|' + o.amount; count.set(k, (count.get(k) || 0) + 1); }
  const seenAmb = new Set();
  for (const o of orders) {
    const want = toUnits(o.amount, NETS[o.net].decimals), k = o.net + '|' + o.address + '|' + o.amount;
    const tx = transfers.find(t => !taken.has(t.txid) && t.units === want && (t.ts != null ? t.ts >= o.created - 120 : t.block >= (o.block || 0) - 5));
    if (!tx) continue;
    if (count.get(k) > 1) {
      if (!seenAmb.has(k)) { seenAmb.add(k); out.ambiguous.push({ orders: orders.filter(x => x.net + '|' + x.address + '|' + x.amount === k), tx }); }
      continue;
    }
    taken.add(tx.txid); out.push({ order: o, tx });
  }
  return out;
}
// a payment found by transaction ID that brings exactly another order's unique amount (made after that order) belongs
// to that order, not to the one it was pasted into: anyone can see transfers to our address on the chain, and must not
// claim someone else's payment for their own order
export function exactOwner(orders, p) {
  const all = orders.filter(o => toUnits(o.amount, NETS[o.net].decimals) === p.units &&
    (p.ts != null ? p.ts >= o.created - 120 : p.block != null && p.block >= (o.block || 0) - 5));
  return all.length === 1 ? all[0] : null;   // two orders with that amount: nobody's by itself (the admin decides)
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
// TronGrid's confirmed USDT transfers into `addr` since `minTs`, newest first, 200 per page; further pages (up to
// `pages`) are read while `stop` has not found what it looks for
export async function tronTransfers(cfg, addr, minTs, pages = 1, stop) {
  const base = `${cfg.tron}/v1/accounts/${addr}/transactions/trc20?only_to=true&only_confirmed=true&limit=200&contract_address=${NETS.trc20.token}&min_timestamp=${Math.max(0, minTs) * 1000}`;
  const out = []; let fp = null;
  for (let i = 0; i < pages; i++) {
    const j = await getJson(base + (fp ? '&fingerprint=' + encodeURIComponent(fp) : ''), { headers: cfg.tronKey ? { 'TRON-PRO-API-KEY': cfg.tronKey } : {} });
    out.push(...parseTron(j, addr));
    fp = j && j.meta && j.meta.fingerprint;
    if (!fp || (stop && stop(out))) break;
  }
  return out;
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
// the newest block, and the newest final one (the "finalized" tag, or BSC_CONFIRMATIONS below the head)
export async function bscHead(cfg) {
  const latest = await bscBlock(cfg);
  let fin = null;
  try { const b = await rpc(cfg, 'eth_getBlockByNumber', ['finalized', false]); fin = b && parseInt(b.number, 16); } catch {}
  return { latest, final: Number.isFinite(fin) && fin > 0 ? Math.min(fin, latest) : latest - BSC_CONFIRMATIONS };
}
// the USDT Transfer logs into `addr` from `fromBlock` to the newest final block, in chunks the RPCs accept
export async function bscTransfers(cfg, addr, fromBlock) {
  const { latest, final } = await bscHead(cfg), transfers = [];
  const from = Math.max(Number.isFinite(fromBlock) ? fromBlock : 0, final - LOG_SPAN, 0);
  for (let a = from; a <= final; a += LOG_CHUNK) {
    const b = Math.min(final, a + LOG_CHUNK - 1);
    const logs = await rpc(cfg, 'eth_getLogs', [{ fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16), address: NETS.bep20.token, topics: [TRANSFER, null, pad32(addr)] }]);
    transfers.push(...parseBscLogs(logs, addr));
  }
  return { latest, final, transfers };
}
// one transaction by its ID: what it paid into `addr` (0n if nothing), and whether it is final
export async function txPayment(cfg, net, addr, txid, sinceTs) {
  if (net === 'trc20') {
    const id = txid.toLowerCase(), all = await tronTransfers(cfg, addr, sinceTs, 5, list => list.some(t => t.txid === id));
    const mine = all.filter(t => t.txid === id);
    return { found: mine.length > 0, units: mine.reduce((a, t) => a + t.units, 0n), final: true, ts: mine.length ? mine[0].ts : null };
  }
  const rc = await rpc(cfg, 'eth_getTransactionReceipt', [txid]);
  if (!rc) return { found: false, units: 0n, final: false };
  if (rc.status !== '0x1') return { found: true, units: 0n, final: true, failed: true };
  const mine = parseBscLogs(rc.logs, addr), block = parseInt(rc.blockNumber, 16), head = await bscHead(cfg);
  return { found: mine.length > 0, units: mine.reduce((a, t) => a + t.units, 0n), final: block <= head.final, block };
}

// ---------------------------------------------------------------- orders -----------------------------------
export const SQL = {
  schema: [
    `CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, username TEXT NOT NULL COLLATE NOCASE, pass TEXT, contact TEXT NOT NULL DEFAULT '',
      plan TEXT NOT NULL, usd REAL NOT NULL, days INTEGER NOT NULL, net TEXT NOT NULL, address TEXT NOT NULL, amount TEXT NOT NULL,
      block INTEGER, status TEXT NOT NULL, created INTEGER NOT NULL, txid TEXT UNIQUE, received TEXT, paid_at INTEGER,
      user_id INTEGER, access_to INTEGER, note TEXT NOT NULL DEFAULT '', ip TEXT, ref TEXT, ref_pct REAL, ref_disc REAL,
      credit REAL, credit_user INTEGER)`,
    'CREATE INDEX IF NOT EXISTS orders_status ON orders (status, net, created)',
    'CREATE INDEX IF NOT EXISTS orders_ip ON orders (ip, created)'
  ],
  // a new order, written only if its amount is still free on the network (?15: the start of the 25 hours amounts stay
  // reserved): the check and the write are one statement, so two checkouts at the same moment can never get the same
  // amount (site audit F2). No row written: the amount was just taken; pick another. ?7: the price asked (the plan's,
  // or less with a partner's discount); ?16, ?17, ?18: the partner the order counts for, their share and the
  // discount (referral.mjs), or null. ?19, ?20: the part of the price paid from member ?20's referral balance (null for
  // none; ?7 is then the rest), written only when the balance covers it (bonuses ready when paid at or before ?21).
  // The limits are part of the same statement, so parallel checkouts cannot all pass them (security review 2026-12-08,
  // #8 and #4): this address's open orders (?22) and orders in the last hour (?23), all open orders (?24), and for an
  // account's first payment (?25 = 1: a trial renewing) no other open order of that account (pending since ?26, or
  // being applied), so the first-payment discount and partner go to one order only.
  create: `INSERT INTO orders (id, kind, username, pass, contact, plan, usd, days, net, address, amount, block, status, created, ip, ref, ref_pct, ref_disc,
      credit, credit_user)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'pending', ?13, ?14, ?16, ?17, ?18, ?19, ?20
    WHERE NOT EXISTS (SELECT 1 FROM orders WHERE net = ?9 AND amount = ?11 AND created > ?15) AND ${CREDIT_OK('?19', '?20', '?21')}
      AND (SELECT COUNT(*) FROM orders WHERE ip = ?14 AND status = 'pending') < ?22
      AND (SELECT COUNT(*) FROM orders WHERE ip = ?14 AND created > ?13 - 3600) < ?23
      AND (SELECT COUNT(*) FROM orders WHERE status = 'pending') < ?24
      AND (?25 = 0 OR NOT EXISTS (SELECT 1 FROM orders WHERE username = ?3 AND kind = 'renew' AND (status = 'paying' OR (status = 'pending' AND created > ?26))))`,
  // an account's open order (for its first payment: see create)
  firstOpen: "SELECT 1 FROM orders WHERE username = ?1 AND kind = 'renew' AND (status = 'paying' OR (status = 'pending' AND created > ?2)) LIMIT 1",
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
  // a renewal paid from the balance that waits for the admin: approved, it is applied again (fulfilCredit)
  claimCredit: "UPDATE orders SET status = 'paying' WHERE id = ?1 AND net = 'balance' AND status = 'review'",
  // the balance an order uses is still there (it counts itself as spent): ?1 member, ?2 bonuses ready when paid before
  creditStill: `SELECT ${AVAIL('?1', '?2')} >= 0 AND EXISTS (SELECT 1 FROM partners WHERE user_id = ?1 AND active = 1) AS ok`,
  // a second order claiming a transaction that another order already holds for the admin's check joins that check
  dispute: "UPDATE orders SET status = 'review', note = ?2 WHERE id = ?1 AND status IN ('pending', 'expired')",
  // a cancelled order can never be applied, so the password hash it held goes with it (site audit F9)
  cancel: "UPDATE orders SET status = 'cancelled', pass = NULL WHERE id = ?1 AND status IN ('pending', 'expired', 'review')",
  // an expired order keeps the hash while it can still be paid: a transaction ID pasted within TXID_HOURS, or the
  // admin approving it after the customer writes in; after FORGET_DAYS it is dropped (approving then goes to review)
  forget: "UPDATE orders SET pass = NULL WHERE pass IS NOT NULL AND status IN ('expired', 'cancelled') AND created < ?1",
  // the password hash is needed until the account exists (an order the admin checks keeps it for the approval).
  // Only an order being applied ('paying') is decided here: one already paid stays paid (site audit F1)
  done: "UPDATE orders SET status = ?2, user_id = ?3, access_to = ?4, note = ?5, pass = CASE WHEN ?2 = 'paid' THEN NULL ELSE pass END WHERE id = ?1 AND status = 'paying'",
  // a new account's order is marked paid in the same transaction that creates the account
  donePaidNew: "UPDATE orders SET status = 'paid', user_id = (SELECT id FROM users WHERE username = ?2), access_to = ?3, note = '', pass = NULL WHERE id = ?1",
  // a renewal adds its days to the end date as it stands when the transaction runs (not as read before it), so two
  // renewals applied at the same moment both count; the order then records the end date that resulted. The days are
  // added only while the order (?5) is being applied: the same order can never extend the account twice (site audit F1)
  renewUser: `UPDATE users SET expires = MAX(?2, expires) + ?3, trial = 0,
    note = CASE WHEN ?4 = '' OR instr(COALESCE(note, ''), ?4) > 0 THEN note ELSE substr(CASE WHEN COALESCE(note, '') = '' THEN ?4 ELSE note || ' · ' || ?4 END, 1, 200) END
    WHERE id = ?1 AND disabled = 0 AND expires IS NOT NULL AND EXISTS (SELECT 1 FROM orders WHERE id = ?5 AND status = 'paying')`,
  donePaidRenew: `UPDATE orders SET status = 'paid', user_id = ?2, access_to = (SELECT expires FROM users WHERE id = ?2), note = '', pass = NULL
    WHERE id = ?1 AND status = 'paying' AND EXISTS (SELECT 1 FROM users WHERE id = ?2 AND disabled = 0 AND expires IS NOT NULL)`,
  // the last step of the same transaction: a paid order with a partner makes the account that partner's, unless it has
  // one already (the first partner keeps the customer; referral.mjs), and only on the account's first paid order: a
  // partner's order paid after another one does not take the customer over (security review 2026-12-08, #4)
  userRef: `UPDATE users SET ref = (SELECT ref FROM orders WHERE id = ?1)
    WHERE id = (SELECT user_id FROM orders WHERE id = ?1) AND ref IS NULL
      AND EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND status = 'paid' AND ref IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM orders p WHERE p.user_id = users.id AND p.status = 'paid' AND p.id != ?1)`,
  expire: "UPDATE orders SET status = 'expired' WHERE status = 'pending' AND created <= ?1",
  // an order left half-applied (the database failed in between) goes to the admin's check instead of staying stuck
  unstick: "UPDATE orders SET status = 'review', note = 'interrupted while applying the payment: check the account before approving' WHERE id = ?1 AND status = 'paying' AND (paid_at IS NULL OR paid_at < ?2)",
  pendingCount: "SELECT COUNT(*) AS n FROM orders WHERE status = 'pending'",
  // one address's orders in the last hour, and how many of them are still open (counted in the database, so the limit
  // holds across every Worker instance)
  byIp: "SELECT COUNT(*) AS n, COALESCE(SUM(status = 'pending'), 0) AS open FROM orders WHERE ip = ?1 AND created > ?2",
  list: `SELECT id, kind, username, contact, plan, usd, days, net, amount, status, created, txid, received, paid_at, access_to, note, ref, ref_disc, credit
    FROM orders WHERE (?1 = 'all' OR status = ?1) ORDER BY created DESC LIMIT ?2 OFFSET ?3`
};

// what the customer's page may see of an order (no password hash, no address of the customer)
export function publicOrder(o, now) {
  const n = NETS[o.net] || { label: 'Referral balance', explorer: '' };
  return { id: o.id, kind: o.kind, username: o.username, plan: o.plan, usd: o.usd, days: o.days, net: o.net, netLabel: n.label, address: o.address,
    amount: o.amount, status: o.status === 'paying' ? 'pending' : o.status, created: o.created, closes: o.created + ORDER_MINUTES * 60, now,
    txid: o.txid || null, explorer: o.txid ? n.explorer + o.txid : null, received: o.received || null, accessTo: o.access_to || null,
    txidUntil: o.created + TXID_HOURS * 3600, ...(o.ref_disc > 0 ? { discount: o.ref_disc, code: o.ref } : {}), ...(o.credit > 0 ? { credit: o.credit } : {}) };
}

// apply a payment to its order: a new account (with the password the customer chose) or a renewal. Returns the
// order's final status: 'paid', 'review', 'taken' (someone else applied the order first) or 'txid_used' (the
// transaction already belongs to another order). `A` is the accounts module (worker/auth.mjs).
// opts.approved: the admin checked the payment, so any amount is accepted. opts.onResult(order, result) hears of a
// payment that was applied ('paid') or sent to the admin ('review'), with the amount received and the transaction.
export async function fulfil(db, A, o, tx, now, opts = {}) {
  const n = NETS[o.net], received = fromUnits(tx.units, n.decimals);
  let c;
  try { c = await db.prepare(SQL.claim).bind(o.id, tx.txid || null, received, now).run(); }
  catch (e) { if (/UNIQUE/i.test(String(e && e.message))) return { status: 'txid_used' }; throw e; }
  if (!(c.meta && c.meta.changes === 1)) return { status: 'taken' };   // someone else applied it already
  const finish = finisher(db, o);
  // a failure half-way (e.g. the database briefly unreachable) leaves the order to the admin, never stuck as 'paying',
  // and never undoes a payment that was committed (site audit F1)
  let res;
  try { res = await apply(db, A, o, tx, now, opts, n, received, finish); }
  catch (e) { res = await finish('review', null, null, 'interrupted: ' + String(e && e.message).slice(0, 80)); }
  res.received = received; res.txid = tx.txid || null;
  if (opts.onResult) { try { opts.onResult(o, res); } catch {} }
  return res;
}
// decides an order being applied; one that is no longer 'paying' (paid in the meantime) keeps what it has (the order
// as the database holds it: the answer when it was decided already, a batch that committed though its answer was lost)
function finisher(db, o) {
  const stored = async () => {
    const s = await db.prepare(SQL.get).bind(o.id).first();
    return s ? { status: s.status, userId: s.user_id, accessTo: s.access_to, note: s.note || '' } : { status: 'review', note: 'order not found' };
  };
  return async (status, userId, accessTo, note) => {
    const r = await db.prepare(SQL.done).bind(o.id, status, userId, accessTo, note).run();
    return r.meta && r.meta.changes === 1 ? { status, userId, accessTo, note } : stored();
  };
}
// a renewal paid in full from the referral balance: the order was written as being applied ('paying', or claimed
// back from the admin's check), so it is applied now, once
export async function fulfilCredit(db, A, o, now) {
  const finish = finisher(db, o);
  try { return await apply(db, A, o, null, now, { approved: true }, null, '0', finish); }
  catch (e) { return finish('review', null, null, 'interrupted: ' + String(e && e.message).slice(0, 80)); }
}
async function apply(db, A, o, tx, now, opts, n, received, finish) {
  // the part paid from a referral balance must still be there: an order that expired gave it back, and a late payment
  // finds it spent or withdrawn meanwhile (or the member switched off)
  if (o.credit > 0 && !(await db.prepare(SQL.creditStill).bind(o.credit_user, now - HOLD_HOURS * 3600).first('ok'))) {
    return finish('review', null, null, `the ${o.credit} USDT from the referral balance is no longer there (spent, withdrawn or the member switched off): check before approving`);
  }
  // a payment that could be another order's too (opts.hold: why) waits for the admin
  if (opts.hold && !opts.approved) return finish('review', null, null, String(opts.hold).slice(0, 200));
  // only the order's exact amount pays it by itself; any other amount waits for the admin
  if (!opts.approved && tx.units !== toUnits(o.amount, n.decimals)) {
    return finish('review', null, null, `received ${received} USDT, expected ${o.amount}: check it is this customer's payment`);
  }
  const span = o.days * 86400;
  if (o.kind === 'new') {
    if (await db.prepare('SELECT id FROM users WHERE username = ?1').bind(o.username).first()) return finish('review', null, null, 'username taken before the payment arrived');
    if (!o.pass) return finish('review', null, null, 'no password on the order');
    // the account's note says how it was bought and how to reach the customer (shown in the admin's account list);
    // the account and the paid order are written in one transaction
    const note = (`paid ${o.plan} · ${n.short} ${received} USDT` + (o.contact ? ' · ' + o.contact : '')).slice(0, 200);
    try {
      await db.batch([db.prepare(A.SQL.create).bind(o.username, o.pass, 'user', now + span, note, now, 0), db.prepare(SQL.donePaidNew).bind(o.id, o.username, now + span),
        db.prepare(SQL.userRef).bind(o.id)]);
    } catch (e) { return finish('review', null, null, 'could not create the account: ' + String(e && e.message).slice(0, 80)); }
    const u = await db.prepare('SELECT id FROM users WHERE username = ?1').bind(o.username).first();
    return { status: 'paid', userId: u && u.id, accessTo: now + span, note: '' };
  }
  const u = await db.prepare('SELECT id, expires, disabled, role, note FROM users WHERE username = ?1').bind(o.username).first();
  if (!u) return finish('review', null, null, 'no such account to renew');
  if (u.disabled) return finish('review', u.id, null, 'the account is disabled');
  if (u.expires == null) return finish('review', u.id, null, 'the account has no expiry');
  // the new end date and the paid order in one transaction: a renewal is applied once, and its days are added to the
  // end date committed at that moment (a contact given with it joins the account's note, unless it is there already)
  await db.batch([db.prepare(SQL.renewUser).bind(u.id, now, span, String(o.contact || '').slice(0, 100), o.id), db.prepare(SQL.donePaidRenew).bind(o.id, u.id),
    db.prepare(SQL.userRef).bind(o.id)]);
  const after = await db.prepare('SELECT status, access_to FROM orders WHERE id = ?1').bind(o.id).first();
  // the account was disabled or lost its end date in the meantime: nothing was extended, the admin decides
  if (!after || after.status !== 'paid') return finish('review', u.id, null, 'the account changed while the payment was applied');
  return { status: 'paid', userId: u.id, accessTo: after.access_to, note: '' };
}

// one network: find payments for its open orders (per receiving address, in case the admin changed it), apply
// them; returns how many orders were paid
export async function scan(db, A, cfg, net, now, onResult) {
  const since = now - (ORDER_MINUTES + GRACE_MINUTES) * 60;
  const open = (await db.prepare(SQL.open).bind(net, since).all()).results;
  if (!open.length) return 0;
  const used = (await db.prepare(SQL.usedTx).bind(net, now - 7 * 86400).all()).results.map(r => r.txid);
  let paid = 0;
  for (const address of [...new Set(open.map(o => o.address))]) {
    const orders = open.filter(o => o.address === address);
    // BSC: from the oldest order's block (an order without one: the last LOG_SPAN blocks)
    const blocks = orders.map(o => o.block).filter(b => b > 0);
    const transfers = net === 'trc20' ? await tronTransfers(cfg, address, orders[0].created - 120)
      : (await bscTransfers(cfg, address, blocks.length === orders.length ? Math.min(...blocks) - 5 : -Infinity)).transfers;
    const matched = matchOrders(orders, transfers, used);
    // a transfer two orders could own (the same amount): both go to the admin's check, the transfer stays unclaimed
    for (const { orders: twins, tx } of matched.ambiguous) {
      for (const o of twins) {
        const note = `the same amount (${o.amount} USDT) as order ${twins.filter(x => x.id !== o.id).map(x => x.id).join(', ')}; transfer ${tx.txid}: check which customer paid`;
        try { const d = await db.prepare(SQL.dispute).bind(o.id, note.slice(0, 300)).run(); if (d.meta && d.meta.changes === 1 && onResult) onResult(o, { status: 'review', note, txid: tx.txid }); }
        catch (e) { console.log('pay dispute', o.id, e && e.message); }
      }
    }
    // each order on its own: one that fails (e.g. its transaction was just claimed by a pasted ID) does not stop the rest
    for (const { order, tx } of matched) {
      used.push(tx.txid);
      try { if ((await fulfil(db, A, order, tx, now, { onResult })).status === 'paid') paid++; }
      catch (e) { console.log('pay apply', order.id, e && e.message); }
    }
  }
  return paid;
}
