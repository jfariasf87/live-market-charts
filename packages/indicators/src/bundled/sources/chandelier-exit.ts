// Generated from packages/indicators/pine/chandelier-exit.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Chandelier Exit: a trailing stop hung a multiple of the ATR below the highest high of a window
// while long, or above the lowest low while short, flipping side when a close crosses the stop.
// Method: Chuck LeBeau's chandelier exit (late 1990s; usual 22 bars and 3 times the ATR), as
// StockCharts documents it, on Wilder's ATR. A close below the long stop of the bar before turns
// it short, a close above the short stop of the bar before turns it long; it starts long.
indicator("Chandelier Exit", overlay = true)

length = input.int(22, "Length", minval = 1)
multiple = input.float(3.0, "ATR multiple", minval = 0.1, step = 0.1)
fromCloses = input.bool(false, "Extremes from closes", tooltip = "Off: the highest high and the lowest low.")
longColor = input.color(#26a69a, "Long")
shortColor = input.color(#ef5350, "Short")

volatility = ta.atr(length)
longStop = ta.highest(fromCloses ? close : high, length) - multiple * volatility
shortStop = ta.lowest(fromCloses ? close : low, length) + multiple * volatility

var int direction = 1
previous = direction
if not na(longStop[1]) and not na(shortStop[1])
    if direction == 1 and close < longStop[1]
        direction := -1
    else if direction == -1 and close > shortStop[1]
        direction := 1
turnedLong = direction == 1 and previous == -1
turnedShort = direction == -1 and previous == 1

plot(direction == 1 ? longStop : na, "Long stop", style = plot.style_linebr, color = longColor, linewidth = 2)
plot(direction == -1 ? shortStop : na, "Short stop", style = plot.style_linebr, color = shortColor, linewidth = 2)
plotshape(turnedLong, "Turns long", style = shape.triangleup, location = location.belowbar, color = longColor, size = size.tiny)
plotshape(turnedShort, "Turns short", style = shape.triangledown, location = location.abovebar, color = shortColor, size = size.tiny)
alertcondition(turnedLong, "Turns long", "A close crossed above the short stop.")
alertcondition(turnedShort, "Turns short", "A close crossed below the long stop.")
`;
