// Generated from packages/indicators/pine/pivot-points.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Pivot Points: support and resistance levels for each day, week, month, quarter or year, worked
// out from the period before's high (H), low (L) and close (C) and drawn across the period.
// Methods, the floor traders' levels as published:
// - Traditional: P = (H + L + C) / 3, R1 = 2P - L, S1 = 2P - H, R2 = P + (H - L),
//   S2 = P - (H - L), R3 = H + 2(P - L), S3 = L - 2(H - P).
// - Classic: P, R1, S1, R2 and S2 as Traditional, then R3 = P + 2(H - L), S3 = P - 2(H - L),
//   R4 = P + 3(H - L), S4 = P - 3(H - L).
// - Fibonacci: P as Traditional, R and S at P plus and minus 0.382, 0.618 and 1 times (H - L).
// - Woodie (Ken Wood): P = (H + L + 2C) / 4, R1 = 2P - L, S1 = 2P - H, R2 = P + (H - L),
//   S2 = P - (H - L).
// - Camarilla (Nick Scott, 1989): R1 to R4 at C plus 1.1 (H - L) / 12, / 6, / 4 and / 2, S1 to S4
//   at C minus them; it has no P.
// Periods start at midnight UTC (a week on Monday) and are built from the chart's own bars, so a
// period the chart's history starts inside has no levels for the next.
indicator("Pivot Points", overlay = true, max_lines_count = 500, max_labels_count = 500)

kind = input.string("Traditional", "Type", options = ["Traditional", "Classic", "Fibonacci", "Woodie", "Camarilla"])
period = input.string("Auto", "Period", options = ["Auto", "Day", "Week", "Month", "Quarter", "Year"], tooltip = "Auto: days up to a 15-minute chart, weeks up to a 4-hour chart, months on a daily chart, years beyond.")
shown = input.int(5, "Periods shown", minval = 1, maxval = 50)
showLabels = input.bool(true, "Labels")
showPrices = input.bool(false, "Prices in the labels", active = showLabels)
pivotColor = input.color(#ffca28, "Pivot")
resistanceColor = input.color(#ef5350, "Resistance")
supportColor = input.color(#26a69a, "Support")

DAY = 86400000

var chartSeconds = timeframe.in_seconds()
var resolved = period != "Auto" ? period : chartSeconds <= 900 ? "Day" : chartSeconds <= 14400 ? "Week" : chartSeconds < 604800 ? "Month" : "Year"
// 0 day, 1 week, 2 month, 3 quarter, 4 year: compared as a number on every bar.
var int unit = resolved == "Day" ? 0 : resolved == "Week" ? 1 : resolved == "Month" ? 2 : resolved == "Quarter" ? 3 : 4
day = math.floor(time / DAY)
key = unit == 0 ? day : unit == 1 ? math.floor((day + 3) / 7) : unit == 2 ? year(time, "UTC") * 12 + month(time, "UTC") : unit == 3 ? year(time, "UTC") * 4 + math.floor((month(time, "UTC") - 1) / 3) : year(time, "UTC")
newPeriod = bar_index == 0 or key != key[1]

// The running period's high, low and close, and the starts and levels of the periods with levels:
// nine a period, P then R1 to R4 then S1 to S4, \`na\` where the type has none.
var float periodHigh = na
var float periodLow = na
var float periodClose = na
var bool whole = false
// Made on the first bar: PineTS works out a \`var\` array's first value again on every bar.
var array<int> starts = na
var array<float> levels = na
var array<line> drawn = na
var array<label> named = na
var array<string> NAMES = na
if bar_index == 0
    starts := array.new<int>()
    levels := array.new<float>()
    drawn := array.new<line>()
    named := array.new<label>()
    NAMES := array.from("P", "R1", "R2", "R3", "R4", "S1", "S2", "S3", "S4")

if newPeriod
    if whole
        h = periodHigh
        l = periodLow
        c = periodClose
        spread = h - l
        p = (h + l + c) / 3.0
        float[] row = array.new<float>(9, na)
        if kind == "Woodie"
            w = (h + l + 2.0 * c) / 4.0
            array.set(row, 0, w)
            array.set(row, 1, 2.0 * w - l)
            array.set(row, 2, w + spread)
            array.set(row, 5, 2.0 * w - h)
            array.set(row, 6, w - spread)
        else if kind == "Camarilla"
            for k = 1 to 4
                step = spread * 1.1 / (k == 1 ? 12.0 : k == 2 ? 6.0 : k == 3 ? 4.0 : 2.0)
                array.set(row, k, c + step)
                array.set(row, 4 + k, c - step)
        else if kind == "Fibonacci"
            array.set(row, 0, p)
            array.set(row, 1, p + 0.382 * spread)
            array.set(row, 2, p + 0.618 * spread)
            array.set(row, 3, p + spread)
            array.set(row, 5, p - 0.382 * spread)
            array.set(row, 6, p - 0.618 * spread)
            array.set(row, 7, p - spread)
        else
            array.set(row, 0, p)
            array.set(row, 1, 2.0 * p - l)
            array.set(row, 2, p + spread)
            array.set(row, 5, 2.0 * p - h)
            array.set(row, 6, p - spread)
            if kind == "Classic"
                array.set(row, 3, p + 2.0 * spread)
                array.set(row, 4, p + 3.0 * spread)
                array.set(row, 7, p - 2.0 * spread)
                array.set(row, 8, p - 3.0 * spread)
            else
                array.set(row, 3, h + 2.0 * (p - l))
                array.set(row, 7, l - 2.0 * (h - p))
        array.push(starts, bar_index)
        array.concat(levels, row)
    // A period is whole when the history holds its first bar: the chart's first one may not.
    whole := bar_index > 0
    periodHigh := high
    periodLow := low
else
    periodHigh := math.max(periodHigh, high)
    periodLow := math.min(periodLow, low)
periodClose := close

if barstate.islast
    for l in drawn
        line.delete(l)
    array.clear(drawn)
    for l in named
        label.delete(l)
    array.clear(named)
    count = array.size(starts)
    first = math.max(0, count - shown)
    if count > 0
        for i = first to count - 1
            left = array.get(starts, i)
            current = i == count - 1
            right = current ? bar_index : array.get(starts, i + 1) - 1
            for k = 0 to 8
                price = array.get(levels, i * 9 + k)
                if not na(price)
                    tone = k == 0 ? pivotColor : k <= 4 ? resistanceColor : supportColor
                    array.push(drawn, line.new(left, price, right, price, color = tone, width = 1, extend = current ? extend.right : extend.none))
                    if showLabels
                        name = array.get(NAMES, k)
                        caption = showPrices ? name + " " + str.tostring(price, format.mintick) : name
                        array.push(named, label.new(left, price, caption, style = label.style_label_right, color = color(na), textcolor = tone, size = size.small))
`;
