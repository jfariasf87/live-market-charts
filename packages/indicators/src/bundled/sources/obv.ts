// Generated from packages/indicators/pine/obv.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Granville's On-Balance Volume: cumulative volume signed by close-to-close direction, paired with
// an exponential moving average signal line.
indicator("OBV", overlay = false)

signalLength = input.int(21, "Signal length", minval = 1)

var float obv = 0.0
if bar_index > 0
    if close > close[1]
        obv += volume
    else if close < close[1]
        obv -= volume

signal = ta.ema(obv, signalLength)

plot(obv, "OBV", color = color.aqua, linewidth = 2)
plot(signal, "Signal", color = color.fuchsia, linewidth = 1)
`;
