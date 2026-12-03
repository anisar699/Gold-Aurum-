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
  add: 'INSERT INTO trials (email, ip, username, created) VALUES (?1, ?2, ?3, ?4)'
};
