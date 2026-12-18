// Generated from packages/indicators/pine/moving-average-ribbon.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Moving Average Ribbon: six moving averages of evenly stepped lengths (SMA, EMA, WMA or HMA) to
// show trend direction, separation and compression.
indicator("Moving Average Ribbon", overlay = true)

kind = input.string("EMA", "Type", options = ["SMA", "EMA", "WMA", "HMA"])
source = input.source(close, "Source")
first = input.int(20, "First length", minval = 2)
step = input.int(10, "Step", minval = 1)

// Compute each average unconditionally so series state advances on every bar.
ma(float src, int len) =>
    half = math.max(1, int(math.floor(len / 2.0)))
    sqrtLen = math.max(1, int(math.round(math.sqrt(len))))
    s = ta.sma(src, len)
    e = ta.ema(src, len)
    w = ta.wma(src, len)
    h = ta.wma(2.0 * ta.wma(src, half) - w, sqrtLen)
    kind == "SMA" ? s : kind == "EMA" ? e : kind == "WMA" ? w : h

plot(ma(source, first), "Average 1", color = #fff176, linewidth = 1)
plot(ma(source, first + step), "Average 2", color = #ffd54f, linewidth = 1)
plot(ma(source, first + 2 * step), "Average 3", color = #ffb74d, linewidth = 1)
plot(ma(source, first + 3 * step), "Average 4", color = #ff8a65, linewidth = 1)
plot(ma(source, first + 4 * step), "Average 5", color = #e57373, linewidth = 1)
plot(ma(source, first + 5 * step), "Average 6", color = #ba68c8, linewidth = 1)
`;
