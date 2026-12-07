// The free 1-day trial that a visitor starts on their own at /trial: a username, a password and an email, a passed
// Turnstile check, and the account exists at once (24 hours, marked as a trial) and is signed in.
// One trial per email address (ever), per network address (a day), per device (the page remembers it), and at most
// TRIALS_PER_DAY in all, so the free day cannot be farmed. The admin's own trials (admin page) are not limited.

export const TRIAL_SECONDS = 86400;
export const TRIALS_PER_DAY = 100;    // all visitors together
export const TRIALS_PER_IP_DAY = 1;   // per network address in 24 hours

// one mailbox, one spelling: lower case, "+tag" dropped, and for Gmail the dots too (they reach the same inbox)
export function normEmail(e) {
  let [user, domain] = String(e || '').trim().toLowerCase().split('@');
  if (!user || !domain) return '';
  user = user.replace(/\+.*$/, '');
  if (domain === 'gmail.com' || domain === 'googlemail.com') { user = user.replace(/\./g, ''); domain = 'gmail.com'; }
  return user + '@' + domain;
}

export const SQL = {
  schema: [
    'CREATE TABLE IF NOT EXISTS trials (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, ip TEXT, username TEXT NOT NULL, created INTEGER NOT NULL)',
    'CREATE INDEX IF NOT EXISTS trials_email ON trials (email)',
    'CREATE INDEX IF NOT EXISTS trials_ip ON trials (ip, created)'
  ],
  byEmail: 'SELECT 1 FROM trials WHERE email = ?1 LIMIT 1',
  // this email's trial made exactly this account (a retry after the account was made: audit D09)
  mine: 'SELECT 1 FROM trials t JOIN users u ON u.username = t.username WHERE t.email = ?1 AND t.username = ?2 AND u.trial = 1 LIMIT 1',
  byIp: 'SELECT COUNT(*) AS n FROM trials WHERE ip = ?1 AND created > ?2',
  today: 'SELECT COUNT(*) AS n FROM trials WHERE created > ?1',
  add: 'INSERT INTO trials (email, ip, username, created) VALUES (?1, ?2, ?3, ?4)',
  // the trial, written only while its limits allow it: this email never had one, this address had fewer than ?5 in
  // the last day, all visitors fewer than ?6. The checks and the write are one statement, so parallel requests cannot
  // all pass them (security review 2026-12-08, #6)
  addIf: `INSERT INTO trials (email, ip, username, created) SELECT ?1, ?2, ?3, ?4
    WHERE NOT EXISTS (SELECT 1 FROM trials WHERE email = ?1)
      AND (SELECT COUNT(*) FROM trials WHERE ip = ?2 AND created > ?4 - 86400) < ?5
      AND (SELECT COUNT(*) FROM trials WHERE created > ?4 - 86400) < ?6`,
  // the account, written in the same batch only if the trial above was (?1 username, ?2 password hash, ?3 end, ?4 note,
  // ?5 now, ?6 the normalised email)
  user: `INSERT INTO users (username, pass, role, expires, note, created, trial) SELECT ?1, ?2, 'user', ?3, ?4, ?5, 1
    WHERE EXISTS (SELECT 1 FROM trials WHERE username = ?1 AND created = ?5 AND email = ?6)`,
  made: 'SELECT id FROM users WHERE username = ?1 AND created = ?2 AND trial = 1'
};
