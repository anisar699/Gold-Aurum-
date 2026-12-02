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
- **Customer support email** (abhi `support@xauusdterminal.com`, jo Cloudflare Email Routing se aap ki Gmail
  `xauusdterminal.support@gmail.com` par forward hota hai): customer se har rabta isi email par hota hai.
  - Plan wale "Or email us" buttons customer ka email app is address par kholte hain, aur subject aur message pehle
    se likhe hote hain.
  - Home page ke footer aur FAQ ("How do I contact you?") mein ye address likha bhi nazar aata hai, taake jis phone
    ya computer par email app na ho wahan bhi customer use copy kar sake.
  - Yahi address "Forgot your password?", chart ke Password box aur checkout ("Email us about this order") mein bhi
    istemal hota hai.
  - Pehle wala WhatsApp number ab kahin istemal nahi hota.
- **Plans:** zyada se zyada 4. Har plan ke liye naam, qeemat (jaise `Rs 3,000`), muddat (jaise `per month`) aur
  khoobiyan (har line par ek) likhein. Jis plan par "Most popular" lagayenge, wo chamakta hua dikhega.
- Koi plan na ho to landing page par "Ask by email" aata hai.
- "Save landing page" dabane ke baad tabdeeli zyada se zyada ek minute mein home page par aa jati hai.

**Khud-ba-khud free trial (`/trial`):** home page ke "Start 1-day free trial" buttons ab seedha trial page kholte
hain.
- Customer username, password aur apni email likhta hai, aur Cloudflare ka check pass karta hai.
- Account **foran** ban jata hai (24 ghante, "Trial" ke nishan ke saath), aur customer seedha chart mein sign in ho
  jata hai. Aap ko kuch nahi karna padta.
- Account ke note mein `free trial (self-serve) · <email>` likha hota hai, taake aap customer ko email kar sakein.
- Ghalat istemal ki rok:
  - ek email se ek hi trial (Gmail ke dots aur `+` wale naam ek hi gine jate hain);
  - ek internet address se 24 ghante mein ek trial;
  - din mein kul 100 trials;
  - device bhi yaad rakhta hai ke wahan trial ho chuka hai.
- Trial khatam hone se pehle chart par "Your free trial ends in … Get full access" aata hai. Wahan se USDT payment
  karne par **wahi account** paid ho jata hai (trial ka nishan hat jata hai).
- Admin page → Landing page mein "Offer the free 1-day trial" ka tick hata dein to trial band ho jata hai.

**Admin ka 1-day trial (pehle jaisa):** admin page par **Create 1-day trial** dabayein. Is ki koi hadd nahi. Is se:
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

## Help & Support (`/help`) aur legal page (`/legal`)

**Customer ke liye `/help`** (har page ke footer mein "Help", chart ke status bar mein bhi):
- **Search box:** "payment", "password" jaise lafz likhte hi neeche ke jawab filter ho jate hain.
- **Quick links:** free trial, plan khareedna ya renew, "My USDT order" (isi device par chhoda hua order), forgot
  password, contact.
- **Live status:** market khula hai ya band (kitni der mein khulega ya band hoga), aur price data chal raha hai ya ruka.
- **Gold market ke auqaat:** New York ke waqt ke saath customer ke apne waqt mein bhi.
- **Sawal jawab:** shuru karna, USDT payments, account, chart ka istemal, aur aam masle.
- **Contact form:** mozu (Payment / Account / Trial / Technical / Other), customer ki email, username (signed in ho to
  khud), order ID (payment ke mozu par khud bhar jata hai) aur message, Turnstile ke saath. Bhejne par customer ko
  **ticket number** milta hai (jaise #1042). Ek internet connection se ghante mein 5 messages tak.

**Aap ke liye: admin page → Support inbox.**
- Naye messages ki ginti sunehri nishan mein hoti hai.
- Har message par:
  - **Reply:** aap ki email app mein jawab khulta hai, customer ka message quote ho kar;
  - **Done:** jawab de diya;
  - **Order page:** agar order ID diya ho;
  - **Delete.**
- Filters: New / Done / All.
- Har naye message ki email aap ki Gmail par aati hai (neeche dekhein).

## Support email aur notifications

- **`support@xauusdterminal.com`**: site par har jagah yahi address dikhta hai. Cloudflare Email Routing is par aayi
  har email aap ki Gmail `xauusdterminal.support@gmail.com` par forward karta hai (mufat). Domain ke kisi aur address
  par aayi email gira di jati hai.
- Jawab Gmail se dene par customer ko aap ka Gmail address nazar aata hai. `support@` se jawab bhejne ke liye email
  ka bhejne wala server chahiye, jo abhi nahi.
- **Notification emails** `notify@xauusdterminal.com` se aap ki Gmail par aati hain:
  - **Contact form ka naya message** (subject `[#1042] Payment · customer@…`). Isi email par **Reply** dabane se
    jawab seedha customer ko jata hai. Phir admin page ke Support inbox mein use **Done** kar dein.
  - **Nayi sale** ("New sale: 3 Months · 27.0347 USDT · username"): kis ne kya khareeda, raqam, access kab tak aur
    transaction ka link.
  - **Payment to check**: jab payment "To check" mein jaye (amount alag, username pehle se liya hua, ya do log ek
    hi transaction ka dawa karein). Wallet mein dekh kar admin page par Approve ya Cancel karein.
- Ye emails Cloudflare ke `send_email` se jati hain. Verified Gmail par bhejna Free plan par bhi mufat hai.
- Pehli emails Gmail ke spam mein ja sakti hain. Ek email ko "Not spam" kar dein, aur `notify@xauusdterminal.com` ko
  contacts mein daal lein.

**Legal page `/legal`:**
- Chaar hisse: Terms of Service, Privacy Policy, Refund Policy, Risk Disclaimer.
- `/terms`, `/privacy`, `/refund` aur `/risk` bhi wahin le jate hain.
- Checkout par "By continuing you agree to the Terms and the Refund Policy", aur trial page par Terms aur Privacy ka
  zikr hai.
- **Zaroori:** ye aam istemal ke liye ek mazboot draft hai, wakeel ki likhi hui cheez nahi. Refund ke din (7) aur
  shartein aap ka faisla hain. Kisi wakeel se ek nazar dekh lein, khaas taur par ye ke kis mulk ka qanoon lagega.
