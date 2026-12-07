# Refer & Earn

Any customer can join Refer & Earn from their account and get their own link (`https://xauusdterminal.com/r/SARA`) and
code. When a trader they bring pays for a plan in USDT, they earn a bonus of that payment (20% unless the owner changes
it). The bonus waits 24 hours after the payment is confirmed, then joins their balance. The balance renews their own
account (all of the price or part of it), or is withdrawn in USDT from the minimum (20 USDT unless the owner changes it).
The owner sends each withdrawal by hand.

A member is a partner (`REFERRALS.md`) tied to their own account: the same link, cookie and attribution rules, no
discount for the customer, and a balance on the site instead of payouts. The code lives in `worker/refer.mjs`; the
routes in `worker/index.mjs`; the page is `web/refer.html`; the admin's card is in `web/admin.html`.

## Admin guide (Roman Urdu)

**Customer member kaise banta hai:** customer sign in kar ke **Refer & Earn** page kholta hai (chart ke neeche bar
mein link hai, ya `/refer`). Terms par tick kar ke **Join** dabata hai. Us ka code us ke username se banta hai (jaise
`SARA`; wo code pehle se ho to saath number lag jata hai). Admin account member nahi ban sakta.

**Home page par:** jab tak program **On** hai, home page ke top bar mein Help ke saath **Refer & Earn** link (phone par
chhota: **Earn 20%**), free trial wale box ke neeche ek chhota note ("How it works" button `/refer` par) aur footer
mein link dikhta hai. % wahi hota hai jo admin ne settings mein rakha. Program **Off** karte hi ye teeno chhup jate
hain (zyada se zyada ek minute mein). `/refer` par jis ka account nahi, us ke liye **Start free trial** button bhi hai
(jab trials On hon): trial shuru hote hi wo wapas `/refer` par aata hai aur join kar sakta hai. Trial khatam hone ke
baad bhi us ka link, bonus aur balance us ke rehte hain; sign in kar ke `/refer` aur `/pay` khul jate hain.

**Bonus kab milta hai:**
- Jo trader member ke link se aaye (ya checkout par us ka code likhe), us ka account member ka ho jata hai, pehli
  **confirmed** payment par. Us ke baad us ka har renewal bhi member ke hisab mein jata hai.
- Bonus sirf **paid** order par: blockchain par payment confirm ho, ya aap review wala order approve karein. Order bana
  kar payment na ki to kuch nahi milta.
- Bonus sirf us hisse par jo trader ne **USDT** mein diya. Jo hissa kisi ke balance se diya gaya, us par bonus nahi.
- Har bonus payment ke baad **24 ghante hold** par rehta hai, phir balance mein aata hai.
- Member ka apna code apne hi account par kaam nahi karta (checkout wajah bata deta hai). Wo doosre browser/device se
  naya account bana kar apne code se khareede to wo aam customer ki tarah ginta hai: asal USDT aap ko aata hai.
- Member code se naye customer ko **koi discount nahi** milta.

**Balance kahan use hota hai:**
- Apne hi account ka renewal: checkout par **Pay from my referral balance** tick karein. Balance poori price de de to
  renewal usi waqt ho jata hai (koi USDT nahi). Kam ho to balance hissa deta hai aur baqi (kam az kam 1 USDT) USDT
  mein. Order expire ho jaye to balance wapas aa jata hai.
- Access khatam (expired) ho gaya ho to bhi member sign in kar ke sirf renewal aur Refer & Earn page khol sakta hai,
  chart nahi.

**Withdrawal (aap ka kaam)** — `/admin` → **Refer & Earn** card:
1. Member withdrawal mangta hai (kam az kam minimum, TRC20 ya BEP20 address, apna password). Ek waqt mein ek hi. Aap
   ko email aati hai: *Withdrawal request*.
2. **Withdrawal requests** table mein: member, raqam, network, address (**Copy address**) aur "balance after this".
3. Apne wallet se USDT bhejein (sahi network par!), phir **Mark paid** dabayein aur transaction ID likhein. Member ko
   wo nazar aata hai.
4. Na bhejna ho to **Reject** dabayein aur wajah likhein (member ko nazar aati hai); raqam us ke balance mein wapas.

**Settings** (card ke upar): **Open** (band karne par naye member join nahi kar sakte; purane members ke code aur
balance chalte rahte hain), **Bonus %** (1–50; agla order naye rate par, purane orders apna rate rakhte hain),
**Minimum withdrawal** (USDT).

**Members** table: har member ke laye hue accounts, paid orders, kamaya hua (hold wala alag), renewals par kharch,
withdrawals aur balance. **Manage** mein:
- **Put on hold**: dhoka ho to. Code checkout par nahi chalta, us ke customers ki nayi payments par bonus nahi, balance
  na kharch ho na withdraw. **Make active again** se sab wapas.
