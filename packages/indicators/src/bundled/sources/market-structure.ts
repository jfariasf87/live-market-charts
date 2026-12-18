// Generated from packages/indicators/pine/market-structure.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Market Structure: the swing highs and lows, each labelled against the one before (HH higher high,
// LH lower high, HL higher low, LL lower low); a dashed line where a close breaks the last swing,
// labelled BOS (a break of structure, the trend going on) or CHoCH (a change of character, against
// the trend so far); and, if asked, the zig zag joining the swings.
// Method: Dow Theory's trend (Charles Dow, as StockCharts explains it): an uptrend makes higher
// highs and higher lows, a downtrend lower highs and lower lows, and a close beyond the last swing
// confirms or turns it. Swings are pivots of the bars' highs and lows (the highest of \`swing\` bars
// on each side), so each is known \`swing\` bars after it, and its label and the zig zag's leg to it
// appear then. The leg from the last swing to the newest extreme is still forming: it is dashed,
// and moves until a swing confirms it.
indicator("Market Structure", overlay = true, max_lines_count = 500, max_labels_count = 500)

swing = input.int(5, "Swing bars", minval = 1, tooltip = "A swing is the highest high (or lowest low) of this many bars on each side, confirmed this many bars after it.")
showSwings = input.bool(true, "Label swings")
showBreaks = input.bool(true, "Breaks")
showZigZag = input.bool(false, "Zig zag")
upColor = input.color(#26a69a, "Up")
downColor = input.color(#ef5350, "Down")
zigZagColor = input.color(#ff9800, "Zig zag", active = showZigZag)

swingHigh = ta.pivothigh(high, swing, swing)
swingLow = ta.pivotlow(low, swing, swing)

var float lastHigh = na
var int lastHighBar = na
var bool highBroken = true
var float lastLow = na
var int lastLowBar = na
var bool lowBroken = true
// 1 after a break up, -1 after a break down, 0 before the first.
var int trend = 0

// The zig zag's turning points (+1 a high, -1 a low), its confirmed legs, and its live leg.
var int pointBar = na
var float pointPrice = na
var int pointSide = 0
var line leg = na
var line live = na

if not na(swingHigh)
    bar = bar_index - swing
    if showSwings and not na(lastHigh)
        higher = swingHigh > lastHigh
        label.new(bar, swingHigh, higher ? "HH" : "LH", style = label.style_label_down, color = color(na), textcolor = higher ? upColor : downColor, size = size.small, tooltip = "Confirmed " + str.tostring(swing) + " bars later")
    lastHigh := swingHigh
    lastHighBar := bar
    highBroken := false
    // The zig zag turns here, or, after another high, moves its last turn up to this one.
    if showZigZag
        if pointSide == 1
            if swingHigh > pointPrice
                pointBar := bar
                pointPrice := swingHigh
                if not na(leg)
                    line.set_xy2(leg, bar, swingHigh)
        else
            if not na(pointBar)
                leg := line.new(pointBar, pointPrice, bar, swingHigh, color = zigZagColor, width = 2)
            pointBar := bar
            pointPrice := swingHigh
            pointSide := 1

if not na(swingLow)
    bar = bar_index - swing
    if showSwings and not na(lastLow)
        higher = swingLow > lastLow
        label.new(bar, swingLow, higher ? "HL" : "LL", style = label.style_label_up, color = color(na), textcolor = higher ? upColor : downColor, size = size.small, tooltip = "Confirmed " + str.tostring(swing) + " bars later")
    lastLow := swingLow
    lastLowBar := bar
    lowBroken := false
    if showZigZag
        if pointSide == -1
            if swingLow < pointPrice
                pointBar := bar
                pointPrice := swingLow
                if not na(leg)
                    line.set_xy2(leg, bar, swingLow)
        else
            if not na(pointBar)
                leg := line.new(pointBar, pointPrice, bar, swingLow, color = zigZagColor, width = 2)
            pointBar := bar
            pointPrice := swingLow
            pointSide := -1

bool breakUp = false
bool breakDown = false
if not highBroken and close > lastHigh
    highBroken := true
    breakUp := true
    if showBreaks
        name = trend < 0 ? "CHoCH" : "BOS"
        line.new(lastHighBar, lastHigh, bar_index, lastHigh, color = upColor, style = line.style_dashed)
        label.new(int(math.round((lastHighBar + bar_index) / 2)), lastHigh, name, style = label.style_label_down, color = color(na), textcolor = upColor, size = size.tiny, tooltip = name == "BOS" ? "Break of structure: a close above the last swing high, the uptrend going on" : "Change of character: a close above the last swing high, against the downtrend")
    trend := 1
if not lowBroken and close < lastLow
    lowBroken := true
    breakDown := true
    if showBreaks
        name = trend > 0 ? "CHoCH" : "BOS"
        line.new(lastLowBar, lastLow, bar_index, lastLow, color = downColor, style = line.style_dashed)
        label.new(int(math.round((lastLowBar + bar_index) / 2)), lastLow, name, style = label.style_label_up, color = color(na), textcolor = downColor, size = size.tiny, tooltip = name == "BOS" ? "Break of structure: a close below the last swing low, the downtrend going on" : "Change of character: a close below the last swing low, against the uptrend")
    trend := -1

// The live leg, from the last turning point to the furthest price since, the other way.
if showZigZag and barstate.islast
    line.delete(live)
    if not na(pointBar) and bar_index > pointBar
        int extremeBar = bar_index
        float extreme = pointSide > 0 ? low : high
        // A loop from 1 to 0 would count down: with one bar since the turn, that bar is the end.
        if bar_index - pointBar >= 2
            for k = 1 to bar_index - pointBar - 1
                candidate = pointSide > 0 ? low[k] : high[k]
                if pointSide > 0 ? candidate < extreme : candidate > extreme
                    extreme := candidate
                    extremeBar := bar_index - k
        live := line.new(pointBar, pointPrice, extremeBar, extreme, color = zigZagColor, width = 2, style = line.style_dashed)

alertcondition(breakUp, "Break up", "A close broke above the last swing high.")
alertcondition(breakDown, "Break down", "A close broke below the last swing low.")
`;
