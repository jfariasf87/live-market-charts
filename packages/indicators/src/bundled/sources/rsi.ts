// Generated from packages/indicators/pine/rsi.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Relative Strength Index: Wilder's momentum oscillator from 0 to 100, with overbought and
// oversold reference levels.
indicator("RSI", overlay = false)

length = input.int(14, "Length", minval = 1)
source = input.source(close, "Source")
upperLevel = input.int(70, "Overbought", minval = 50, maxval = 100, group = "Levels")
lowerLevel = input.int(30, "Oversold", minval = 0, maxval = 50, group = "Levels")

value = ta.rsi(source, length)

plot(value, "RSI", color = color.purple, linewidth = 2)
top = hline(upperLevel, "Overbought", color = color.gray)
hline(50, "Midline", color = color.new(color.gray, 60))
bottom = hline(lowerLevel, "Oversold", color = color.gray)
fill(top, bottom, color = color.new(color.purple, 94), title = "Range")
`;
