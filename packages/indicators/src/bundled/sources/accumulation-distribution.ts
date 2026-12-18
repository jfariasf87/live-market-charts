// Generated from packages/indicators/pine/accumulation-distribution.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Accumulation/Distribution Line: a running total of each bar's volume weighted by where it closed
// in its range, rising while closes sit near the highs and falling while they sit near the lows.
// Method: Marc Chaikin's line (first called the Cumulative Money Flow Line), as StockCharts
// documents it: the money flow multiplier ((close - low) - (high - close)) / (high - low), 0 on a
// bar with no range, times the volume, added up from the first bar.
indicator("Accumulation/Distribution", shorttitle = "A/D", overlay = false, format = format.volume)

lineColor = input.color(#ff9800, "Line")

spread = high - low
multiplier = spread > 0 ? ((close - low) - (high - close)) / spread : 0.0
var float total = 0.0
total += na(volume) ? 0.0 : multiplier * volume

plot(total, "A/D", color = lineColor, linewidth = 2)
`;
