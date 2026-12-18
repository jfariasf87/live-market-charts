// Generated from packages/indicators/pine/bollinger.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Bollinger Bands: a simple moving average with bands a multiple of the population standard
// deviation above and below. The bands widen when volatility rises and narrow when it falls.
indicator("Bollinger Bands", overlay = true)

length = input.int(20, "Length", minval = 2)
source = input.source(close, "Source")
mult = input.float(2.0, "Multiplier", minval = 0.1, step = 0.1)

[basis, upper, lower] = ta.bb(source, length, mult)

top = plot(upper, "Upper", color = color.blue)
plot(basis, "Basis", color = color.orange)
bottom = plot(lower, "Lower", color = color.blue)
fill(top, bottom, color = color.new(color.blue, 92), title = "Bands")
`;
