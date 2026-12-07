# USDT payments (TRC20 and BEP20), automatic accounts and renewals

Customers pay in USDT straight to the admin's own wallet. The site checks the payment on the blockchain, then creates
the account (or extends it) on its own. It runs on the Cloudflare Workers Free plan, with no payment company and no
API keys.

Partners who bring customers (referral codes, their share of each payment, payouts): see `REFERRALS.md`.
Customers who refer others and pay renewals from their bonus balance: see `REFER_AND_EARN.md`.

## Admin guide (Roman Urdu)

**Pehli dafa ki setting** (`/admin` → neeche *Landing page* wala hissa):
1. **USDT TRC20 address** (T se shuru) aur/ya **USDT BEP20 address** (0x se shuru) daalein.
   - Ye apne **Binance Web3 Wallet** (ya Trust Wallet) ke address hon, Binance exchange ka deposit address nahi.
     Exchange ke andar ki transfer blockchain par nazar nahi aati, isliye site use pakad nahi sakti.
   - Address hamesha copy-paste karein. TRC20 address ka checksum site khud check karti hai, ghalat address save nahi hota.
2. Har plan mein **USDT price** (jaise `10`) aur **Days of access** (jaise `30`) bharein. Abhi teen plan hain: Monthly
   ($10, 30 din), 3 Months ($27, 90 din, "Most popular") aur Yearly ($90, 365 din). Purane "$10 / Per Month"
   jaise plan mein ye khud bhar jate hain.
3. **"Accept USDT"** par tick lagayein aur *Save* dabayein.
4. **Zaroori:** pehle apne aap ko ek chhoti test payment bhej kar dekh lein ke address sahi hai.

**Customer ke liye kaise chalta hai:**
1. Landing page par plan ke neeche **"Pay 10 USDT · instant access"** dabata hai, ya seedha `/pay` kholta hai.
2. Naya account ho to username aur password khud chunta hai; renewal ho to apna username likhta hai. Apna email
   (optional) deta hai. Phir network chunta hai.
3. Site **exact amount** dikhati hai, jaise `10.0347 USDT`. Aakhri ankon se order pehchana jata hai.
4. Site address aur QR code bhi dikhati hai, aur 60 minute ka timer chalta hai.
5. Payment aate hi (TRC20 ~1 minute, BEP20 ~15 second) page khud "Your account is ready" dikha deta hai. Customer
   apne chune hue password se sign in karta hai.
   - Admin page ki Accounts list mein ye account baqi accounts ki tarah hi aata hai. Us ke note mein kharidari aur
     customer ka contact hota hai (jaise `paid Pro Plan · TRC20 10.0347 USDT · tg @john`).
   - Manage se aap expiry, password, disable aur delete sab kar sakte hain. Customer ka chuna hua password aap dekh
     nahi sakte (sirf hash hai), lekin naya laga sakte hain.
6. Renewal mein access purani end date ke upar barh jata hai; agar access khatam ho chuka tha to aaj se.

**Agar amount exact nahi** (exchange ne fee kaat li ho, ya customer ne gol raqam bheji ho): customer apni transaction ID
paste karta hai.
- Bilkul exact amount ho to account foran ban jata hai.
- Koi bhi aur amount ho (kam ya zyada) to order **"To check"** mein aa jata hai, khud account nahi banta.
  - Wajah: aap ke address par aane wali har payment blockchain par sab ko nazar aati hai. Koi doosra shakhs kisi aur
    ki payment ki transaction ID apne order mein daal sakta tha.
  - Admin page → **USDT orders** → apne wallet mein payment dekhein. Customer se tasalli karein (contact, order ID),
    phir **Approve** dabayein, account ban jayega. Ya **Cancel** karein.
- Agar do orders ek hi transaction ka dawa karein, to dono "To check" mein nazar aate hain; note mein likha hota hai
  "claims the same transaction as order …". Jo customer sahi saabit ho, usay Approve karein aur doosre ko Cancel.

**Email:** har nayi sale ("New sale") aur har "To check" wali payment ("Payment to check") ki email aap ki Gmail par
aati hai, raqam, username aur transaction ke link ke saath.

**USDT orders list:** har order ka waqt, username (naya ya renewal), plan, amount, network, status (Waiting, Paid,
To check, Expired) aur "Transaction" ka link (Tronscan/BscScan) yahan nazar aata hai. Approve tabhi karein jab wallet
mein payment pakki nazar aa rahi ho.
- Agar koi order 10 minute se zyada **"Processing"** mein ruka rahe (beech mein database ka masla aa gaya ho), to us
  par bhi Approve/Cancel aa jata hai. Approve se pehle Accounts list mein dekh lein ke account ban/barh to nahi chuka.

