# USDT payments (TRC20 and BEP20), automatic accounts and renewals

Customers pay in USDT straight to the admin's own wallet. The site checks the payment on the blockchain, then creates
the account (or extends it) on its own. It runs on the Cloudflare Workers Free plan, with no payment company and no
API keys.

## Admin guide (Roman Urdu)

**Pehli dafa ki setting** (`/admin` → neeche *Landing page* wala hissa):
1. **USDT TRC20 address** (T se shuru) aur/ya **USDT BEP20 address** (0x se shuru) daalein.
   - Ye apne **Binance Web3 Wallet** (ya Trust Wallet) ke address hon, Binance exchange ka deposit address nahi.
     Exchange ke andar ki transfer blockchain par nazar nahi aati, isliye site use pakad nahi sakti.
   - Address hamesha copy-paste karein. TRC20 address ka checksum site khud check karti hai, ghalat address save nahi hota.
2. Har plan mein **USDT price** (jaise `10`) aur **Days of access** (jaise `30`) bharein. Purane "$10 / Per Month"
   jaise plan mein ye khud bhar jate hain.
3. **"Accept USDT"** par tick lagayein aur *Save* dabayein.
4. **Zaroori:** pehle apne aap ko ek chhoti test payment bhej kar dekh lein ke address sahi hai.

**Customer ke liye kaise chalta hai:**
1. Landing page par plan ke neeche **"Pay 10 USDT · instant access"** dabata hai, ya seedha `/pay` kholta hai.
2. Naya account ho to username aur password khud chunta hai; renewal ho to apna username likhta hai. Contact (email,
   Telegram ya WhatsApp) optional hai. Phir network chunta hai.
3. Site **exact amount** dikhati hai, jaise `10.0347 USDT`. Aakhri ankon se order pehchana jata hai.
4. Site address aur QR code bhi dikhati hai, aur 60 minute ka timer chalta hai.
5. Payment aate hi (TRC20 ~1 minute, BEP20 ~15 second) page khud "Your account is ready" dikha deta hai. Customer
   apne chune hue password se sign in karta hai.
   - Admin page ki Accounts list mein ye account baqi accounts ki tarah hi aata hai. Us ke note mein kharidari aur
     customer ka contact hota hai (jaise `paid Pro Plan · TRC20 10.0347 USDT · tg @john`).
   - Manage se aap expiry, password, disable aur delete sab kar sakte hain. Customer ka chuna hua password aap dekh
     nahi sakte (sirf hash hai), lekin naya laga sakte hain.
6. Renewal mein access purani end date ke upar barh jata hai; agar access khatam ho chuka tha to aaj se.

**Agar amount kam pahuncha** (exchange ne fee kaat li ho): customer apni transaction ID paste karta hai.
- Agar plan ki poori price pahunchi ho to account ban jata hai.
- Kam pahunchi ho to order **"To check"** mein aa jata hai. Admin page → **USDT orders** → apne wallet mein payment dekh
  kar **Approve** dabayein, account ban jayega. Ya **Cancel** karein.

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
  order ka exact amount us payment mein hai, payment usi order par lagti hai.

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
  - Up to 10 orders per address per hour (only orders made count, not refused attempts), and up to 300 open orders in all.
- **Finding payments.**
  - Tron: `GET https://api.trongrid.io/v1/accounts/<address>/transactions/trc20?only_to=true&only_confirmed=true&contract_address=<USDT>&min_timestamp=…`.
  - BNB Smart Chain: `eth_getLogs` for USDT `Transfer` logs to the address, from the block at order time up to 15
    blocks below the newest, on `https://bsc-rpc.publicnode.com` (fallback `https://bsc-dataseed.bnbchain.org`, which
    serves only blocks and receipts).
  - A transfer of exactly the amount, made after the order, not used before, pays it.
  - The checkout page asks every 15 s, and each Worker instance asks the chain at most every 15 s per network. The cron
    run (every 15 min) also scans and closes old orders.
  - `TRONGRID_KEY` (a secret) and `TRON_API` / `BSC_RPC` (variables) can change the sources.
- **By transaction ID.**
  - Tron: the transaction among the address's confirmed USDT transfers.
  - BSC: the receipt (status 1, 15+ blocks deep, after the order's block), with its USDT `Transfer` logs to the address.
  - It pays the order if it brings the exact amount or at least the plan's price less a cent; otherwise the order goes to
    review with the amount received.
  - A transaction that brings exactly another open order's unique amount (made after that order) belongs to that order:
    it is applied there and refused for the order it was pasted into. Transfers to our address are public on the chain,
    so this stops anyone from claiming another customer's payment for their own order.
- **Applying a payment.**
  - One conditional update claims the order (`pending`/`expired`/`review` → `paying`), so it is applied once even if
    the page and the cron run find it together.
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
  - applying payments on SQLite: new account, renewal on top and from today, underpaid to review then approved, plan
    price without the unique digits, taken name, disabled and no-expiry accounts, applied once;
  - another order's exact amount found by its owner; names reserved by open and review orders; a failure half-way going to
    review; a stuck order taken over only after 10 minutes;
  - a scan against a stand-in TronGrid, and the settings rules.
- `browser/site.js`: the checkout under its CSP, with the QR library pinned; payments off.
- `npm run worker-dev` (the real Worker with stand-in TronGrid and BSC RPC):
  - a checksum-failing address refused, and the public pages without addresses;
  - an exact TRC20 payment creating the account;
  - an exact BEP20 payment renewing it;
  - an underpaid transaction ID going to review and approved by the admin;
  - used and wrong transaction IDs refused;
  - another customer's payment pasted into a different order: refused there, applied to its own order;
  - the cron run applying a payment;
  - the whole checkout in a browser, from the form to "Your account is ready" without a reload.
