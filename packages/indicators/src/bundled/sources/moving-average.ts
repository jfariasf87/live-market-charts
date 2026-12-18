// Generated from packages/indicators/pine/moving-average.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Moving Average: one moving average of the chosen kind and length, and a second one for its
// crosses, marked where the first crosses above or below it.
// Methods: SMA, EMA, WMA and Wilder's RMA (J. Welles Wilder Jr., New Concepts in Technical Trading
// Systems, 1978) are the textbook averages; HMA is Alan Hull's (2005): a WMA over the square root
// of the length (rounded, as the ribbon does) of twice the WMA over half the length less the WMA
// over the length; VWMA weights each source by its volume; DEMA and TEMA are Patrick Mulloy's
// (Technical Analysis of Stocks & Commodities, 1994): 2 x EMA - EMA of EMA, and 3 x EMA - 3 x EMA
// of EMA + EMA of EMA of EMA; ALMA is Arnaud Legoux and Dimitrios Kouzis-Loukas' (2009): Gaussian
// weights centred at the offset; KAMA is Perry Kaufman's (Smarter Trading, 1995): an EMA whose
// speed follows the efficiency ratio between the fast and slow ends, started from the bar before
// its first; LSMA is the end of the least-squares line through the window.
indicator("Moving Average", overlay = true)

kind = input.string("SMA", "Type", options = ["SMA", "EMA", "WMA", "RMA", "HMA", "VWMA", "DEMA", "TEMA", "ALMA", "KAMA", "LSMA"])
length = input.int(20, "Length", minval = 1)
source = input.source(close, "Source")
showSecond = input.bool(false, "Show", group = "Second average")
secondKind = input.string("SMA", "Type", options = ["SMA", "EMA", "WMA", "RMA", "HMA", "VWMA", "DEMA", "TEMA", "ALMA", "KAMA", "LSMA"], group = "Second average", active = showSecond)
secondLength = input.int(50, "Length", minval = 1, group = "Second average", active = showSecond)
markCrosses = input.bool(true, "Mark crosses", group = "Second average", active = showSecond)
almaOffset = input.float(0.85, "ALMA offset", minval = 0.0, maxval = 1.0, step = 0.05, group = "ALMA and KAMA", active = kind == "ALMA" or showSecond and secondKind == "ALMA")
almaSigma = input.float(6.0, "ALMA sigma", minval = 0.1, step = 0.5, group = "ALMA and KAMA", active = kind == "ALMA" or showSecond and secondKind == "ALMA")
kamaFast = input.int(2, "KAMA fast length", minval = 1, group = "ALMA and KAMA", active = kind == "KAMA" or showSecond and secondKind == "KAMA")
kamaSlow = input.int(30, "KAMA slow length", minval = 1, group = "ALMA and KAMA", active = kind == "KAMA" or showSecond and secondKind == "KAMA")

hull(float src, int len) =>
    half = math.max(1, int(math.floor(len / 2.0)))
    root = math.max(1, int(math.round(math.sqrt(len))))
    ta.wma(2.0 * ta.wma(src, half) - ta.wma(src, len), root)

// Both sums run on every bar: a sum called only on some bars would start late.
volumeWeighted(float src, int len) =>
    weight = math.sum(volume, len)
    weighted = math.sum(src * volume, len)
    weight > 0.0 ? weighted / weight : na

kaufman(float src, int len) =>
    change = math.abs(src - src[len])
    path = math.sum(math.abs(src - src[1]), len)
    efficiency = path > 0.0 ? change / path : 0.0
    fastest = 2.0 / (kamaFast + 1)
    slowest = 2.0 / (kamaSlow + 1)
    smoothing = math.pow(efficiency * (fastest - slowest) + slowest, 2)
    var float value = na
    if not na(change) and not na(path)
        previous = na(value) ? src[1] : value
        value := previous + smoothing * (src - previous)
    value

// The kind is an input, the same on every bar, so only its branch runs, and runs on every bar.
average(string which, float src, int len) =>
    switch which
        "EMA" => ta.ema(src, len)
        "WMA" => ta.wma(src, len)
        "RMA" => ta.rma(src, len)
        "HMA" => hull(src, len)
        "VWMA" => volumeWeighted(src, len)
        "DEMA" =>
            single = ta.ema(src, len)
            2.0 * single - ta.ema(single, len)
        "TEMA" =>
            single = ta.ema(src, len)
            double = ta.ema(single, len)
            3.0 * single - 3.0 * double + ta.ema(double, len)
        "ALMA" => ta.alma(src, len, almaOffset, almaSigma)
        "KAMA" => kaufman(src, len)
        // A line through one point is that point.
        "LSMA" => len == 1 ? src : ta.linreg(src, len, 0)
        => ta.sma(src, len)

first = average(kind, source, length)
second = showSecond ? average(secondKind, source, secondLength) : na
crossUp = showSecond and ta.crossover(first, second)
crossDown = showSecond and ta.crossunder(first, second)

plot(first, "Average", color = #ff9800, linewidth = 2)
plot(second, "Second average", color = #ba68c8, linewidth = 2)
plotshape(markCrosses and crossUp, "Cross up", style = shape.triangleup, location = location.belowbar, color = #26a69a, size = size.tiny)
plotshape(markCrosses and crossDown, "Cross down", style = shape.triangledown, location = location.abovebar, color = #ef5350, size = size.tiny)
alertcondition(crossUp, "Cross up", "The average crossed above the second average.")
alertcondition(crossDown, "Cross down", "The average crossed below the second average.")
`;
