# Chart patterns and trend lines (chart)

Two optional layers in the **Structure** menu of the live chart and the demo, added on 9 Dec 2026: **Chart patterns**
(`pat`) and **Trend lines** (`tl`). Both are descriptions of the closed candles on screen, found by fixed rules, and
the page says so. They are **off in every view** (Smart, Clean, Scalping, Sweeps, Swing, phone lists): a trader switches
them on from the Structure menu (Layers on a phone), and the view then reads Custom. The Overview tab lists what was
found in words whether or not the layers are on. The setup analyzer does not use them (`SA_RULES` is unchanged).

The code is in `web/xau-live.html`: `chartPatterns(B, sw, atr, all)` and `trendLines(B, sw, atr, all)` (next to
`regimeClass`), `patSide` (the mirror trick), `patAtr`, `patLead` (a top follows a rise), `patRise` (a flag's drift),
`patShare` and `patPick` (which shapes are shown), `patTri`, the constants `PAT_H`, `PAT_EQ`, `PAT_AGE`, `PAT_BRK`,
`PAT_FLAG` and `PAT_NAME`; drawing in `drawBottom` (faint fills) and `drawTop` (lines, points, break arrow, target,
labels); the tap text in `meaning()` (`PAT_TEXT`); the Overview section in `renderPatterns()`. The pure functions are
loaded by name into the unit tests through `web/tests/audit/load.js`.

The rules were revised on 9 Dec 2026 after two independent reviews; `AUDIT_RESPONSE_2026-12-09-patterns.md` lists each
finding and what changed.

## How the shapes are found

Input: the **closed** candles `Bc` of the timeframe on screen (`closedBars`, so a forming candle never moves a shape),
the **confirmed** swings `sw` (the same ones structure uses: wing 4 on intraday, 3 on 1D) and the ATR 14 series. Every
size is in ATR at the shape's last point; a flag's at the end of its pole, where the move is measured. A shape is
**forming** until a candle **closes** beyond its key line, then **broken** (`brk` is that candle). The candle of the
shape's last point counts: its close comes after its high or low. A broken shape is **failed** (`fail` is that candle,
`far` the level) at the first later close back beyond its other side: a double top's higher top (a bottom's lower
bottom), the right shoulder, a triangle's other line where it was at the break plus 0.25 ATR, a flag's pause on the far
side from the break (`failAt`). It keeps its break, key line and target number; the chart drops the target. The rules for tops run on the prices as they are; for
bottoms (inverse head and shoulders, double bottom, bear flag, descending triangle) the same code runs on negated
prices (`patSide(B, sw, -1)`), so the two directions cannot drift apart.

| Shape | Rule (all in ATR) | Key line | Target once broken |
|---|---|---|---|
| Double top / bottom | two swing highs (lows) 10 to 100 candles apart, not necessarily neighbours, within `PAT_EQ` = 0.5 ATR; a swing high between them only in the lower half of the pattern, no candle above the two; height (their average to the trough) at least `PAT_H` = 2 ATR; after a rise (`patLead`: no candle in the 2 × width candles before the first top went higher); dropped if a close goes 0.5 ATR past the tops first | the low of the dip (high of the rally) | neckline minus (plus) the height |
| Head and shoulders / inverse | three swing highs (lows) in a row, 12 to 200 candles first to last (the width), the head at least 0.5 ATR beyond both shoulders, after a rise as above; neckline through the two troughs, which are within 35% of the head's height of each other; head at least 2 ATR from the neckline; shoulders within 35% of that height of each other and each at least 25% of it from the neckline; broken within its own width after the right shoulder; dropped if a close passes the head first, if that time runs out, or if a rising neckline reaches the right shoulder | the neckline | neckline at the break minus (plus) the head's height |
| Ascending / descending triangle | two swing highs and two swing lows (both first points before both second points; any recent pairs), 15 to 150 candles first to last; the flat edge's two points at most 0.5 ATR apart, the other edge moving at least 0.75 ATR; each line from its own first point; at least 2.5 ATR apart where both have started (the height), between 0.5 ATR and 65% of that at the last point; closes stay within 0.25 ATR of the lines | either edge | the height from the broken edge |
| Symmetrical triangle | falling highs and rising lows, each by at least 0.75 ATR; the same width rules | either edge | the height from the broken edge |
| Bull / bear flag | pole: over at least 3 candles the closes rise at least 4 ATR (`2 * PAT_H`) from the last candle at the lowest low of the 20 candles before its top, efficiency (net move / distance travelled, closes) at least 0.7, no single candle (a gap included) more than half the move; pause of 6 to 30 candles with no new extreme (0.25 ATR), its lows (wicks) giving back at most `PAT_FLAG` = 40% of the pole, no taller than 40% of it, its first 6 closes not drifting the pole's way (least-squares rise at most 0.25 ATR); dropped if a low gives back more than 40% first | the pause's far edge | pole height from that edge |

