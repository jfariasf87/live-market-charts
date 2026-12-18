// Generated from packages/indicators/pine/ema.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Exponential Moving Average: a moving average that weights recent closes more heavily.
indicator("EMA", overlay = true)

length = input.int(20, "Length", minval = 1)
source = input.source(close, "Source")

value = ta.ema(source, length)

plot(value, "EMA", color = color.orange, linewidth = 2)
`;
