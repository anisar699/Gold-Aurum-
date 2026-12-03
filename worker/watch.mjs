// The price data watchdog: after each cron run, while the gold market is open (and has been for 45 minutes), the
// newest stored minute candle must be at most 30 minutes old. If it is older, the owner gets one email, and another
// when the data is back. The state is kept in D1 settings ("watchdog"), so each change is told once.
//
// Two different things can fail, and the email says which (the same run also asked the provider for its newest
// candles, so it knows whether the provider still sends prices):
//   provider  the price provider sends nothing new (or cannot be reached): customers' live charts, which stream
//             from the same provider, are most likely frozen too
//   archive   the provider is fine but our stored history is not updated (a D1 or Worker problem): the live chart
//             still moves; the history a page loads, the demo and the help status fall behind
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

// which part failed: the provider's newest minute candle (null: it could not be read; undefined: not known)
export function cause(now, feed) {
  if (feed === undefined) return 'unknown';
  return feed == null || (now - feed) / 60 > STALE_MIN ? 'provider' : 'archive';
}

// state { down: false } + the newest stored candle's time + the provider's newest candle time on this run -> the new
// state and what to tell ('down', 'up' or nothing)
export function check(state, now, last, feed) {
  const s = state && typeof state === 'object' ? state : { down: false }, mk = market(now);
  const age = last == null ? Infinity : (now - last) / 60, feedAge = feed == null ? Infinity : (now - feed) / 60;
  if (!s.down && mk.open && mk.since >= SETTLE_MIN && age > STALE_MIN) {
    const c = cause(now, feed);
    return { state: { down: true, since: now, last, cause: c }, tell: 'down', age, feedAge, cause: c };
  }
  if (s.down && age <= STALE_MIN) return { state: { down: false }, tell: 'up', age, was: s.since, cause: s.cause || 'unknown' };
  return { state: s, tell: null, age, feedAge };
}

export function notice(r, site) {
  const mins = m => !isFinite(m) ? 'no data at all' : m < 120 ? Math.max(0, Math.round(m)) + (Math.round(m) === 1 ? ' minute' : ' minutes') : (m / 60).toFixed(1) + ' hours';
  if (r.tell === 'down') {
    const holiday = 'If today is a gold market holiday (for example 25 December or 1 January), you can ignore this email.';
    const tail = ['', 'You get one more email when the data is back.'];
    if (r.cause === 'provider') {
      return { subject: 'Price data stopped: the provider sends no new prices',
        text: [isFinite(r.feedAge) ? `The price provider's newest gold price is ${mins(r.feedAge)} old while the market is open.` : 'The price provider could not be reached on this run.',
          `The newest stored price is ${mins(r.age)} old.`, 'Customers\' live charts stream from the same provider, so they are most likely frozen too.', '',
          'What to do: open the chart and look at its Live / Delayed sign, and look at the status on ' + site + '/help.', holiday, ...tail].join('\n') };
    }
    if (r.cause === 'archive') {
      return { subject: 'Price data stopped: the stored history is not updating',
        text: [`The provider still sends prices (its newest is ${mins(r.feedAge)} old), but the newest stored price is ${mins(r.age)} old.`,
          'The live chart still moves. What falls behind: the history a page loads when it opens, the demo, and the status on ' + site + '/help.', '',
          'What to do: look at the Worker\'s logs (the "history" lines of the 15-minute runs) for database errors.', ...tail].join('\n') };
    }
    return { subject: 'Price data stopped: no new stored prices',
      text: [`The newest stored gold price is ${mins(r.age)} old while the market is open.`,
        'The stored history, the demo and the help status fall behind; the live chart may still move.', '',
        'What to do: open the chart and look at its Live / Delayed sign, and look at the status on ' + site + '/help.', holiday, ...tail].join('\n') };
  }
  return { subject: 'Price data is back',
    text: [`New gold prices arrive again (the newest is ${mins(r.age)} old).`, r.was ? `It had stopped since ${new Date(r.was * 1000).toUTCString()}.` : null].filter(Boolean).join('\n') };
}
