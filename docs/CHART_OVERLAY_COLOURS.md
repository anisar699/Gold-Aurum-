# Chart overlay colours

Each kind of drawing has its own colour, in both themes. A zone's direction is told by the arrow in its label
(↑ bullish, ↓ bearish), not by its colour: green and red belong to the candles. Set on 10 Dec 2026 from a developer's
review: in the dark theme bullish order blocks and support were the same teal and bearish order blocks and resistance
the same red, so zones in the same price range ran together, most of all on 1m and 5m.

| Kind | Dark | Light | Drawn as |
| --- | --- | --- | --- |
| Order block | `#a78bfa` purple | `#6d28d9` | solid top and bottom edges, 9 % fill (tested: 3.5 %); `↑ Bull OB`, `↓ Bear OB` (`↑ OB` on a phone) |
| Fair value gap | `#38bdf8` sky blue | `#075985` | dashed edges, 5.5 % fill on the part still open; the filled part keeps only a faint dashed outline; `↑ FVG`, `↓ FVG` |
| Support / resistance | `#94a3b8` slate | `#475569` | thin edges, 3.5–7.5 % fill; labels say Support, Resistance, Flip, Zone (S, R on a phone) |
| Confluence | `#fbbf24` gold | `#854d0e` dark gold | a thin line at the middle over a 4 % band; `Confluence 1H+4H` |
| Liquidity: EQH/EQL, sweeps | `#f472b6` pink | `#be185d` | dotted line for equal highs and lows, a small triangle and SWEEP for a sweep |
| Structure: BOS, CHoCH, swing marks, trend lines | `#cbd5e1` light grey | `#334155` dark slate | thin lines, short labels with an arrow (`BOS ↑`, `CHoCH ↓`) |
| Pivots, PDH/PDL, PWH/PWL | `#fb923c` orange | `#c2410c` | dashed lines; the name (P, R1, S1, PDH…) says which |
| Asia range, Fibonacci | `--muted` warm grey | `--muted` | dashed; they were violet, too close to the order blocks' purple |

The colours are CSS variables (`--ob`, `--fvg`, `--sr`, `--conf`, `--liq`, `--struct`, `--piv`) in `web/xau-live.html`,
read into `C` with the theme.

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
- Setups keep green targets and a red stop: those are trade levels, where green and red mean profit and loss.
- The hypothetical leverage layers keep their own colours.
- The images in the Learn guides were taken before this change and show the old colours.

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
