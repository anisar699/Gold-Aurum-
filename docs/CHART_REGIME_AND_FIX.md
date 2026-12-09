# Market regime and the LBMA gold fix (chart)

Two readings added to the live chart and the demo on 9 Dec 2026. Both are descriptions of the candles on screen, not
signals, and the page says so. The code is in `web/xau-live.html`; the pure functions are `regime`, `regimeLabel`,
`regimeClass` and `lbmaFix` (next to `sessions`), loaded by name into the unit tests through `web/tests/audit/load.js`.

## Market regime

`regime(B, atr, i)` describes candle `i` of one timeframe's candles `B` (`atr` is their ATR 14 series):

- **Trend strength**: Kaufman's efficiency ratio over the 20 candles up to `i`: the net move (close `i` minus close
  `i-20`) divided by the distance price travelled (sum of the 20 absolute close-to-close steps). 1 is a straight line,
  0 a round trip. **From 0.35 trending** (up or down by the sign of the net move), **up to 0.15 ranging**, between them
  **mixed**. The cut-offs were chosen against the stored daily, 4H, 1H and 15m candles on 9 Dec 2026, where about 25–35%
  of windows are trending, 25–40% mixed and 35–40% ranging: a badge that says one thing all the time tells a reader
  nothing. They are fixed rules, not fitted to any trading result.
- **Volatility**: the share of the earlier ATRs on the same timeframe (all loaded candles before `i`) that are lower than
  the ATR at `i`. **High from 80%**, **low up to 20%**, otherwise normal. Left out (`pct`, `vol` are `null`) until 100
  earlier ATRs exist; the trend part does not need them. The reference is "the candles loaded on this chart", not a year
  of history, and the Overview says so.
- **Closed candles only**: `analyze()` calls `regime(Bc, I.atr, Bc.length - 1)` on the confirmed candles (`closedBars`), so
  the label does not flicker with the forming candle. The legend recomputes it for the hovered candle (the last closed
  one while the newest is forming).

Where it shows:

- the chart legend: "Regime Mixed · vol normal" on the indicator line (computers), and " · Mixed" at the end of the
  open-high-low-close line on a phone, where the indicator line is hidden (`.rgm` is shown only inside the phone media block);
- the Overview tab, section "Market regime": the label, "Price moved X net while it travelled Y (efficiency 0.20)",
  "Volatility normal: the ATR of 9.18 is above 41% of the 179 earlier candles loaded", and a caption.

Not built yet: how each setup type performs **in** each regime. That needs a published backtest (200 trades per type to
pass; split four ways that leaves about 50 each), so it waits for the MT5 M5 file described in `SETUP_ANALYZER.md`.

## LBMA gold fix

The LBMA Gold Price is set in auctions at **10:30 (AM) and 15:00 (PM) London time** on London business days.
`lbmaFix(B, sec)` returns, for each weekday, the candle that holds each auction and how far into it the time falls
(`frac`, 0 to 1), so a line sits at the right time on a 15m or 1H candle. London's daylight saving comes from the same
zone formatter the sessions use (`Europe/London`), so in summer the lines are an hour earlier in UTC.

- 1H and lower only (`null` above): an auction sits inside a 4H or daily candle.
- A candle missing at the auction time leaves out that line.
- London bank holidays are not known (no auction, but a line is still drawn); weekends are skipped.
- The layer `fix` ("LBMA gold fix", Levels menu) draws a dotted gold line behind the candles (`drawBottom`) and a label
  "LBMA AM" / "LBMA PM" at the top (`drawTop`; if a label is in the way, just above the session bars). A tap or click on
  the label says what it is. On in the Smart view for 1m and for 5m, 15m (not on phones, where the Smart view has no
  sessions either); Scalping and the other named views are unchanged.

Not built yet: how much gold moves around the fix. The stored 5m archive began on 26 Nov 2026; two to three months, or an
MT5 file, are needed before a figure would mean anything.

## Tests

- `web/tests/unit.js`: the fix on 15m and 1H in winter and summer, weekends and 4H/1D, a missing candle; the regime for a
  straight climb, a straight fall, a zigzag, a mixed walk, flat candles, too few candles, the volatility percentile (normal,
  high, low), the 100-candle rule and missing ATRs.
- `web/tests/browser/ui.js`: the layer is on in the Smart view on 15m and its labels are on the chart; a click on the label
  explains it; the legend and the Overview agree; the hovered candle's regime; none on 4H; the Levels menu switch turns the
  labels off and the view reads Custom; on a phone the chip is on the first legend line and the indicator line is hidden.
- `web/tests/worker.test.js`: the methodology and Help text match the constants in the chart.

## Landing page (Finding 9)

The hero's top badge said "Live XAU/USD" directly over a preview labelled "Recorded preview". It now says "Live chart in
the full Terminal" (the live feed is the product; the preview is a recording and says so).
