# Setup Analyzer (live chart)

The live chart (`web/xau-live.html`, deployed at the Cloudflare site) has a **Setups** tab and two chart layers that
show rule-based XAU/USD trade setups built around liquidity, in two modes, Scalp and Intraday. It follows the
feature spec "Setup Analyzer (Scalp & Intraday)". That spec was written for the Android app; this document says how
each part maps to the web chart and where the web version differs.

> Setups are rule-based observations from past prices. They are not financial advice and not a guarantee. Check
> the Stats view before trusting any setup type. Prices are biquote MID; your broker's prices and spread can differ.

## What you see

- **Chart layers** (Liquidity and Structure menus): *Liquidity map (BSL / SSL)* (on), *Setups* (on), *Setup history*
  (off). Pools are bands from the candle that formed them to the right edge: buy-side liquidity in coral, sell-side in
  teal, swept or taken ones dashed grey with a tick. Setups are drawn like a TradingView long/short position: a red
  box from entry to SL, a green box from entry to TP1, lighter lines at TP2 and TP3, a gold entry line, arrows on the
  sweep or break candle and on the signal candle. Finished setups are faded and carry their outcome (`TP2 ✓ +1.6R`,
  `SL ✗ −1.0R`, `Expired`). On another timeframe only the lines are drawn. At most 2 active and 5 finished setups.
  Tapping a box opens the setup in the Setups tab.
- **Setups tab**: Scalp | Intraday toggle; a status line that says what the analyzer is waiting for or exactly why it
  cannot publish (market closed, quote stale, device clock off, candles not current with the provider cooldown,
  waiting for the first live quote); four views:
  - **Active**: one card per setup: direction, type, grade, status, timeframe, Entry/SL/TP1–3 with R, lot size with $
    risk and $ at each target, the checklist with ✓/✗, time since the signal and the expiry or maximum-hold countdown,
    "touching TP1 (unconfirmed)" from live quotes, and Show on chart / Copy levels / Dismiss.
  - **Liquidity**: BSL above and SSL below with type, price, distance in $ and ATR, strength and state; tap a row to
    mark the pool on the chart.
  - **History**: the last 50 setups with outcome and R, grade-C setups and live rejections (spread, market closed…)
    with the reason; "Show every rejected candidate" adds the rest (low R:R, stop too tight or wide). Tapping one opens
    its card on top.
  - **Stats**: by setup type × mode × session: N, % reaching TP1, average R (expectancy), profit factor, longest
    losing run; "Insufficient sample" below 30 trades. Two tables (audit D05): **Recorded live on this device**
    (setups published on a live candle while the page was open) and **Replay of the loaded candles** (worked out
    afterwards from closed candles, never seen live). History rows and cards say "Recorded live" or "Replay".
  - A finished journal record is final: a later replay (of corrected candles, say) changes neither its outcome nor
    its events in History, Stats or its card.
- **Risk, size and rules** (under the views): balance, risk %, contract size, lot step, minimum lot, broker offset,
  assumed spread, maximum spread, grade to publish, entry style, partial-close split, breakeven after TP1, setup types,
  alerts per mode (off by default, like the types), round-number liquidity.

## Modes

| | Scalp | Intraday |
|---|---|---|
| Execution timeframe (signals, entries, SL) | 5m | 15m |
| Liquidity from | 5m + 15m swings, Asia H/L, London and NY opening ranges, PDH/PDL | 15m + 1H swings, PDH/PDL, PWH/PWL, Asia H/L |
| Bias timeframe (checklist) | 1H | 4H |
| Zones (setup C, checklist) | 1H and 4H | 1H and 4H |
| Pending-entry expiry | 3 candles | 4 candles |
| Maximum hold, then TIMEOUT | 12 candles (1 h) | 24 candles (6 h) |
| Minimum R:R to TP1 after spread | 1.2 | 1.5 |

The selected mode is computed every time a new execution candle closes; a mode with alerts switched on is computed in
the background too. Closed candles of those execution timeframes are streamed from biquote's hub along with the
chart's own timeframe (one connection carries several intervals), so a decision does not wait for the one-minute
history poll.

## Rules (as built)

All rules use closed candles of the execution timeframe; a setup is decided on the close of its signal candle from
candles up to that close only. Rules are written for longs; shorts are the mirror.

- **Common values**: `ATR` = ATR 14 of the execution timeframe, `buf = max(0.10, 0.05 × ATR, 2 × spread)`,
  `tol = max(0.15, 0.10 × ATR)`.
