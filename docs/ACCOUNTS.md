# Accounts and sign-in (Cloudflare site)

The live chart (https://xauusdterminal.com/) is only for signed-in users; visitors get the
public landing page at `/` (see `docs/SALES_FEATURES.md` for the landing page, trials, the
installable app and the daily brief). The admin creates
every account with a username, a password and an access period. One account works on one device at a time.
Everything runs on the Cloudflare Workers Free plan; there is no extra cost.

## Admin guide (Roman Urdu)

**Pehli dafa (sirf ek baar):** `/setup` kholein. Wahan setup code daalein (jo aapko diya gaya hai), phir admin ka
username aur password chunein. Admin ban jane ke baad `/setup` band ho jata hai.

**Naya user banana:** `/admin` kholein → *New account*:
1. Username likhein (3–32 harf: a–z, 0–9, `.`, `-`, `_`; space nahi).
2. Password: *Generate* dabayein (12 harf ka mazboot password) ya khud likhein (kam az kam 8 harf).
3. Access period chunein (7 din, 1/3/6 mahine, 1 saal, ya No expiry), ya neeche khud date chunein. Access us din
   ke aakhir tak chalta hai.
4. Note (naam, phone, plan) sirf aap dekhte hain.
5. *Create account* dabayein. Neeche link, username, password aur date wala message ban jata hai. *Copy details*
   dabayein aur customer ko email (ya jahan wo ho) par bhej dein.

**User manage karna:** list mein *Manage* dabayein:
- **+7 days / +1 month / +3 months / +1 year**: purani end date mein mazeed waqt jorta hai (agar date guzar chuki
  ho to aaj se). Phir *Save changes* dabayein.
- **No expiry**: kabhi expire nahi hoga.
- **Disabled**: user sign in nahi kar sakta, aur khuli hui site foran band ho jati hai.
- **New password → Set**: naya password lagta hai aur user har jagah se sign out ho jata hai.
- **Sign out now**: user ko foran sign out karta hai (account chalta rehta hai).
- **Delete account**: account aur uski sign-in history hamesha ke liye mit jati hai.
- **Sign-in history**: kab, kis IP aur kis browser se login hua, aur ghalat password ki koshishein.

**Upar ke dabbe:** All, Active, Expiring in 7 days, Expired, Disabled. Kisi par click karein to list usi tarah
filter ho jati hai. Search mein username ya note ka koi hissa likhein.

**Ek waqt mein ek device:** user doosre phone ya computer par login kare to pehle wala device 1–2 second mein
sign-in page par chala jata hai, aur wahan likha aata hai ke account doosri jagah khula hai.

**Expiry:** date guzarte hi user ki khuli hui site band ho jati hai aur wo dobara sign in nahi kar sakta. Date
barhane ke baad user dobara sign in kar leta hai. Agar user ne beech mein renew kar liya ho (doosre tab mein USDT se),
to khuli hui site band nahi hoti, nayi date dikha deti hai.

**Admin sign-in code (2 Dec 2026 se):** admin account ka password sahi hone ke baad site aap ki Gmail par 6 hindson
ka code bhejti hai (subject "Admin sign-in code: 123456"). Wo code sign-in page par likhein, tab admin khulta hai.
- Code 10 minute chalta hai, 5 ghalat koshishon ke baad band ho jata hai, aur ghante mein 5 codes tak bheje jate hain.
  Ye ginti database mein ek hi qadam mein hoti hai, is liye ek saath bheji gayi bohat si koshishein bhi had se aage nahi
  ja saktin. Password badalne par purane codes khatam ho jate hain.
- Code ke baghair, sirf password se, admin account nahi khulta. Is liye password chori bhi ho jaye to koi wallet
  address nahi badal sakta.
- Agar aisi code wali email aaye jab aap ne sign in na kiya ho, to koi aap ka password jaanta hai: foran password
  badlein.
- Customers (aam users) ke liye koi code nahi, sirf password.

**Security alerts (email):** USDT wallet address badalne par, aur kisi account ko admin banane par, aap ki Gmail par
foran email aati hai.

**Galat password:** 5 dafa ghalat password par account 15 minute ke liye lock ho jata hai. Admin naya password
laga de to lock foran khul jata hai.

**Customer khud password badle:** chart ke neeche status bar mein **Password** dabata hai, purana password aur naya
password (do dafa) likhta hai. Purana ghalat ho to wo bhi 5 ghalat koshishon wale lock mein ginta hai. Sign-in
history mein "changed the password" likha aata hai.

**Password bhool gaya (support email):** sign-in page par **"Forgot your password?"** aur chart ke Password box mein
link customer ka email app khol deta hai. Email support address par jati hai (admin page → Landing page → *Customer
support email*; abhi `support@xauusdterminal.com`, jo aap ki Gmail par forward hota hai), aur us mein username pehle se likha hota hai.
1. Pehle tasalli karein ke email karne wala hi account ka malik hai. Accounts list mein us account ka note dekhein
   (khareedte waqt diya gaya email ya contact wahan hota hai), ya us se payment ki transaction ID maangein aur
   USDT orders mein milayein. Sirf username par kabhi naya password na dein.
2. Phir *Manage* → *New password* → *Set*, aur naya password usi email par jawab mein bhej dein.

**Renewal yaad-dihani:** access khatam hone se 3 din pehle chart ke upar sunehri patti aati hai: "Your access ends in
2 days … Renew now" (trial par: "Your free trial ends in 5 hours … Get full access"). Button USDT checkout par le jata
hai. "×" dabane se wo agle din tak chhup jati hai.

**Backup:** admin page ke neeche **Backup** → *Download accounts (CSV)* aur *Download USDT orders (CSV)*. Ye Excel ya
Google Sheets mein khulti hain. Hafte mein ek dafa download kar ke sambhal lein. In mein passwords nahi hote. Kabhi
database ka masla ho to in se har customer ka naam, end date aur contact mil jata hai. (Poora database Cloudflare D1
ki apni "Time Travel" se bhi pichhle dino ki halat par wapas laya ja sakta hai.)

## How it works

| Part | Where |
|---|---|
| Router, sign-in, admin API, page serving, candle history | `worker/index.mjs` |
| Passwords, session cookie, validation, account SQL | `worker/auth.mjs` |
| The admin's CSV backup (accounts, USDT orders) | `worker/export.mjs` |
| One Durable Object per user, holding its open pages | `worker/session-hub.mjs` (`SessionHub`) |
| Security headers (CSP from each page's inline script hash) | `worker/security.mjs` (also used by the build) |
| Pages | `web/xau-live.html` → `dist/app.html`, `web/login.html`, `web/admin.html` (`node web/tools/build_site.mjs`) |
| Config | `wrangler.jsonc`: `assets.run_worker_first` (every request passes the session check, except the public static files `/img`, `/icons`, `/fonts`, the manifest, `/sw.js` and `/offline.html`), the `SESSIONS` Durable Object binding with its SQLite migration, D1 `DB` |

- **Nothing private without a session.** Every request runs the Worker first. `/` serves the chart only to a
  signed-in user; a visitor gets the landing page, and a session that just ended goes to `/login` with its reason. The Worker adds `<meta name="aurum-account">` (username, role, access end) to
  `<head>`, and the page's inline script and its CSP hash stay unchanged. `/api/history` needs a session.
  `/api/history/status`, `/admin` and `/api/admin/*` need the admin role. Unknown paths are 404, and the asset files
  are not reachable by name.
- **Passwords** are stored as PBKDF2-SHA256 with a random 16-byte salt and 20,000 iterations (about 3 ms, inside the
  Free plan's 10 ms CPU per request). The admin page generates 12-character random passwords by default; long random
  passwords are what really protect a leaked table. An unknown username costs the same work as a wrong password.
  Five wrong passwords lock the account for 15 minutes. Each try is counted in D1 by one statement before the
  password is checked (`A.SQL.attempt`), so tries sent all at once cannot get past the five; a right password clears
  the count. One network address gets 20 tries in 15 minutes (the `limits` table, `worker/limits.mjs`; a right
  password gives its try back), for every Worker instance alike. The password change and the withdrawal's password
  check use the same counted try (security review 2026-12-08, #2).
- **HTTPS only.** The Worker sends a plain-http page visit to https (301) and refuses any other plain-http request
  (400); every https answer carries `Strict-Transport-Security: max-age=31536000; includeSubDomains`, and so do the
  static files (`dist/_headers`). Local testing (localhost, 127.0.0.1) is left on http (security review #5).
- **Sessions.** The cookie `aurum_session=<user id>.<random 256-bit token>` is HttpOnly, SameSite=Lax, Secure on
  https (which is every request on the site), and lasts 30 days. The users table keeps only the token's SHA-256 (`sid`) and when it was issued. A new
  login replaces `sid`, so the older device's cookie stops matching on its next request. Its open page is also told
  at once: the page keeps a WebSocket to `/api/session/ws`, which the Worker hands to the user's `SessionHub` after
  checking the cookie. On a login the hub sends `{type:"logout", reason:"other-device"}` to every socket of another
  session and closes it (code 4001). The same happens on disable (`disabled`), password change (`password`),
  "Sign out now" (`admin`) and an expiry set in the past (`expired`). The page then goes to `/login?r=<reason>`,
  which shows the reason. If its socket drops, the page reconnects. If the server then refuses the socket, the page
  asks `/api/session` why.
  **Admins are the exception.** An account with the `admin` role may be signed in on several devices at once (the
  owner's phone and laptop). Each admin sign-in is also written to the `admin_sessions` table (token hash and issue
  time; the newest 10 are kept, 30 days each), and the cookie is accepted if it is the newest one in `sid` or is listed
  there. A new admin sign-in signs nobody out (the hub is told not to close the other pages). Signing out ends that
  device only. Another admin setting a new password, disabling or expiring the account, removing the role, or "Sign
  out now" ends all of them. The sign-in still needs the password and the emailed code. Customers are unchanged.
- **Forgery.**
  - POST and DELETE must come from the site's own origin. A request the browser marks `Sec-Fetch-Site` other than
    `same-origin` (or `none`) is refused.
  - Posts must be JSON, sign-out included; no cross-site form can send that.
  - The session socket needs our `Origin`, which browsers always send with a WebSocket.
  - Together with SameSite=Lax cookies this closes cross-site request forgery.
  - Pages send `X-Frame-Options: DENY` and `frame-ancestors 'none'`.
  - Each page's CSP allows only the outside scripts and connections that page uses. It is worked out from the page
    (`worker/security.mjs` `needs()`), so the sign-in and admin pages allow nothing from outside.
- **The page's end date.** At the access end date the chart asks `/api/session`, and the server's answer decides:
  - a 401 signs the page out with its reason;
  - a valid session (renewed meanwhile) is timed again from the server's clock (`now` in the answer), so a device
    clock running ahead never signs out early;
  - no answer: it asks again in 30 s.

  Coming back to a hidden tab pings the socket at once.
- **Own password.** `POST /api/account/password {current, password}` (signed in, same origin, JSON). The current
  password is verified, and wrong ones count towards the same 5-try lock as sign-in. The session stays signed in.
  Both outcomes go into the sign-in history.
- **Support email.** Stored with the landing settings (`support`, default `support@xauusdterminal.com`, empty
  turns the links off). The Worker adds it as `<meta name="aurum-site">` to the sign-in page and the chart. There is no
  automatic reset: accounts have no verified email, so the admin checks ownership and sets a new password.
- **Renewal reminder.** The chart shows a notice from 3 days before `exp` (hours for the last day, trial wording for a
  trial account). Dismissal is kept per day in `localStorage`. The two notices (offline/snapshot and renewal) sit in
  one always-present `.notices` box, so the frame's grid keeps the status bar in its own row.
- **Backup.** `GET /api/admin/export/users.csv` and `/api/admin/export/orders.csv` (admin only). UTF-8 with a byte
  order mark, dates in UTC. There are no password hashes or sessions in the files. A cell that a spreadsheet would read
  as a formula gets a leading apostrophe.
- **First admin.** `/setup` works only while no admin exists, and only with the Worker secret `SETUP_TOKEN`. Set the
  secret in the Cloudflare dashboard (Worker → Settings → Variables and Secrets) or with the API. Once an admin
  exists, `/setup` redirects to `/login`. The secret can be deleted afterwards.
- **Tables** (in the existing D1 database `aurum-history`, created on first use; a new Worker instance only reads the
  `schema` setting to see they are current, and runs the CREATE statements when `SCHEMA_VERSION` in
  `worker/index.mjs` is higher): `users` (username unique, case-
  insensitive; role `user`/`admin`; `expires` as unix seconds or NULL; `disabled`; `note`; session hash; last login,
  address and browser; failure count and lock) and `logins` (every attempt with its result and reason, kept 90 days,
  trimmed by the daily cron), and `limits` (the tries per network address; trimmed daily). `SCHEMA_VERSION` is 11.

## Free-plan budget

| Limit (per day) | Use | Room |
|---|---|---|
| Worker requests 100,000 | about 9 per page visit (page, session socket, 7 history timeframes) + 2 per reconnect | about 10,000 visits a day |
| Durable Object requests 100,000 | 1 per page visit or reconnect, 1 per login | far more than the Worker limit |
| D1 rows read 5,000,000 | about 16 per visit (session checks + one snapshot row per timeframe), the cron about 1,000 per run | hundreds of thousands of visits |
| D1 rows written 100,000 | 2 per login, the cron's changed candles + 7 snapshot rows per run | ample |

The keep-alive ping every 30 s is answered by the hub's auto-response without waking it, and Cloudflare does not
bill it. The candle history used to read up to 8,400 rows per visit; it now serves one ready-made row per
timeframe (`snap`), which the cron updates with each run's changes and rebuilds daily.

If the site outgrows the Free plan (well over 1,000 daily users opening the chart several times each), Workers Paid
($5 a month) includes 10 million requests.

## Limits

- One device at a time is enforced for customers (not for admins), but sharing a password is not prevented: the account then works on one device
  at a time, and the sign-in history shows the addresses.
- The chart's live prices come from biquote.io directly to the browser. Sign-in protects this site (the page, its
  analysis code and the history store), not biquote's public feed. A signed-in user could save the page. Two cheap
  checks close an unchanged copy (security review #1): opened from a file, it goes to the site's sign-in page at
  once (`?r=saved-copy`); kept open with no answer from the site, it signs out 10 minutes after the access ends. A
  copy someone edits to remove those checks has no session and no stored history, but would still draw biquote's live
  candles: the feed is public, and proxying it through the Worker does not fit the Free plan's requests.
- The Claude artifact copy of the chart (snapshot data, no live feed) is a separate public link and has no sign-in.
  Unpublish it if it should not be public.

## Tests

- `web/tests/worker.test.js`: password hashing and verification, the cookie, the session rules (other device,
  expired, disabled, 30 days), username and password rules, and the account SQL on SQLite (list filters, search,
  stats, unique names, delete). Also the history snapshot merge.
- `web/tests/browser/account.js`: the chart page's account bar. It checks:
  - the logout message and a refused socket;
  - an expiry in the past (and one renewed meanwhile, which keeps the page open with the new date);
  - the status bar staying inside the window;
  - the renewal reminder (with a dismissal that lasts the day) and a trial's version of it;
  - the Password box with its support link;
  - Sign out, and no account at all.
- `web/tests/browser/site.js`: the pages under their own CSP, the sign-in page's messages and request, and
  "Forgot your password?" (username first, then an email to support).
- `npm run worker-dev`: the real Worker under `wrangler dev` with local D1 and Durable Objects. It covers setup,
  sign-in, lockout, history from the snapshot, the admin API, the one-device rule over the session socket and in a
  browser, expiry, disable, and cross-site refusal; a customer changing their own password; the support email on
  the sign-in and chart pages; and the CSV backup (admin only, no password hashes).
