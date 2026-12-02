# Landing page, performance record, trials, app install and daily brief

These five features turn the chart into something to sell. Everything runs on the Cloudflare Workers Free plan.

## Admin guide (Roman Urdu)

**Landing page (home page):** site kholne wale har us shakhs ko jo sign in nahi hai, ab `/` par landing page nazar
aata hai (pehle seedha login khulta tha). Is mein ye hain:
- chart ki khoobiyan aur asli screenshots
- performance ka khulasa
- plans aur unki qeematein
- "Start 1-day free trial" ka button
- sawal jawab (FAQ)

Sign-in kiya hua user `/` par seedha chart dekhta hai.

**Landing page settings:** `/admin` mein neeche **Landing page** wala hissa hai:
- **Customer support email** (abhi `xauusdterminal.support@gmail.com`): customer se har rabta isi email par hota hai.
  - "Free trial" aur plan wale buttons customer ka email app is address par kholte hain, aur subject aur message
    pehle se likhe hote hain. Trial ki email mein customer apna pasandeeda username bhi likhta hai.
  - Home page ke footer aur FAQ ("How do I contact you?") mein ye address likha bhi nazar aata hai, taake jis phone
    ya computer par email app na ho wahan bhi customer use copy kar sake.
  - Yahi address "Forgot your password?", chart ke Password box aur checkout ("Email us about this order") mein bhi
    istemal hota hai.
  - Pehle wala WhatsApp number ab kahin istemal nahi hota.
- **Plans:** zyada se zyada 4. Har plan ke liye naam, qeemat (jaise `Rs 3,000`), muddat (jaise `per month`) aur
  khoobiyan (har line par ek) likhein. Jis plan par "Most popular" lagayenge, wo chamakta hua dikhega.
- Koi plan na ho to landing page par "Ask by email" aata hai.
- "Save landing page" dabane ke baad tabdeeli zyada se zyada ek minute mein home page par aa jati hai.

**1-day trial:** admin page par **Create 1-day trial** dabayein. Is se:
- username (`trial-1234`) aur password khud ban jate hain, aur access theek 24 ghante ka hota hai;
- upar username likh dein to wahi naam istemal hota hai;
- neeche *Copy details* wala message ban jata hai (us ke aakhir mein support email bhi hota hai). Use customer ki email
  ke jawab mein bhej dein.

Trial accounts par "Trial" ka nishan hota hai, aur upar "Trials running" ka dabba aur "Trials" filter hai. Jab
customer paise de de, to *Manage* mein "Trial account" ka tick hata dein aur +1 month (ya koi aur muddat) laga dein.

**Performance page (`/performance`):** ye public page hai aur khud hi update hota hai:
- har 15 minute baad server chart wala hi setup analyzer chalata hai;
- jo setup bane uska entry, SL aur TP record hota hai, aur trade khatam hone par nateeja (R) bhi;
- sirf khatam hui trades dikhti hain; khuli setups sirf sign-in users ke liye hain.

Record deploy ke waqt se shuru hota hai, isliye shuru mein khali hoga. Achhi tasveer banne mein kuch hafte
lagenge, aur 30 se kam trades ka nateeja kuch saabit nahi karta.

**App install:**
- **Android/Chrome:** chart ke neeche status bar mein "Install app" aata hai (landing page par bhi), aur install ke
  baad home screen par Aurum ka icon ban jata hai.
- **iPhone:** Share → "Add to Home Screen" (button dabane par yahi hidayat dikhti hai).
- Internet na ho to app "You are offline" page dikhata hai.

**Daily brief (sirf admin):** chart ke neeche status bar mein **Daily brief** dabayein. Us waqt ke chart se:
- ek tasveer banti hai: 4:5 (post) ya 9:16 (status);
- us mein price, har timeframe (15m, 1H, 4H, 1D) ka bias, qareeb ke 3 resistance aur 3 support, daily pivots,
  liquidity aur daily ATR hote hain;
- saath WhatsApp ke liye text message bhi banta hai.

*Download image* aur *Copy message* dabayein, aur Facebook, Instagram ya WhatsApp status par lagayein.

## How it works

| Part | Where |
|---|---|
| Landing page, at `/` for visitors | `web/home.html` → `dist/home.html`; the Worker adds the admin's settings as `<meta name="aurum-site">` |
| Landing settings | `worker/site.mjs` (validation), D1 `settings` row `site`, `GET/POST /api/admin/settings` |
| Performance record | `worker/perf.mjs` (tracker and summary), `worker/perf-hub.mjs` (`PerfHub` Durable Object), D1 `perf` table, `GET /api/public/perf`, `web/perf.html` at `/performance` |
| The analyzer on the server | `web/tools/engine.mjs` copies the page's analysis functions into `worker/engine.gen.mjs` on every build (generated, not committed) |
| Trials | `users.trial` (added to an existing table automatically), `POST /api/admin/users {trial: true}` = 24 hours |
| Installable app | `web/manifest.webmanifest`, `web/sw.js`, `web/offline.html`, `web/icons/` |
| Daily brief | `briefData`, `briefDraw`, `briefText` in `web/xau-live.html` (admins only) |

**Performance record.**
- **When it runs:** after each 15-minute cron run, the Worker calls `PerfHub.track('scalp')` and then
  `track('intraday')`. Each call is its own Durable Object invocation, so it has its own CPU budget, separate from the
  cron's.
- **What it analyses:** the chart's own `saRun` runs on the newest 500 closed execution candles (5m for Scalp, 15m for
  Intraday) from the stored snapshot rows, with types A, B and C, the default settings ($0.25 assumed spread, 50/30/20
  split, breakeven after TP1) and no live gate.
- **What it records:** setups whose signal candle closed after the record began (`settings.perf_start`, set by the
  first run) are recorded the way the page's journal records them. Levels and rules stay as published, events are only
  appended, and a finished trade is final.
- **CPU:** measured at about 5 ms (Scalp) and 8 ms (Intraday) for 400 candles in Node.
- **The public summary:** it counts finished trades that filled. Expired and invalidated setups never had a position.
  It is cached two minutes per isolate.

**Public paths:** `/`, `/performance`, `/api/public/perf`, `/manifest.webmanifest`, `/sw.js`, `/offline.html`,
`/icons/*.png` and `/img/*.jpg|png|webp`. Everything else keeps the session rules of `docs/ACCOUNTS.md`.

**The service worker** caches only the offline page and two icons. Pages and data always come from the network, so
no signed-in content stays on a shared device. The CSP allows `worker-src 'self'` and `manifest-src 'self'`.

## Tests

- `worker.test.js`:
  - the generated engine gives exactly the page's setups;
  - the tracker on SQLite records only setups after the start, a second run changes nothing, and finished trades are
    final;
  - the summary's counting;
  - landing settings validation;
  - the trials column migration.
- `browser/site.js`: landing and performance pages under their CSP; screenshots load, the service worker registers,
  and the manifest and icons are checked.
- `browser/account.js`: the Daily brief for admins (image drawn, message content, 9:16 size); no brief and no Install
  button for a plain user.
- `npm run worker-dev`: landing at `/` for visitors, public files with their types, other files not reachable,
  trials (24 h, filter, count, sign-in, conversion), settings (and that users cannot change them), the record started
  by the cron run.
