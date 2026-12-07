# Partners and referral codes

Group owners, educators and other partners bring customers. Each partner has a code (such as `GOLDPRO`) and a link
(`https://xauusdterminal.com/r/GOLDPRO`). A customer they bring belongs to them. Every payment from that customer's
account earns the partner a share (for example 30%), for as long as the customer stays subscribed. The site counts it;
the owner sends the money and records each payout. A partner can also give their customers a discount (for example 10%)
on the account's first payment only; every renewal is at the full price.

The code lives in `worker/referral.mjs`; the routes are in `worker/index.mjs`.

Customers who join **Refer & Earn** become partners tied to their own account, with a balance on the site instead of
payouts: see `REFER_AND_EARN.md`. They are not listed among the partners here.

## Admin guide (Roman Urdu)

**Partner banana** (`/admin` → *Partners (referral codes)*):
1. **Code** likhein (3–20 harf ya number, jaise `GOLDPRO`; site use bare harfon mein rakhti hai), partner ka **naam**,
   **Partner share %** (jaise `30`), **Customer discount %** (jaise `10`; `0` = koi discount nahi) aur **note**
   (contact, payout wallet). *Add partner* dabayein.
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

**Customer discount** (har partner ka apna, 0 se 90%):
- Discount **sirf pehli payment** par milta hai: naya account, ya free trial jo paid banta hai. Jaise 10% ho to 10 USDT
  wala plan pehli dafa 9 USDT ka.
- Discount tabhi milta hai jab checkout ke **Referral code** khane mein usi partner ka code ho (link se aaye to khud
  bhar jata hai). Khana khali ho ya koi aur code ho to poori qeemat.
- **Har renewal poori qeemat par** (jaise 10 USDT), chahe customer code dobara likhe. Renewal phir bhi partner ke hisab
  mein jata hai.
- Partner band (inactive) ho to discount bhi nahi milta.
- Checkout par code likhte hi qeemat badal jati hai: `10` kata hua aur `9 USDT`, aur neeche likha aata hai ke
  discount sirf is pehli payment par hai.
- Discount sab plans par lagta hai: jo plan customer pehli dafa khareede.
- **Partner ka share discount wali qeemat par** banta hai: 9 USDT × 30% = 2.70.
- Discount badalne se purane orders nahi badalte; naya discount agle order se lagta hai.

**Hisab dekhna** (table ke columns):
- **Customers:** partner ke accounts; un mein se kitne abhi trial par hain.
- **Discount:** customer ko pehli payment par kitna % off milta hai (`–` = koi nahi).
- **Paid orders:** partner ke customers ke paid orders aur kul sale (jo customers ne asal mein diya).
- **Earned:** har paid order × us order ke waqt ka share.
- **Paid out:** aap ne jitna bheja aur yahan record kiya. **Owed:** Earned − Paid out (yehi dena baqi hai).

**Manage** (har partner ki row par):
- Naam, share, discount, note badlein. **Naya share aur discount agle order se lagte hain**; purane orders apna share
  aur discount rakhte hain.
- **Active** ka tick hatane se partner band ho jata hai: link aur code kaam nahi karte. Us ke purane customers us ke hi
  rehte hain, lekin aage ki payments par 0% banta hai.
- **Record a payout:** partner ko paise bhejne ke baad raqam (USD) aur note (jaise transaction ID) likh kar *Record*.
  Ghalti se likhi payout **Remove** se hat jati hai.
- Neeche partner ke paid orders (raqam × share = hissa) aur payouts ki list hoti hai.

**Orders aur backup:** USDT orders ki list mein partner ka code customer ke neeche dikhta hai (discount mila ho to
`x% off` bhi). Backup CSV mein accounts ke saath `partner`, aur orders ke saath `partner`, `partner_share_pct` aur
`discount_pct` columns hain.

**Ek baat:** partner apna hi code laga kar khud kharide to discount bhi milta hai aur share bhi banta hai. Aisa ho to
us partner ka share kam rakhein, ya us order ko hisab mein khud kaat lein.

## How it works

