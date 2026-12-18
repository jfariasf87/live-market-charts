// Generated from packages/indicators/pine/vwap.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// VWAP: volume-weighted average price from an anchor, with upper and lower bands at a multiple of
// the volume-weighted standard deviation. The anchor restarts it each session (the UTC day), week
// (from Monday, UTC), month, quarter or year, or starts it once at a date picked on the chart: the
// anchored VWAP Brian Shannon's Maximum Trading Gains with Anchored VWAP (2023) describes. Before a
// date anchor it shows nothing; a date not set anchors at the first bar.
indicator("VWAP", overlay = true)

source = input.source(hlc3, "Source")
mult = input.float(1.0, "Band multiplier", minval = 0.1, step = 0.1)
anchor = input.string("Session", "Anchor", options = ["Session", "Week", "Month", "Quarter", "Year", "Date"], tooltip = "Session is the UTC day; a week starts on Monday.")
anchorTime = input.time(0, "Anchor date", confirm = true, active = anchor == "Date", tooltip = "Not set: the first bar.")

dayIndex = math.floor(time / 86400000.0)
periodKey = anchor == "Session" ? dayIndex : anchor == "Week" ? math.floor((dayIndex + 3) / 7) : anchor == "Month" ? year(time, "UTC") * 12 + month(time, "UTC") : anchor == "Quarter" ? year(time, "UTC") * 4 + math.floor((month(time, "UTC") - 1) / 3) : anchor == "Year" ? year(time, "UTC") : 0
started = anchor != "Date" or time >= anchorTime
restart = bar_index == 0 or (anchor == "Date" ? started and not started[1] : periodKey != periodKey[1])

var float sumVol = 0.0
var float sumPV = 0.0
var float m2 = 0.0

if restart
    sumVol := 0.0
    sumPV := 0.0
    m2 := 0.0

// Weighted Welford update avoids catastrophic cancellation in the running variance.
if not na(volume) and volume > 0.0
    if sumVol == 0.0
        sumVol := volume
        sumPV := source * volume
        m2 := 0.0
    else
        prevMean = sumPV / sumVol
        sumVol := sumVol + volume
        sumPV := sumPV + source * volume
        nextMean = sumPV / sumVol
        m2 := m2 + volume * (source - prevMean) * (source - nextMean)

vwapVal = started and sumVol > 0.0 ? sumPV / sumVol : na
stdevVal = started and sumVol > 0.0 ? math.sqrt(math.max(0.0, m2 / sumVol)) : na
upper = vwapVal + mult * stdevVal
lower = vwapVal - mult * stdevVal

plot(vwapVal, "VWAP", color = #ffca28, linewidth = 2)
upperPlot = plot(upper, "Upper band", color = color.new(#26a69a, 30), linewidth = 1)
lowerPlot = plot(lower, "Lower band", color = color.new(#26a69a, 30), linewidth = 1)
fill(upperPlot, lowerPlot, color = color.new(#26a69a, 90), title = "Bands")
`;
