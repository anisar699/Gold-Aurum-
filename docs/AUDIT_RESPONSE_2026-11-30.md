# Response to the audits of 30 Nov 2026

This document answers two reviews of the live chart (`web/xau-live.html`), the Setup Analyzer and the Cloudflare
history Worker:

- **Audit 1**: `AURUM-BUG-AUDIT-2026-11-30.md`, findings 1–12, with its evidence package (repro scripts).
- **Audit 2**: `Aurum_Xau_Live_Audit_Report.md`, findings H-01…L-04.

Every finding was reproduced first, and audit 1's own repro scripts were run again after the fix. All findings
were accepted. Where the fix differs from the suggested one, the table says so. Every fix has a regression test.
`cd web/tests && npm test` runs them all, and `npm run worker-dev` runs the Worker under `wrangler dev`.

## Audit 1

| # | Finding | Status | What changed | Test |
|---|---|---|---|---|
| 1 | Settings changes rewrite finished trades | Fixed | Each setup stores the rules it was published with (`cfg`: pending candles, maximum hold, breakeven, split). A finished journal trade is final: its outcome is kept and only its exit candle is found again. Events are only appended after the last recorded one. | `browser/audit.js` (finished trade unchanged after a settings change), `setups.test.js` (a setup's own `cfg` wins) |
| 2 | Losses understated across gaps | Fixed | A candle that opens beyond the stop exits at that open on the executable side (bid for longs, ask for shorts), marked `gap` (an estimate). | `setups.test.js` gap long/short (−4.05R in the audit's case) |
| 3 | 100% at TP1 leaves a phantom position | Fixed | Only targets with a share of the position count; the trade ends when nothing is left. Breakeven in the TP1 candle: a close beyond entry exits there, and a wick back to entry is breakeven, flagged ambiguous. | `setups.test.js` 100/0/0, 50/50/0, 50/0/50, BE in the TP1 candle |
| 4 | Readiness accepts disconnected, old or unconfirmed data | Fixed | The gate requires the hub to be connected, quotes advancing on this connection, the clock within 2 min, current execution candles, and no missing context candle. A candle biquote still marks open, or one built from quotes, ends the series until it is confirmed. | `browser/audit.js` (stale, disconnected, open candle) |
| 5 | A candle correction leaves the old result | Fixed | The analysis cache key is a fingerprint of every candle (not only length and last candle); zone cache keys carry a prefix fingerprint. | `browser/audit.js` (a correction 8 candles back recomputes) |
| 6 | A stored prefix overwrites candles from biquote | Fixed | Merge by priority: provider window > candles already held > stored history; stored rows only fill gaps outside the provider's window. | `analysis.test.js` (two priority-merge tests) |
| 7 | The Worker skips late corrections | Fixed | Each run reconciles an overlap of 96 candles before the newest stored one and writes rows that are missing or changed (a closed row is never reopened). | `worker.test.js`, `worker.dev.js` (a correction 10 candles back reaches D1) |
| 8 | 0.005 lot shown as 0.01 | Fixed | Lots are shown to the lot step's precision with the risk of that exact size. Each target shows what its own share pays, plus the total. | `browser/audit.js` |
| 9 | Slow D1 history delays the chart | Fixed | The chart opens on biquote's window. Stored history is merged when it arrives (8 s timeout), and the view stays on the same candles. | `browser/audit.js` (chart shown at about 220 ms instead of about 4.1 s) |
| 10 | A saved `null` preference stops the boot | Fixed | Stored objects are type-checked (`loadObj`) and the timeframe is checked against the known list. | `browser/audit.js` |
| 11 | The replay parser shifts UTC times | Fixed | The archive offset (`--tz-offset`, or `--tz-name` for an IANA zone with daylight saving) applies to naive times only. The parsed range is printed. | `setups.test.js` (replay parsing) |
| 12 | Unvalidated types on by default | Fixed | All types are off by default (validation gate, spec 13.3). The Setups tab explains this and turns A–C on with one tap. Saved settings from before are reset once (`ver: 2`). | `browser/audit.js` |

## Audit 2

| ID | Finding | Status | What changed | Test |
|---|---|---|---|---|
| H-01 | 100/0/0 without breakeven: phantom SL | Already fixed by audit 1 #3 | The case from the report ends at TP1 (+1R, done); a 60/40/0 split ends at TP2. A regression test was added for the exact report case (breakeven off, later drop through the stop). | `setups.test.js` |
| H-02 | The analyzer's execution candles arrive only with the 60 s poll | Fixed | Closed candles stream for the chart's interval **and** the analyzer's execution interval (the selected mode, and any mode with alerts on); mode and alert changes move the subscriptions. Checked live first: one biquote connection delivers 1m, 5m and 15m candles together. | `browser/audit.js` (subscriptions, a streamed 5m candle reaches the analyzer while the chart shows 1h) |
| H-03 | Journal keys reach CSS selectors | Fixed | Journal keys must have the analyzer's own shape (`s`/`i`, type, side, candle time) and match their mode; others are dropped on load. The focus-restore and scroll selectors escape values (`CSS.escape`, with a fallback). | `browser/audit.js` (a key that would break the selector is dropped) |
| H-04 | Unvalidated types / alerts on by default | Fixed | Types were already opt-in (audit 1 #12). Setup alerts are now off by default too, and reset once with the types. | `browser/audit.js` |
| M-01 | Worker fetch without a timeout; backfill storms | Fixed | biquote requests from the Worker time out after 8 s (`AbortSignal.timeout`). An empty timeframe's backfill starts at most once per 5 minutes per isolate. | `worker.test.js` |
| M-02 | The grade's spread item uses the assumed spread | Fixed | On the live candle the item uses the live spread (as the reject filter does); replays keep the recorded spread. | `setups.test.js` |
| M-03 | A missing session-open candle loses the range | Fixed, with a deviation | A range starts at the window's opening candle or, if one or two opening candles are missing, at the first one present. The first candle of the data (which the loop does not walk) can open it. A run never starts later than that, so data starting mid-session gives no partial range. | `setups.test.js` (four session cases) |
| M-04 | `putBar` closes an open bucket; quote-built opens | Fixed | Only the newest bucket can be open, and stays open while biquote says so. A bar built from the first quote mid-bucket takes biquote's real open. | `browser/audit.js` |
| M-05 | Show on chart resets on another timeframe | Fixed | The scroll target is kept and applied once that timeframe's candles are on the chart (after the fit). A setup older than the loaded candles shows a toast. | `browser/audit.js` |
| M-06 | Toolbar wrap, legend overlap, label crowding | Fixed | The legend has a translucent backdrop. The right-hand label column is capped at 10 labels (6 on a chart narrower than 760 px), most important first and then nearest to price. Up to 1400 px the drawing tools and Full view show icons only (names kept for screen readers and tooltips). Measured: at 1280 px the toolbar is one row (84 → 46 px); on a 390 px phone it is 299 → 201 px. | Screenshots; `browser/render.js` label checks |
| L-01 | Trim keeps KEEP + 1; status is 7 queries; prefix path match | Fixed | `OFFSET KEEP − 1`, one `GROUP BY tf` status query, and exact API paths. The SQL lives in `worker/history.mjs` and is tested on SQLite. | `worker.test.js` |
| L-02 | Undefined `--font-ui` | Fixed | Uses `--font-body`. | — |
| L-03 | Flaky performance test | Fixed | Best of 5 under 20 ms and median under 40 ms. | `setups.test.js` |
| L-04 | Pending invalidation on mid; weekend sessions | Fixed | A pending setup is invalidated on the exit-side price (long: bid, short: ask), like the stop. London and New York sessions count on weekdays only. | `setups.test.js` |

## Not changed

- The page still decides on closed candles from biquote only. The streamed candles are the same data, just
  earlier.
- No setup type is validated yet. That needs the 2020–2026 5m archive (see `docs/VERIFICATION.md`); the replay
  runner is ready for it (`--csv`, `--tz-name`).
