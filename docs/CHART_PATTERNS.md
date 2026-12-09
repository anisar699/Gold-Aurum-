# Chart patterns and trend lines (chart)

Two optional layers in the **Structure** menu of the live chart and the demo, added on 9 Dec 2026: **Chart patterns**
(`pat`) and **Trend lines** (`tl`). Both are descriptions of the closed candles on screen, found by fixed rules, and
the page says so. They are **off in every view** (Smart, Clean, Scalping, Sweeps, Swing, phone lists): a trader switches
them on from the Structure menu (Layers on a phone), and the view then reads Custom. The Overview tab lists what was
found in words whether or not the layers are on. The setup analyzer does not use them (`SA_RULES` is unchanged).

The code is in `web/xau-live.html`: `chartPatterns(B, sw, atr, all)` and `trendLines(B, sw, atr, all)` (next to
`regimeClass`), `patSide` (the mirror trick), `patAtr`, the constants `PAT_H`, `PAT_EQ`, `PAT_AGE`, `PAT_BRK`,
`PAT_FLAG` and `PAT_NAME`; drawing in `drawBottom` (faint fills) and `drawTop` (lines, points, break arrow, target,
labels); the tap text in `meaning()` (`PAT_TEXT`); the Overview section in `renderPatterns()`. The pure functions are
loaded by name into the unit tests through `web/tests/audit/load.js`.

## How the shapes are found

Input: the **closed** candles `Bc` of the timeframe on screen (`closedBars`, so a forming candle never moves a shape),
the **confirmed** swings `sw` (the same ones structure uses: wing 4 on intraday, 3 on 1D) and the ATR 14 series. Every
size is in ATR at the end of the shape. A shape is **forming** until a candle **closes** beyond its key line, then
**broken** (`brk` is that candle). The rules for tops run on the prices as they are; for bottoms (inverse head and
shoulders, double bottom, bear flag, descending triangle) the same code runs on negated prices (`patSide(B, sw, -1)`),
so the two directions cannot drift apart.