A triangle's **break** is the first close more than 0.25 ATR beyond either line after its last swing point, while the
lines are still at least 0.5 ATR apart (`lim`); a triangle that narrows past that unbroken is dropped, and the lines are
drawn no further than where they meet. It is reported whichever way it went: the names (ascending, descending) describe
the shape, not a direction.

**Trend lines**: per side, every pair of swing lows (up, the later one higher) or highs (down, the later one lower) at
most five swing points apart, at least 8 candles and 0.5 ATR apart, with no swing point between them and no close before the second point more than 0.25 ATR
through the line. Broken by a close more than 0.25 ATR through it after the second point. Shown: the intact line with
the latest second point (more touches, then the later first point, on a tie), and the line that broke most recently if
its second point is later than that one's. `touches` = swing points within 0.3 ATR of the line from its first point up
to the break (a swing just before the break can still be confirmed in the 4 candles after it). An intact line is shown
while its second point is at most 150 candles old; a broken one for 30 candles after a break that came by then (dotted,
labelled "Up/Down trend broken"). `all = true` returns every candidate. A line is about its two points only: the
HH/HL/LH/LL marks compare each swing with the one just before it, so a rising line's second low is marked LL when a
higher low came between the two (the panel says so for that line, the tap text and the methodology in general).

**What is shown** (`patPick`): a forming shape until `PAT_AGE` = 150 candles after its last point; a broken one for
`PAT_BRK` = 30 candles after its break, if the break came within 150 candles. Candidates are searched over that whole
window, so a newer swing does not push out a shape still on show. Two readings of the same swings (the shorter 80% or
more inside the other's span, two defining points within a candle of each other, each complete before the other broke)
are listed once: the one that broke first (on the same candle, the one seen first), else the longer. Shapes made of
different swings are all kept. Of two of one kind overlapping in time only the later stays; one that expired unbroken
keeps that place (so an older one does not come back) and is then left out. So does a reading that lost to a rival,
against an older forming one of its kind; against an older broken one only if it was on show before the reading that
beat it, and never against that reading itself. At most the three latest are returned
(`all = true` lifts that cap; `all = 'raw'` returns every candidate before this choice, for tests and tooling). Fewer than 31 candles give nothing.

## Drawing and where to read it

- Points joined by a solid line (the shape; a triangle's two edges separately), dashed key lines (extended to the
  right edge while forming), a break arrow on the candle that broke, at the price of the line it broke (`p.key`), with a
  panel-coloured halo, a dotted target line when it is on screen, a faint fill for triangles (only from where both
  edges have started, `area`) and flag boxes. Green when the shape is read up, red when read down, violet for a
  symmetrical triangle; once broken, the colour of the way it broke; grey (`C.sub`) once failed, with no target line.
- One label per shape: "Symmetrical triangle · forming" / "Double top · broke down · target 3,588.70" /
  "Ascending triangle · broke down · failed" (short names on phones: "Sym triangle · forming"). It goes above or
  below the shape's extreme, then at its latest point; if those are taken, at five spots across the shape's width 7,
  19, 31 and 43 px above and below it (its usual side first), and inside a tall one; then by its key line; then all of
  that again with the short name. A shape is never left without its name: as a last resort the short name is written
  on a backdrop where it covers the least of the other labels (`wordCover`, `word(..., force)`).
- A tap or click on a label says what the shape is, whether it is still forming, how it breaks, and that it is not a
  forecast (`meaning()` keys `pat:<kind>:<state>`; `tl:<up|down>:<touches>:<i|b>` for trend lines, `i` the label of
  an intact line, `b` "broken").
- Trend line labels are written beside their own line (`tlWord`), not in the right-hand price column: an intact
  line's price on the newest candle just right of its end, under a rising line and over a falling one (else the other
  side, ending at the point), never slid along by the pane's edge; "broken" at the break. If that spot is taken, further
  back along the visible line (about 40 spots), then the short text ("Trend 3,786.64", "Trend broken"), then 11 or
  22 px further off the line.
