// Generated from packages/indicators/pine/stochastic.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Stochastic: position of the close within the trailing high-low range, smoothed into %K and %D.
indicator("Stochastic", overlay = false)

kLength = input.int(14, "%K length", minval = 1, group = "Lengths")
kSmoothing = input.int(3, "%K smoothing", minval = 1, group = "Lengths")
dLength = input.int(3, "%D length", minval = 1, group = "Lengths")
upperLevel = input.int(80, "Overbought", minval = 50, maxval = 100, group = "Levels")
lowerLevel = input.int(20, "Oversold", minval = 0, maxval = 50, group = "Levels")

hi = ta.highest(high, kLength)
lo = ta.lowest(low, kLength)
span = hi - lo
rawK = na(span) or span == 0.0 ? na : 100.0 * (close - lo) / span
k = ta.sma(rawK, kSmoothing)
d = ta.sma(k, dLength)

overbought = hline(upperLevel, "Overbought", color = color.gray)
hline(50, "Midline", color = color.new(color.gray, 60))
oversold = hline(lowerLevel, "Oversold", color = color.gray)
fill(overbought, oversold, color = color.new(color.teal, 93), title = "Range")

plot(k, "%K", color = color.teal, linewidth = 2)
plot(d, "%D", color = color.orange, linewidth = 1)
`;
