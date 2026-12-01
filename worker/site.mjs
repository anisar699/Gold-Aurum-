// What the public landing page shows that the admin sets (no code change needed): the WhatsApp number that the
// "Start free trial" and "Buy" buttons open, and up to four plans. Stored in D1 settings under "site".

export const DEFAULT_SITE = { whatsapp: '', plans: [], trial: true };

// admin input -> clean settings, or { error }
export function cleanSite(b) {
  if (!b || typeof b !== 'object') return { error: 'Bad settings' };
  const wa = String(b.whatsapp == null ? '' : b.whatsapp).replace(/[\s()+-]/g, '');
  if (wa && !/^\d{8,15}$/.test(wa)) return { error: 'WhatsApp number: country code and number, digits only (e.g. 923001234567)' };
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
    clean.push({ name, price, period, features, best: p.best === true });
  }
  return { value: { whatsapp: wa, plans: clean, trial: b.trial !== false } };
}

export function parseSite(text) {
  try { const r = cleanSite(JSON.parse(text)); return r.value || { ...DEFAULT_SITE }; } catch { return { ...DEFAULT_SITE }; }
}
