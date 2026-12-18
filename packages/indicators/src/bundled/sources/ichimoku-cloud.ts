// Generated from packages/indicators/pine/ichimoku-cloud.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Ichimoku Cloud: Hosoda's conversion and base midpoints with leading spans A and B projected
// forward to form a shaded trend cloud.
indicator("Ichimoku Cloud", overlay = true)

conversionLength = input.int(9, "Conversion line length", minval = 1, group = "Lengths")
baseLength = input.int(26, "Base line length", minval = 1, group = "Lengths")
spanBLength = input.int(52, "Leading span B length", minval = 1, group = "Lengths")
displacement = input.int(26, "Displacement", minval = 1, group = "Lengths")

midpoint(int len) =>
    (ta.highest(high, len) + ta.lowest(low, len)) / 2.0

conversion = midpoint(conversionLength)
base = midpoint(baseLength)
spanA = (conversion + base) / 2.0
spanB = midpoint(spanBLength)

plot(conversion, "Conversion line", color = #00acc1, linewidth = 1)
plot(base, "Base line", color = #e57373, linewidth = 1)
aPlot = plot(spanA, "Leading span A", color = color.new(#26a69a, 35), offset = displacement - 1)
bPlot = plot(spanB, "Leading span B", color = color.new(#ef5350, 35), offset = displacement - 1)
fill(aPlot, bPlot, color = spanA >= spanB ? color.new(#26a69a, 82) : color.new(#ef5350, 82), title = "Cloud")
`;
