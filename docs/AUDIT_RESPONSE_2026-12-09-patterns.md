# Response to the two reviews of the chart patterns of 9 Dec 2026

**Reviewed:** commit `5650fbe` ("Chart: Chart patterns and Trend lines layers"), the patterns review bundle.

- **Review A:** "XAUUSD Terminal chart-pattern review", 14 findings, with `reproduce.cjs`.
- **Review B:** "XAUUSD Terminal — Chart Patterns & Trend Lines Audit Report", 17 findings.

Every finding was reproduced against `5650fbe` before anything changed, and every one reproduced. All are fixed except
A12, a deliberate choice that is now documented. Some findings in A and B are the same problem; each fix is described
once, and the table lists both.

Each finding now has a case in `web/tests/unit.js` (checks marked "(review)"). The words on the methodology page, the
Help answer and in the code are checked against each other by `web/tests/worker.test.js`. The rules as they now stand
are in `CHART_PATTERNS.md` and on the methodology page (`/methodology#patterns`).

| A | B | Finding | Outcome |
|---|---|---|---|
| 1 | 10 | A newer swing erased a broken triangle 11 candles after its break | Fixed |
| 2 | 2, 6 | Triangle break after the tip; crossed edges; arrow on the wrong edge | Fixed |
| 3 | 1 | A diagonal line drawn across every triangle | Fixed |
| 4 | 7 | Sloped neckline: false break, lower highs labelled H&S | Fixed |
| 5 | — | No break on the second top's own candle | Fixed |
| 6 | 3 | Flag pole from one wick, one gap or one spike; pole start | Fixed |
| 7 | 4, 8 | Flags with a 45% wick give-back or a 31-candle pause | Fixed |
| — | 9 | A flag dropped just before its break (end-point drift test) | Fixed |
| — | 5 | Triangle height measured where one line had not started | Fixed |
| 8 | 13 | Overlap in time alone hid a separate shape | Fixed |
| — | 11 | No double top with a small swing high in the dip | Fixed |
| 9 | 12 | Trend lines only from neighbouring swings; a broken line hid intact support | Fixed |
| 10 | 14 | A broken line gained touches; no age cap; `all` unused | Fixed |
| 11 | — | The flat-edge test used the slope across the whole triangle | Fixed |
| 12 | — | Flag sizes use the ATR at the pole's end | Kept, documented |
| 13 | — | No rise before a top (or fall before a bottom) required | Fixed |
| — | 15 | Line price at the last closed candle against the live label; "Broke 0 candles ago" | Fixed |
| — | 16 | A triangle that broke against its usual reading had the wrong colour | Fixed |
| 14 | 17 | The every-prefix check missed vanishing shapes and lines | Fixed |

## Triangles (A1, A2, A3, A11; B1, B2, B5, B6, B10)

- **Which swings.** A triangle is now any two swing highs and two swing lows that come in turn (both first points
  before both second points). Before, it had to be the last two of each. All pairs whose last point is within the
  window a shape can be shown (150 + 30 candles) are tried. So a new swing no longer pushes out a triangle that is
  still on show: the A1 triangle that broke at candle 64 now stays through candle 94.
- **The lines.** Each line starts at its own first point; nothing is drawn back before it. The height is measured
  where both lines have started, which removes B5's inflation: the unit-test triangle's height falls from 7.25 to
  5.95. A flat edge is judged by its two points (A11): highs 0.39 apart are flat when the limit is 0.5 ATR.
- **The tip.** The break scan stops on the last candle on which the lines are still 0.5 ATR apart (`lim`). After that
  a close cannot count as a break, and an unbroken triangle that narrows past it is dropped. The lines are drawn only
  to where they meet, rounded down, so they never cross. This removes B6's phantom break on flat candles at the tip,
  A2's break taken from a crossed edge, and B2's crossing at the tip.
- **The arrow** sits on the price of the line that broke, which the engine keeps as `key`. The renderer no longer
  searches for the nearer line (A2).