- The Overview section "Chart patterns": for each shape its state (Forming, Broke up, Broke down, Failed), the line to watch,
  what its height would point to, or how long ago it broke ("on the last closed candle" when it just did); for each
  trend line its touches, when it broke, its price on the newest candle (as the chart label shows it) and how far the
  price is from it. "No pattern or trend line found on this timeframe's closed candles." when none.

## What was checked

- **Numbers by hand** (`web/tests/unit.js`): synthetic zigzags with known tops, dips and heights give every kind,
  forming and broken, with the key line, height and target worked out; the mirrors give the same break candle; unequal
  tops, a shallow dip, a head that is not higher and a steady staircase give nothing; the 30-candle age rule; fewer than
  31 candles; the same input gives the same output; trend lines up, down, broken, and lines closer than 8 candles apart.
- **Each review finding as a case** (`unit.js`, "(review)"): a broken triangle kept through its 30 candles though newer
  swings formed; no break at a triangle's tip and edges that never cross; a too-tilted neckline; the head and shoulders
  time limit; the same-candle break; a double top with a bounce in its dip; tops only after a rise (bottoms after a
  fall); no flag from a wick, a gap or a spike; the 40% wick rule and the 30-candle pause; a flag that dips and climbs
  back inside its box; shapes from different swings kept together; the flat edge judged by its two points;
  non-neighbour trend line pairs, intact and broken lines together, touches frozen at the break.
- **Selection** (`unit.js`, "(selection)"): `patPick` on hand-made shapes: shared swings listed once, first break wins,
  a later shape is not a rival, the place an expired shape holds, the age windows and the three-shape cap.
- **No repainting, every prefix** (`unit.js`): the engine runs on every prefix of every fixture timeframe (1,533 runs):
  every number finite, a break never moves, a broken shape is not dropped before its 30 candles unless a later one of its
  kind took its place, nothing appears already broken long after its break, no shape comes back once hidden, a broken
  line keeps its break. On the long history one shape in 12,000 runs comes back, rightly: a triangle read from the same
  swings as a double top narrowed out unbroken, and the double top, still valid, returned. A trend line comes back when
  a newer line broke and the older one still holds (about 90 times per 3,000 candles, by design). The same check
  on 3,000-candle prefixes of 5m, 15m, 1H and 4H gold history (research data, not in the repo) found nothing, at about
  0.5 ms per call (7 ms at most). There at least one shape shows on 46–51% of prefixes (60–65% before the revision).
- **Browser tests** (`web/tests/browser/ui.js`): both layers in the Structure menu, off to begin with; switching them
  on draws the 15m fixture's symmetrical triangle (forming) and its trend lines with labels, and the view reads Custom;
  a click on the label explains it; the colour follows the break; the Overview lists them with each line's price on
  the newest candle; on 5m an intact and a broken line on each side, one "Broke on the last closed candle"; on a phone
  the short name shows and the page does not scroll sideways.
- **Screenshot review** (`unit.js`, `ui.js`, "(screenshot review)"): a failed break for each kind and its mirror, a
  retest that is not a failure, a failure that never moves or undoes itself on any fixture prefix; the fill's corners;
  `X` between two candles; the shape's name over the shape; both trend lines' labels within a few pixels of their line;
  the tap text and panel wording; the grey colour and "· failed" label.
