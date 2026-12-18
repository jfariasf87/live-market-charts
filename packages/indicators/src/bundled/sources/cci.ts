// Generated from packages/indicators/pine/cci.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Commodity Channel Index: deviation of the source from its simple moving average scaled by the
// mean absolute deviation.
indicator("CCI", overlay = false)

length = input.int(20, "Length", minval = 1)
source = input.source(hlc3, "Source")

basis = ta.sma(source, length)

float devSum = 0.0
if not na(basis)
    for i = 0 to length - 1
        devSum += math.abs(source[i] - basis)

meanDev = na(basis) ? na : devSum / length
cci = na(meanDev) or meanDev == 0.0 ? na : (source - basis) / (0.015 * meanDev)

upper = hline(100, "Upper", color = color.gray)
hline(0, "Zero", color = color.new(color.gray, 60))
lower = hline(-100, "Lower", color = color.gray)
fill(upper, lower, color = color.new(color.olive, 92), title = "Range")

plot(cci, "CCI", color = color.olive, linewidth = 2)
`;