- **The drawing.** A triangle's points are its two highs and then its two lows, drawn as two edges instead of one path,
  so the diagonal is gone (A3, B1).

## Head and shoulders (A4, A5; B7)

- **Tilt.** The two troughs must be within 35% of the head's height of each other. B7's steep necklines fail this:
  the falling one that labelled lower highs in a fall, and the rising one that made a break on flat candles. So does
  the 15m fixture's former head and shoulders (troughs 43% apart). Its 15m reading is now a symmetrical triangle.
- **Expiry.** A head and shoulders must break within its own width after the right shoulder. It is dropped if that
  time passes, or if a rising neckline reaches the right shoulder (A4), or if a close goes beyond the head first. While
  it is still valid, a close below the neckline breaks it. The neckline then sits below the right shoulder and within
  the tilt limit, which deals with B7's second suggestion.
- **Same candle (A5).** The break scan starts on the right shoulder's own candle, as it does for the second top of a
  double top. That candle's close comes after its high, so a close through the neckline on it is the break. A shape
  still only appears once its last swing is confirmed. The every-prefix test checks that nothing appears already broken
  long after its break.

## Double tops and bottoms (A13; B11)

- **Non-neighbouring tops (B11).** Two tops need not be neighbouring swings. A swing high between them is allowed while
  it stays in the lower half of the pattern. A third top, or any candle above the two, still rules the pair out.
- **After a rise (A13).** A top must follow a rise: no candle in the twice-its-width candles before the first top went
  higher. A bottom must follow a fall. The same rule applies to head and shoulders. The labels are reversal names, so
  a base inside a fall is no longer called a double top. Both directions are tested, along with the same shapes after a
  rise, which are still found.

## Flags (A6, A7, A12; B3, B4, B8, B9)

- **The pole** is measured in closes, from the last candle at the lowest low of the 20 before the top (B3: `<=`, so not
  from the first of a run of flat candles), over at least 3 candles. No single candle, a gap between sessions included,
  may make more than half of it. So a wick (A6), a weekend gap (A6) or one spike candle (B3) is not a pole.
- **The pause** is at most 30 candles; a 30-candle pause can still break on the next candle (A7, B4). Its lows, wicks
  included, may give back at most 40% of the pole (A7, B8).
- **Drift (B9).** The drift test is the least-squares rise of the pause's first 6 closes, at most a quarter of an ATR.
  Before, it compared the last close with the first. So a pause that dips and climbs back inside its box is kept
  through its break.
- **ATR at the pole's end (A12).** Kept. A flag measures a move, and the pole's end is where it is measured; the pause's
  low volatility would otherwise make a small pole look large. The review agreed this is defensible and asked for it to
  be stated: the code comment, the methodology page and `CHART_PATTERNS.md` now say so, and `worker.test.js` checks the
  methodology wording against the code.

## Which shapes are shown (A8; B13)

- **Rival readings.** Two shapes are rival readings of the same swings only if they share two defining points (within a
  candle), the shorter lies 80% or more inside the other, and each was complete before the other broke. Of two rivals,
  the one that broke first is listed (on the same candle, the one seen first), else the longer. A stale, long, forming
  shape can no longer hide a fresh broken one (B13), and overlap in time alone hides nothing (A8). In A8's case the bear
  flag and the triangle that broke inside it are both listed; at `5650fbe` the triangle was hidden.
- **Audit mode (A8).** `chartPatterns(…, 'raw')` returns every candidate before this choice, so a candidate that was
  left out can be inspected. `all = true` still means every shape shown, without the cap of three.

## Trend lines (A9, A10; B12, B14, B15)

- **Pairs (A9, B12).** Any two swing lows (highs) at most five swing points apart are tried, not only neighbours. A
  swing point between them may not lie more than a quarter of an ATR through the line.
- **What is shown (A9).** The intact line with the latest second point, and the line that broke most recently if its
  second point is later than that one's. This covers the case where the newest swings broke while an older line holds.
  Before, a broken line could hide intact support.
