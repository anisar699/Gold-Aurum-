# Response to the two website audits of 3 Dec 2026

**Reports**
- "XAUUSD Terminal audit" (markdown): findings C1–C9, R1, R2, U1, U2, and the status of five earlier findings.
- "XAUUSD Terminal Full Website Audit" (PDF): findings D01–D09 and B01–B05.

Many findings appear in both reports. They are answered together below, with both IDs.

Each finding was checked against the code before anything changed. The verdicts:
- **Agree:** fixed as proposed, or with an equivalent fix.
- **Partly:** the part that holds is fixed; the rest is explained.
- **No change:** with the reason.

Tests live under `web/tests/`. Each finding names the test that now covers it.

## Payments and accounts

### C1 / D01: overlapping renewals could lose paid days. **Agree**

**Cause:** two renewals of one account could read the same old expiry date, so the later write replaced the earlier one.

**Change (`worker/pay.mjs`):** the renewal now adds its time inside the database, in one batch:
- `renewUser`: `expires = MAX(now, expires) + span`;
- `donePaidRenew`: copies the account's new expiry onto the order.

If the account was disabled meanwhile, the order goes to `review`.

**Test (`worker.test.js`):** two renewals of 30 and 90 days at the same moment give 10 + 120 = 130 days. Each receipt
shows the access date it produced. A replayed renewal is refused, and a disabled account goes to review.

### C7 / B03: "You are signed out" was shown before sign-out succeeded. **Agree**

**Change (`web/xau-live.html`):**
- Sign out waits for the server to say `{ ok: true }`.
- Until then, the button reads "Signing out…" and the page keeps its session.
- After an error answer or no answer, the page says **"Not signed out"**, stays signed in, and the button works again.
- The sign-in page's "You are signed out." is reached only after a confirmed sign-out.

**Test (`browser/account.js`):** a 500 error, then a dropped connection, then a success. The page leaves only on the
success.

### D08: "Paying customers" counted accounts made without a payment. **Agree**

**Change:**
- `worker/sales.mjs` now counts active non-trial accounts in two groups: those with a paid order, and those the admin
  gave without one.
- The admin dashboard shows the paid ones as "Paying customers" and the others as "N more given by admin".

**Test (`worker.test.js`):** a comped account is counted apart from the paying ones.

### D09: a retried trial could look like a refusal. **Agree**

**Change (`worker/index.mjs`, `worker/trial.mjs`, `web/trial.html`):**
- A retry with the same email and username, after the account was made, now answers "Your free trial account … already
  exists. Sign in." with `created: true` and the sign-in route.
- This check runs before the per-network limit, so the retry no longer reads "already used" or "network limit".
- No second trial is used up.
- If the sign-in step itself fails after the account is made, the answer says the account exists and how to sign in.

**Test (`worker.dev.js`):** the retry answer, and that only one account exists afterwards.

### R2: the last sign-in IP and browser outlived the 90-day period. **Agree**

**Change:**
- The daily task now clears `last_ip` and `last_ua` on accounts whose last sign-in is over 90 days old. The time of
  that sign-in stays. This is `trimLastSeen` in `worker/auth.mjs`.
- The privacy text in `legal.html` now names these fields under the 90 days.

**Test (`worker.test.js`):** a sign-in from 91 days ago loses its IP and browser; one from 10 days ago keeps them.

## Prices, candles and the archive

### C2 / D02: a delayed stream could be labelled Live. **Agree**

**Change (`web/xau-live.html`):**
- The page estimates its clock offset from the `Date` headers of the site's own responses.
- It measures how old each quote is by the quote's own provider time.
- When a quote is more than 90 seconds old, the status reads **Delayed**, with the quote's time and how far behind it
  is. If the device clock may be the cause, it reads "Delayed or clock off" or "Device clock off".
- The setup analyzer's live gate uses the same measure.
- Level alerts that fire on a delayed feed say so.

**Test (`browser/stream.js`, section D):** a tick an hour old shows "Delayed · 60 min behind"; a current tick shows Live.

### C3: candle validation and finality. **Agree**

**Change (`web/xau-live.html`, `worker/history.mjs`):**
- Candle times must sit on their timeframe's grid. The same `onGrid` rule applies in the browser (stream and
  history) and in the Worker (`parseRows`).
