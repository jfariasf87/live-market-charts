// Generated from packages/indicators/pine/aroon.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Chande's Aroon oscillator: measures how recently the highest high and lowest low occurred over
// the lookback window, scaled from 0 to 100 with 70 and 30 reference levels.
indicator("Aroon", overlay = false)

length = input.int(25, "Length", minval = 1)

float aroonUp = na
float aroonDown = na
if bar_index >= length
    float highestHigh = high
    int barsSinceHigh = 0
    float lowestLow = low
    int barsSinceLow = 0
    for i = 1 to length
        if high[i] > highestHigh
            highestHigh := high[i]
            barsSinceHigh := i
        if low[i] < lowestLow
            lowestLow := low[i]
            barsSinceLow := i
    aroonUp := 100.0 * (length - barsSinceHigh) / length
    aroonDown := 100.0 * (length - barsSinceLow) / length

plot(aroonUp, "Aroon Up", color = color.lime, linewidth = 2)
plot(aroonDown, "Aroon Down", color = color.fuchsia, linewidth = 2)
hline(70, "Upper", color = color.silver)
hline(30, "Lower", color = color.silver)
`;