- **Age (B14).** An intact line is shown while its second point is at most 150 candles old. A broken one is shown for 30
  candles after a break that came by then.
- **Touches (A10, B14)** are counted from the first point up to the break, so a later low on the line is a retest, not
  a touch. One detail: a swing just before the break is confirmed up to 4 candles after it, and is then counted, since
  it touched the line before the break. The every-prefix test allows exactly that window.
- **`all` (B14).** `trendLines(…, true)` returns every candidate line, as the code comment says.
- **Overview text (B15).** Each line's price is now the one on the newest candle, as the label at the chart's right edge
  shows it, against the price now. A line that broke on the last closed candle says so instead of "Broke 0 candles
  ago". The Help, the methodology and the layer's description in the Structure menu no longer say "the last two higher
  lows".

## Colour (B16)

A shape is coloured by the way it is usually read until it breaks: green up, red down, violet for a symmetrical
triangle. Once broken, it takes the colour of the way it broke, so an ascending triangle that broke down is red. This
is tested in the browser.

## The every-prefix check (A14; B17)

`unit.js` now runs the engine on every prefix of every fixture timeframe (1,533 runs) and fails the suite on a problem,
so CI catches it. It checks:

- every number is finite and every index in range;
- a break and its key never move;
- a broken shape is not dropped before its 30 candles, unless a later shape of its kind took its place;
- no shape appears already broken more than a swing's confirmation after its break;
- no shape comes back once it was hidden;
- a flag is matched by its pole's start, not its growing end;
- at most three shapes and two lines per side;
- a broken line keeps its break and its touches.

The same check ran on 3,000-candle prefixes of 5m, 15m, 1H and 4H gold history (personal research data, not in the
repo) and found nothing. It took about 0.5 ms per call, 7 ms at most.

## Also fixed (found while fixing the above)

- **Breaks at the tip.** After B6 was fixed, another fixture triangle broke one candle before its tip, with the lines
  0.07 apart. This is the `lim` rule above.
- **Shapes coming back.** When a newer shape of the same kind expired unbroken, an older broken one could come back.
  An expired shape now keeps its place in the choice and is then left out. A shape that expired before it could ever
  be seen is ignored.
- **Order of the two steps.** The rival step ran after the same-kind step, so a shape could lose to one that was later
  removed. The rival step now runs first.
- **Later breaks.** A later break of one rival replaced the earlier, already-shown break of the other; the first break
  now stands. Two shapes are not rivals if one ended after the other broke: in B11's case, a descending triangle broke
  up into the second top. Both are listed, and the double bottom made of the triangle's own swings is not.
- **Lost readings.** A reading that lost to a rival is left out, but it still keeps an older forming shape of its kind
  from coming back. A synthetic chart showed this: a double top from the first two of three equal tops reappeared once
  the newer double top lost to a triangle. A lost reading never hides the reading that beat it, and it hides an older
  broken shape only if it was on show itself first. Otherwise a break already shown would vanish for a shape nobody saw.
  The every-prefix test now also fails if a shape comes back after being hidden. On the long history that happens once
  in 12,000 runs, rightly: a triangle read from the same swings as a double top narrowed out unbroken, and the double
  top, still valid, returned. At `5650fbe` it happened 63 times.
- **The label** of a triangle falls back to its latest point, not its last listed point.

## What changed on screen

- 15m fixture: the head and shoulders (troughs 43% apart) is gone; a symmetrical triangle is forming.
- 5m fixture: an intact line and a broken line on each side.
- On the same 3,000-candle prefixes of gold history (5m, 15m, 1H, 4H), at least one shape is now shown on 46–51% of
  them, against 60–65% at `5650fbe`: the stricter rules remove more than the wider search adds. A trend line shows on
  99–100% (94–97% before). A call takes about 0.5 ms instead of 0.03 ms, because every recent pair is now tried; this is
  still small next to a candle's other work.
- Nothing else in the chart or the setups changed. The setups still do not use these shapes, and how often they reach
  their targets on gold is still not measured.
