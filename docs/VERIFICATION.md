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
too few for any conclusion. Until the archive is run, every setup in the chart is marked **Unvalidated**. Types A, B
and C are on (the spec's defaults) and D is off; **switch off any type that fails the rule** when the archive is run.

### Run it on the archive

```
cd web/tests
node replay/setups.js --csv /path/XAUUSD_M5_2020_2026.csv --tz-offset 2 --split 2024-01-01 --out ../../docs/replay-archive.md
```

The CSV is 5-minute candles (`time,open,high,low,close[,volume]`; ISO, unix seconds or MetaTrader `2020.01.02 01:05`
in one or two columns). `--tz-offset` is the archive's UTC offset in hours (MetaTrader servers are often UTC+2 or
UTC+3). 15m, 1H, 4H and daily candles are built from the 5m series, in UTC like biquote's. A year of 5m candles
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
| Sweep Reversal | Scalp | development | 69 | 16 | 0.11 | 0.11 | 1.24 | 9.6 |
| Sweep Reversal | Scalp | holdout | 44 | 9 | -0.17 | -0.17 | 0.71 | 9.3 |
| Break & Retest | Scalp | development | 252 | 19 | 0.01 | 0.01 | 1.02 | 33.2 |
| Break & Retest | Scalp | holdout | 175 | 18 | -0.13 | -0.13 | 0.81 | 30.4 |
| HTF Zone Reclaim | Scalp | development | 11 | 9 | -0.23 | -0.23 | 0.63 | 3.2 |
| HTF Zone Reclaim | Scalp | holdout | 7 | 0 | -0.12 | -0.12 | 0.75 | 3.4 |
| FVG Retrace | Scalp | development | 88 | 16 | -0.14 | -0.14 | 0.80 | 19.9 |
| FVG Retrace | Scalp | holdout | 65 | 18 | -0.25 | -0.25 | 0.64 | 16.0 |
| | Scalp | (898 published, 8598 rejected, 2149 ms) | | | | | | |
| Sweep Reversal | Intraday | development | 33 | 12 | -0.06 | -0.06 | 0.90 | 6.3 |
| Sweep Reversal | Intraday | holdout | 34 | 15 | -0.21 | -0.21 | 0.69 | 8.7 |
| Break & Retest | Intraday | development | 85 | 21 | -0.14 | -0.14 | 0.81 | 28.2 |
| Break & Retest | Intraday | holdout | 69 | 19 | -0.15 | -0.15 | 0.81 | 26.0 |
| HTF Zone Reclaim | Intraday | development | 29 | 21 | -0.01 | -0.01 | 0.99 | 9.0 |
| HTF Zone Reclaim | Intraday | holdout | 15 | 7 | -0.80 | -0.80 | 0.14 | 13.0 |
| FVG Retrace | Intraday | development | 30 | 10 | -0.50 | -0.50 | 0.40 | 17.4 |
| FVG Retrace | Intraday | holdout | 21 | 38 | 0.97 | 0.97 | 2.70 | 3.0 |
| | Intraday | (386 published, 3228 rejected, 796 ms) | | | | | | |

#### Spread $0.30

| Type | Mode | Period | N | TP1 % | Avg R | Expectancy | PF | Max DD (R) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Sweep Reversal | Scalp | development | 21 | 14 | -0.02 | -0.02 | 0.96 | 7.1 |
| Sweep Reversal | Scalp | holdout | 22 | 5 | -0.03 | -0.03 | 0.95 | 7.0 |
| Break & Retest | Scalp | development | 193 | 16 | -0.09 | -0.09 | 0.86 | 30.7 |
| Break & Retest | Scalp | holdout | 126 | 17 | -0.17 | -0.17 | 0.76 | 27.2 |
| HTF Zone Reclaim | Scalp | development | 7 | 0 | -0.02 | -0.02 | 0.95 | 1.0 |
| HTF Zone Reclaim | Scalp | holdout | 3 | 0 | 0.09 | 0.09 | 1.14 | 2.0 |
| FVG Retrace | Scalp | development | 71 | 17 | -0.20 | -0.20 | 0.72 | 24.1 |
| FVG Retrace | Scalp | holdout | 59 | 14 | -0.36 | -0.36 | 0.52 | 21.3 |
| | Scalp | (679 published, 7787 rejected, 1777 ms) | | | | | | |
| Sweep Reversal | Intraday | development | 34 | 12 | -0.10 | -0.10 | 0.84 | 8.1 |
| Sweep Reversal | Intraday | holdout | 30 | 17 | -0.11 | -0.11 | 0.85 | 7.1 |
| Break & Retest | Intraday | development | 74 | 24 | -0.01 | -0.01 | 0.98 | 21.0 |
| Break & Retest | Intraday | holdout | 62 | 15 | -0.50 | -0.50 | 0.40 | 32.1 |
| HTF Zone Reclaim | Intraday | development | 20 | 25 | 0.29 | 0.29 | 1.57 | 2.1 |
| HTF Zone Reclaim | Intraday | holdout | 11 | 0 | -0.77 | -0.77 | 0.16 | 9.0 |
| FVG Retrace | Intraday | development | 34 | 6 | -0.41 | -0.41 | 0.52 | 19.5 |
| FVG Retrace | Intraday | holdout | 24 | 33 | 0.55 | 0.55 | 1.87 | 4.0 |
| | Intraday | (348 published, 3032 rejected, 811 ms) | | | | | | |

