// Generated from packages/indicators/pine/relative-strength.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Relative Strength: this market against a benchmark, as the ratio of their closes set to 100 at
// the first bar both have, with its moving average. Rising, this market is doing better than the
// benchmark; falling, worse, whichever way both move.
// Method: comparative relative strength, the price relative as StockCharts documents it: the
// close divided by the benchmark's close on the same bar.
indicator("Relative Strength", overlay = false)

benchmark = input.symbol("BTCUSDT", "Benchmark", tooltip = "A market of the chart's exchange, or EXCHANGE:SYMBOL.")
length = input.int(50, "Average length", minval = 1)
lineColor = input.color(#ff9800, "Relative strength")
averageColor = input.color(#ba68c8, "Average")

benchmarkClose = request.security(benchmark, timeframe.period, close)
ratio = benchmarkClose > 0 ? close / benchmarkClose : na
var float base = na
if na(base) and not na(ratio)
    base := ratio
strength = 100.0 * ratio / base
average = ta.sma(strength, length)

hline(100, "Even", color = color.new(color.gray, 60))
plot(strength, "Relative strength", color = lineColor, linewidth = 2)
plot(average, "Average", color = averageColor, linewidth = 1)
`;
