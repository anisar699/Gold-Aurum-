# Response to the deep audit of 2 Dec 2026

> **Later on 2 Dec 2026:** the public performance record was removed from the site. That covers PerfHub, `worker/perf.mjs`,
> `/performance` and the build's copy of the analyzer. The parts below about it (H-05's PerfHub retry, M-02, M-05) no
> longer apply.

**Report:** "XAUUSD Terminal — Deep Technical & Security Audit Report"
- It reviewed commit `c1f95e0`, deployed version `2692862d`.
- The fixes below are on top of `0b02e5b`, the commit after it (renewal reminder, own passwords, CSV backup).

Each finding was checked against the code before changing anything. The verdicts:
- **Agree:** fixed as proposed, or with an equivalent fix.
- **Partly:** the part that holds is fixed; the rest is explained.
- **No change:** with the reason.

Test files are under `web/tests/`:
- `worker.test.js` (unit and SQLite tests);
- `worker.dev.js` (the real Worker under `wrangler dev`);
- `browser/account.js` and `browser/site.js` (pages in Chromium).

## Critical

### C-01: transaction-ID claims. **Agree**

**Changes**
- Only the order's **exact** amount pays it automatically. Any other amount, lower or higher, sends the order to
  `review` with the amount received (`apply()` in `worker/pay.mjs`). The plan-price-less-a-cent rule is gone.
- TRC20 now requires the transfer to be made after the order:
  - TronGrid is asked from `created − 120 s` (it was `created − 600 s`);
  - `payTxid` checks `p.ts >= created − 120`, matching the BEP20 block check.
- A transaction already held by an order **under review** is no longer simply refused. The second order joins the
  review with the note "claims the same transaction as order …". The admin sees both claims; before, the real payer
  would just get "already used". The admin guide in `docs/PAYMENTS.md` says how to settle it.
- The checkout tells customers that a different amount is checked by hand.

**Tests**
- `worker.test.js`: "any amount but the exact one … waits for the admin, who can approve it"; "cancel never
  overwrites a paid order; a disputed claim goes to review with a note".
- `worker.dev.js`: "a transaction ID paying less than the plan goes to the admin to check"; "a second claim on a
  transaction under review goes to the admin as well".

### C-02: BSC log range, null block, confirmations. **Agree**

Measured on `bsc-rpc.publicnode.com` on 2 Dec 2026:
- BSC makes a block every **0.45 s**, so a 75-minute window is about 10,000 blocks.
- publicnode accepted a 10,000-block `eth_getLogs` that day, but that is not guaranteed, and the fallback dataseed
  serves no logs at all.
- `eth_getBlockByNumber("finalized")` works there.

**Changes** (`bscHead`, `bscTransfers`)
- Logs are read in chunks of at most **5,000 blocks**, never more than 20,000 blocks back.
- A payment counts once its block is **finalized**. An RPC without that tag falls back to 60 blocks below the head
  (~30 s); this replaces the fixed 15 blocks.
- An order without a block cannot produce a negative range any more. This could not happen before either, since every
  BEP20 order gets its block at creation, but the guard is now explicit.

**Tests**
- `worker.test.js`: "BSC logs: chunks of at most 5,000 blocks … no "finalized" → 60 below the head".
- `worker.dev.js`: the BSC renewal now goes through the stand-in RPC's `finalized` tag.

## High

### H-01: `UNIQUE(txid)` race. **Agree**

**Changes**
- `fulfil()` catches the unique-index error on the claim and returns `txid_used`.
- `payTxid` answers 409 for it and returns the current order for `taken`.
- `scan()` applies each matched order in its own `try`, so one failure does not stop the rest.

**Test**
- `worker.test.js`: "a transaction already used by another order is reported (not an error), and the order stays
  open".

### H-02: non-atomic apply, unguarded cancel. **Agree**

**Changes**
- A new account and its paid order are one D1 `batch`, which is a transaction: the `INSERT` plus an update that takes
  `user_id` by subquery.
