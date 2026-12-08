# Response to the security and logic review of 8 Dec 2026

**Report:** "XAUUSD Terminal — Security & Logic Review", snapshot `xauusd-terminal-audit-2026-12-07.zip`, findings 1–11
and a "checked, no issue" section.

Each finding was checked against the code before anything changed. Nine are fixed (#2, #3, #4, #5, #6, #8, #9, #10,
#11). #1 gets the cheap client-side part; its main suggestion does not fit the Free plan. #7 is a business rule the
owner decides; it is documented and unchanged.

One more gap was found while fixing #3 and is fixed too (below, "Also fixed").

Tests live under `web/tests/`. Each finding names the test that now covers it.

## The shared fix: counted in one statement

#2, #3, #6 and #8 had the same cause: a count was read, checked in the Worker, and then written by a second
statement. Parallel requests could all read the same count before any of them wrote.

D1 runs one statement at a time. So each count is now part of the statement that writes, in one of two forms:
- the write itself carries the check (`INSERT … SELECT … WHERE (SELECT COUNT(*) …) < limit`, or `UPDATE … WHERE … RETURNING`);
- a try is used up before it is checked, and given back only when it was right.

The earlier read is kept where it gives a clearer message, but it no longer decides anything.

## 1. The chart can be saved and used after the access ends; `/demo` ships the analyzer. **Partly agree**

The finding is right, and `docs/ACCOUNTS.md` already listed it as a known limit. The browser draws biquote's public
feed directly, so a copy someone edits will always run.

**Not done: the biquote proxy.** Every visitor's ticks and candles would pass through the Worker. On the Free plan
(100,000 requests a day, 10 ms CPU each) that does not fit a live feed. It can be revisited on a paid plan.

**Not done: a reduced demo.** The demo is the product's showcase; what it shows is the owner's decision. Its feed
constants are blanked and the code is minified, which only raises the effort.

**Done: two cheap checks against an unchanged copy (`web/xau-live.html`):**
- A copy opened from a file (`file:`) closes at once. It goes to the site's sign-in page with
  `?r=saved-copy`, which says why (`web/login.html`).
- When the end date passes and the site does not answer, the page asked again every 30 s, forever. It now signs out
  once this device's clock is 10 minutes past the end date. A short network drop near the end does not sign anyone
  out early.

**Tests:** `browser/account.js` (the file copy goes to `https://xauusdterminal.com/login?r=saved-copy`; no answer 10
minutes after the end signs out; the existing "no answer does not sign out early" check still passes),
`browser/site.js` (the sign-in page shows the saved-copy reason).

## 2. Password tries can be raced. **Agree**

**Cause:** the sign-in read `fails`, checked the password, then wrote `fails + 1`. Parallel wrong passwords all read
the same count. The per-address limit was kept in each Worker instance's memory.

**Change:**
- `A.SQL.attempt` (`worker/auth.mjs`) counts the try and returns the new count, in one `UPDATE … RETURNING`, before
  the password is checked. The fifth try sets the 15-minute lock. A locked account gets no row back and its password
  is not checked. `A.SQL.passOk` clears the count after a right password.
- `passwordTry` (`worker/index.mjs`) is used by the sign-in, the password change and the withdrawal's password check.
- The per-address limit (20 tries in 15 minutes) moved to D1: a new `limits` table (`worker/limits.mjs`) with one
  `INSERT … ON CONFLICT DO UPDATE … RETURNING`. All Worker instances share it, and a right password gives its try back.
- `SCHEMA_VERSION` is 11; the daily cron trims old counters.

**Tests:** `worker.test.js` (8 tries: 5 checked, the 5th locks, the rest refused; the lock ends after 15 minutes; a
right password clears the count; the per-address counter, its window and its trim). `worker.dev.js` (7 wrong passwords
sent at once under wrangler: 4 answered "wrong", 3 refused, exactly 5 logged).

## 3. The admin sign-in code's limits can be raced. **Agree**

**Change (`worker/guard.mjs`, `worker/index.mjs`):**
- `G.SQL.add` writes a code only while the admin has had fewer than 5 codes in the hour, in the same statement.
- `G.SQL.spend` uses up one try before the code is compared (`UPDATE … WHERE tries < 5 AND expires >= now RETURNING`).
  No row back means no try left.
- A right code must delete exactly one row, so the same code cannot sign in twice.
- After the code, the account is read again. A disabled, expired or no-longer-admin account is refused.
- A wrong code also counts against the address (the `limits` table).

**Tests:** `worker.test.js` (the 6th code in an hour is not written; exactly 5 tries; none after expiry; a new
password forgets the codes).

## 4. A trial account could open several "first payment" orders. **Agree**

**Cause:** the discount and the partner were decided per order. A trial account could open several renewal orders
before paying. Each got the first-payment discount, and each could name a different partner.

**Change (`worker/pay.mjs`, `worker/index.mjs`):**
- A trial account's renewal is written only while that account has no other open renewal (pending in the last 75
  minutes, or being applied). The check is in `Pay.SQL.create` itself. A second one gets 409: "This account
  already has an open order. Pay it, or wait until it closes".