**Storage** (added on the first request after the deploy; existing rows are not changed):
- `partners`: code (primary key, upper case), name, pct, active, note, created, discount (0 = none).
- `payouts`: one row per payout recorded by the owner (code, usd, at, note).
- `orders.ref`, `orders.ref_pct`, `orders.ref_disc`: the partner an order counts for, their share at the time of the
  order and the discount it got (null when none). `orders.usd` is the price asked, after the discount.
- `users.ref`: the partner an account belongs to. Indexes `orders_ref (ref, status)` and `users_ref (ref)`.
- These columns came with `SCHEMA_VERSION` 9 (it is 11 now). Fresh databases get the columns in their `CREATE TABLE`;
  older ones by `ALTER TABLE` ("duplicate column" means already there).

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
- The discount (`disc`) is the partner's, and only when all of these hold:
  - it is the account's first payment (a new account, or a trial account), and the account has no other open order
    for it (one discounted order at a time: security review 2026-12-08, #4);
  - the code in the box is that partner's;
  - the partner is active.

  A renewal of a paying account, an empty box or another code gives 0.
- `price(usd, disc)` is the plan's price less the discount, to the cent. The order's `usd` and its unique USDT amount
  use it; the partner's share is counted on it.
- The checkout page gets the visitor's code and its discount as the `aurum-ref` meta (`{ code, discount }`), from
  `?ref=` or the cookie, only for an active partner. A typed code is checked with `GET /api/pay/ref/<CODE>`
  (`{ ok, code, discount }`, or 404). The partner's share is not shown. The page shows the plans at the discounted
  price only for a first payment.
- The order's page shows `discount` and `code` when the order got one.

**The payment:** both apply batches (new account and renewal) end with `userRef`. When the order is paid and has a
partner, it makes the account that partner's, unless the account already has one or has paid an order before (a
partner's order paid after a first one does not take the customer over: security review 2026-12-08, #4). It runs in
the same transaction as the payment, so a paid order and its attribution cannot part.

**The admin API** (admin only; posts same-origin):
- `GET /api/admin/partners`: every partner with accounts, trials, paid orders, revenue, earned, paid and owed (to the
  cent), and the link prefix.
- `GET /api/admin/partners/<CODE>`: that partner, their paid orders (with the share of each) and payouts.
- `POST /api/admin/partners` `{ code, name, pct, discount, note }`: a new partner. A taken code gives 409. The share
  must be above 0 and at most 90; the discount 0 (none) to 90.
- `POST /api/admin/partners/<CODE>`:
  - `{ action: "edit", name, pct, active, note, discount }`;
  - `{ action: "payout", usd, note }`;
  - `{ action: "unpay", id }`.

## Tests

- `worker.test.js`:
  - code, cookie, share, discount, price and amount rules;
  - the columns added to an older database;
  - a code taken once;
  - every `forOrder` case (typed, unknown, inactive, kept, inactive kept at 0%, paying account, trial account);
  - the discount: a first payment with the code only; never a renewal, an empty box, another code or an inactive partner;
  - on SQLite with D1's batch:
    - a new account attributed on payment at the discounted price; renewals at the full price and the share of their
      time; no code, no partner;
    - a trial from a link, not moved by a later code;
    - an order under review not attributing until approved;
    - a first partner never replaced;
  - the list's sums (on the prices paid), payouts and owed, a mistaken payout removed, the detail lists;
  - the CSV columns.
- `browser/site.js`: the checkout after a partner's link:
  - the plan at its first-payment price, a renewal at the full price;
  - a typed code checked (none or unknown: full price; the partner's: the discount);
  - the code filled in, checked before sending, sent in upper case, a refused code pointed out.
- `npm run worker-dev` (the real Worker):
  - partners added and the refused cases (taken, bad code, share or discount, a customer, another site);
  - `GET /api/pay/ref/<CODE>` (the discount, not the share; unknown: 404);
  - `/r/CODE` and `?ref=` setting the cookie, an unknown code not;
  - the checkout prefilled with the code and its discount;
  - a trial and a paid order attributed (9 USDT after 10% off), with the list's sums;
  - a payout and the detail;
  - a renewal with the code typed again at the full price, still the partner's;
  - an inactive partner's link and code refused;
  - the Partners panel on the admin page.