- A renewal's new end date and its paid order are one `batch` too.
- Cancel is `UPDATE … WHERE status IN ('pending','expired','review')`, with 409 if nothing changed.

**Tests**
- `worker.test.js`, where the SQLite stand-in's batch is now transactional like D1's: "creating the account and marking
  the order paid happen together: a failure leaves no account and no extension".
- `worker.dev.js`: "a paid order cannot be cancelled".

### H-03: checkout abuse. **Agree**

**Changes**
- **Cloudflare Turnstile** on the checkout:
  - widget "XAUUSD Terminal checkout", managed mode, for xauusdterminal.com;
  - the site key is in `wrangler.jsonc`, the secret is the Worker secret `TURNSTILE_SECRET`;
  - the Worker verifies the token with siteverify, including the hostname, before any costly step;
  - the CSP of `/pay` allows `challenges.cloudflare.com` for its script and frame.
- Per-address limits are counted **in D1** (`orders` has `ip`, with a new index `orders_ip`), so all Worker instances
  agree: 3 open orders at a time and 10 orders an hour. The per-isolate map is gone.
- The password is hashed only after every cheap check: Turnstile, the 300-order cap and a free amount.
- `pickAmount` chooses among the free amounts and returns null only when all 999 are used.

**Tests**
- `worker.dev.js`: "an order needs a passed Turnstile check"; "one address can hold 3 open orders".
- `worker.test.js`: "a new order gets a free amount …"; "orders per address are counted in the database".

### H-04: enumeration. **Partly**

**Changed**
- A renewal of a missing, disabled or no-expiry account now gets one answer: "That account cannot be renewed online…",
  plus the support email. The checkout no longer reveals disabled accounts or which account is the admin's.
- Test: `worker.dev.js` "a renewal of a missing account and of an account without an end date (the admin) get the
  same answer".

**Not changed**
- The new-account form must still say "That username is taken". Any sign-up that lets customers choose their own
  username reveals taken names.
- The 429 on a locked account only tells an attacker that the name they are already guessing exists.
- Turnstile and the database-backed limits slow down any listing.

### H-05: CPU, retry, cold-start DDL. **Partly**

**Changed**
- **Cold start:** a new instance reads one `settings` row (`schema` ≥ `SCHEMA_VERSION`). It runs the CREATE statements
  and the column migration only when the version is higher, then records it. This gives the same effect as
  `wrangler d1 migrations` without changing the Cloudflare build's deploy command.
- **Retry:** the cron calls `PerfHub.track()` once more after a failure, 500 ms later.

**Not changed in code**
- The 10 ms CPU limit. The cron and PerfHub legitimately need 30–140 ms, and the right answer is **Workers Paid
  ($5/month)**: 30 s CPU and 10M requests. This is recommended to the owner before paid traffic grows.
- The daily repair is not split out. It is the same collect pass with a trim, and it shows no failures.

### H-06: CI does not test the site. **Agree**

**Change**
- `.github/workflows/ci.yml` has a new `site` job on Node 22: the Cloudflare build, `npm test` (with Chromium) and
  `npm run worker-dev`.

## Medium

### M-01: TronGrid. **Partly**

**Changed**
- `tronTransfers()` follows TronGrid's `fingerprint`. A pasted transaction is looked for over up to 5 pages of 200;
  the scan reads one page. Test: "Tron: a transaction ID is found on the second page".

**Owner's action**
- `TRONGRID_KEY` needs a (free) TronGrid account, and only the owner can create one. Once it is set as a Worker secret,
  the code sends it.

### M-02: performance record cut at 1,000 rows. **Agree**

**Changes**
- The summary is computed in SQL over every row (`groups`, `running`, `recent` in `worker/perf.mjs`).
- `summary(rows)` remains as the reference.

**Test**
- `worker.test.js`: "the public summary from SQL equals the one from the rows, and counts all 1,300 setups".

### M-03: session client. **Agree**

