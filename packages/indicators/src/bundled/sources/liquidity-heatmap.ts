// Generated from packages/indicators/pine/liquidity-heatmap.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Liquidity Heatmap: where resting orders likely wait, as rows of dots behind the candles, dark
// red where a little waits, through orange and amber, to white where the most does.
// Scripts cannot read the exchange's order book, so this estimates it from the candles:
// - a bar leaves orders just beyond its high and its low, more on the side of a long wick, and a
//   little more a few rows out, where a book's depth builds;
// - a swing leaves the stops and limits of everyone who traded it, just beyond its extreme;
// - small orders fade within hours and walls over a day, and price trading through a row takes
//   most of what waited there.
// Each bar shows the 48 strongest rows near the price, shaded against the strongest of recent
// memory: a wall turns white from 60 % of the largest seen lately.
indicator("Liquidity Heatmap", overlay = true, behind_chart = true)

rowPercent = input.float(0.04, "Row height (% of price)", minval = 0.005, maxval = 1.0, step = 0.005)
memory = input.int(288, "Memory (bars)", minval = 10, tooltip = "How many bars an untouched wall takes to fade to half; smaller orders fade faster.")
swingBars = input.int(8, "Swing size (bars)", minval = 2)
reach = input.float(4.0, "Range around price (%)", minval = 0.5, maxval = 50.0)
sensitivity = input.float(1.0, "Sensitivity", minval = 0.25, maxval = 4.0, step = 0.05)
hideBelow = input.float(0.12, "Hide below", minval = 0.0, maxval = 0.9, step = 0.01)
opacity = input.int(100, "Opacity (%)", minval = 10, maxval = 100)
barsDrawn = input.int(1500, "Bars drawn", minval = 100, maxval = 5000)

// The most rows remembered at once; the weakest go first.
MAX_ROWS = 300
// The rows drawn on a bar, one plot each.
ROWS = 48
// Shading by a power under 1 lifts the middle of the scale, so lasting walls read orange.
CONTRAST = 0.75
// The share of the recent peak that is drawn white.
WHITE_FROM = 0.6
// How many bars build the book up before the first drawn one.
WARMUP = 300
// What price trading through a row leaves of it.
LEFT_AFTER_TRADE = 0.2
// The share of a bar's volume left on each of the rows 2 to 5 beyond its high and its low.
DEPTH = 0.05