- **Take back** (kisi bonus ke saath): refund ya ghalat payment par us order ka bonus wapas. Member ne wo pehle hi
  kharch kar diya ho to balance minus mein ja sakta hai; jab tak naye bonus se pura na ho, kuch kharch/withdraw nahi.
- Account delete karne par member ka code band ho jata hai (records rehte hain).

**Hisab:** renewals jo balance se hue, *Sales* mein nahi gine jate (un mein USDT nahi aaya). *USDT orders* mein un
ka network **Refer & Earn balance** likha aata hai; CSV backup mein `paid_from_balance` column hai.

## How it works

**Storage** (`SCHEMA_VERSION` 10; added on the first request after the deploy):
- `partners.user_id`: the member's account (null for the owner's partners). Unique index `partners_user`.
- `orders.credit`, `orders.credit_user`: the part of an order paid from member `credit_user`'s balance. `orders.usd`
  is then the rest, paid in USDT (0 for a renewal paid in full: `net = 'balance'`, written as `paying` and applied at
  once). Index `orders_credit (credit_user, status)`.
- `withdrawals`: id, user_id, usd, net, address, status (`pending`, `paid`, `rejected`), at, done_at, note.
- Settings: the `refer` row of the settings table (`{ on, pct, min }`; defaults on, 20, 20).

**The balance is never stored.** It is worked out each time, in cents: bonuses of paid orders of the member's code
paid at least 24 hours ago (`usd × ref_pct`), less what orders took from it (`credit` of orders pending, paying, in
review or paid), less withdrawals (pending or paid). Every statement that spends it (an order with a balance part,
a renewal paid in full, a withdrawal) checks the balance and the member's active flag in the same SQL statement that
writes, so two requests at the same moment cannot spend the same money. When a late payment arrives for an expired
order whose balance part was spent meanwhile, the order goes to the admin's check instead of being applied.

**Routes:**
- `GET /refer`: the page (public; signed in, it also gets the account). Its `aurum-site` meta has the program and
  whether trials are on (the signed-out box then offers a free trial: `/trial?next=/refer`, which comes back to
  `/refer` once the trial starts; a signed-in visitor sent there goes straight back).
- `GET /` (the landing page): its `aurum-site` meta has `refer: { on, pct }`. While `on`, the page shows the top-bar
  link ("Earn {pct}%" on a phone), a short note under the trial box and a footer link, all to `/refer`.
- `GET /api/refer`: the program, and for a member their summary, link, bonuses (customer names shortened),
  withdrawals and what the balance paid. Works for an expired account too.
- `POST /api/refer/join` `{ agree: true }`; `POST /api/refer/withdraw` `{ usd, net, address, password }` (the
  password again; wrong ones count toward the sign-in lock).
- `POST /api/pay/order` with `useBalance: true` (a signed-in member renewing their own account; no network needed
  when the balance pays everything).
- Admin: `GET|POST /api/admin/refer` (settings, members, requests), `POST /api/admin/refer/withdrawals/<id>`
  `{ action: 'paid'|'reject', note }`, `GET|POST /api/admin/refer/members/<account id>` (detail; `{ action: 'active',
  active }`, `{ action: 'unbonus', order }`).
- Sign-in: an expired account gets a session that works only for renewing (`/pay`, `/refer`, `/api/refer`); the chart
  and its data still say "expired".

## Tests

- `worker.test.js`: settings, codes, `creditFor`, names, amounts; the columns added to an older database; on SQLite:
  one code per account, members not among partners, the own-code refusal, a bonus only after the payment is confirmed
  and only after 24 hours, nothing spent or withdrawn while on hold, withdrawals (one at a time, never above the
  balance, rejected gives back, decided ones final), a part-paid renewal (the part held at once, the referrer earning
  only on the USDT part), an expired order giving its part back, a full balance renewal, a late payment after the
  balance was spent going to review, the admin list, a bonus taken back (balance below zero), a member on hold, a new
  rate, sales without balance renewals; the CSV column.
- `browser/site.js`: the Refer & Earn page signed out (with and without the trial button), joining, the member's
  dashboard, the withdrawal form's checks, the phone layout; a trial started from it coming back to it; the checkout's
  balance option (full and part) and a renewal paid in full; the landing page's link, note and footer link (the owner's
  share; none while off or without settings), the top bar on one row on 320–414 px phones.
- `npm run worker-dev`: joining (terms, other site, admin), the own code refused, the link and the checkout's metas,
  a bonus on hold after a real payment, the withdrawal refusals, the checkout's balance refusals, the admin's view,
  settings and member tools (the landing page's meta following them at once), an expired account's renewal-only
  session, the public page, the trial's way back to it.
