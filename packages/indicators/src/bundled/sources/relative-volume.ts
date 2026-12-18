// Generated from packages/indicators/pine/relative-volume.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Relative Volume: volume as a multiple of what is usual, as columns coloured by the bar's direction
// where it reaches the High level. Against the average: the bar's volume over the average of the
// bars before it. At the time of day: the volume traded so far today (UTC) over the average traded
// by the same time on the days before, which a daily or longer chart cannot tell apart, so there it
// compares with the average.
// Method: relative volume as a ratio, the public formula; at the time of day, each day's running
// volume kept by the bar slot of the day, a slot without a bar holding the volume traded before it.
// The day the history starts inside is not kept: its earlier bars are missing, not quiet.
indicator("Relative Volume", shorttitle = "RVOL", overlay = false)

mode = input.string("Against the average", "Compare", options = ["Against the average", "At the time of day"])
length = input.int(20, "Average of, bars", minval = 1)
days = input.int(10, "Average of, days", minval = 1, maxval = 60, active = mode == "At the time of day")
threshold = input.float(2.0, "High from", minval = 0.1, step = 0.1)
upColor = input.color(#26a69a, "High, up bar")
downColor = input.color(#ef5350, "High, down bar")
usualColor = input.color(#787b86, "Usual")

DAY = 86400000
var int barMs = timeframe.in_seconds() * 1000
var bool byTime = mode == "At the time of day" and barMs < DAY
var int slots = math.max(1, int(math.ceil(DAY / barMs)))

average = ta.sma(volume, length)[1]
againstAverage = average > 0 ? volume / average : na

// Each finished day's running volume by slot, \`days\` of them in a ring, with their sum and count
// by slot kept as days come and go; today's as it grows.
// Made on the first bar: PineTS works out a \`var\` array's first value again on every bar.
var array<float> history = na
var array<float> slotSum = na
var array<int> slotCount = na
var array<float> today = na
if byTime and bar_index == 0
    history := array.new<float>(days * slots, na)
    slotSum := array.new<float>(slots, 0.0)
    slotCount := array.new<int>(slots, 0)
    today := array.new<float>(slots, na)
var int stored = 0
// Whether the day under way began before the history did.
var bool partial = true
var float running = 0.0
var int lastSlot = -1
var int currentDay = 0
float atTime = na
if byTime
    day = int(math.floor(time / DAY))
    if bar_index > 0 and day != currentDay
        for s = 0 to slots - 1
            if s > lastSlot
                array.set(today, s, running)
            if not partial
                at = (stored % days) * slots + s
                gone = array.get(history, at)
                if not na(gone)
                    array.set(slotSum, s, array.get(slotSum, s) - gone)
                    array.set(slotCount, s, array.get(slotCount, s) - 1)
                kept = array.get(today, s)
                array.set(history, at, kept)
                if not na(kept)
                    array.set(slotSum, s, array.get(slotSum, s) + kept)
                    array.set(slotCount, s, array.get(slotCount, s) + 1)
            array.set(today, s, na)
        if not partial
            stored += 1
        partial := false
        running := 0.0
        lastSlot := -1
    slot = math.min(slots - 1, int(math.floor((time - day * DAY) / barMs)))
    if bar_index == 0 and slot == 0
        partial := false
    if slot > lastSlot + 1
        for s = lastSlot + 1 to slot - 1
            array.set(today, s, running)
    running += nz(volume)
    array.set(today, slot, running)
    lastSlot := slot
    currentDay := day
    sum = array.get(slotSum, slot)
    count = array.get(slotCount, slot)
    atTime := count > 0 and sum > 0 ? running / (sum / count) : na

ratio = byTime ? atTime : againstAverage
isHigh = ratio >= threshold

hline(1, "Usual", color = color.new(color.gray, 60))
hline(threshold, "High", color = color.new(color.gray, 75), linestyle = hline.style_dashed)
plot(ratio, "Relative volume", style = plot.style_columns, color = isHigh ? (close >= open ? upColor : downColor) : usualColor)
alertcondition(isHigh and not isHigh[1], "High relative volume", "Volume reached the High level.")
`;
