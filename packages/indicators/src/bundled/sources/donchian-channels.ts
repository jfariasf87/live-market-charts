// Generated from packages/indicators/pine/donchian-channels.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Donchian Channels: highest high and lowest low over a rolling window, with their midpoint and a
// shaded channel between the outer bands.
indicator("Donchian Channels", overlay = true)

length = input.int(20, "Length", minval = 1)

upper = ta.highest(high, length)
lower = ta.lowest(low, length)
basis = (upper + lower) / 2.0

upperPlot = plot(upper, "Upper", color = #78909c, linewidth = 1)
plot(basis, "Basis", color = #ffb74d, linewidth = 1)
lowerPlot = plot(lower, "Lower", color = #78909c, linewidth = 1)
fill(upperPlot, lowerPlot, color = color.new(#78909c, 88), title = "Channel")
`;
