// Generated from packages/indicators/pine/chaikin-oscillator.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Chaikin Oscillator: the momentum of the Accumulation/Distribution Line, as the difference of its
// fast and slow exponential averages around zero.
// Method: Marc Chaikin's oscillator, as StockCharts documents it: the 3-bar EMA of the
// Accumulation/Distribution Line less its 10-bar EMA; the line is the money flow multiplier
// ((close - low) - (high - close)) / (high - low), 0 on a bar with no range, times the volume,
// added up from the first bar.
indicator("Chaikin Oscillator", overlay = false, format = format.volume)

fastLength = input.int(3, "Fast length", minval = 1)
slowLength = input.int(10, "Slow length", minval = 1)
lineColor = input.color(#ff9800, "Oscillator")

spread = high - low
multiplier = spread > 0 ? ((close - low) - (high - close)) / spread : 0.0
var float accumulation = 0.0
accumulation += na(volume) ? 0.0 : multiplier * volume
oscillator = ta.ema(accumulation, fastLength) - ta.ema(accumulation, slowLength)

hline(0, "Zero", color = color.new(color.gray, 60))
plot(oscillator, "Chaikin Oscillator", color = lineColor, linewidth = 2)
`;
