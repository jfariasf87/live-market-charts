// Generated from packages/indicators/pine/parabolic-sar.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Parabolic SAR: Wilder's accelerating trailing stop drawn as dots below an uptrend and above a
// downtrend, flipping sides when price crosses the stop.
indicator("Parabolic SAR", overlay = true)

start = input.float(0.02, "Start", minval = 0.001, step = 0.001)
increment = input.float(0.02, "Increment", minval = 0.001, step = 0.001)
maximum = input.float(0.2, "Maximum", minval = 0.01, step = 0.01)

var bool rising = true
var float sar = na
var float ep = na
var float af = na

if bar_index == 1
    rising := close >= close[1]
    sar := rising ? math.min(low, low[1]) : math.max(high, high[1])
    ep := rising ? math.max(high, high[1]) : math.min(low, low[1])
    af := start
else if bar_index >= 2
    candidate = sar + af * (ep - sar)
    if rising
        // Keep the trailing stop from entering the previous two bars' lows.
        candidate := math.min(candidate, math.min(low[1], low[2]))
        if low < candidate
            rising := false
            sar := math.max(ep, high)
            ep := low
            af := start
        else
            sar := candidate
            if high > ep
                ep := high
                af := math.min(af + increment, maximum)
    else
        // Keep the trailing stop from entering the previous two bars' highs.
        candidate := math.max(candidate, math.max(high[1], high[2]))
        if high > candidate
            rising := true
            sar := math.min(ep, low)
            ep := high
            af := start
        else
            sar := candidate
            if low < ep
                ep := low
                af := math.min(af + increment, maximum)

plot(sar, "SAR", color = rising ? #26a69a : #ef5350, style = plot.style_circles, linewidth = 2)
`;
