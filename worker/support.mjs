// Customer support: the contact form on /help stores each message as a ticket (D1), which the admin answers from the
// admin page's Support inbox (Reply opens an email to the customer). A ticket's number is shown as #<1000 + id>.

export const TOPICS = { payment: 'Payment', account: 'Account and sign-in', trial: 'Free trial', technical: 'Technical problem', other: 'Something else' };
export const PER_IP_HOUR = 5;     // messages per network address and hour
export const PER_DAY = 300;       // all messages together
export const ticketNo = id => 1000 + Number(id);

export const SQL = {
  schema: [
    `CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT, created INTEGER NOT NULL, topic TEXT NOT NULL, email TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT '', order_id TEXT NOT NULL DEFAULT '', message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new',
      user_id INTEGER, ip TEXT, ua TEXT, done_at INTEGER)`,
    'CREATE INDEX IF NOT EXISTS tickets_status ON tickets (status, created)',
    'CREATE INDEX IF NOT EXISTS tickets_ip ON tickets (ip, created)'
  ],
  add: 'INSERT INTO tickets (created, topic, email, username, order_id, message, user_id, ip, ua) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)',
  byIp: 'SELECT COUNT(*) AS n FROM tickets WHERE ip = ?1 AND created > ?2',
  today: 'SELECT COUNT(*) AS n FROM tickets WHERE created > ?1',
  list: `SELECT id, created, topic, email, username, order_id, message, status, done_at FROM tickets
    WHERE (?1 = 'all' OR status = ?1) ORDER BY created DESC LIMIT ?2 OFFSET ?3`,
  counts: "SELECT COALESCE(SUM(status = 'new'), 0) AS open, COUNT(*) AS total FROM tickets",
  done: "UPDATE tickets SET status = 'done', done_at = ?2 WHERE id = ?1",
  reopen: "UPDATE tickets SET status = 'new', done_at = NULL WHERE id = ?1",
  remove: 'DELETE FROM tickets WHERE id = ?1'
};

// the form's fields -> a clean ticket, or { error }
export function cleanTicket(b, validEmail, cleanUsername) {
  const topic = Object.prototype.hasOwnProperty.call(TOPICS, b && b.topic) ? b.topic : null;
  if (!topic) return { error: 'Choose what your message is about' };
  const email = String(b.email || '').trim().toLowerCase();
  if (!validEmail(email)) return { error: 'Enter your email address, so we can answer you' };
  const message = String(b.message || '').replace(/\r\n?/g, '\n').trim();
  if (message.length < 10) return { error: 'Write a few words about how we can help (at least 10 characters)' };
  if (message.length > 3000) return { error: 'Please keep the message under 3,000 characters' };
  const username = b.username ? cleanUsername(b.username) || '' : '';
  const order = String(b.order || '').trim();
  return { value: { topic, email, username, order: /^[A-Za-z0-9_-]{22}$/.test(order) ? order : '', message } };
}