- `userRef` attaches a partner only on the account's first paid order. A partner's order paid after another one no
  longer takes the customer over.

**Tests:** `worker.test.js` (a second first-payment order is refused; it is allowed once the first closes; other
renewals are not limited; a partner's code counts only on the first paid order).

## 5. HTTPS was not enforced by the Worker; no HSTS. **Agree**

Confirmed live before the change: `curl -sI http://xauusdterminal.com/login` answered 200 with the page.

**Change (`worker/index.mjs`):**
- A plain-http GET or HEAD gets a 301 to the same https address. Any other plain-http request is refused with 400.
- Every https answer carries `Strict-Transport-Security: max-age=31536000; includeSubDomains`. Socket upgrades
  are left as they are.
- The static files (`/img`, `/icons`, `/fonts`, the manifest, `/sw.js`, `/offline.html`) get the same header from
  `dist/_headers` (`web/tools/build_site.mjs`).
- Local testing (localhost, 127.0.0.1) stays on http.

Every request on the site is now https, so the session cookie is always `Secure`.

**Tests:** `worker.dev.js` (local http is served without the header). The live checks after the deploy are listed below.

## 6. Trial limits are partly client-side, and the server's caps could be raced. **Agree in part**

**Fixed:** the email, per-address and daily caps are now one statement, `Tr.SQL.addIf` (`worker/trial.mjs`). The
account is created by `Tr.SQL.user` in the same batch, and only when its own trial row was written. Two starts with
the same email at the same moment make one account. The other gets the usual "This email already had its free trial"
(409), or 429 for the address or the day.

**Not changed:**
- The browser's "one trial per device" note is a courtesy, not a control. The server's limits and Turnstile are the
  controls.
- Email verification would stop throwaway addresses but adds a step for every real visitor. That is the owner's
  decision.

**Tests:** `worker.test.js` (one email, two starts: one account; a second trial from one address, or past the day's
total, makes none).

## 7. First-payment discounts and self-referral are per account, not per person. **Business rule, unchanged**

The report says so itself: `docs/REFER_AND_EARN.md` states that a new account with a member's own code counts like a
customer's. Without verified identity (email, wallet or device), "one person" cannot be told apart from "one account".

Two things limit the cost:
- every such bonus needs a real USDT payment;
- the bonus is held for 24 hours, and the owner sends every withdrawal by hand, so they see each one first.

#4 has removed the repeat within one account.

If the owner wants it stricter, the options are:
- a minimum paid amount before a bonus counts;
- the owner's review of bonuses from accounts that share a payment address;
- email verification for trials.

## 8. Order limits were read, then written. **Agree**

**Change:** `Pay.SQL.create` now carries all three limits in its `WHERE`: 3 open orders per address, 10 orders an hour
per address, and 300 open orders in all. Checkouts sent at once can no longer all pass. When the write is refused,
the reason is read again so the message stays accurate.

**Tests:** `worker.test.js` (each limit refuses the write itself; each passes again once its count drops).

## 9. JSON bodies were read in full before the size check. **Agree**

**Change:** `readJson` uses a new `readCapped` (`worker/index.mjs`):
- a declared `Content-Length` over the limit is refused (413) before anything is read;
- otherwise the body is read as a stream and cancelled as soon as it passes the limit.

**Tests:** `worker.dev.js` (a 5 KB sign-in is refused with 413).

## 10. Ending an account kept its session; extending it later brought the old cookie back. **Agree**

**Change:** when the admin sets an end date in the past, the account is signed out, the same way as disabling it. Its
socket is told "expired". A customer whose time simply ran out keeps the session that the renewal checkout uses.

**Tests:** `worker.dev.js` (the admin expires an account and extends it again: the old cookie no longer works).

## 11. Google Fonts on the admin page. **Agree**

**Change:**
- The CSP allows Google Fonts only on a page that links them. `needs()` in `worker/security.mjs` has a new `fonts`
  entry; every other page gets `font-src 'self'` and no Google in `style-src`.
- The admin page links no fonts any more and uses the system fonts, so it loads nothing from outside.
- The comment at the top of `security.mjs` now says what is true.

**Kept:** the sign-in page and the checkout keep the brand fonts. They are plain CSS and font files; the page's
`img-src` and `connect-src` let nothing leave for another site.

**Tests:** `worker.test.js` (the admin page's policy has no Google; a page with fonts allows exactly the two hosts).

## Also fixed: deleting a used-up code lowered the hour's count

After 5 wrong tries, `loginCode` deleted the code. The hour's count ("5 codes an hour") counts the rows, so each
deletion freed a slot. Wrong code, new code, again: the limit never held. The row is now kept until the daily trim,
and a used-up code simply has no try left.

## On the report's other notes

- **The PBKDF2 timing check failing (8.7 ms against 8 ms):** that is the speed of the reviewer's device. On the
  Worker, hashing takes about 3 ms.
- **The "checked, no issue" section** matches what the code does. It was useful to have it stated.

## Live checks after the deploy

- `http://xauusdterminal.com/login` → 301 to `https://xauusdterminal.com/login`.
- A plain-http POST → 400 "Use https".
- https pages and static files carry `Strict-Transport-Security`.
- `/admin`'s CSP names no Google host.
