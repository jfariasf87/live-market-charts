// Generated from packages/indicators/pine/williams-alligator.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Williams Alligator: three smoothed averages of the median price shifted into the future, the
// jaw, the teeth and the lips. Tangled lines are a sleeping market; fanned out, a trend.
// Method: Bill Williams, Trading Chaos (1995), with MetaTrader 5's names: the jaw is the 13-bar
// smoothed moving average (Wilder's, started from the simple average) of (high + low) / 2 shifted 8
// bars ahead, the teeth the 8-bar one shifted 5, the lips the 5-bar one shifted 3.
indicator("Williams Alligator", overlay = true)

jawLength = input.int(13, "Jaw length", minval = 1)
jawOffset = input.int(8, "Jaw offset", minval = 0)
teethLength = input.int(8, "Teeth length", minval = 1)
teethOffset = input.int(5, "Teeth offset", minval = 0)
lipsLength = input.int(5, "Lips length", minval = 1)
lipsOffset = input.int(3, "Lips offset", minval = 0)

median = hl2

plot(ta.rma(median, jawLength), "Jaw", offset = jawOffset, color = #8e7cc3, linewidth = 2)
plot(ta.rma(median, teethLength), "Teeth", offset = teethOffset, color = #ef5350, linewidth = 2)
plot(ta.rma(median, lipsLength), "Lips", offset = lipsOffset, color = #26a69a, linewidth = 2)
`;
