// Generated from packages/indicators/pine/true-strength-index.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// True Strength Index: momentum smoothed twice, from -100 to +100, with a signal line.
// Method: William Blau's TSI (Technical Analysis of Stocks & Commodities, 1991), as StockCharts
// documents it: 100 x the double-smoothed price change over the double-smoothed absolute price
// change, each smoothed by a 25-bar EMA and then a 13-bar EMA; the signal is a 13-bar EMA of the
// TSI. Flat prices, with no change to measure, give \`na\`.
indicator("True Strength Index", shorttitle = "TSI", overlay = false)

longLength = input.int(25, "Long length", minval = 1)
shortLength = input.int(13, "Short length", minval = 1)
signalLength = input.int(13, "Signal length", minval = 1)
source = input.source(close, "Source")

change = source - source[1]
numerator = ta.ema(ta.ema(change, longLength), shortLength)
denominator = ta.ema(ta.ema(math.abs(change), longLength), shortLength)
strength = denominator != 0 ? 100.0 * numerator / denominator : na
signal = ta.ema(strength, signalLength)

hline(0, "Zero", color = color.new(color.gray, 60))
plot(strength, "TSI", color = #ff9800, linewidth = 2)
plot(signal, "Signal", color = #ba68c8, linewidth = 1)
`;
