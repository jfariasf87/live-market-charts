// Generated from packages/indicators/pine/williams-r.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Williams %R: where the close lies below the trailing highest high as a percentage of the range,
// from 0 down to -100.
indicator("Williams %R", overlay = false)

length = input.int(14, "Length", minval = 1)

hi = ta.highest(high, length)
lo = ta.lowest(low, length)
span = hi - lo
wr = na(span) or span == 0.0 ? na : -100.0 * (hi - close) / span

overbought = hline(-20, "Overbought", color = color.gray)
hline(-50, "Midline", color = color.new(color.gray, 60))
oversold = hline(-80, "Oversold", color = color.gray)
fill(overbought, oversold, color = color.new(color.maroon, 92), title = "Range")

plot(wr, "%R", color = color.maroon, linewidth = 2)
`;