#### Default-on verdict (holdout expectancy > 0 after spread with N ≥ 200, at both spreads)

- Sweep Reversal · Scalp: does not pass (N 44, exp -0.17R at $0.20; N 22, exp -0.03R at $0.30)
- Sweep Reversal · Intraday: does not pass (N 34, exp -0.21R at $0.20; N 30, exp -0.11R at $0.30)
- Break & Retest · Scalp: does not pass (N 175, exp -0.13R at $0.20; N 126, exp -0.17R at $0.30)
- Break & Retest · Intraday: does not pass (N 69, exp -0.15R at $0.20; N 62, exp -0.50R at $0.30)
- HTF Zone Reclaim · Scalp: does not pass (N 7, exp -0.12R at $0.20; N 3, exp 0.09R at $0.30)
- HTF Zone Reclaim · Intraday: does not pass (N 15, exp -0.80R at $0.20; N 11, exp -0.77R at $0.30)
- FVG Retrace · Scalp: does not pass (N 65, exp -0.25R at $0.20; N 59, exp -0.36R at $0.30)
- FVG Retrace · Intraday: does not pass (N 21, exp 0.97R at $0.20; N 24, exp 0.55R at $0.30)

## Real candles: the Cloudflare store

Too few trades for anything but a smoke test.

### Cloudflare candle store, 30 Nov 2026

Candles: 5m 475 (2026-11-26 → 2026-11-30), 15m 255 (2026-11-25 → 2026-11-30), 1H 184 (2026-11-18 → 2026-11-30), 4H 185 (2026-10-19 → 2026-11-30), 1D 418 (2025-04-21 → 2026-11-30)

#### Spread $0.20

| Type | Mode | Period | N | TP1 % | Avg R | Expectancy | PF | Max DD (R) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Break & Retest | Scalp | holdout | 3 | 33 | 0.24 | 0.24 | 1.36 | 2.0 |
| HTF Zone Reclaim | Scalp | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| FVG Retrace | Scalp | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| | Scalp | (7 published, 61 rejected, 27 ms) | | | | | | |
| Sweep Reversal | Intraday | holdout | 1 | 100 | 1.81 | 1.81 | ∞ | 0.0 |
| Break & Retest | Intraday | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| HTF Zone Reclaim | Intraday | holdout | 2 | 50 | 2.23 | 2.23 | 5.45 | 1.0 |
| | Intraday | (4 published, 21 rejected, 8 ms) | | | | | | |

#### Spread $0.30

| Type | Mode | Period | N | TP1 % | Avg R | Expectancy | PF | Max DD (R) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Break & Retest | Scalp | holdout | 3 | 33 | 0.17 | 0.17 | 1.25 | 2.0 |
| HTF Zone Reclaim | Scalp | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| FVG Retrace | Scalp | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| | Scalp | (9 published, 52 rejected, 12 ms) | | | | | | |
| Sweep Reversal | Intraday | holdout | 1 | 100 | 1.79 | 1.79 | ∞ | 0.0 |
| Break & Retest | Intraday | holdout | 1 | 0 | -1.00 | -1.00 | 0.00 | 1.0 |
| HTF Zone Reclaim | Intraday | holdout | 2 | 50 | 2.15 | 2.15 | 5.30 | 1.0 |
| | Intraday | (4 published, 21 rejected, 6 ms) | | | | | | |

#### Default-on verdict (holdout expectancy > 0 after spread with N ≥ 200, at both spreads)

- Sweep Reversal · Scalp: does not pass (no holdout trades)
- Sweep Reversal · Intraday: does not pass (N 1, exp 1.81R at $0.20; N 1, exp 1.79R at $0.30)
- Break & Retest · Scalp: does not pass (N 3, exp 0.24R at $0.20; N 3, exp 0.17R at $0.30)
- Break & Retest · Intraday: does not pass (N 1, exp -1.00R at $0.20; N 1, exp -1.00R at $0.30)
- HTF Zone Reclaim · Scalp: does not pass (N 1, exp -1.00R at $0.20; N 1, exp -1.00R at $0.30)
- HTF Zone Reclaim · Intraday: does not pass (N 2, exp 2.23R at $0.20; N 2, exp 2.15R at $0.30)
- FVG Retrace · Scalp: does not pass (N 1, exp -1.00R at $0.20; N 1, exp -1.00R at $0.30)
- FVG Retrace · Intraday: does not pass (no holdout trades)
