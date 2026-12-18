// Generated from packages/indicators/pine/macd.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// MACD: difference between a fast and a slow EMA, its signal EMA, and the histogram between them.
indicator("MACD", overlay = false)

fastLength = input.int(12, "Fast length", minval = 1, group = "Lengths")
slowLength = input.int(26, "Slow length", minval = 2, group = "Lengths")
signalLength = input.int(9, "Signal length", minval = 1, group = "Lengths")
source = input.source(close, "Source", group = "Lengths")

macdLine = ta.ema(source, fastLength) - ta.ema(source, slowLength)
signalLine = ta.ema(macdLine, signalLength)
histogram = macdLine - signalLine

rising = not na(histogram[1]) and histogram > histogram[1]
histColor = histogram >= 0 ? (rising ? color.teal : color.new(color.teal, 55)) : (rising ? color.new(color.red, 55) : color.red)

hline(0, "Zero", color = color.new(color.gray, 60))
plot(histogram, "Histogram", style = plot.style_columns, color = histColor)
plot(macdLine, "MACD", color = color.orange, linewidth = 2)
plot(signalLine, "Signal", color = color.purple, linewidth = 1)
`;
