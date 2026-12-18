// Generated from packages/indicators/pine/stochastic-rsi.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Stochastic RSI: stochastic oscillator applied to Wilder's RSI, smoothed into %K and %D.
indicator("Stochastic RSI", overlay = false)

rsiLength = input.int(14, "RSI length", minval = 1, group = "Lengths")
stochLength = input.int(14, "Stochastic length", minval = 1, group = "Lengths")
kSmoothing = input.int(3, "%K smoothing", minval = 1, group = "Lengths")
dLength = input.int(3, "%D length", minval = 1, group = "Lengths")
source = input.source(close, "Source", group = "Lengths")

rsiValue = ta.rsi(source, rsiLength)
rsiHigh = ta.highest(rsiValue, stochLength)
rsiLow = ta.lowest(rsiValue, stochLength)
rsiSpan = rsiHigh - rsiLow
windowReady = not na(rsiValue[stochLength - 1])
raw = not windowReady or na(rsiSpan) or rsiSpan == 0.0 ? na : 100.0 * (rsiValue - rsiLow) / rsiSpan
k = ta.sma(raw, kSmoothing)
d = ta.sma(k, dLength)

overbought = hline(80, "Overbought", color = color.gray)
hline(50, "Midline", color = color.new(color.gray, 60))
oversold = hline(20, "Oversold", color = color.gray)
fill(overbought, oversold, color = color.new(color.purple, 93), title = "Range")

plot(k, "%K", color = color.purple, linewidth = 2)
plot(d, "%D", color = color.orange, linewidth = 1)
`;
