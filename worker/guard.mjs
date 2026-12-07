// Protection for the admin account and the money:
// - an admin's sign-in needs, after the password, a 6-digit code emailed to the owner's verified address (the
//   notification binding), so a stolen admin password alone opens nothing;
// - the owner gets an email when the USDT receiving addresses change or an account becomes an admin.

// Site audit R1: where the checks are required (REQUIRE_CHECKS = "1", set in wrangler.jsonc for the live site), a missing
// binding refuses the request instead of quietly skipping its check: the trial, the contact form and the checkout need
// both Turnstile keys, an admin's sign-in needs the code email (NOTIFY + NOTIFY_TO). Without REQUIRE_CHECKS (a fresh
// copy being set up, a local test) a missing binding still means "no check".
export const required = env => String(env.REQUIRE_CHECKS || '') === '1';
// 'on' (the check runs), 'off' (not set up, not required) or 'missing' (required but not set up: refuse)
export const turnstileMode = env => env.TURNSTILE_SITEKEY && env.TURNSTILE_SECRET ? 'on' : required(env) ? 'missing' : 'off';
export const adminCodeMode = env => env.NOTIFY && env.NOTIFY_TO ? 'on' : required(env) ? 'missing' : 'off';
// what is missing, for the daily check and the admin's status
export const missingChecks = env => [turnstileMode(env) === 'missing' ? 'Turnstile keys (TURNSTILE_SITEKEY, TURNSTILE_SECRET)' : null,
  adminCodeMode(env) === 'missing' ? 'the admin code email (NOTIFY binding, NOTIFY_TO)' : null].filter(Boolean);

export const CODE_MINUTES = 10;     // a code works this long
export const CODE_TRIES = 5;        // wrong codes before it stops working
export const CODES_PER_HOUR = 5;    // codes sent per admin and hour

export const SQL = {
  schema: [
    `CREATE TABLE IF NOT EXISTS login_codes (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, code_hash TEXT NOT NULL,
      expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, ip TEXT)`,
    'CREATE INDEX IF NOT EXISTS login_codes_user ON login_codes (user_id, created)'
  ],
  // a new code, written only while the admin has had fewer than ?8 codes since ?7: the count and the write are one
  // statement, so parallel sign-ins cannot get more codes (security review 2026-12-08, #3). Codes used up by wrong
  // tries stay counted until the daily trim
  add: `INSERT INTO login_codes (id, user_id, code_hash, expires, created, ip) SELECT ?1, ?2, ?3, ?4, ?5, ?6
    WHERE (SELECT COUNT(*) FROM login_codes WHERE user_id = ?2 AND created > ?7) < ?8`,
  get: 'SELECT * FROM login_codes WHERE id = ?1',
  recent: 'SELECT COUNT(*) AS n FROM login_codes WHERE user_id = ?1 AND created > ?2',
  // one try used up before the code is compared (?2 tries allowed, ?3 now): no row back, no try left
  spend: 'UPDATE login_codes SET tries = tries + 1 WHERE id = ?1 AND tries < ?2 AND expires >= ?3 RETURNING tries',
  remove: 'DELETE FROM login_codes WHERE id = ?1',
  // the admin's password changed: a code sent for the old one no longer works
  forget: 'DELETE FROM login_codes WHERE user_id = ?1',
  trim: 'DELETE FROM login_codes WHERE created < ?1'
};

// six random digits, and what is stored of them (the code itself never is)
export function newCode() { return String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0'); }
export async function codeHash(id, code) {
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id + ':' + code)));
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}
// an address shown in part: xa…@gmail.com
export const mask = e => String(e || '').replace(/^(.{2}).*(@.*)$/, '$1…$2');

const where = (ip, ua) => `From: ${ip || 'unknown address'}${ua ? ' · ' + String(ua).slice(0, 120) : ''}`;
export function codeNotice(code, username, ip, ua, site) {
  return { subject: `Admin sign-in code: ${code}`,
    text: [`Your XAUUSD Terminal admin sign-in code is:`, '', `    ${code}`, '', `It works for ${CODE_MINUTES} minutes, for ${username}.`, where(ip, ua), '',
      `If you did not just sign in, someone knows the admin password: change it now on ${site}/admin (Manage your account → New password).`].join('\n') };
}
export function addressNotice(before, after, ip, ua, site) {
  const line = (n, a, b) => a === b ? null : `${n}: ${a || '(none)'} → ${b || '(none)'}`;
  return { subject: 'USDT receiving address changed',
    text: ['The USDT receiving address on the payment settings was changed.', '', line('TRC20', before.trc20, after.trc20), line('BEP20', before.bep20, after.bep20),
      '', where(ip, ua), '', `New payments now go to the address above. If you did not make this change, sign in at ${site}/admin, put your own`,
      'addresses back, turn payments off and change the admin password at once.'].filter(x => x !== null).join('\n') };
}
export function adminNotice(username, by, ip, ua, site) {
  return { subject: `New admin account: ${username}`,
    text: [`The account ${username} was made an admin by ${by}.`, where(ip, ua), '', `An admin can change everything, including the payment addresses. If this was not you, open ${site}/admin and remove the role.`].join('\n') };
}
