// Generated from packages/indicators/pine/volume-profile.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Volume Profile: how much volume traded at each price over a range of bars, as rows beside the
// candles with buying and selling apart; the point of control (the busiest row) and the value
// area, the rows around it holding the chosen share of the range's volume. The range is the bars
// in view, a fixed range picked on the chart, or each of the latest days, weeks or months (UTC).
// Method: volume at price, from J. Peter Steidlmayer's Market Profile work at the Chicago Board of
// Trade (1985). The value area starts at the point of control and takes the busier of the rows
// just above and below it, one row at a time, until it holds the share (70 % by convention); a tie
// takes the row above, and a tie for the busiest row takes the lower. A script sees candles, not trades, so each candle's volume is spread evenly
// over the prices it traded between (its low to its high), and its side is its direction: a candle
// that closes at or above its open counts as buying.
indicator("Volume Profile", overlay = true, max_boxes_count = 500, max_lines_count = 100)

rangeKind = input.string("Visible range", "Range", options = ["Visible range", "Fixed range", "Each day", "Each week", "Each month"], tooltip = "Days, weeks and months start at midnight UTC; a week starts on Monday.")
start = input.time(0, "Start", confirm = true, active = rangeKind == "Fixed range", tooltip = "Not set: the first bar.")
end = input.time(0, "End", confirm = true, active = rangeKind == "Fixed range", tooltip = "Not set, or before the start: the last bar.")
periods = input.int(5, "Periods shown", minval = 1, maxval = 20, active = rangeKind == "Each day" or rangeKind == "Each week" or rangeKind == "Each month")
rowCount = input.int(24, "Rows", minval = 4, maxval = 60)
valueAreaPercent = input.int(70, "Value area, %", minval = 10, maxval = 100)
widthPercent = input.int(30, "Width, % of the range", minval = 5, maxval = 100)
showSides = input.bool(true, "Buying and selling apart")
buyColor = input.color(#a09b87, "Buying")
sellColor = input.color(#734e1e, "Selling")
pocColor = input.color(#ffca28, "Point of control")
showValueLines = input.bool(true, "Value area lines")

// Rows inside the value area are drawn stronger than those outside it.
INSIDE = 35
OUTSIDE = 75
DAY = 86400000

// The period a time falls in, for the periodic ranges: its UTC day, its week from Monday (the
// first day, 1970-01-01, was a Thursday), or its month.
periodOf(int t) =>
    day = math.floor(t / DAY)
    rangeKind == "Each day" ? day : rangeKind == "Each week" ? math.floor((day + 3) / 7) : year(t, "UTC") * 12 + month(t, "UTC")

// Made on the first bar: PineTS works out a \`var\` array's first value again on every bar.
var array<box> rowBoxes = na
var array<line> marks = na
if bar_index == 0
    rowBoxes := array.new<box>()
    marks := array.new<line>()

// The profile of the bars from \`oldest\` bars back to \`newest\` bars back: rows from the range's left
// edge rightwards, or from its right edge leftwards (\`fromRight\`).
profile(int oldest, int newest, bool fromRight) =>
    float top = high[newest]
    float bottom = low[newest]
    for k = newest to oldest
        top := math.max(top, high[k])
        bottom := math.min(bottom, low[k])
    // Bars that never moved still get one row, of a hair's height around their price.
    span = top - bottom
    flat = span <= 0.0
    rows = flat ? 1 : rowCount
    rowHeight = flat ? math.max(math.abs(top) * 0.0005, syminfo.mintick) : span / rows
    lowest = flat ? bottom - rowHeight / 2.0 : bottom
    buying = array.new<float>(rows, 0.0)
    selling = array.new<float>(rows, 0.0)
    for k = newest to oldest
        v = volume[k]
        if not na(v) and v > 0.0
            lo = low[k]
            hi = high[k]
            up = close[k] >= open[k]
            first = math.max(0, math.min(rows - 1, int(math.floor((lo - lowest) / rowHeight))))
            last = math.max(0, math.min(rows - 1, int(math.floor((hi - lowest) / rowHeight))))
            for r = first to last
                share = hi > lo ? (math.min(hi, lowest + (r + 1) * rowHeight) - math.max(lo, lowest + r * rowHeight)) / (hi - lo) : 1.0
                if share > 0.0
                    if up
                        array.set(buying, r, array.get(buying, r) + v * share)
                    else
                        array.set(selling, r, array.get(selling, r) + v * share)
    totals = array.new<float>(rows, 0.0)
    float total = 0.0
    int poc = 0
    for r = 0 to rows - 1
        t = array.get(buying, r) + array.get(selling, r)
        array.set(totals, r, t)
        total += t
        if t > array.get(totals, poc)
            poc := r
    if total > 0.0
        // The value area grows from the point of control: the busier neighbour each time, the row
        // above on a tie, until it holds the share.
        target = total * valueAreaPercent / 100.0
        float held = array.get(totals, poc)
        int below = poc
        int above = poc
        while held < target and (below > 0 or above < rows - 1)
            upper = above < rows - 1 ? array.get(totals, above + 1) : -1.0
            lower = below > 0 ? array.get(totals, below - 1) : -1.0
            if upper >= lower
                above += 1
                held += upper
            else
                below -= 1
                held += lower
        left = bar_index - oldest
        right = bar_index - newest
        widest = math.max(1, int(math.round((right - left) * widthPercent / 100.0)))
        busiest = array.get(totals, poc)
        for r = 0 to rows - 1
            t = array.get(totals, r)
            length = int(math.round(widest * t / busiest))
            if length > 0
                fade = r >= below and r <= above ? INSIDE : OUTSIDE
                rowBottom = lowest + r * rowHeight
                rowTop = rowBottom + rowHeight
                x0 = fromRight ? right - length : left
                if showSides
                    split = int(math.round(length * array.get(buying, r) / t))
                    if split > 0
                        array.push(rowBoxes, box.new(x0, rowTop, x0 + split, rowBottom, border_width = 0, border_color = color(na), bgcolor = color.new(buyColor, fade)))
                    if split < length
                        array.push(rowBoxes, box.new(x0 + split, rowTop, x0 + length, rowBottom, border_width = 0, border_color = color(na), bgcolor = color.new(sellColor, fade)))
                else
                    array.push(rowBoxes, box.new(x0, rowTop, x0 + length, rowBottom, border_width = 0, border_color = color(na), bgcolor = color.new(buyColor, fade)))
        pocPrice = lowest + (poc + 0.5) * rowHeight
        array.push(marks, line.new(left, pocPrice, right, pocPrice, color = pocColor, width = 2))
        if showValueLines
            array.push(marks, line.new(left, lowest + (above + 1) * rowHeight, right, lowest + (above + 1) * rowHeight, color = color.new(pocColor, 50), style = line.style_dotted))
            array.push(marks, line.new(left, lowest + below * rowHeight, right, lowest + below * rowHeight, color = color.new(pocColor, 50), style = line.style_dotted))

var int firstTime = time

if barstate.islast
    for b in rowBoxes
        box.delete(b)
    array.clear(rowBoxes)
    for l in marks
        line.delete(l)
    array.clear(marks)
    if rangeKind == "Visible range" or rangeKind == "Fixed range"
        visible = rangeKind == "Visible range"
        fromTime = visible ? chart.left_visible_bar_time : start
        toTime = visible ? chart.right_visible_bar_time : end
        fromT = na(fromTime) or fromTime <= 0 ? firstTime : fromTime
        toT = na(toTime) or toTime <= 0 or toTime < fromT ? time : toTime
        int newest = -1
        int oldest = -1
        for k = 0 to bar_index
            t = time[k]
            if t < fromT
                break
            if t <= toT
                if newest < 0
                    newest := k
                oldest := k
        if newest >= 0
            profile(oldest, newest, visible)
    else
        perProfile = showSides ? 2 * rowCount : rowCount
        shown = math.min(periods, math.max(1, int(math.floor(500 / perProfile))))
        int count = 0
        int newest = 0
        current = periodOf(time)
        // A loop from 1 to 0 would count down: one bar is one period.
        if bar_index > 0
            for k = 1 to bar_index
                p = periodOf(time[k])
                if p != current
                    profile(k - 1, newest, false)
                    count += 1
                    newest := k
                    current := p
                    if count >= shown
                        break
        // The oldest period, cut short where the history starts.
        if count < shown
            profile(bar_index, newest, false)
`;