| Shape | Rule (all in ATR at the shape's end) | Key line | Target once broken |
|---|---|---|---|
| Double top / bottom | two swing highs (lows) 10 to 100 candles apart, within `PAT_EQ` = 0.5 ATR; height (their average to the trough) at least `PAT_H` = 2 ATR; dropped if a close goes 0.5 ATR past the tops first | the low of the dip (high of the rally) | neckline minus (plus) the height |
| Head and shoulders / inverse | three swing highs (lows) in a row, 12 to 200 candles first to last, the head at least 0.5 ATR beyond both shoulders; neckline through the two troughs (may slope); head at least 2 ATR from the neckline; shoulders within 35% of that height of each other and each at least 25% of it from the neckline; dropped if a close passes the head first | the neckline | neckline at the break minus (plus) the head's height |
| Ascending / descending triangle | last two swing highs and lows, 15 to 150 candles first to last; flat edge moves at most 0.5 ATR, the other at least 0.75 ATR; the lines start at least 2.5 ATR apart and end between 0.5 ATR and 65% of that; closes stay within 0.25 ATR of them | either edge | widest height from the broken edge |
| Symmetrical triangle | falling highs and rising lows, each by at least 0.75 ATR; the same width rules | either edge | widest height from the broken edge |
| Bull / bear flag | pole of at least 4 ATR (`2 * PAT_H`) within 20 candles, efficiency (net move / distance travelled) at least 0.7; pause of 6 to 30 candles with no new extreme (0.25 ATR), giving back at most `PAT_FLAG` = 40% of the pole, no taller than 40% of it, not drifting the pole's way; dropped if it gives back more than 40% first | the pause's far edge | pole height from that edge |

A triangle's **break** is the first close more than 0.25 ATR beyond either line after its last swing point, and it is
reported whichever way it went: the names (ascending, descending) describe the shape, not a direction.

**Trend lines**: per side, through the last two higher lows (up) or lower highs (down), at least 8 candles and 0.5 ATR
apart; of the last six such pairs the latest that no close pierced by more than 0.25 ATR before its second point.
`touches` = swing points since the first within 0.3 ATR of the line. Broken by a close more than 0.25 ATR through it
after the second point; kept 30 candles after the break (dotted, labelled "Up/Down trend broken"), then dropped.

**What is shown**: a shape ends `PAT_AGE` = 150 candles after its last point; a broken one `PAT_BRK` = 30 candles after
its break. Two of one kind overlapping in time keep only the later; a shape lying 80% or more inside a longer one is
dropped (a head and shoulders contains a triangle and a flag, an inverse one a flag); at most the three latest are
returned (`all` returns every one, for tests and tooling). Fewer than 31 candles give nothing.

## Drawing and where to read it

- Points joined by a solid line (the shape), dashed key lines (extended to the right edge while forming), a break arrow
  on the candle that broke (with a panel-coloured halo), a dotted target line when it is on screen, a faint fill for
  triangles and flag boxes. Green when the shape is read up, red when read down, violet for a symmetrical triangle.
- One label per shape: "Head and shoulders · forming" / "Double top · broke down · target 3,588.70" (short names on
  phones: "H&S · forming"). It goes above or below the shape's extreme, then at its last point, then by its key line;
  if none of those is free (a crowded chart) there is no label, and the Overview still lists the shape.
- A tap or click on a label says what the shape is, whether it is still forming, how it breaks, and that it is not a
  forecast (`meaning()` keys `pat:<kind>:<state>`; `tl:<up|down>:<touches>:<i|b>` for trend lines, `i` the right-hand
  label of an intact line, `b` "broken").
- The Overview section "Chart patterns": for each shape its state (Forming, Broke up, Broke down), the line to watch,
  what its height would point to, or how long ago it broke; for each trend line its touches, where it is now and how far
  the last close is from it. "No pattern or trend line found on this timeframe's closed candles." when none.

## What was checked

- **Numbers by hand** (`web/tests/unit.js`): synthetic zigzags with known tops, dips and heights give every kind,
  forming and broken, with the key line, height and target worked out; the mirrors (double bottom, inverse head and
  shoulders, bear flag) give the same break candle; unequal tops, a shallow dip, a head that is not higher and a steady
  staircase give nothing; a double top that closes 0.5 ATR above its tops is dropped; the 30-candle age rule (candle 37
  of 48 breaks, shown to 67, gone at 68); fewer than 31 candles; the same input gives the same output; trend lines up,
  down, broken, and lines closer than 8 candles apart.
- **No repainting, no bad numbers**: the engine was run on every prefix (40 candles up to all of them) of every fixture
  timeframe, 1,470 runs in all. Every number was finite, every index in range, `state` agreed with `brk`; across
  consecutive prefixes a shape that stayed kept the same points (0 moved), the only changes being forming to broken or
  gone. About 0.03 to 0.08 ms per call.
- **How often something shows** (fixture, every prefix from 100 candles, top 3 only): at least one shape on 24% (15m) to
  64% (30m) of prefixes, 31–45% on 5m, 4H and 1D, an average of 0.2 to 1.0 shapes; a trend line on 83% to 100%. The
  strict rules are why the pages say "a chart often shows none".
- **The picture** (Playwright, desktop and phone widths): every kind drawn on synthetic candles through the real page
  (fills, arrows, target lines, labels), and the 15m fixture's head and shoulders with both trend lines.
- **Browser tests** (`web/tests/browser/ui.js`): both layers are in the Structure menu, off to begin with; switching
  them on draws the fixture's head and shoulders (forming) and its trend lines with labels and the view reads Custom; a
  click on the label explains it; the Overview section lists them (and says so plainly when it has nothing, or too few
  candles); on 5m two broken lines; on a phone the short name shows and the page does not scroll sideways; the Layers
  menu now holds 26 layers.
- **Words match the code** (`web/tests/worker.test.js`): the methodology section `#patterns` and the Help answer give the
  same numbers the engine uses, the layers are in the Structure group and off, and no Smart list or setup rule uses them.

## Limits (also on the methodology page)

- These are descriptions of the shape of past prices. A break often fails; a target is arithmetic, not a prediction.
- **Nobody has measured how often these shapes reach their targets on gold**, and this feature does not claim to. It has no
  "Validated" label because there is nothing to validate it against yet: that needs the long M5 file described in
  `SETUP_ANALYZER.md`, and the same split-and-spread method.
- Pattern recognition is partly a matter of taste. These rules are one strict, written-down reading; another trader's
  eye will accept or reject other shapes.
- A tap on the line of a shape (not its label) says nothing; only labels carry a meaning. On a crowded chart a label can
  be dropped (the Overview still lists the shape).
