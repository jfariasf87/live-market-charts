// Generated from packages/indicators/pine/atr.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Wilder's Average True Range: RMA of each bar's true range, optionally expressed as a percentage
// of the closing price.
indicator("ATR", overlay = false)

length = input.int(14, "Length", minval = 1)
asPercent = input.bool(false, "Show as percent of close")

trueRange = na(close[1]) ? high - low : math.max(high - low, math.max(math.abs(high - close[1]), math.abs(low - close[1])))
atrValue = ta.rma(trueRange, length)
displayValue = asPercent ? (close == 0.0 ? na : 100.0 * atrValue / close) : atrValue

plot(displayValue, "ATR", color = color.aqua, linewidth = 2)
`;
