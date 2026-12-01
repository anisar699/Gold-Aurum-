# Verification — Setup Analyzer

How the setup types of the live chart's Setup Analyzer (`docs/SETUP_ANALYZER.md`) are validated, and the results so
far. The report below is produced by `web/tests/replay/setups.js`, which runs the page's own detector and tracker.

## The rule

A setup type may be **on by default** only when, on the **holdout** period (2024–2026), its expectancy after spread
is above zero with **N ≥ 200**, at both a $0.20 and a $0.30 spread. Otherwise it is labelled Experimental and left
off. The development period (before 2024) is for tuning; the holdout is looked at once.

## Status: not validated

The 2020–2026 5-minute XAUUSD archive is not in this repository, so the holdout test has **not been run**. The only
real candles available are the Cloudflare store (a few days of 5m and 15m, weeks of 1H/4H, as of 30 Nov 2026), far
too few for any conclusion. Until the archive is run, **every setup type is off by default** (opt-in from the Setups
tab) and every setup is marked **Unvalidated**; leave off any type that fails the rule when the archive is run.

The figures below were regenerated on 30 Nov 2026 after the audit fixes to the lifecycle tracker (gap stops at the
first executable price, breakeven inside the TP1 candle, trades ending when the whole position is closed).

### Run it on the archive

```
cd web/tests
node replay/setups.js --csv /path/XAUUSD_M5_2020_2026.csv --tz-name Europe/Athens --split 2024-01-01 --out ../../docs/replay-archive.md
```

The CSV is 5-minute candles (`time,open,high,low,close[,volume]`; ISO, unix seconds or MetaTrader `2020.01.02 01:05`
in one or two columns). `--tz-offset` is the archive's UTC offset in hours (MetaTrader servers are often UTC+2 or
UTC+3; with daylight saving, give the zone instead: `--tz-name Europe/Athens`). Times that carry Z or an offset, and unix
seconds, are kept as they are. The parsed range is printed before the report: check it. 15m, 1H, 4H and daily
candles are built from the 5m series, in UTC like biquote's. A year of 5m candles
replays in about 2 seconds per mode and spread.

## Sanity check: a random walk

A year of synthetic 5-minute candles with no structure in them (`fake_m5.csv`, a Gaussian random walk, MetaTrader
format at UTC+2) should show no edge: expectancy near zero or below once the spread is paid. It does — no type
passes, and most lose about the spread — so the replay does not invent an edge from noise. The one positive
holdout figure (FVG Retrace · Intraday, N 21) is what noise looks like at that sample size, which is why the rule
asks for N ≥ 200.

### Random walk, 31 May 2023 – 31 May 2024 (split 2024-01-01)

Candles: 5m 72312 (2023-05-31 → 2024-05-31), 15m 24104 (2023-05-31 → 2024-05-31), 1H 6026 (2023-05-31 → 2024-05-31), 4H 1625 (2023-05-31 → 2024-05-31), 1D 263 (2023-05-31 → 2024-05-31)

#### Spread $0.20

