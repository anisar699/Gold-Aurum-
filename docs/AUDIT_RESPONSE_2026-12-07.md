# Response to the chart technical-analysis audit of 7 Dec 2026

**Report:** "XAUUSD Terminal · Chart technical-analysis audit", HEAD `7c94572`. Findings TA1–TA8 and one copy
clarification (the sweep tooltip).

Each finding was reproduced in the code before anything changed. All nine hold, and all are fixed. Where the chart's
earlier behaviour was right, it was kept, as noted below.

Tests live under `web/tests/`. Each finding names the test that now covers it.

## TA1: a confirmed candle could be reopened, and an overdue open candle marked structure. **Agree**

**Cause:** four paths each had their own rule for which copy of a candle wins:
- a tick in the same bucket rewrote a closed candle;
- a REST copy marked open replaced a closed one (`mergeHistory`);
- with two rows for one time, the browser kept the last one (`norm`);
- structure took every candle but the one still forming, so an overdue open candle counted as confirmed.

**Change (`web/xau-live.html`):** one rule everywhere: a closed candle from the provider stays until a closed
correction arrives.
- `applyTick` leaves a closed candle alone.
- `mergeHistory` drops an open copy of a closed candle.
- `norm` keeps the closed copy of a duplicate, in either order.

Structure (BOS/CHoCH, sweeps, S/R, order blocks, FVGs, the event alerts) now reads `closedBars`. It holds only candles
the provider has closed. A candle built from our own quotes, or an open one whose time is up, is left out until the
provider's closed copy arrives. The setup analyzer uses the same function, so the chart and the analyzer agree.

**Kept:** the WebSocket guard. The audit found it already correct.

**Tests (`browser/stream.js`, `unit.js`):**
- A late tick and a later open REST copy leave a closed candle's OHLC unchanged.
- A duplicate pair gives the closed copy in both orders.
- An overdue open 15m candle draws no BOS; the break appears once the provider's closed copy arrives.

## TA2: the demo used candles still open when recorded. **Agree**

**Change:** the demo payload (`worker/index.mjs`, `demoData`) now says when each timeframe was recorded (`captured`).
- A candle still open then is partial: `closedBars` leaves it out of structure. It stays visible on the chart.
- The quote time and the banner give how far the recording really goes ("recorded up to 19:44"), not the open
  candle's scheduled end (19:45).
- An older payload without `captured` counts as recorded when it was built.

**Tests:**
- `browser/site.js`: a demo recorded at 19:44:25 says "recorded up to 27 Nov, 19:44 UTC".
- `browser/stream.js`: snapshot rules in `closedBars`.

## TA3: three-timeframe confluence could cover a range only two shared. **Agree**

**Change (`overlapZones`):** a timeframe joining a zone narrows it to the common interval. With 15m 3600–3610, 1H
3604–3612 and 4H 3608–3615, the three-timeframe zone is 3608–3610, mid 3609. A zone only touching another at its edge
stays separate.

**Tests (`unit.js`):** the audit's case, the touching edge, and a two-timeframe-only case.

## TA4: correcting an older candle could leave an outdated S/R level. **Agree**

**Cause:** the S/R cache key left out the selected timeframe's series revision.

**Change:** a new confirmed-history revision (`S.crev`) goes up only when a closed candle is written or corrected.
The cache key (`zonesFor`) uses it for every timeframe, the selected one included. Live ticks do not touch it, so the
cache stays cheap.

**Test (`browser/stream.js`):** correcting an older high from 105 to 112, with the same newest candle and row count,
refreshes resistance to 112 at once.

## TA5: a dropped 5m candle could take its close from its first minute. **Agree**

**Cause:** a candle the provider dropped before it closed was rebuilt from the timeframe below without checking that
the lower candles covered the whole period.

**Change (`worker/history.mjs`):**
- `covers` checks coverage. Every lower slot must be there, or fall while the market is shut (the daily break, the
  weekend). Minutes missing at the end are allowed only when the market shuts at the period's end, as on Fridays.
- Without full coverage the candle is closed as stored: the provider's last copy. An older close from a lower candle
  that stops early never replaces it.
- **Provenance:** such a candle is stored as `open = 2` (closed, may miss its last trades). The same applies to a
  candle rebuilt from a lower one that was itself incomplete. The backtest reads only `open = 0`, so these are left
  out. The history API marks them `partial`, and a closed copy from the provider replaces them. This needs no
  change to the table.

**Tests (`worker.test.js`):**
- The audit's case: only the first minute, or a missing one, leaves the candle closed as stored (3604.50), marked
  incomplete.
- With all five minutes it is rebuilt (3604.60).
- The Friday 21:55 case is still rebuilt.
- Provenance and status counts.

## TA6: an incomplete Asia range looked complete; weekend rows could be shaded as sessions. **Agree**

**Change:**
- `sessions` now uses `saSess`, the setup analyzer's rule: weekdays only, London and New York in their own zones with
  daylight saving. A Saturday candle is in no session.
- An Asia box is `partial` when its candles do not cover 00:00–06:00 UTC: the series starts late, a candle is
  missing, or it stops early while later candles exist. A session still running is not partial.
- `asiaWhole` takes a partial range from another loaded timeframe (1H down to 1m) that covers it.
- When none covers it, the label reads "Asia H … (partial)".

**Tests (`unit.js`):** full, first candle missing, a hole, still running; a Saturday candle.

## TA7: "×n tests" could count reactions that did not happen. **Agree**

**Change:**
- A zone keeps both counts: `n` (swing points in it) and `tests` (separate tests from the side price came from).
- The label still shows the larger.
- Tapping it explains: "price has turned at it c times (d swing points in it, e separate tests …; the larger is
  shown)".
- The Levels captions say the same.

**Tests:** `unit.js` (counts kept) and `browser/ui.js` (the five-part key and the text).

## TA8: the validation controls could overstate a backtest's scope. **Agree**

**Change:**
- **Per mode.** "Turn on the validated types", and the default for a reader who has not chosen, set a type to
  `'val'`, which runs it only in the modes where it passed. A type that passed Scalp stays off in Intraday. Its
  Settings box shows "On in Scalp only". A ticked box still runs a type in both modes.
- **Input checks** before the replay:
  - an MT5 file with a row off the 5-minute grid (14:02, say) is refused;
  - so are candles that are not 5 minutes apart at least 80% of the time (15-minute or hourly bars).
- **Bound to data and rules.** A result names its candles with a fingerprint (FNV-1a over time and prices to the
  cent), so a rerun on the same data can be checked against it. It also names the rules version it ran with
  (`SA_RULES`). A page counts a result only for its own rules version.
- **The Worker** (`worker/validation.mjs`) refuses a summary that its own range cannot produce:
  - fewer than 2,000 candles, or more 5m candles than the range holds;
  - more holdout trades than holdout candles;
  - no fingerprint or no rules version.

No validation record is published in production yet, so nothing published is affected.

**Tests:**
- `browser/backtest.js`: Scalp-only pass, the Settings box, other rules, off-grid row, 15m file, fingerprint sent.
- `worker.test.js`: impossible counts.

## Sweep tooltip copy. **Agree**

The tooltip now says what the chart sees. For a sweep of a high: "price traded above a swing high and closed back
below it. Stop orders may have been resting there; the chart sees only the wick and the close." The low reads the
same way. The equal highs/lows text says stop orders *often* rest there.

**Test (`browser/ui.js`):** the new text.
