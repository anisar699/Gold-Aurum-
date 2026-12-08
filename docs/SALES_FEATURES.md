# Landing page, trials, app install, daily brief, help and support

These features turn the chart into something to sell. Everything runs on the Cloudflare Workers Free plan.

## Admin guide (Roman Urdu)

**Landing page (home page):** site kholne wale har us shakhs ko jo sign in nahi hai, ab `/` par landing page nazar
aata hai (pehle seedha login khulta tha). Is mein ye hain:
- chart ki khoobiyan aur asli screenshots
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

**Performance page hata diya gaya (2 Dec 2026):** public performance record (`/performance`, landing page ka
khulasa, aur server par har 15 minute chalne wala analyzer) site se nikal diya gaya, kyun ke naye customers ke
liye ye bharosemand tasveer nahi deta tha. Purane `/performance` links ab home page par le jate hain. Chart ke andar
Setups panel ka apna "Stats" view (har user ke apne browser ki history) waisa hi hai.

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
| Trials | `users.trial` (added to an existing table automatically), `POST /api/admin/users {trial: true}` = 24 hours |
| Installable app | `web/manifest.webmanifest`, `web/sw.js`, `web/offline.html`, `web/icons/` |
| Daily brief | `briefData`, `briefDraw`, `briefText` in `web/xau-live.html` (admins only) |

**The removed performance record.** The server-side tracker (`PerfHub` Durable Object, `worker/perf.mjs`, the
build's copy of the analyzer in `worker/engine.gen.mjs`) and its pages are gone:
- migration `v3` in `wrangler.jsonc` deletes the `PerfHub` class;
- `/performance` answers 301 to `/`.

The D1 `perf` table was dropped as well.

**Public paths:** `/`, `/trial`, `/pay`, `/help`, `/legal`, `/api/public/status`, `/manifest.webmanifest`, `/sw.js`,
`/offline.html`, `/icons/*.png`, `/img/*.jpg|png|webp` and `/fonts/*.woff2`. Everything else keeps the session rules of `docs/ACCOUNTS.md`.

**The service worker** caches only the offline page and two icons. Pages and data always come from the network, so
no signed-in content stays on a shared device. The CSP allows `worker-src 'self'` and `manifest-src 'self'`.

## Tests

- `worker.test.js`:
  - landing settings validation;
  - the trials column migration.
- `browser/site.js`: the landing page under its CSP (no performance record or link); screenshots load, the service
  worker registers, and the manifest and icons are checked.
- `browser/account.js`: the Daily brief for admins (image drawn, message content, 9:16 size); no brief and no Install
  button for a plain user.
- `npm run worker-dev`: landing at `/` for visitors, public files with their types, other files not reachable,
  trials (24 h, filter, count, sign-in, conversion), settings (and that users cannot change them), and the old
  `/performance` link sent home.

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

## Sales dashboard aur price data ka pehredar

**Sales (admin page ke sab se upar):**
- is mahine, pichhle mahine aur ab tak ki kamai (USDT jo paid orders mein aaya), sales ki ginti (naye aur renewals);
- paying customers (active accounts jo trial nahi);
- pichhle 30 din ke free trials mein se kitne paid bane (%);
- "Payments to check" (sunehri ho jata hai jab koi payment aap ke check ka intezar kar rahi ho);
- pichhle 6 mahine ki kamai ke bars.

Admin ke haath se banaye accounts (jinhon ne USDT ke baghair paise diye) kamai mein nahi gine jate, aur ab "Paying
customers" mein bhi nahi: wahan sirf woh active accounts hain jin ka koi paid USDT order hai. Admin ke diye hue accounts
neeche alag likhe hote hain ("N more given by admin").

**Price data ka pehredar (har 15 minute, cron ke saath):**
- Agar market khula ho (khulne ke 45 minute baad se) aur 30 minute tak naya price data na aaye, to aap ki Gmail par
  email aati hai, aur data wapas aane par "Price data is back". Email batati hai ke kaun sa hissa ruka hai (har cron run
  provider se uska apna naya candle bhi poochta hai):
  - "Price data stopped: the provider sends no new prices": provider khud naye prices nahi bhej raha (ya mil nahi raha).
    Customers ke live charts bhi isi provider se aate hain, to wo bhi ruke honge.
  - "Price data stopped: the stored history is not updating": provider theek hai, lekin hamari D1 history update nahi ho
    rahi. Live chart chalta rehta hai; page khulne par aane wali history, demo aur help status peeche reh jate hain.
- `/help` par bhi ab teen alag cheezein dikhti hain: Gold market, Live prices (provider, pichhle cron check ke mutabiq) aur
  Stored history (har 15 minute). Rozana break (17:00–18:00 New York) ke baad pehle 45 minute "catching up" dikhta hai,
  "delayed" nahi: is waqt archive ka 60–80 minute purana hona normal hai (break + 15 minute ka cron).
- Har tabdeeli ki email ek hi dafa aati hai.
- Market ki chhutti (25 December, 1 January waghera) ke din ye email aa sakti hai; email mein yahi likha hota hai.
- Code: `worker/watch.mjs` (market ke auqaat New York ke waqt se, daylight saving samet), haalat D1 settings ke
  `watchdog` mein; sales: `worker/sales.mjs`, `GET /api/admin/sales`.

## Live demo (`/demo`) aur code ki hifazat

**Demo:** `/demo` par asal chart recorded prices par chalta hai — bilkul wesa jaisa customer ko milta hai, lekin bina
sign-in, bina live feed.
- Landing page ke hero mein (bade screen par) yahi demo ek frame mein khud chal parta hai; phone par poster image hoti
  hai jo `/demo` kholti hai. CTA mein aur Help FAQ mein **"View live demo"** link hai.
- Demo mein **koi live connection nahi** jaati — data `/api/public/demo` se aata hai (jo site ke apne stored candles se
  banta hai). Data provider ka naam demo ke code mein ya network requests mein kahin nahi aata.
- Demo build se **live feed, account/session, password/renew, aur daily brief ka code nikal diya** jata hai
  (`web/tools/build_site.mjs` markers se). Build check karta hai ke biquote ka address demo mein na reh jaye.
- Demo page ko sirf **site ki apni** pages frame kar sakti hain (X-Frame-Options SAMEORIGIN), aur yahi ek page aisa hai.

**Code ki hifazat (minify):** chart (`app.html`) aur demo (`demo.html`) ka JavaScript build ke waqt **minify + mangle**
hota hai (terser se): variable names chhote, comments aur spaces hata diye jate hain, taake code parhna aur nakal karna
mushkil ho aur file chhoti ho (chart ~297KB se ~197KB). CSP ka hash minified page se bante hain.
- Ye asal "taala" nahi — jo chahe, browser mein phir bhi parh sakta hai. Site ki asal qeemat live data aur account hai.
- terser ek build dependency hai (root `package.json` + `package-lock.json`, `npm ci` se). Ab agar na mile to build
  ruk jata hai (audit C4: tests wahi page check karein jo serve hota hai); sirf local dekhne ke liye
  `AURUM_ALLOW_UNMINIFIED=1` se bina minify build ho sakta hai.

**Demo ka data:** `/api/public/demo` stored snapshot rows se banta hai aur ek ghanta cache hota hai, is liye demo har
cron update ke saath taaza rehta hai bina live connection ke.