- **Pools**: fractal swings (wing 2 on the execution timeframe, 2 on 15m, 3 on 1H) confirmed only after the wing
  candles closed; equal highs/lows = two or more swings within `tol` with no close beyond in between (touch count);
  session pools PDH/PDL, PWH/PWL, Asia H/L (00:00–06:00 UTC), London and NY opening ranges (the first hour of each
  session, 08:00–09:00 local, daylight saving from the zone database; a range starts at the window's first candle,
  or at the first one present when one or two opening candles are missing, never later, so there are no partial ranges;
  London and New York count on weekdays only); optional $10 round numbers. Band = cluster ±
  `tol/2`. Strength: equal highs/lows ×3 > previous day/week > Asia/opening range > one swing. States: ACTIVE, SWEPT
  (traded through by `buf`, closed back), TAKEN (two closes beyond). Swept and taken pools stay visible until the
  trading day ends; pools older than 2000 execution candles are retired.
- **A · Sweep Reversal**: a candle runs an active SSL pool by `buf`, closes back above it, the previous close was
  above; within 3 candles a close above the sweep candle's high or above the last lower-high swing confirms. Entry:
  market at the confirmation close (ask), or a limit at 50% of the sweep candle. SL: sweep low − `buf`.
- **B · Break & Retest**: a close above an untouched BSL pool band (or a 1H/4H resistance zone) + `buf`, with a body ≥
  0.8 × ATR or two closes; within 6 candles a candle trades back to the level (`low ≤ top + buf/2`) and closes above
  it, without a close below the band − `buf`. Entry at the retest close (or a limit at the level). SL: min(retest low,
  band bottom) − `buf`.
- **C · HTF Zone Reclaim**: the previous candle closed inside a 1H/4H support zone (as it stood when that 1H/4H candle
  closed, from its last 300 candles); this candle closes above the zone top + `buf` with a bullish body. Entry at the
  close. SL: zone bottom − `buf`.
- **D · FVG Retrace** (experimental, off by default): the candle after an A confirmation or a B break leaves a
  3-candle fair value gap; a limit at the gap's middle, SL beyond the sweep low or the level.
- **Targets**: TP1 = the nearest opposing pool or intact internal swing paying at least 1R; TP2 = the next pool; TP3 =
  the next pool from a higher timeframe or a session level. Each target is at least max(`tol`, 0.25R) beyond the one
  before (two pools a few cents apart are the same liquidity). Anything missing is an R multiple ("R-target").
- **Filters**: R:R to TP1 after spread ≥ the mode's minimum; SL distance between 0.3 and 2.0 × ATR; on the newest
  candle, the live spread ≤ max($0.40, 25% of the SL distance); one active setup per direction per mode (an opposite
  one is tagged "Conflict"); 3 candles' rest in a direction after a stop; grade at least the publish grade (B).
- **Grade** (a checklist, not a probability): bias aligned 20 · strong pool 15 · displacement on the signal candle
  (body ≥ 1 × ATR) 15 · R:R to TP1 ≥ 2 15 · London or New York session 10 · entry/SL area on a 1H/4H zone 10 · spread
  ≤ 20% of the SL distance 10 (the live spread on the newest candle, the recorded one in replays) · volatility normal
  (ATR / its 100-candle mean in 0.75–1.5) 5. A ≥ 75, B 60–74, C < 60.
- **Lifecycle**: PENDING → ACTIVE → TP1 → TP2 → TP3, or SL, BE, TIMEOUT, EXPIRED, INVALIDATED, on closed candles. Mid
  candles plus the spread recorded with the setup: a long fills when the ask reaches entry and exits on the bid
  (SL: bid ≤ SL, TP: bid ≥ TP); shorts the mirror. Inside one candle, whose order OHLC cannot show:
  - a candle that opens beyond the stop exits at that open (the first executable price), marked "gap" (an estimate);
  - a candle reaching both the stop and a target counts as the stop, flagged "ambiguous";
  - in the candle where TP1 moves the stop to entry (setting), a close beyond entry is a breakeven exit there; a wick
    beyond entry with a close back inside is counted as breakeven too, flagged "ambiguous" (conservative);
  - in that same candle, once price is also back at entry, no later target counts: OHLC cannot tell whether TP2 came
    before the return to entry, so the order used is TP1, then entry (flagged "ambiguous" when TP2 was in the
    candle's range). Without a return to entry in that candle, every target in its range counts (audit D06);
  - a gap through a stop that sits at entry (after TP1) pays the gap price, not breakeven: the event is "SL hit
    (gap)" at that price, and the trade is SL when its total is below zero, BE when the TP1 share still covers it;
  - a target with no share of the position is passed without an event; the trade ends when nothing is left (a
    100/0/0 split ends at TP1).
  R accounting uses the partial-close split (50/30/20 by default). A pending limit whose candle opens (or, unfilled,
  closes) with the exit-side price beyond the stop (long: the bid, short: the ask) is INVALIDATED. Each setup keeps the rules it was published with (`cfg`: pending candles, maximum hold, breakeven,
  split); a later settings change applies to new setups only.
- **Position size**: `lots = floor(balance × risk% / (|entry − SL| × contract) / lotStep) × lotStep`, kept and shown
  to the lot step's own decimals as written (0.005 and 0.025 stay three decimals; not from its logarithm, which
  showed 0.025 lots as 0.03: audit D03) with the risk of exactly that size; each target shows what its share of the
  position pays (TP1 50% … and the total if all are reached). Below the minimum lot the card says "SL too wide for
  this risk". The broker offset only changes displayed and copied levels.
