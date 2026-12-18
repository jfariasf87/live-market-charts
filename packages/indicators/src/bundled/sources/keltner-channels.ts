// Generated from packages/indicators/pine/keltner-channels.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Keltner Channels: an exponential moving average flanked by bands spaced by a multiple of
// Wilder's Average True Range.
indicator("Keltner Channels", overlay = true)

length = input.int(20, "EMA length", minval = 1, group = "Channel")
source = input.source(close, "Source", group = "Channel")
atrLength = input.int(10, "ATR length", minval = 1, group = "Channel")
mult = input.float(2.0, "Multiplier", minval = 0.1, step = 0.1, group = "Channel")

basis = ta.ema(source, length)
// Explicit true range with high - low on bar 0 so both engines match on the seed bar.
tr = bar_index == 0 ? high - low : math.max(high - low, math.max(math.abs(high - close[1]), math.abs(low - close[1])))
atr = ta.rma(tr, atrLength)
upper = basis + mult * atr
lower = basis - mult * atr

upperPlot = plot(upper, "Upper", color = #26a69a, linewidth = 1)
plot(basis, "Basis", color = #ffa726, linewidth = 1)
lowerPlot = plot(lower, "Lower", color = #26a69a, linewidth = 1)
fill(upperPlot, lowerPlot, color = color.new(#26a69a, 88), title = "Channel")
`;