// The colours from a little to the most.
shade(float strength) =>
    u = math.max(0.0, math.min(1.0, (strength - hideBelow) / (1.0 - hideBelow)))
    c = u < 0.10 ? color.from_gradient(u, 0.00, 0.10, #42211d, #5f2e1f) : u < 0.25 ? color.from_gradient(u, 0.10, 0.25, #5f2e1f, #923f24) : u < 0.40 ? color.from_gradient(u, 0.25, 0.40, #923f24, #b94a28) : u < 0.55 ? color.from_gradient(u, 0.40, 0.55, #b94a28, #eb8e42) : u < 0.70 ? color.from_gradient(u, 0.55, 0.70, #eb8e42, #f4bc58) : u < 0.85 ? color.from_gradient(u, 0.70, 0.85, #f4bc58, #fad76c) : color.from_gradient(u, 0.85, 1.00, #fad76c, #fffff9)
    color.new(c, 100 - opacity)

// Swings are found on every bar so their series stay whole.
swingHigh = ta.pivothigh(high, swingBars, swingBars)
swingLow = ta.pivotlow(low, swingBars, swingBars)
swingVolume = math.sum(volume, 2 * swingBars + 1)

firstBar = math.max(0, last_bar_index - barsDrawn - WARMUP)
modelled = bar_index >= firstBar

// Rows are fixed when the model starts, at a round multiple of the tick near "Row height" of the
// price, so a row is the same price on every bar.
var float step = na
if modelled and na(step)
    raw = close * rowPercent / 100.0
    magnitude = math.pow(10, math.floor(math.log10(raw)))
    unit = raw / magnitude
    nice = unit <= 1.0 ? 1.0 : unit <= 2.0 ? 2.0 : unit <= 2.5 ? 2.5 : unit <= 5.0 ? 5.0 : 10.0
    step := math.max(syminfo.mintick, math.round(nice * magnitude / syminfo.mintick) * syminfo.mintick)

var rows = array.new<int>()
var sizes = array.new<float>()

deposit(int row, float amount) =>
    found = array.indexof(rows, row)
    if found >= 0
        array.set(sizes, found, array.get(sizes, found) + amount)
    else
        array.push(rows, row)
        array.push(sizes, amount)

// A swing's orders spread over the rows round it, so a wall is a few rows thick and brightest in
// its middle.
depositWall(int row, float amount) =>
    deposit(row, amount * 0.5)
    deposit(row - 1, amount * 0.25)
    deposit(row + 1, amount * 0.25)

var float peak = na

prices = array.new<float>(ROWS, na)
colors = array.new<color>(ROWS, na)

if modelled and not na(step)
    fade = math.pow(0.5, 1.0 / memory)
    lowRow = int(math.floor(low / step))
    highRow = int(math.floor(high / step))
    held = array.size(rows)
    if held > 0
        for i = 0 to held - 1
            row = array.get(rows, i)
            size = array.get(sizes, i)
            // Small orders come and go while walls stay: a row's life grows with its size, from a
            // tenth of the memory to all of it at half the recent peak.
            life = na(peak) ? memory : memory * math.max(0.1, math.min(1.0, size / (0.5 * peak)))
            left = row > lowRow and row < highRow ? LEFT_AFTER_TRADE : 1.0
            array.set(sizes, i, size * math.pow(0.5, 1.0 / life) * left)
    span = high - low
    if span > 0 and volume > 0
        upperWick = (high - math.max(open, close)) / span
        lowerWick = (math.min(open, close) - low) / span
        deposit(highRow + 1, volume * (0.2 + upperWick))
        deposit(lowRow - 1, volume * (0.2 + lowerWick))
        for d = 2 to 5
            deposit(highRow + d, volume * DEPTH)
            deposit(lowRow - d, volume * DEPTH)
    if not na(swingHigh) and swingVolume > 0
        depositWall(int(math.floor(swingHigh / step)) + 2, swingVolume)
    if not na(swingLow) and swingVolume > 0
        depositWall(int(math.floor(swingLow / step)) - 2, swingVolume)
    while array.size(rows) > MAX_ROWS
        weakest = array.indexof(sizes, array.min(sizes))
        array.remove(rows, weakest)
        array.remove(sizes, weakest)

    if bar_index >= last_bar_index - barsDrawn and array.size(rows) > 0
        top = close * (1.0 + reach / 100.0)
        bottom = close * (1.0 - reach / 100.0)
        ranked = array.sort_indices(sizes, order.descending)
        // The strongest row near the price sets the scale, held as a peak that fades with memory.
        float strongest = na
        for j = 0 to array.size(ranked) - 1
            i = array.get(ranked, j)
            price = (array.get(rows, i) + 0.5) * step
            if price >= bottom and price <= top
                strongest := array.get(sizes, i)
                break
        if not na(strongest)
            peak := na(peak) ? strongest : math.max(strongest, peak * fade)
            scale = WHITE_FROM * peak / sensitivity
            k = 0
            for j = 0 to array.size(ranked) - 1
                i = array.get(ranked, j)
                strength = math.pow(array.get(sizes, i) / scale, CONTRAST)
                if strength < hideBelow or k >= ROWS
                    break
                price = (array.get(rows, i) + 0.5) * step
                if price >= bottom and price <= top
                    array.set(prices, k, price)
                    array.set(colors, k, shade(math.min(strength, 1.0)))
                    k += 1

plot(array.get(prices, 0), "Row 1", array.get(colors, 0), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 1), "Row 2", array.get(colors, 1), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 2), "Row 3", array.get(colors, 2), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 3), "Row 4", array.get(colors, 3), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 4), "Row 5", array.get(colors, 4), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 5), "Row 6", array.get(colors, 5), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 6), "Row 7", array.get(colors, 6), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 7), "Row 8", array.get(colors, 7), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 8), "Row 9", array.get(colors, 8), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 9), "Row 10", array.get(colors, 9), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 10), "Row 11", array.get(colors, 10), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 11), "Row 12", array.get(colors, 11), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 12), "Row 13", array.get(colors, 12), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 13), "Row 14", array.get(colors, 13), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 14), "Row 15", array.get(colors, 14), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 15), "Row 16", array.get(colors, 15), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 16), "Row 17", array.get(colors, 16), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 17), "Row 18", array.get(colors, 17), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 18), "Row 19", array.get(colors, 18), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 19), "Row 20", array.get(colors, 19), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 20), "Row 21", array.get(colors, 20), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 21), "Row 22", array.get(colors, 21), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 22), "Row 23", array.get(colors, 22), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 23), "Row 24", array.get(colors, 23), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 24), "Row 25", array.get(colors, 24), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 25), "Row 26", array.get(colors, 25), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 26), "Row 27", array.get(colors, 26), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 27), "Row 28", array.get(colors, 27), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 28), "Row 29", array.get(colors, 28), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 29), "Row 30", array.get(colors, 29), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 30), "Row 31", array.get(colors, 30), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 31), "Row 32", array.get(colors, 31), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 32), "Row 33", array.get(colors, 32), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 33), "Row 34", array.get(colors, 33), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 34), "Row 35", array.get(colors, 34), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 35), "Row 36", array.get(colors, 35), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 36), "Row 37", array.get(colors, 36), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 37), "Row 38", array.get(colors, 37), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 38), "Row 39", array.get(colors, 38), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 39), "Row 40", array.get(colors, 39), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 40), "Row 41", array.get(colors, 40), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 41), "Row 42", array.get(colors, 41), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 42), "Row 43", array.get(colors, 42), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 43), "Row 44", array.get(colors, 43), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 44), "Row 45", array.get(colors, 44), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 45), "Row 46", array.get(colors, 45), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 46), "Row 47", array.get(colors, 46), 1, plot.style_circles, display = display.pane)
plot(array.get(prices, 47), "Row 48", array.get(colors, 47), 1, plot.style_circles, display = display.pane)
`;
