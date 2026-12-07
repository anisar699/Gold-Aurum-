# Response to the full website audit of 7 Dec 2026

**Report:** "XAUUSD Terminal · Full website audit", HEAD `7c94572`. Findings F1–F10 and the operational risks R1–R3.

Each finding was reproduced in the code first. Verdicts:
- Nine findings hold and are fixed here: F1, F2, F4, F6–F10, plus R1.
- R2 holds in part.
- F3, F5 and R3 were already fixed by the chart audit of the same day; see `AUDIT_RESPONSE_2026-12-07.md`, commits `62fa125` and `96ceca0`.

Tests live under `web/tests/`. Each finding names the test that now covers it.

## F1: a renewal could be applied twice after a failed read. **Agree**

**Cause:**
- The renewal batch committed: new end date, order paid.
- The read right after it failed.
- The catch path then wrote the order back to *review*.
- A later approval extended the account a second time.

**Change (`worker/pay.mjs`):**
- **A paid order stays paid.** The statement that decides an order (`done`) only changes one still being applied (`status = 'paying'`). When it changes nothing, `fulfil` answers with the order as the database holds it. That makes the committed receipt the answer, even when the batch's own reply, or the read after it, was lost.
- **One extension per order.** The renewal statement (`renewUser`) adds the days only while its own order is `paying`. Replayed for a paid order, it changes nothing.