| Type | Mode | Period | N | TP1 % | Avg R | Expectancy | PF | Max DD (R) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Sweep Reversal | Scalp | development | 67 | 15 | 0.06 | 0.06 | 1.13 | 9.6 |
| Sweep Reversal | Scalp | holdout | 44 | 9 | -0.15 | -0.15 | 0.74 | 8.3 |
| Break & Retest | Scalp | development | 253 | 20 | 0.00 | 0.00 | 1.00 | 37.2 |
| Break & Retest | Scalp | holdout | 172 | 17 | -0.14 | -0.14 | 0.80 | 26.3 |
| HTF Zone Reclaim | Scalp | development | 11 | 9 | -0.23 | -0.23 | 0.64 | 3.2 |
| HTF Zone Reclaim | Scalp | holdout | 7 | 0 | -0.12 | -0.12 | 0.75 | 3.4 |
| FVG Retrace | Scalp | development | 89 | 17 | -0.14 | -0.14 | 0.80 | 19.1 |
| FVG Retrace | Scalp | holdout | 65 | 17 | -0.36 | -0.36 | 0.49 | 23.1 |
| | Scalp | (896 published, 8336 rejected, 2093 ms) | | | | | | |
| Sweep Reversal | Intraday | development | 33 | 12 | -0.08 | -0.08 | 0.87 | 6.7 |
| Sweep Reversal | Intraday | holdout | 34 | 15 | -0.21 | -0.21 | 0.70 | 8.7 |
| Break & Retest | Intraday | development | 82 | 21 | -0.17 | -0.17 | 0.78 | 28.2 |
| Break & Retest | Intraday | holdout | 67 | 18 | -0.17 | -0.17 | 0.79 | 25.0 |
| HTF Zone Reclaim | Intraday | development | 28 | 18 | -0.09 | -0.09 | 0.85 | 9.0 |
| HTF Zone Reclaim | Intraday | holdout | 15 | 7 | -0.80 | -0.80 | 0.14 | 13.0 |
| FVG Retrace | Intraday | development | 31 | 13 | -0.40 | -0.40 | 0.51 | 14.7 |
| FVG Retrace | Intraday | holdout | 21 | 38 | 0.97 | 0.97 | 2.69 | 3.0 |
| | Intraday | (382 published, 3123 rejected, 723 ms) | | | | | | |

#### Spread $0.30

| Type | Mode | Period | N | TP1 % | Avg R | Expectancy | PF | Max DD (R) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Sweep Reversal | Scalp | development | 21 | 14 | -0.02 | -0.02 | 0.96 | 7.1 |
| Sweep Reversal | Scalp | holdout | 22 | 5 | -0.01 | -0.01 | 0.97 | 7.0 |
| Break & Retest | Scalp | development | 190 | 16 | -0.10 | -0.10 | 0.85 | 31.3 |
| Break & Retest | Scalp | holdout | 120 | 16 | -0.21 | -0.21 | 0.70 | 26.2 |
| HTF Zone Reclaim | Scalp | development | 7 | 0 | -0.02 | -0.02 | 0.95 | 1.0 |
| HTF Zone Reclaim | Scalp | holdout | 3 | 0 | 0.09 | 0.09 | 1.14 | 2.0 |
| FVG Retrace | Scalp | development | 71 | 17 | -0.21 | -0.21 | 0.69 | 23.5 |
| FVG Retrace | Scalp | holdout | 60 | 13 | -0.38 | -0.38 | 0.50 | 22.8 |
| | Scalp | (673 published, 7494 rejected, 1933 ms) | | | | | | |
| Sweep Reversal | Intraday | development | 34 | 12 | -0.10 | -0.10 | 0.84 | 8.1 |
| Sweep Reversal | Intraday | holdout | 30 | 17 | -0.10 | -0.10 | 0.85 | 7.1 |
| Break & Retest | Intraday | development | 73 | 23 | -0.05 | -0.05 | 0.93 | 22.2 |
| Break & Retest | Intraday | holdout | 61 | 15 | -0.49 | -0.49 | 0.40 | 31.1 |
| HTF Zone Reclaim | Intraday | development | 19 | 21 | 0.17 | 0.17 | 1.32 | 2.1 |
| HTF Zone Reclaim | Intraday | holdout | 11 | 0 | -0.77 | -0.77 | 0.16 | 9.0 |
| FVG Retrace | Intraday | development | 35 | 9 | -0.34 | -0.34 | 0.59 | 17.5 |
| FVG Retrace | Intraday | holdout | 24 | 33 | 0.54 | 0.54 | 1.87 | 4.4 |
| | Intraday | (347 published, 2916 rejected, 855 ms) | | | | | | |

#### Default-on verdict (holdout expectancy > 0 after spread with N ≥ 200, at both spreads)

