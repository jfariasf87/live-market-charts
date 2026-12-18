// Generated from packages/indicators/pine/chaikin-money-flow.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Chaikin Money Flow: ratio of summed money-flow volume to summed total volume over the lookback
// window, oscillating between -1 and +1 around a zero line.
indicator("Chaikin Money Flow", overlay = false)

length = input.int(20, "Length", minval = 1)

barRange = high - low
mfVolume = barRange == 0.0 ? 0.0 : ((close - low) - (high - close)) / barRange * volume
sumMfVolume = math.sum(mfVolume, length)
sumVolume = math.sum(volume, length)
cmf = na(sumMfVolume) or na(sumVolume) ? na : (sumVolume == 0.0 ? 0.0 : sumMfVolume / sumVolume)

plot(cmf, "CMF", color = color.lime, linewidth = 2)
hline(0, "Zero", color = color.silver)
`;