- An open update never rewrites a closed candle.
- A closed correction does apply.
- Only closed candles can be inserted behind the newest one.

**Test (`browser/stream.js`):** an off-grid candle at 14:07 is refused; a closed candle survives a late open update;
a closed correction applies.

### D04: a sparse provider refresh could erase a valid candle. **Agree**

**Change:** `mergeHistory` keeps a confirmed closed candle inside the provider's window even when a refresh omits it.

**Test (`analysis.test.js`):** current [0, 300, 600, 900] merged with a refresh of [300, 900] keeps all four.

### D07: archive freshness and live feed health were conflated. **Agree** (the 78-minute lag itself was expected)

**What the lag was.** The D1 archive's 1m candles stop at 21:57 UTC and resume at 23:00 UTC. That is gold's daily break
(17:00–18:00 New York). The 23:00 candles are written by the 23:15 cron run, and the status is cached for a minute.
So at 23:15:19 the newest stored candle was 78 minutes old with nothing broken. Today, at 07:11 UTC, the archive lag
was 11 minutes, within the 15-minute cron.

**Change:**
- Each cron run records the provider's own newest 1m candle (settings `feed`).
- `/api/public/status` returns the archive (`last`), the provider (`feed`) and the market hours (`market`) separately.
- `/help` shows three items:
  - **Gold market**;
  - **Live prices**, from the provider as the last check saw it;
  - **Stored history**, updated every 15 minutes.
- For 45 minutes after an opening, the stored history reads "catching up", not "delayed".
- The watchdog email names the failing part:
  - "the provider sends no new prices": live charts are likely frozen too;
  - "the stored history is not updating": the provider is fine and the live chart still moves.

**Tests:**
- `worker.test.js`: the watchdog's cause and email text.
- `browser/site.js`: six status cases, including the hour after the break.
- `worker.dev.js`: the status fields from a real cron run.

### R1: history table and snapshot could diverge or race. **Agree**

**Change (`worker/index.mjs`, `worker/history.mjs`):**
- A run with nothing new to write still compares the snapshot's newest candle with the table's (`snapBehind`). If an
  earlier run wrote rows and stopped before its snapshot, the snapshot is rebuilt from the table.
- The snapshot row is never replaced by one whose newest candle is older. This is `snapPut`'s
  `json_extract(…openTime)` condition, and it covers the cron run and a visitor's backfill writing at once.

**Test (`worker.test.js`):** `snapBehind` cases, and a SQLite race where an older write does not replace a newer one.

## Setup analyzer

### D03: the lot display could disagree with the calculated risk. **Agree**

**Cause:** the decimals came from the step's logarithm, so a step of 0.025 showed 0.025 lots as "0.03".

**Change:** `saLotDec` takes the step's decimals as written. The size is kept at that precision everywhere.

**Test (`setups.test.js`):** steps 0.005, 0.025, 0.125, 0.25, 0.01, 1 and 0.0025. The size shown equals the size
computed, and its risk matches.

### D05: a replay could override a finished journal result. **Agree**

**Change:**
- In `saAll`, a finished journal record is final: a later replay, of corrected candles say, changes neither its
  outcome nor its events.
- Setups published on a live candle on this device are marked "Recorded live". Everything else is marked "Replay".
- Stats shows two tables: "Recorded live on this device" and "Replay of the loaded candles".

**Test (`browser/setups.js`):** a recorded −1R result is shown even though the replay of the same setup says otherwise.
Replays are labelled, and Stats separates the two.

### D06: OHLC replay could credit targets in an unknowable order. **Agree**

**Change (`saTrack`, documented in `docs/SETUP_ANALYZER.md`):**
- In the candle where TP1 moves the stop to entry, once price is also back at entry, no later target counts. The order
  used is TP1, then entry, marked ambiguous.
- A gap through a stop that sits at entry is recorded at its real price as "SL hit (gap)", not as breakeven. The trade
  is SL when its total is below zero.

All setup types stay off by default and marked Unvalidated until a published backtest passes.

**Test (`setups.test.js`):** TP1 + TP2 + return in one candle gives +0.5R (not +1.1R); without the return, both
targets count; a gap below entry is SL (gap) at −0.275R.

## The public demo

### C5 / B02: the demo quote was discarded and the assembly time was shown as freshness. **Agree**