**Hifazat:**
- Site ke paas sirf aapka public address hai. Private key ya seed phrase site ko kabhi nahi chahiye; site paisa sirf
  aata dekh sakti hai, nikaal nahi sakti.
- Customer ka password kahin saaf likha nahi rehta, sirf hash. Account ban jane ke baad order se wo bhi mit jata hai.
- Ek transaction sirf ek order par lagti hai.
- Koi doosre customer ki payment (blockchain par sab ko nazar aati hai) apne order mein paste kare to wo nahi lagti: jis
  order ka exact amount us payment mein hai, payment usi order par lagti hai. Order banne se pehle ki payment kabhi nahi
  lagti.
- Checkout par Cloudflare Turnstile (chhota sa "main insaan hoon" check, aksar khud ho jata hai) hai, taake koi script
  hazaron jaali orders bana kar checkout band na kar sake. Ek internet address se ek waqt mein 3 khule orders aur
  ghante mein 10 orders tak.
  - Check fail ho jaye to page customer ko wajah aur hal batata hai, aur "Try again" button deta hai. Sab se aam wajah:
    phone ke browser mein **"Desktop site"** mode on ho. Phone tab khud ko computer batata hai aur Cloudflare tasdeeq
    nahi kar pata. Is mode ko band kar ke page reload karne se check foran pass ho jata hai. VPN ya ad blocker bhi ye
    kar sakte hain.

## How it works

