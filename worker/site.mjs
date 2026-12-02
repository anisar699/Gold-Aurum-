// What the public pages show that the admin sets (no code change needed): up to four plans, whether the free trial is
// offered, USDT payments (the receiving addresses; each plan's price in USDT and its days of access), and the customer
// support email, which is every customer contact: the trial and plan buttons, "Forgot password?", the chart's password
// box and the checkout write to it. Stored in D1 settings under "site". (A WhatsApp number stored by an older version
// is ignored and dropped at the next save.)
import { validAddress } from './pay.mjs';

// the public support address: Cloudflare Email Routing forwards it to the owner's Gmail
export const SUPPORT_EMAIL = 'support@xauusdterminal.com';
export const DEFAULT_SITE = { plans: [], trial: true, pay: { enabled: false, trc20: '', bep20: '' }, support: SUPPORT_EMAIL };
export const validEmail = e => typeof e === 'string' && e.length <= 120 && EMAIL.test(e);
const EMAIL = /^[^\s@<>"'(),;:\\]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}$/;

const num = (v, lo, hi) => { const n = Number(v); return v !== '' && v != null && Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

// admin input -> clean settings, or { error }
export function cleanSite(b) {
  if (!b || typeof b !== 'object') return { error: 'Bad settings' };
  const plans = Array.isArray(b.plans) ? b.plans : [];
  if (plans.length > 4) return { error: 'At most 4 plans' };
  const clean = [];
  for (const p of plans) {
    if (!p || typeof p !== 'object') return { error: 'Bad plan' };
    const name = String(p.name || '').trim().slice(0, 40), period = String(p.period || '').trim().slice(0, 30);
    // "10$" or "10 USD" is written the international way, "$10"
    const price = String(p.price || '').trim().slice(0, 30).replace(/^(\d[\d.,]*)\s*(?:\$|usd)$/i, '$$$1');
    const features = (Array.isArray(p.features) ? p.features : String(p.features || '').split('\n')).map(f => String(f).trim().slice(0, 90)).filter(Boolean).slice(0, 8);
    if (!name || !price) return { error: 'Each plan needs a name and a price' };
    // for USDT payments: the amount and how many days of access it buys (both, or neither)
    const usd = num(p.usd, 0.5, 100000), days = num(p.days, 1, 3650);
    if ((p.usd !== '' && p.usd != null && usd == null) || (p.days !== '' && p.days != null && (days == null || days !== Math.floor(days)))) return { error: name + ': USDT price 0.5–100000 and whole days 1–3650' };
    if ((usd == null) !== (days == null)) return { error: name + ': give both the USDT price and the days of access (or neither)' };
    clean.push({ name, price, period, features, best: p.best === true, usd: usd == null ? null : Math.round(usd * 100) / 100, days });
  }
  const pin = b.pay && typeof b.pay === 'object' ? b.pay : {};
  const pay = { enabled: pin.enabled === true, trc20: String(pin.trc20 || '').trim(), bep20: String(pin.bep20 || '').trim() };
  if (pay.trc20 && !validAddress('trc20', pay.trc20)) return { error: 'TRC20 address: a Tron address starts with T and has 34 characters' };
  if (pay.bep20 && !validAddress('bep20', pay.bep20)) return { error: 'BEP20 address: starts with 0x and has 42 characters' };
  if (pay.enabled && !pay.trc20 && !pay.bep20) return { error: 'Add at least one receiving address before turning payments on' };
  if (pay.enabled && !clean.some(p => p.usd)) return { error: 'Give at least one plan a USDT price and days before turning payments on' };
  // settings saved before the support email existed get the default; an empty one turns the links off
  const support = b.support === undefined ? SUPPORT_EMAIL : String(b.support == null ? '' : b.support).trim().toLowerCase();
  if (support && !(support.length <= 120 && EMAIL.test(support))) return { error: 'Support email: an address like name@example.com' };
  return { value: { plans: clean, trial: b.trial !== false, pay, support } };
}

// the settings table (key -> JSON text): the site settings ("site") and the schema version ("schema")
export const SETTINGS_SQL = {
  schema: ['CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)'],
  get: 'SELECT v FROM settings WHERE k = ?1',
  put: 'INSERT INTO settings (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = excluded.v'
};

export function parseSite(text) {
  try { const r = cleanSite(JSON.parse(text)); return r.value || structuredClone(DEFAULT_SITE); } catch { return structuredClone(DEFAULT_SITE); }
}

// what the public pages get: everything but the receiving addresses (the checkout shows the one an order uses)
export function publicSite(s) {
  const nets = s.pay && s.pay.enabled ? ['trc20', 'bep20'].filter(n => s.pay[n]) : [];
  return { plans: s.plans, trial: s.trial, pay: { enabled: nets.length > 0, nets }, support: s.support || '' };
}
