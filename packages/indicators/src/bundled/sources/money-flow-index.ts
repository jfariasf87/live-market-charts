// Generated from packages/indicators/pine/money-flow-index.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Quong and Soudack's Money Flow Index: volume-weighted momentum oscillator from 0 to 100 built
// from typical price money flow, with overbought, midline and oversold levels.
indicator("Money Flow Index", overlay = false)

length = input.int(14, "Length", minval = 1)
upperLevel = input.int(80, "Overbought", minval = 50, maxval = 100)
lowerLevel = input.int(20, "Oversold", minval = 0, maxval = 50)

typicalPrice = hlc3
priceChange = typicalPrice - typicalPrice[1]
rawFlow = typicalPrice * volume
positiveFlow = na(priceChange) ? na : (priceChange > 0.0 ? rawFlow : 0.0)
negativeFlow = na(priceChange) ? na : (priceChange < 0.0 ? rawFlow : 0.0)

risingSum = math.sum(positiveFlow, length)
fallingSum = math.sum(negativeFlow, length)
mfi = na(risingSum) or na(fallingSum) ? na : (fallingSum == 0.0 ? 100.0 : 100.0 - 100.0 / (1.0 + risingSum / fallingSum))

plot(mfi, "MFI", color = color.green, linewidth = 2)
top = hline(upperLevel, "Overbought", color = color.silver)
hline(50, "Midline", color = color.new(color.silver, 55))
bottom = hline(lowerLevel, "Oversold", color = color.silver)
fill(top, bottom, color = color.new(color.green, 92), title = "Range")
`;