| Part | Where |
|---|---|
| Orders, unique amounts, chain checks, applying a payment | `worker/pay.mjs` |
| APIs and the cron scan | `worker/index.mjs`: `POST /api/pay/order`, `GET /api/pay/order/<id>`, `POST /api/pay/order/<id>/txid`, `GET/POST /api/admin/orders[/<id>]` |
| Settings (addresses, each plan's `usd` and `days`) | `worker/site.mjs` (the public pages get the networks that are on, never the addresses) |
| Checkout page | `web/pay.html` at `/pay` and `/pay/<order id>`; QR code by qrcode-generator 1.4.4 from jsDelivr with its SRI hash |
| Links | landing plan cards, "Renew" in the chart's status bar, "Renew with USDT" on the sign-in page for an expired account |

- **Orders.**
  - The amount is the plan's price plus k/10000 USDT (k 1–999). It is never one that the same network used in the last
    25 hours, so a late payment cannot match a newer order.
  - An order is open 60 minutes and still scanned for 15 more (confirmations, the next cron run).
  - A transaction ID is accepted for 24 hours.
  - The id is 128 random bits; only its page knows it.
  - A new account's password is hashed when the order is made, and the hash is cleared once the account exists.
  - A new account's username is held by its open order, and by one being applied or waiting for the admin.
  - **Abuse limits.**
    - Cloudflare Turnstile on the checkout (`TURNSTILE_SITEKEY` variable, `TURNSTILE_SECRET` secret). The Worker
      checks the token with Cloudflare before anything else costly.
    - Per address, counted in D1 so every Worker instance agrees: 3 open orders at a time and 10 orders an hour.
    - 300 open orders in all.
    - The counts are part of the order's own write (`Pay.SQL.create`), so checkouts sent at the same moment cannot all
      pass them (security review 2026-12-08, #8).
    - A trial account's first payment (the one that gets a partner's discount) has one open order at a time
      (security review #4).
    - The free amount is picked from the free ones (never by chance), and the password is hashed only after every
      cheap check passed.
  - A renewal answers "cannot be renewed online" alike for a missing, disabled or no-expiry account, so the checkout
    does not reveal which accounts exist or which is the admin's.
- **Finding payments.**
  - Tron: `GET https://api.trongrid.io/v1/accounts/<address>/transactions/trc20?only_to=true&only_confirmed=true&contract_address=<USDT>&min_timestamp=…`.
  - BNB Smart Chain: `eth_getLogs` for USDT `Transfer` logs to the address, on `https://bsc-rpc.publicnode.com`
    (fallback `https://bsc-dataseed.bnbchain.org`, which serves only blocks and receipts).
    - The range runs from the block at order time up to the newest **finalized** block. Without that tag it stops 60
      blocks below the head, about 30 s.
    - It is read in chunks of at most 5,000 blocks (BSC makes a block every ~0.45 s, so 75 minutes is ~10,000 blocks),
      and never more than 20,000 blocks back.
  - A transfer of exactly the amount, made after the order, not used before, pays it.
  - The checkout page asks every 15 s, and each Worker instance asks the chain at most every 15 s per network. The cron
    run (every 15 min) also scans and closes old orders.
  - `TRONGRID_KEY` (a secret) and `TRON_API` / `BSC_RPC` (variables) can change the sources.
- **By transaction ID.**
  - Tron: the transaction among the address's confirmed USDT transfers made after the order, read over up to 5 pages
    of 200.
  - BSC: the receipt (status 1, in a final block, after the order's block), with its USDT `Transfer` logs to the
    address.
  - It pays the order only if it brings the exact amount. Any other amount sends the order to review with the amount
    received: a non-exact transfer to a public address cannot be tied to one customer without a person checking.
  - A transaction already held by an order under review is not refused. The second order joins the review with a note
    naming the first, so the admin sees both claims.
  - A transaction that brings exactly another open order's unique amount (made after that order) belongs to that order:
    it is applied there and refused for the order it was pasted into. Transfers to our address are public on the chain,
    so this stops anyone from claiming another customer's payment for their own order.
- **Applying a payment.**
  - One conditional update claims the order (`pending`/`expired`/`review` → `paying`), so it is applied once even if
    the page and the cron run find it together.
  - A claim whose transaction another order took a moment earlier (the `UNIQUE` index) is reported as used, not as
    an error. A scan goes on with its other orders.
  - The account and the paid order are written in one D1 transaction (`batch`): a new account together with its paid
    order, a renewal's new end date together with its paid order. A failure leaves neither.
  - The admin's cancel only changes an order that is still open, so a payment applied a moment ago is never
    overwritten.
  - A new account gets the chosen password, role user and `days` of access. Its note records the purchase and the
    customer's contact (e.g. `paid Pro Plan · TRC20 10.0347 USDT · tg @john`), shown in the admin's account list.
  - A renewal adds `days` to max(now, current end), ends a trial, and adds a new contact to the note once.
  - A taken username, a disabled account or one with no expiry go to review instead.
  - If the database fails half-way, the order goes to review with the reason, never stays claimed. An order still
    "paying" after 10 minutes can be approved or cancelled by the admin (it is moved to review first).

## Tests

- `worker.test.js`:
  - amounts and units (6 and 18 decimals), addresses (the Tron checksum) and transaction IDs;
  - parsing TronGrid and BSC logs (other tokens and recipients ignored);
  - matching (exact amount, after the order, unused, one transfer per order);
  - applying payments on SQLite (with D1's transactional batch): new account, renewal on top and from today, any
    non-exact amount to review then approved, taken name, disabled and no-expiry accounts, applied once;
  - another order's exact amount found by its owner; names reserved by open and review orders; a failure half-way going
    to review with no account or extension left behind; a transaction already used reported as such; cancel never
    touching a paid order; a disputed claim going to review; a stuck order taken over only after 10 minutes;
  - the free amount picked among the free ones; orders per address counted in SQL;
  - BSC logs read in chunks up to the final block (and the fallback without "finalized"); a Tron transaction found on
    a second page;
  - a scan against a stand-in TronGrid, and the settings rules.
- `browser/site.js`: the checkout under its CSP, with the QR library pinned; payments off.
- `browser/site.js` also covers a failed Turnstile check: the explanation with its code and the support email, Try
  again, no order sent, and the "Desktop site" hint for a phone that calls itself a computer.
- `npm run worker-dev` also covers: Turnstile (no token or a failed one refused; a stand-in siteverify), one answer
  for every refused renewal, a second claim on a transaction under review, cancel of a paid order refused, 3 open
  orders per address, and each page's narrowed CSP.
- `npm run worker-dev` (the real Worker with stand-in TronGrid and BSC RPC):
  - a checksum-failing address refused, and the public pages without addresses;
  - an exact TRC20 payment creating the account;
  - an exact BEP20 payment renewing it;
  - an underpaid transaction ID going to review and approved by the admin;
  - used and wrong transaction IDs refused;
  - another customer's payment pasted into a different order: refused there, applied to its own order;
  - the cron run applying a payment;
  - the whole checkout in a browser, from the form to "Your account is ready" without a reload.
