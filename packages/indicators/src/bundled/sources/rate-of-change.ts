// Generated from packages/indicators/pine/rate-of-change.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Rate of Change and Momentum: how far the source moved over the last N bars, as a percentage of
// where it was (Rate of Change) or in price (Momentum), around zero.
// Method: the textbook formulas, as StockCharts documents them: ROC = 100 x (source - source N
// bars back) / source N bars back, \`na\` when that is 0; Momentum = source - source N bars back.
indicator("Rate of Change", shorttitle = "ROC", overlay = false)

mode = input.string("Rate of change, %", "Show", options = ["Rate of change, %", "Momentum, price"])
length = input.int(10, "Length", minval = 1)
source = input.source(close, "Source")
lineColor = input.color(#ff9800, "Line")

past = source[length]
change = mode == "Momentum, price" ? source - past : past != 0 ? 100.0 * (source - past) / past : na

hline(0, "Zero", color = color.new(color.gray, 60))
plot(change, "Change", color = lineColor, linewidth = 2)
`;