**Changes**
- `/api/session` returns the server's `now`. At the end date:
  - a 401 signs out;
  - a valid answer re-times the page from the server's clock;
  - no answer retries in 30 s instead of signing out.
- Coming back to the tab pings an open socket at once, with the 15 s timeout.

**Tests**
- `browser/account.js`: "a device clock running ahead, or no answer from the server, does not sign the page out
  early"; "coming back to the tab pings the session socket at once".

### M-04: request forgery hardening. **Agree**, except the empty-IP point

**Changes**
- `sameOrigin()` refuses `Sec-Fetch-Site` other than `same-origin` or `none`.
- Both logout routes require JSON.
- The session socket requires our `Origin`.
- The sign-in failure map drops expired entries, then the oldest, instead of clearing everyone's counts. The order
  limit no longer uses a map (it is in D1).

**Not changed**
- The empty `CF-Connecting-IP` case: Cloudflare always sets that header on the live site.

**Test**
- `worker.dev.js`: "Sec-Fetch-Site cross-site is refused; sign-out takes JSON only".

### M-05: analyzer extractor. **Partly**

**Not changed**
- The page stays the single source of the analyzer. Inverting it into a module bundled into the 4,100-line page is a
  large refactor with its own risk.

**Changed**
- `grab()` skips braces in strings and comments.
- `grab()` requires each function to end where the page's layout puts it: a one-liner, or `  }` on its own line.
  Otherwise it stops the build, naming the function.
- `build_site.mjs` then imports the generated module and checks that every function and constant is there.
- A mistake therefore fails the Cloudflare build loudly, and the live version stays as it was. Before, a broken copy
  would also have failed, at bundling, but with a less clear message.

**Tests**
- `worker.test.js`: "the analyzer copy skips braces in strings and comments, and stops the build on a function it
  cannot end safely".
- The existing engine-equality test is unchanged.

### M-06: broad CSP, page cache. **Agree**

**Changes**
- The CSP is worked out per page from what the page refers to (`needs()` in `worker/security.mjs`):
  - the chart library and the price feed only on the chart;
  - the QR library and Turnstile only on the checkout;
  - nothing from outside on the sign-in, admin, home and performance pages, apart from the Cloudflare Web Analytics
    beacon.
- The page cache is capped.

**Test**
- `worker.dev.js`: "the sign-in and home pages allow no outside scripts or price feed; the checkout allows its QR
  library and Turnstile".

## Low

### L-01: delete `SETUP_TOKEN`. **Agree**

The secret was deleted from the Worker after this deploy. `/setup` stays closed as long as an admin exists.

### L-02: frontend edge cases

| Point | Verdict | What happened |
|---|---|---|
| Admin plan editor: a non-numeric USDT price or day count | Fixed | It now shows an error instead of being dropped. |
| `xauusd.order` in localStorage | Fixed | It is checked against the order-id pattern before the resume link is built. The link always started with `/pay/` before, so it was not exploitable. |
| The "Claude's viewer…" banner | **No change** | The text only appears in the Claude artifact copy (snapshot mode, when `snapshot.json` sits beside the page). The live site never shows it. |

### L-03: legacy stacks. **No change**

Moving `backend/`, `mobile/` and `mt5/` to another branch or repository is the owner's decision. The note about the
mobile app sending its token in the WebSocket query is recorded here for any revival.

## Other review answers acted on

- **§7.14 checkout polling:** the checkout asks every 15 s during the first 10 minutes of an order, then every 30 s.
  It does not ask at all while the tab is hidden.
- **§7.7 customer passwords:** the 8-character minimum is kept. Online guessing is limited by the lock, Turnstile and
  rate limits; offline cracking needs a database leak. A higher PBKDF2 count is worth doing on Workers Paid.

## Verification

- `npm test`: every suite passes.
- `npm run worker-dev`: 73 checks pass, including the new ones above.
- After deploying: the build succeeded, the live pages were checked, the checkout shows Turnstile, the per-page CSPs
  were checked, and `SETUP_TOKEN` was removed.
