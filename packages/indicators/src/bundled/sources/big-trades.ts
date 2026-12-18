// Generated from packages/indicators/pine/big-trades.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Big Trades: the intrabars (the shorter candles inside each bar) that traded far more value than
// usual, as discs at the price they traded around. A disc's area grows with the value, so one
// twice as large covers twice the ground, and the largest carry their value beside them ($16.4M).
// Scripts cannot see the exchange's single trades, so an intrabar stands for the orders inside it,
// and its side is the way it moved.
// While a bar holds at most 5 intrabars (one-minute candles on a 5-minute chart), each large one
// is a disc of its own, stacked in the bar's column. Longer bars add theirs up by side, into one
// buying and one selling disc at the price their value traded around, so a daily bar stays readable.
indicator("Big Trades", overlay = true, max_labels_count = 500)

intrabarChoice = input.string("Auto", "Intrabar timeframe", options = ["Auto", "1", "3", "5", "15", "60", "240"], tooltip = "Auto keeps about 4 to 6 intrabars in a bar: one-minute candles up to a 5-minute chart, then 3, 15, 60 and 240 minutes.")
perHundred = input.int(5, "Bars with discs, per 100", minval = 1, maxval = 50, tooltip = "Sets the automatic minimum: about this many bars in 100 get a disc.")
fixedMinimum = input.float(0.0, "Minimum value", minval = 0.0, tooltip = "In the quote currency. 0 sets it from Bars with discs, per 100.")
showValues = input.bool(true, "Show values")
valuesFrom = input.float(2.0, "Values from (x minimum)", minval = 1.0, step = 0.1)
buyColor = input.color(color.new(#a09b87, 65), "Buying")
sellColor = input.color(color.new(#734e1e, 65), "Selling")
valueColor = input.color(#e3e3e5, "Values")

// The most intrabars a bar may hold and still show each large one as a disc of its own.
STACK_UP_TO = 5

// The intrabar timeframe: never longer than the chart's own bars.
chartSeconds = timeframe.in_seconds()
autoIntrabar = chartSeconds <= 300 ? "1" : chartSeconds <= 900 ? "3" : chartSeconds <= 3600 ? "15" : chartSeconds <= 14400 ? "60" : "240"
wantedIntrabar = intrabarChoice == "Auto" ? autoIntrabar : intrabarChoice
intrabar = timeframe.in_seconds(wantedIntrabar) > chartSeconds ? timeframe.period : wantedIntrabar
perBar = chartSeconds / timeframe.in_seconds(intrabar)
stacked = perBar <= STACK_UP_TO

// The automatic minimum is the value the largest intrabar of only "Bars with discs, per 100" bars
// in 100 reaches, over the latest 100 bars, so it follows the market's pace as it quickens and
// calms. Taking each bar's largest, rather than every intrabar, keeps the count of bars with a disc
// the same on every timeframe: large intrabars bunch up on busy days, and a long bar adds those up
// into one disc.
WINDOW = 100
percent = 100.0 - perHundred

// A disc is an empty circle label, which this app draws round its text box: 10 px of padding
// across, and a line of text (about 1.2 times the font) plus 6 px of padding down, so its diameter
// is that box's diagonal. This is the size, in points (12/14 of a pixel), that gives it this radius.
discPoints(float radius) =>
    lineHeight = math.sqrt(math.max(4.0 * radius * radius - 100.0, 0.0)) - 6.0
    math.max(1, int(math.round(lineHeight / 1.2 * 14.0 / 12.0)))

// Spaces that start a value 6 px past its disc's edge: a left-pointing label starts its text 10 px
// right of its point, and a space is about 3.3 px of the chart's 12 px font.
gap(float radius) =>
    str.repeat(" ", math.max(0, int(math.round((radius - 4.0) / 3.3))))

// A value in the quote currency, shortened: $16.4M in a dollar quote, 3.2K ETH in any other.
money(float value) =>
    float scaled = value
    string unit = ""
    if value >= 1e9
        scaled := value / 1e9
        unit := "B"
    else if value >= 1e6
        scaled := value / 1e6
        unit := "M"
    else if value >= 1e3
        scaled := value / 1e3
        unit := "K"
    number = str.tostring(scaled, unit == "" ? "#,##0" : "#,##0.0") + unit
    quote = syminfo.currency
    dollars = quote == "USD" or quote == "USDT" or quote == "USDC" or quote == "FDUSD" or quote == "TUSD" or quote == "DAI" or quote == "BUSD" or quote == "USDE"
    dollars ? "$" + number : number + " " + quote

// One disc, and its value beside it when it is large enough.
disc(float price, float value, bool buying, float minimum) =>
    radius = math.min(10.0 * math.sqrt(value / minimum), 30.0)
    label.new(bar_index, price, "", style = label.style_circle, color = buying ? buyColor : sellColor, size = discPoints(radius))
    if showValues and value >= valuesFrom * minimum
        label.new(bar_index, price, gap(radius) + money(value), style = label.style_label_left, color = color(na), textcolor = valueColor, size = size.normal)

[volumes, opens, highs, lows, closes] = request.security_lower_tf(syminfo.tickerid, intrabar, [volume, open, high, low, close])

var samples = array.new<float>()
var float autoMinimum = na

// Bars older than the shorter candles reach get no array at all, and no disc.
count = na(volumes) ? 0 : array.size(volumes)
values = array.new<float>()
if count > 0
    for i = 0 to count - 1
        value = array.get(volumes, i) * (array.get(highs, i) + array.get(lows, i) + array.get(closes, i)) / 3.0
        array.push(values, value)
    array.push(samples, array.max(values))
    if array.size(samples) > WINDOW
        array.shift(samples)
    // Sorting the samples is the costly part, so it is redone every 12 bars and on the last.
    if array.size(samples) >= 50 and (na(autoMinimum) or bar_index % 12 == 0 or barstate.islast)
        autoMinimum := array.percentile_nearest_rank(samples, percent)

minimum = fixedMinimum > 0 ? fixedMinimum : autoMinimum

if count > 0 and not na(minimum)
    ranked = array.sort_indices(values, order.descending)
    float buyValue = 0.0
    float buyAt = 0.0
    float sellValue = 0.0
    float sellAt = 0.0
    // Largest first, so a smaller disc sits on top of a larger one it overlaps.
    for rank = 0 to count - 1
        i = array.get(ranked, rank)
        value = array.get(values, i)
        if value < minimum
            break
        o = array.get(opens, i)
        h = array.get(highs, i)
        l = array.get(lows, i)
        c = array.get(closes, i)
        price = (h + l + c) / 3.0
        buying = c > o or (c == o and c >= (h + l) / 2.0)
        if stacked
            disc(price, value, buying, minimum)
        else if buying
            buyValue += value
            buyAt += value * price
        else
            sellValue += value
            sellAt += value * price
    if not stacked
        if buyValue >= sellValue
            if buyValue > 0
                disc(buyAt / buyValue, buyValue, true, minimum)
            if sellValue > 0
                disc(sellAt / sellValue, sellValue, false, minimum)
        else
            disc(sellAt / sellValue, sellValue, false, minimum)
            if buyValue > 0
                disc(buyAt / buyValue, buyValue, true, minimum)
`;