**Change:**
- `/api/public/demo` now returns separately named fields:
  - `builtAt`: when the JSON was assembled;
  - `last`: the newest candle per timeframe;
  - `quote`: the newest 1m close at that candle's own close time, marked `estimated`.
- The quote has no bid, ask or spread, so there is no synthetic $0.14.
- The chart shows "Recorded · last recorded candle <time> <zone>". The headline price is that close, the same on every
  timeframe. Bid, ask and spread show "—".

**Tests:**
- `worker.dev.js`: the payload's shape.
- `browser/site.js`: the header values against a production-shaped payload.

### C6 / B04: a demo outage had no working retry. **Agree**

**Change (`web/demo-boot.js`, `web/xau-live.html`):**
- The demo has loading, ready and error states from the start.
- The error state has a **Retry** button, which asks again without reloading. Repeated clicks are coalesced.
- Timeframe changes and going off- or online stay in the demo in every state. They make no request to the live feed
  or the account API.

**Test (`browser/site.js`):** a 503, a timeframe change and an off/online cycle make zero live or account requests.
After the endpoint is restored, Retry renders the chart.

### C8: the trial link inside the homepage frame was blocked. **Agree**

**Change:** the demo's "Start free trial" and "See plans" links open at the top level (`target="_top"`). `/trial` keeps
`frame-ancestors 'none'`.

**Test (`browser/site.js`):** clicking the link inside the framed demo moves the whole window to `/trial`.

### C9: the signed-out demo showed the browser's saved live journal. **Agree**

**Change:**
- The demo build keeps its own storage (`aurum-demo.` keys). It never reads or changes the live chart's journal or
  preferences.
- The live journal is kept per account, and another account on the same browser does not see it. A journal saved
  before this goes to the first account that opens the chart.

**Test (`browser/site.js`):** a seeded live journal entry from 2025 and a saved 1H timeframe are neither shown nor
changed by the demo.

### U1 / B05: copy overstated what the charts show. **Agree**

**Changes:**
- Homepage:
  - the CTA reads "Preview the Terminal", and the FAQ link uses the same words with "recorded candles, no sign-up" next to it;
  - the badge reads "Preview the Terminal · recorded candles" (on a phone, "Recorded preview", so the phone mockup does not cover it);
  - the frame title, alt text and FAQ say the same.
- "Where the stops are" is now "potential liquidity inferred from price action". The liquidity card says "estimated …
  zones".
- The setup card says types are Unvalidated until a published backtest passes.
- The demo banner mentions price-derived levels, estimated liquidity zones and unvalidated setups, and that the live
  chart is separate.
- The Help FAQ says the same, and that the demo shows no bid, ask or spread.

### U2: demo startup and range labels. **Agree**

**Changes:**
- The demo build's HTML itself carries the recorded-mode labels: "Demo · recorded candles", "Loading", "Loading the
  demo…". "Live spot feed" never shows, not even while loading or after a failure.
- The range shows both years when they differ ("21 Apr 2025 – 27 Nov 2026").
- The last candle is labelled with its zone, and both follow a zone change.

**Test (`browser/site.js`):** the built HTML's labels, the cross-year range, and Karachi → UTC relabelling.

## CI and build

### C4 / B01: CI built the unminified page and skipped the Worker test after a failure. **Agree**

**Changes:**
- The site job runs `npm ci` at the root (Terser from the lockfile) before the build.
- `web/tools/build_site.mjs` stops when Terser is missing. `AURUM_ALLOW_UNMINIFIED=1` is the explicit opt-out for a
  quick local look.
- The Worker's end-to-end test (`wrangler dev`) is its own CI job, so it reports even when a browser check fails.
- The test tools install from a new `web/tests/package-lock.json` (`npm ci`).
- `wrangler` is pinned to 4.169.1.

The live Cloudflare build already minified (it installs the root dependencies), so production is unchanged.

## The earlier findings' status (markdown report)

All five are fixed above:
- CI minification: C4.
- Demo quote and freshness: C5.
- Sign-out: C7.
- Demo retry: C6.
- Copy: U1.

## Not claimed

- Neither report claims a broker comparison, a long holdout profitability study or a real payment. Neither does this
  response.
- The setup types stay experimental and off by default until a published backtest passes:
  - at least 200 trades at both $0.20 and $0.30 spreads;
  - average R above zero.