- **Names** (`ui.js`, "(names)"): every shape on every fixture timeframe, at 1600 px and on a phone, has its name
  within 50 px of it (the old placement left the 1m triangle unnamed at 1600 px).
- **Words match the code** (`web/tests/worker.test.js`): the methodology section `#patterns` and the Help answer give the
  same rules and numbers the engine uses, the layers are in the Structure group and off, and no Smart list or setup rule
  uses them.

## Screenshot review (9 Dec 2026)

The owner sent the live chart on all seven timeframes at about 17:57–17:59 UTC. Each was redrawn from the same biquote
candles cut at that minute with the page's own code; every shape and line matched the rules. Fixed, as asked (1, 2, 3,
6, 8):

1. **A shape's name at the chart's left edge** (4H, 1H, 30m inverse head and shoulders). The label goes over the shape's
   middle candle, `(start + end) / 2`, and for an odd sum that is half a candle; lightweight-charts'
   `logicalToCoordinate` returns 0 for an index that is not whole (173 → 658 px, 173.5 → 0, 174 → 665). `X(i)` now
   interpolates between the two candles, which also fixes the other fractional uses (`tToI`, the measure tool).
2. **Triangle fill outside the triangle** (5m, 15m, 30m). The fill ran from the earlier first point, where only one
   edge exists; it now starts where both have started, where the height is measured.
3. **No word for a break that did not follow through** (15m: the ascending triangle broke down, then a close went 3.29
   above its top edge where it was at the break, 3,789.85, more than a quarter of the ATR of 8.61). The failed state above: 15m now reads "Ascending triangle · broke down ·
   failed", grey, with no target. Checked on the other screenshots: the 30m ascending triangle (a retest that stayed
   above its lower edge), the inverse head and shoulders on 4H, 1H and 30m and the 5m symmetrical triangle stay broken.
6. **"Through two higher lows" next to an LL mark**. The marks compare a swing with the one before it, the line with its
   own first point; the wording now says "two swing lows, the later one higher" and explains the marks (tap text,
   panel, Help, methodology).
8. **Trend line labels lost or away from their line** (value labels on 1D, 30m, 15m, 5m in the right column; "Down trend
   broken" missing on 4H, "Up trend broken" on 1m). Labels are now placed on the line as above. Redrawn on the same
   candles every line on every timeframe has its label: on a crowded 4H the down line's reads "Trend broken" 25 px under
   the line, and on 1D the value sits 14 px under the line, the closest free spots.

Then, as asked, **a shape's name is never dropped**. Measured on two candle sets (the recorded fixture, 27 Nov, and the
live feed on 9 Dec), six cuts each, all seven timeframes, at 1280 px, 1600 px and a 390 px phone with both layers on:
before, 23 of 120 shapes on screen had no name (19%); after, all 120, every name within 30 px of its shape, none needing
the last resort. With every layer switched on (80 shapes at 390 and 1280 px) all are named, within 40 px, and one name
(1D on a phone) used the last resort, covering 71 px² of another label's corner.

Left as they are, by the owner's choice: 15m and 30m can give different verdicts on the same triangle (each timeframe
has its own swings, ATR and closes); a weak-looking inverse head and shoulders that passes the rules; lines that are
only just intact; minor items.

## Limits (also on the methodology page)

- These are descriptions of the shape of past prices. A break often fails; a target is arithmetic, not a prediction.
- **Nobody has measured how often these shapes reach their targets on gold**, and this feature does not claim to. It has no
  "Validated" label because there is nothing to validate it against yet: that needs the long M5 file described in
  `SETUP_ANALYZER.md`, and the same split-and-spread method.
- Pattern recognition is partly a matter of taste. These rules are one strict, written-down reading; another trader's
  eye will accept or reject other shapes.
- A tap on the line of a shape (not its label) says nothing; only labels carry a meaning. A shape's name is always
  written (on a very crowded chart over the corner of another label); a trend line's label is tried at many spots along
  the line first, but on an extremely crowded chart it can still be left out.