- Sweep Reversal · Scalp: does not pass (N 44, exp -0.15R at $0.20; N 22, exp -0.01R at $0.30)
- Sweep Reversal · Intraday: does not pass (N 34, exp -0.21R at $0.20; N 30, exp -0.10R at $0.30)
- Break & Retest · Scalp: does not pass (N 172, exp -0.14R at $0.20; N 120, exp -0.21R at $0.30)
- Break & Retest · Intraday: does not pass (N 67, exp -0.17R at $0.20; N 61, exp -0.49R at $0.30)
- HTF Zone Reclaim · Scalp: does not pass (N 7, exp -0.12R at $0.20; N 3, exp 0.09R at $0.30)
- HTF Zone Reclaim · Intraday: does not pass (N 15, exp -0.80R at $0.20; N 11, exp -0.77R at $0.30)
- FVG Retrace · Scalp: does not pass (N 65, exp -0.36R at $0.20; N 60, exp -0.38R at $0.30)
- FVG Retrace · Intraday: does not pass (N 21, exp 0.97R at $0.20; N 24, exp 0.54R at $0.30)

## Real candles: the Cloudflare store

Too few trades for anything but a smoke test. The store needs a signed-in session since accounts were added:
`AURUM_COOKIE='aurum_session=…' npm run replay` (copy the cookie from a signed-in browser).

### Cloudflare candle store, 30 Nov 2026

Candles: 5m 505 (2026-11-26 → 2026-11-30), 15m 265 (2026-11-25 → 2026-11-30), 1H 187 (2026-11-18 → 2026-11-30), 4H 186 (2026-10-19 → 2026-11-30), 1D 418 (2025-04-21 → 2026-11-30)

#### Spread $0.20

| Type | Mode | Period | N | TP1 % | Avg R | Expectancy | PF | Max DD (R) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Break & Retest | Scalp | holdout | 4 | 25 | -0.07 | -0.07 | 0.91 | 2.0 |
| HTF Zone Reclaim | Scalp | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| FVG Retrace | Scalp | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| | Scalp | (8 published, 65 rejected, 27 ms) | | | | | | |
| Sweep Reversal | Intraday | holdout | 1 | 100 | 1.81 | 1.81 | ∞ | 0.0 |
| Break & Retest | Intraday | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| HTF Zone Reclaim | Intraday | holdout | 2 | 50 | 2.23 | 2.23 | 5.45 | 1.0 |
| | Intraday | (5 published, 21 rejected, 9 ms) | | | | | | |

#### Spread $0.30

| Type | Mode | Period | N | TP1 % | Avg R | Expectancy | PF | Max DD (R) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Break & Retest | Scalp | holdout | 4 | 25 | -0.47 | -0.47 | 0.37 | 2.0 |
| HTF Zone Reclaim | Scalp | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| FVG Retrace | Scalp | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| | Scalp | (10 published, 59 rejected, 13 ms) | | | | | | |
| Sweep Reversal | Intraday | holdout | 1 | 100 | 1.79 | 1.79 | ∞ | 0.0 |
| Break & Retest | Intraday | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| HTF Zone Reclaim | Intraday | holdout | 2 | 50 | 2.15 | 2.15 | 5.30 | 1.0 |
| | Intraday | (5 published, 21 rejected, 7 ms) | | | | | | |

#### Default-on verdict (holdout expectancy > 0 after spread with N ≥ 200, at both spreads)

- Sweep Reversal · Scalp: does not pass (no holdout trades)
- Sweep Reversal · Intraday: does not pass (N 1, exp 1.81R at $0.20; N 1, exp 1.79R at $0.30)
- Break & Retest · Scalp: does not pass (N 4, exp -0.07R at $0.20; N 4, exp -0.47R at $0.30)
- Break & Retest · Intraday: does not pass (N 1, exp -1.00R at $0.20; N 1, exp -1.00R at $0.30)
- HTF Zone Reclaim · Scalp: does not pass (N 1, exp -1.00R at $0.20; N 1, exp -1.00R at $0.30)
- HTF Zone Reclaim · Intraday: does not pass (N 2, exp 2.23R at $0.20; N 2, exp 2.15R at $0.30)
- FVG Retrace · Scalp: does not pass (N 1, exp -1.00R at $0.20; N 1, exp -1.00R at $0.30)
- FVG Retrace · Intraday: does not pass (no holdout trades)