- **Readiness**: the analyzer uses confirmed closed candles only: a candle biquote still marks open, or one built
  from live quotes that biquote has not confirmed, ends the series (and an overdue one is fetched again); after the
  market closes, the provider's last candle is final. A live decision also needs the hub connected with quotes
  advancing on this connection, the device clock within 2 minutes of the feed, the execution candles current and no
  context candle missing that should have closed; otherwise the panel shows the reason. Any accepted correction to
  any input candle (a fingerprint of every candle, not only the last one) recomputes the analysis.

## How the Android spec maps to the web chart

| Spec (Android) | Web chart |
|---|---|
| `LiquidityMap`, `SetupDetector`, `SetupTracker`, `SetupStats`, `PositionSize` | Pure functions in the page: `saRun` (pools, detection, filters, grade), `saTrack`, `saStats`, `saSize`. The tests and the replay runner load the same code. |
| `SetupJournal` (SQLite / AtomicFile) | Browser storage (`aurum.saJournal`; entries whose key is not one the analyzer makes are dropped on load): a setup published while the page is live keeps its entry, SL, targets and rules (`cfg`) forever (and is replayed even if a later window would block its direction); a finished trade is final; events are only appended after the last recorded one; every candidate decided on the live candle keeps its decision, rejections included, so a later replay over a shifted window cannot change it. Each candle gets one decision per type and direction (the newest sweep, the strongest retested level). Newest 300 per mode. |
| Detection on `MonitorRuntime`'s thread, `MarketRepository.demand` | The page already loads every timeframe (biquote windows plus the Cloudflare history store) and streams the execution timeframe's closed candles on the existing hub connection; the analyzer reruns only when a closed candle changes (about 10 ms for 720 candles). No extra REST requests. |
| "Setup alerts" notification channel, background monitoring | The page's alerts (off by default, switched on per mode): toast, sound and a browser notification while the tab is hidden ("Notify in background"). The page has to be open. A persisted watermark plus the page's start time mean a reload never replays old setups as new alerts. |
| Scalp View card, first-run dialog | One page: the Setups tab, with a first-run notice in the tab and the disclaimer under it. |
| `ScalpSetup` (HTF zone + 5m reclaim) | Setup C on the page's own 1H/4H zones. |
| Spread "recorded at signal time" | Setups record the **assumed spread** setting (default $0.25) so a replay of the same candles always gives the same levels; the live spread is checked against the limit when the newest candle is decided, and that decision is frozen in the journal. |
| Version bump to 3.3.0 | The web chart has no version number; the change is in this repository's history. |

## Why this setup, and its life (on every card)

- **Why this setup** (open while the setup is live, closed once it has finished; it stays as the reader left it):
  - what price did, in plain words per type (A: the swept pool and the close back; B: the broken level and its retest;
    C: the higher-timeframe zone that held; D: the fair value gap and its limit);
  - **what cancels it**: the stop (bid for longs, ask for shorts), the limit's expiry or invalidation, breakeven
    after TP1 when that rule is on, and the maximum hold (Timeout);
  - each target with what it is (`BSL · PDH`, `Swing high`, `R-target 3R`);
  - the checklist with its points, and a line saying the grade counts conditions, it is not a chance of winning.
- **Life of the setup**: every event with its time and price (Published · levels locked, Entry filled, TP1 hit ·
  stop to entry, …), then, while it is open, what comes next (the entry for a pending limit, the targets not yet
  hit, the current stop). Levels never move after publishing; a failed idea stays as Invalidated or Expired.

