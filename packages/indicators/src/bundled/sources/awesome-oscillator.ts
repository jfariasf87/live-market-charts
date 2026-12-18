// Generated from packages/indicators/pine/awesome-oscillator.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Awesome Oscillator: difference between a fast and a slow simple moving average of the bar
// midpoint, coloured by whether each bar rises above the prior one.
indicator("Awesome Oscillator", overlay = false)

fastLength = input.int(5, "Fast length", minval = 1)
slowLength = input.int(34, "Slow length", minval = 2)

ao = ta.sma(hl2, fastLength) - ta.sma(hl2, slowLength)
aoColor = not na(ao[1]) and ao > ao[1] ? color.teal : color.red

hline(0, "Zero", color = color.new(color.gray, 60))
plot(ao, "AO", style = plot.style_columns, color = aoColor)
`;