**Tests (`worker.test.js`, the audit's case):**
- A failed read after the commit: the order stays paid with its receipt, the account gains exactly one period, and a later approval answers `taken` with no extension.
- A lost batch reply, both for a renewal and for a new account: the order is still reported paid.
- The renewal statement replayed for a paid order: 0 rows.
- A paid order is never set back to review.

## F2: two checkouts could get the same amount. **Agree**

**Change:**
- **Reserved by the write itself.** The order is now written by one `INSERT … SELECT … WHERE NOT EXISTS` (same network and amount within the 25-hour window). Two checkouts that pick the same amount at the same moment cannot both be stored. The second write stores nothing; `payCreate` then picks another free amount, up to five times, and only then answers 503 ("try again in a minute").
- **Orders from before, sharing an amount.** A transfer that two open orders could own pays neither of them:
  - The scan sends both to the admin's check, each with a note naming the other order and the transfer. The transfer stays unclaimed.
  - A pasted transaction ID for such an order goes to review too.
  - `exactOwner` gives a transfer to another order only when exactly one order has that amount.

**Tests (`worker.test.js`):**
- The second write of the same amount is refused.
- Another network, or the same amount after 25 hours, is accepted.
- A scan with two same-amount orders pays neither, sends both to review and leaves the transfer unclaimed.

## F3: unconfirmed candles in structure. **Already fixed (chart audit TA1, TA2)**

- One precedence rule for REST, WebSocket and ticks: a closed candle stays until a closed correction arrives.
- Structure reads only candles the provider has closed.
- The demo marks candles still open when recorded.
- Tests: `browser/stream.js`, `unit.js`.

## F4: checkout could stop tracking an order. **Agree**

**Change (`web/pay.html`):**
- The page tracks the order from its link (`curId`), not from the first answer.
- Until the order's own details arrive, it shows "Loading your order…" with no amount, address or buttons to use.
- A failed status request is shown with "Trying again automatically…" and retried after 5, 10, 20 and 40 s, then every minute. A "no such order" answer (404) is final.
- "I have paid: check now" says **"Could not check just now"** when the server does not answer. "Not seen yet" appears only after a check that worked.
- An order under review is asked again every minute, so a finished check shows without a reload.

**Test (`browser/site.js`, with a fake clock), the audit's sequence:** 503, pending, a failed manual check, a working one, review, paid. Each screen is checked.

## F5: confluence wider than the shared range. **Already fixed (chart audit TA3)**

A timeframe that joins a zone narrows it to the common interval. Test: `unit.js`.

## F6: the phone layout failed CI; little chart space on a short phone. **Agree**

**Cause:** the GitHub runner has no Inter font. In the fallback font the price and the status pill no longer fit on one row, so the pill wrapped to a row of its own. That made the quote bar 179 px tall, the same as CI measured. This was reproduced locally by forcing the DejaVu fonts the runner uses.

**Change (`web/xau-live.html`, phone widths):**
- The price and the status pill always share one row. The pill gives way instead of the row:
  - its time moves to a second line inside the pill, and ends in "…" if still too long;
  - the dot sits in the pill's padding, so it never parts from the status word.
- The day change shows the percent alone on a phone; the computer still says "today".
- Two status words that could not fit got shorter, with the detail moved into the time line:
  - "Waiting for ticks" became **Waiting**, with "for ticks · quote 45 s ago";
  - "Offline · saved candles" became **Offline**, with "saved candles · 7 Dec, 13:06".
- Slightly tighter quote-bar spacing.
- **The demo notice on a phone** uses a short form with the same facts: a demo, recorded up to when, estimated liquidity zones, unvalidated setups. It takes two lines and no separate dot line.
  - On a 390 × 664 phone the chart now starts at 348 px; the audit measured about 471.

- **The levels ladder.** With the phone test passing, CI reached the next browser test for the first time in a while. It found the same font cause there: in the fallback font, "Resistance 4H ×2 · Confluence 1H + 4H" needed a fourth line and was cut. A level's name had 94 px of a 332 px row, because the distance took one 112 px line. The distance now takes two short lines (points, then ATR) at one width in every row. The name gets 147 px, and no row is taller than before.
- Every browser test after it was run with Inter hidden from the browser, as on the runner. All pass.

**Tests:**
- `browser/render.js`: every ladder name is whole in the page's fonts and in the fallback font, and no row is taller than its name or bell.
- `browser/ui.js` checks the worst case on purpose, 36 combinations in all:
  - the widest price, a –9.99% day, every status word with a long time line;
  - 390 and 360 px wide;
  - the page's own fonts and the wider fallback.
- Each combination must keep price and status on one row, keep the status word whole, keep the quote bar within 160 px and start the chart within 281 px.
- `browser/site.js`: the phone demo in both themes, notice in two lines, chart by 350 px.

## F7: small text below 4.5:1. **Agree**

**Change (the shared tokens):**
- `--muted`: dark #736d60 → #918a7b on every page (the sign-in, trial, checkout, landing, Help, legal and admin pages, and the chart); light #7b7363 → #665f50.
- Light `--warn` (the demo notice's words): #c76a00 → #995200.
- New text tokens for green and red in the light theme, used by gains and losses and the buy/sell pills: `--pos-text`, `--neg-text`, `--up-text`, `--down-text`. The candle colours are unchanged.
- Each tab's panel in the analysis sidebar takes the keyboard focus, so the arrow keys and Page Down scroll it. This is the "scrollable region" axe flagged.

**Measured with axe-core (colour contrast) on the built pages, phone and desktop, demo in both themes:**
- 193 texts below 4.5:1 before the change: the Show controls at 3.64:1, the light notice at 3.46:1, 55 on the light phone demo;
- **0** after.

**Tests:**
- `browser/site.js` runs axe on these pages on a phone and requires none: landing, Help, legal, sign-in and trial (with Show), the checkout and the demo in both themes. `axe-core` is now a test dependency.
- `browser/ui.js`: Tab reaches the panel and Page Down scrolls it.

## F8: the brief could contradict the day's direction. **Agree**

**Change (`worker/brief.mjs`):** the guard reads the direction words against the day's sign:
- **The headline:** every clause except trend clauses (EMA, timeframe, structure, RSI).
- **The summary and watch lines:** every clause about the day's move (a percent, "on the day", "today's move").

A contradiction rejects the written brief. Then the deterministic template, written from the verified fields, is published. A flat day (under 0.01%) is not checked.

**Test (`worker.test.js`):**
- "Gold rises 1.25% on the day" on a down day is refused; on an up day it passes.
- The same holds for falls, and for the summary.
- A trend clause passes, and so does a flat day.
- The template passes both ways.

## F9: expired and cancelled orders kept the password hash. **Agree**

**Change (`worker/pay.mjs`):**
- A cancelled order drops its hash at once; no approval can use it.
- An expired order keeps it for 7 days (`FORGET_DAYS`), covering a late transaction ID (24 h) or the admin approving it after the customer writes in. The cron run then clears it.
- An order under review keeps its hash until the admin decides.
- Amounts, contact and notes stay.

**Test (`worker.test.js`):** cancelled, expired under and over 7 days, and under review.

## F10: share and search metadata. **Agree**

**Change (`worker/seo.mjs`, `worker/index.mjs`):**
- The public pages (home, demo, Help, legal) carry a canonical link on the main host.
- The landing page's preview image and `og:url` are full URLs; `og:type` and `twitter:card` were added.
- `/sitemap.xml` lists exactly those four pages.
- `/robots.txt` names the sitemap and keeps crawlers out of `/api/` only. The sign-in, trial and checkout pages keep their own `noindex`; blocking them in robots.txt would hide that tag from crawlers.
- The demo page gained a description.

**Tests:** `worker.test.js` (the helpers); `worker.dev.js` (the real routes under wrangler).

## R1: checks that depended on bindings. **Agree**

**Change:**
- A new variable, `REQUIRE_CHECKS = "1"` in `wrangler.jsonc`, makes the live site fail closed:
  - Without both Turnstile keys, the trial, the contact form and the checkout answer 503 "paused for maintenance" instead of accepting the request unchecked.
  - Without the code email (`NOTIFY` + `NOTIFY_TO`), an admin cannot sign in, instead of signing in with the password alone. The attempt is logged.
- Every cron run reports a missing required binding in its log.
- Without the variable (a copy being set up, a local test), nothing changes.

Production has every binding today, so nothing changes for visitors.

**Tests (`worker.test.js`):** each combination of keys, email and the variable, and the live configuration requiring the checks. The wrangler run (`worker.dev.js`) runs with it set.

## R2: password storage and recovery. **Agree in part**

**Done:**
- **Re-hashing on sign-in.** A stored hash made with another iteration count (or scheme) is replaced at the next correct sign-in, only if nobody changed it in the meantime. Raising `PBKDF2_ITERATIONS` later reaches every account without a reset.
- **Recovery copy.** The sign-in page and Help now say:
  - write from the email or contact given at purchase (or at the trial);
  - the new password goes to that contact only;
  - a transaction ID alone is not enough, since anyone can read it on the blockchain.
- The prepared email asks for that contact, not a transaction ID.
- A password the admin sets already ends the old session.

**Kept:** 20,000 iterations. The Worker's plan could not be confirmed, and on the Free plan a request has 10 ms of CPU; one check costs about 3 ms. On the Paid plan the count can be raised, and the re-hashing above then moves existing accounts over.

**Not done:** an emailed reset link. It needs a verified customer email for every account, and accounts are created with any contact (a Telegram name, a phone). Recovery stays a manual check by the owner against the purchase contact.

**Tests:**
- `worker.test.js`: re-hash marking, one write, still verifies.
- `browser/site.js`: the new recovery wording and email.

## R3: evidence behind the setup badge. **Already fixed in code (chart audit TA8); the validation run is an operational task**

**Already in code:**
- Validation defaults apply per mode.
- Off-grid and wrong-interval files are refused.
- A result carries a data fingerprint and rules version.
- The Worker refuses counts its range cannot produce.

**Not done here:** a multi-year holdout on real candles needs that data set and a run by the owner. No validation record is published in production, so the badge claims nothing today.
