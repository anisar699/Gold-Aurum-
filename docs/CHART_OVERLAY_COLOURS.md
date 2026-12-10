# Chart overlay colours

**Changed on 10 Dec 2026 (third round, owner's choice after a chart review):** zones and breaks are coloured by
direction again: green for bullish, red for bearish. This replaces the first round's "colour by kind, direction by
arrow" (below, kept for the record). In the review, purple order blocks and grey breaks made users read the arrow to
tell up from down, and PDL in orange read as resistance. Kind is now told by the line style and the label instead.

| Kind | Dark | Light | Drawn as |
| --- | --- | --- | --- |
| Bullish order block, gap, break, support pivot | `--bull` `#4ade80` | `#15803d` | by kind, below |
| Bearish order block, gap, break, resistance pivot | `--bear` `#f87171` | `#b91c1c` | by kind, below |
| Order block | by direction | by direction | solid top and bottom edges, 10 % fill (tested: 3.5 %, fainter edges); `↑ Bull OB`, `↓ Bear OB` |
| Fair value gap | by direction | by direction | dashed edges, 4.5 % fill; `↑ FVG`, `↓ FVG` |
| CHoCH | by direction | by direction | solid 1.5 px line, its label on a filled pill (`CHoCH ↑`) |
| BOS | by direction | by direction | dashed 1 px line, plain label (`BOS ↓`) |
| Major BOS / CHoCH | by direction | by direction | 2 px solid line, `Major BOS ↓`; the last four, from swings three times as wide |
| Swing marks (HH, HL, LH, LL, EH, EL) | `#cbd5e1` light grey | `#334155` | small text above a high, below a low |
| Support / resistance zones | `#94a3b8` slate | `#475569` | unchanged |
| Confluence | `#fbbf24` gold | `#854d0e` | unchanged |
| Liquidity: EQH/EQL, sweeps | `#f472b6` pink | `#be185d` | unchanged |
| Pivots | P `#fb923c` orange; R1–R3, PDH, PWH red; S1–S3, PDL, PWL green | same rule | dashed lines |
| Asia range, Fibonacci | `--muted` warm grey | `--muted` | unchanged |

`--bull` and `--bear` are CSS variables in `web/xau-live.html` (both themes, and the Auto light theme), read into `C`
with the other colours. The Layers menu shows a half green, half red swatch for the layers coloured by direction.

## Labels (third round)

- Breaks are drawn before sweeps and swing marks, so a BOS or CHoCH keeps its label when a sweep of the same swing
  happened a candle earlier. A break label tries the middle of its line, then three other points on either side, and
  is written on a backdrop at the middle as a last resort.
- A swing mark moves clear of a sweep's mark on the same candle instead of being left out, and a candle that is both a
  swing high and a swing low carries both marks.
- A right-edge label gets a backdrop when it sits over candles as well as over the volume bars.
- A tested zone no longer forces its label onto a backdrop when there is no room; a tap on the zone still names it.
- The watermark is fainter (2.2 % instead of 3.5 %).
- Share, Reset view and Full view sit in the chart's top-right corner, just left of the price scale; chart labels keep clear
  of them.

## First round (10 Dec 2026, replaced by the third round above)

Each kind of drawing had its own colour (order blocks purple `#a78bfa`, gaps sky blue `#38bdf8`, structure light grey,
pivots orange) and the arrow told the direction, after a developer's review found bullish order blocks and support the
same teal in the dark theme. Support/resistance, confluence, liquidity and the Asia range keep those colours.

## Overlaps and labels

- Where a gap lies over an order block, the gap adds only its dashed outline, so the fills never stack.
- A right-hand label nudged off its price by a crowded column is tied back to the price by a short thin line.
- An order block or gap label keeps its kind and arrow longest. With no free room at all, the short name (`↑ OB`, `↓ FVG`)
  is written on a backdrop where it covers the fewest other labels. A tap gives the full name and prices.

## Fewer zones on the fast charts

- In the Smart view on 1m and 5m, support/resistance, confluence, order blocks and gaps each show the zone price is in
  plus the nearest one above and below. Choosing layers by hand, or any other timeframe, shows all of them.
- On 1D the Smart view leaves Multi-timeframe confluence off: its zones come from 15m, 1H and 4H candles, intraday detail
  on a daily chart. It stays one tap away in Layers.

Detection and calculations are unchanged: only drawing, colour, labels and which zones the Smart view shows.

## Left as they were

- Chart patterns (opt-in) keep green/red for a broken shape's direction and violet while forming.
- The candles keep their own up and down colours, separate from `--bull` and `--bear`.
- Setups keep green targets and a red stop: those are trade levels, where green and red mean profit and loss.
- The hypothetical leverage layers keep their own colours.
- The images in the Learn guides were taken before these changes and show older colours.

## Second round (labels at the right edge, zoom-out, theme finishing)

- **Right edge:** support and resistance are short tags with the price (`R 3,671.16`, `S 3,629.91 ×2`, `Flip S …`,
  `Zone …`); a confluence keeps its timeframes (`Conf 1H+4H 3,689.81`). A tap gives the whole name
  ("Resistance 3,671.16 ×4", "Confluence 1H+4H …") with its explanation. Levels nearest to price are placed first.
  A label that would sit on another is moved up or down by up to two rows and tied to its price by a thin line.
- **Zoomed out** (candles under 4 px apart): at most 6 labels at the right edge, only the main kinds (support,
  resistance, confluence, Asia range, pivots, EQH/EQL); tested order blocks and mostly filled gaps lose their label;
  their lines and the broken trend lines get fainter. The detail is still in the Levels panel and on the lines.
  Order-block and gap labels are placed nearest to price first, untested before tested.
- **Dark:** the confluence line is thinner and fainter (0.55 opacity, 1 px) so the live-price badge reads first.
- **Light:** the gap colour is `#075985` and its labels are bold. Labels that land over the volume bars (the lowest
  14% of the price pane) get a solid backdrop in both themes.
- Detection is unchanged.
