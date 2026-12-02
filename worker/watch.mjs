// The price data watchdog: after each cron run, while the gold market is open (and has been for 45 minutes), the
// newest stored minute candle must be at most 30 minutes old. If it is older, the owner gets one email ("price data
// stopped": customers see a frozen chart), and another when the data is back. The state is kept in D1 settings
// ("watchdog"), so each change is told once.
//
// Gold (XAU/USD) trades from Sunday 18:00 to Friday 17:00 New York time, with a break from 17:00 to 18:00 Monday to
// Thursday. Market holidays are not known here: on such a day the email says so.

const WEEK = 7 * 1440;
const OPENS = [0, 1, 2, 3, 4].map(d => d * 1440 + 18 * 60);     // Sun–Thu 18:00 New York
export const STALE_MIN = 30, SETTLE_MIN = 45;

// minutes since Sunday 00:00 in New York, for a unix time (seconds)
export function nyWeekMinute(sec) {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(sec * 1000)).forEach(x => { p[x.type] = x.value; });
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) * 1440 + (+p.hour % 24) * 60 + +p.minute;
}
// is the market open, and for how many minutes since it last opened
export function market(sec) {
  const m = nyWeekMinute(sec), day = Math.floor(m / 1440), mm = m % 1440;
  const open = !(day === 6 || (day === 0 && mm < 1080) || (day === 5 && mm >= 1020) || (day >= 1 && day <= 4 && mm >= 1020 && mm < 1080));
  const since = Math.min(...OPENS.map(t => ((m - t) % WEEK + WEEK) % WEEK));
  return { open, since };
}

// state { down: false } + the newest candle's time -> the new state and what to tell ('down', 'up' or nothing)
export function check(state, now, last) {
  const s = state && typeof state === 'object' ? state : { down: false }, mk = market(now);
  const age = last == null ? Infinity : (now - last) / 60;
  if (!s.down && mk.open && mk.since >= SETTLE_MIN && age > STALE_MIN) return { state: { down: true, since: now, last }, tell: 'down', age };
  if (s.down && age <= STALE_MIN) return { state: { down: false }, tell: 'up', age, was: s.since };
  return { state: s, tell: null, age };
}

export function notice(r, site) {
  const mins = m => !isFinite(m) ? 'no data at all' : m < 120 ? Math.round(m) + ' minutes' : (m / 60).toFixed(1) + ' hours';
  if (r.tell === 'down') {
    return { subject: 'Price data stopped: the chart is frozen',
      text: [`The newest stored gold price is ${mins(r.age)} old while the market is open.`, 'Customers see a chart that does not move.', '',
        'What to do: check whether the site still shows live prices, and look at the price data status on ' + site + '/help.',
        'If today is a gold market holiday (for example 25 December or 1 January), you can ignore this email.', '', 'You get one more email when the data is back.'].join('\n') };
  }
  return { subject: 'Price data is back',
    text: [`New gold prices arrive again (the newest is ${mins(r.age)} old).`, r.was ? `It had stopped since ${new Date(r.was * 1000).toUTCString()}.` : null].filter(Boolean).join('\n') };
}