## Validation

**Backtest view** (Setups tab, admins only; `btView` and friends in the page):
- Candles: the server's **stored 5m archive** (`GET /api/admin/bars?tf=5m&before=…`, 5,000 a page) or an **MT5
  export** (View → Symbols → Bars, XAUUSD M5, Export Bars). Naive times are read in the chosen zone: UTC, UTC+2,
  UTC+3, or broker server time (Europe/Athens, which follows daylight saving). 15m, 1H, 4H and 1D are built from
  the 5m candles.
- Before the run the candles are checked: a file with any row off the 5-minute grid (14:02, say: another timeframe
  or a wrong zone) is refused, and so are candles that are not 5 minutes apart at least 80% of the time (15-minute
  or hourly bars sit on the grid too). The result names its candles with a fingerprint (FNV-1a over time and prices
  to the cent), so a rerun on the same data can be checked against it, and the rules version it ran with.
- It runs the page's own `saRun` with every type on and the default rules, at a $0.20 and a $0.30 spread, for both
  modes, in the browser (about 2–3 s per 100,000 5m candles per run, four runs).
- The holdout starts at the chosen date, or at 70% of the candles. Per type and mode it shows the holdout N, TP1 %,
  average R at both spreads, profit factor, maximum drawdown, the development N and R, and a verdict: Passes, Too few
  trades, or Loses after spread.
- **Pass rule** (spec 13.3): in the holdout, at least 200 filled trades and an average R above zero, at both spreads.

**Publish this result** stores the summary in D1 settings (`validation`, `worker/validation.mjs`; `POST`, `GET`,
`DELETE /api/admin/validation`). The Worker applies the pass rule again, so a tag can only mean the rule. It also
refuses a summary that cannot come from its own range: fewer than 2,000 candles, more 5m candles than the range
holds, more holdout trades than holdout candles, or no data fingerprint or rules version. Signed-in charts get it in
their page data (`aurum-site.validation`), and then:
- a result counts only when its rules version is the page's (`SA_RULES`); change it whenever the analyzer's rules
  change, and every type shows Unvalidated until the backtest is run again and published;
- each card shows **Validated** (with the holdout N and average R at $0.30) or **Unvalidated** for its type in its
  mode; the tag is a link to `/methodology#setups` (how setups are tested; new tab), as is "How setups are tested"
  in the caption under the setups; the demo notice, the landing page's Setup analyzer card and Help's answer link there too, so "Unvalidated" does not read as a dead end;
- a reader who has never chosen setup types gets the passing types switched on **only in the modes where they
  passed** (setting `'val'`; a type that passed Scalp stays off in Intraday). A reader's own choice is kept, and a
  ticked box runs the type in both modes;
- with every type off, the Active view offers "Turn on the validated types" (also per mode).

**The archive**: biquote serves only its newest 1,000 candles, so the store keeps its own history. `KEEP`
(`worker/history.mjs`) keeps about two years of 5m (150,000), 15m (50,000), 1h (13,000) and 4h (4,000). On
3 Dec 2026 it held only about a week of 5m, so an MT5 file is the way to a real test for now.

**Status**: no result has been published yet, so every type is off by default and shows Unvalidated. The command
line replay (`npm run replay`, see `docs/VERIFICATION.md`) gives the same figures and stays the reference.

## Tests

`cd web/tests && npm test` runs, among the rest:
- `setups.test.js` — the spec's acceptance tests 1–8, 11, 12: no repaint (every prefix equals the full run), no
  look-ahead, long sweep and short mirror fixtures with exact entry/SL/TP1–3, break & retest fixture and its negative,
  lifecycle (breakeven, timeout, expiry, invalidation, same-candle SL+TP = SL ambiguous), bid/ask fills and exits,
  each filter with its reason, position size and the minimum-lot warning, frozen journal levels, < 20 ms on 720
  candles, "Insufficient sample" below 30.
- `browser/backtest.js` — the Backtest view (admin only; an MT5 file in broker time; stored candles a page at a
  time; Publish), and the Validated / Unvalidated tags and default types from a published result.
- `browser/setups.js` — acceptance 9 and 10 (and the Why panel and the setup's life on a card): boxes and bands at the right prices, no overlapping labels, finished
  setups faded, a tap on a box opens its details, the panel views, Copy levels, one alert per event and none again
  after a reload (screenshots in `web/tests/out`).
- `npm run replay` — the validation report (`docs/VERIFICATION.md`).
