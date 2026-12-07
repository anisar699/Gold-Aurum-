// Counters that hold across every Worker instance and every parallel request (security review 2026-12-08, #2 and #3).
// An attempt is counted by one statement before it is checked: D1 runs one statement at a time, so a burst of parallel
// requests cannot all read the same count. A counter's window starts with its first hit; the first hit after the
// window has passed starts a new one. Used for the wrong passwords and admin codes per network address (an unknown
// username has no account row to count on).

export const SQL = {
  schema: ['CREATE TABLE IF NOT EXISTS limits (k TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL)'],
  // ?1 key, ?2 now, ?3 window (seconds): the count including this hit
  hit: `INSERT INTO limits (k, n, until) VALUES (?1, 1, ?2 + ?3)
    ON CONFLICT (k) DO UPDATE SET n = CASE WHEN until <= ?2 THEN 1 ELSE n + 1 END, until = CASE WHEN until <= ?2 THEN ?2 + ?3 ELSE until END
    RETURNING n`,
  // an attempt that turned out right takes its hit back (only failures add up)
  undo: 'UPDATE limits SET n = n - 1 WHERE k = ?1 AND n > 0',
  trim: 'DELETE FROM limits WHERE until <= ?1'
};

// wrong passwords and wrong admin codes from one network address: 20 in 15 minutes, then a pause
export const IP_FAILS = 20;
export const IP_WINDOW = 15 * 60;

// counts one attempt under key; false when it goes over max (the attempt must then be refused)
export async function take(db, key, now, window, max) {
  const n = await db.prepare(SQL.hit).bind(key, now, window).first('n');
  return n <= max;
}
export async function giveBack(db, key) {
  await db.prepare(SQL.undo).bind(key).run();
}
