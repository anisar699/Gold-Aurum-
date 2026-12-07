# Partners and referral codes

Group owners, educators and other partners bring customers. Each partner has a code (such as `GOLDPRO`) and a link
(`https://xauusdterminal.com/r/GOLDPRO`). A customer they bring belongs to them. Every payment from that customer's
account earns the partner a share (for example 30%), for as long as the customer stays subscribed. The site counts it;
the owner sends the money and records each payout.

The code lives in `worker/referral.mjs`; the routes are in `worker/index.mjs`.

## Admin guide (Roman Urdu)

**Partner banana** (`/admin` → *Partners (referral codes)*):
1. **Code** likhein (3–20 harf ya number, jaise `GOLDPRO`; site use bare harfon mein rakhti hai), partner ka **naam**,
   **Share %** (jaise `30`) aur **note** (contact, payout wallet). *Add partner* dabayein.
2. Table mein us ki row aa jati hai. **Copy link** se link copy karein aur partner ko bhej dein:
   `https://xauusdterminal.com/r/GOLDPRO`.

**Customer kaise partner ka banta hai:**
- Partner ka link kholne se code customer ke browser mein **30 din** ke liye yaad rehta hai. Kisi bhi page par
  `?ref=GOLDPRO` lagane se bhi yehi hota hai.
- Is dauran customer **free trial** shuru kare to trial account usi partner ka ho jata hai.
- Checkout (`/pay`) par **Referral code** ka khana khud bhar jata hai. Customer code khud bhi likh sakta hai, ya mita
  sakta hai. Ghalat ya band code ho to order nahi banta aur wajah likhi aati hai.
- Payment **paid** hote hi account partner ka ho jata hai. Review wala order approve hone par hota hai, pehle nahi.
- **Pehla partner hamesha ke liye:** account ka partner baad mein nahi badalta. Har renewal usi partner ke hisab mein
  jata hai, chahe customer koi aur code likhe.
- **Purane paying customer** (jin ka koi partner nahi) renewal par code likhein to wo code nahi lagta. Partner ko
  sirf woh customer milte hain jo woh khud laya: naya account, ya trial jo paid bana.

**Hisab dekhna** (table ke columns):
- **Customers:** partner ke accounts; un mein se kitne abhi trial par hain.
- **Paid orders:** partner ke customers ke paid orders aur kul sale.
- **Earned:** har paid order × us order ke waqt ka share.
- **Paid out:** aap ne jitna bheja aur yahan record kiya. **Owed:** Earned − Paid out (yehi dena baqi hai).

**Manage** (har partner ki row par):
- Naam, share, note badlein. **Naya share agle order se lagta hai**; purane orders apna share rakhte hain.
- **Active** ka tick hatane se partner band ho jata hai: link aur code kaam nahi karte. Us ke purane customers us ke hi
  rehte hain, lekin aage ki payments par 0% banta hai.
- **Record a payout:** partner ko paise bhejne ke baad raqam (USD) aur note (jaise transaction ID) likh kar *Record*.
  Ghalti se likhi payout **Remove** se hat jati hai.
- Neeche partner ke paid orders (raqam × share = hissa) aur payouts ki list hoti hai.

**Orders aur backup:** USDT orders ki list mein partner ka code customer ke neeche dikhta hai. Backup CSV mein accounts
ke saath `partner`, aur orders ke saath `partner` aur `partner_share_pct` columns hain.

**Ek baat:** partner apna hi code laga kar khud kharide to bhi share banta hai (apne liye discount jaisa). Aisa ho to
us partner ka share kam rakhein, ya us order ko hisab mein khud kaat lein.

## How it works

**Storage** (added on the first request after the deploy; existing rows are not changed):
- `partners`: code (primary key, upper case), name, pct, active, note, created.
- `payouts`: one row per payout recorded by the owner (code, usd, at, note).
- `orders.ref`, `orders.ref_pct`: the partner an order counts for and their share at the time of the order.
- `users.ref`: the partner an account belongs to. Indexes `orders_ref (ref, status)` and `users_ref (ref)`.
- `SCHEMA_VERSION` is 8. Fresh databases get the columns in their `CREATE TABLE`; older ones by `ALTER TABLE`
  ("duplicate column" means already there).

**The link:** `GET /r/<CODE>` checks that the code names an active partner. It then redirects to `/` with
`Set-Cookie: aurum_ref=<CODE>; Max-Age=2592000; Path=/; SameSite=Lax; Secure`. Any page opened with `?ref=<CODE>` adds the same cookie.
The last link followed wins. An unknown or inactive code sets nothing. The cookie names a partner only. It is not
HttpOnly; the server still checks it on every use.

**The trial** (`POST /api/trial`): the code sent in the body, else the cookie's, if it names an active partner, is
written on the new account in the same batch as the account (`trialRef`, only while `users.ref` is empty).

**The order** (`POST /api/pay/order`, field `ref`):
- A malformed code is refused with 400 and `field: "ref"` before the Turnstile check.
- `forOrder` decides the partner:
  - an account with a partner keeps it, at the partner's current share (0 if the partner is inactive);
  - a renewal of a paying account without one gets none;
  - otherwise the active partner whose code was given;
  - an unknown or inactive code is refused with 400 and `field: "ref"`.
- The checkout page gets the visitor's code as the `aurum-ref` meta, from `?ref=` or the cookie, only for an active
  partner.

**The payment:** both apply batches (new account and renewal) end with `userRef`. When the order is paid and has a
partner, it makes the account that partner's, unless the account already has one. It runs in the same transaction as
the payment, so a paid order and its attribution cannot part.

**The admin API** (admin only; posts same-origin):
- `GET /api/admin/partners`: every partner with accounts, trials, paid orders, revenue, earned, paid and owed (to the
  cent), and the link prefix.
- `GET /api/admin/partners/<CODE>`: that partner, their paid orders (with the share of each) and payouts.
- `POST /api/admin/partners` `{ code, name, pct, note }`: a new partner. A taken code gives 409. The share must be
  above 0 and at most 90.
- `POST /api/admin/partners/<CODE>`:
  - `{ action: "edit", name, pct, active, note }`;
  - `{ action: "payout", usd, note }`;
  - `{ action: "unpay", id }`.

## Tests

- `worker.test.js`:
  - code, cookie, share and amount rules;
  - the columns added to an older database;
  - a code taken once;
  - every `forOrder` case (typed, unknown, inactive, kept, inactive kept at 0%, paying account, trial account);
  - on SQLite with D1's batch:
    - a new account attributed on payment; renewals at the share of their time; no code, no partner;
    - a trial from a link, not moved by a later code;
    - an order under review not attributing until approved;
    - a first partner never replaced;
  - the list's sums, payouts and owed, a mistaken payout removed, the detail lists;
  - the CSV columns.
- `browser/site.js`: the checkout after a partner's link (the code filled in, checked before sending, sent in upper case, a refused code pointed out).
- `npm run worker-dev` (the real Worker):
  - partners added and the refused cases (taken, bad code or share, a customer, another site);
  - `/r/CODE` and `?ref=` setting the cookie, an unknown code not;
  - the checkout prefilled;
  - a trial and a paid order attributed, with the list's sums;
  - a payout and the detail;
  - an inactive partner's link and code refused;
  - the Partners panel on the admin page.
