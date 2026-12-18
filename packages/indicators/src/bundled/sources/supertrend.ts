// Generated from packages/indicators/pine/supertrend.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Supertrend: a trailing volatility band built from Wilder's ATR. The line sits below price in an
// uptrend and above price in a downtrend, flipping side when the close crosses the active band.
indicator("Supertrend", overlay = true)

atrLength = input.int(10, "ATR length", minval = 1)
factor = input.float(3.0, "Multiplier", minval = 0.1, step = 0.1)

atr = ta.atr(atrLength)
basicUpper = hl2 + factor * atr
basicLower = hl2 - factor * atr

var float upperBand = na
var float lowerBand = na
var bool bullish = true

upperBand := na(upperBand[1]) or basicUpper < upperBand[1] or close[1] > upperBand[1] ? basicUpper : upperBand[1]
lowerBand := na(lowerBand[1]) or basicLower > lowerBand[1] or close[1] < lowerBand[1] ? basicLower : lowerBand[1]

prevBullish = bar_index == 0 ? true : bullish[1]
bullish := na(atr) ? true : prevBullish ? close >= lowerBand : close > upperBand

st = na(atr) ? na : bullish ? lowerBand : upperBand
bullishFlip = not na(atr[1]) and bullish and not prevBullish
bearishFlip = not na(atr[1]) and not bullish and prevBullish

plot(st, "Supertrend", color = bullish ? color.teal : color.red, linewidth = 2)
plotshape(bullishFlip, "Bullish flip", style = shape.triangleup, location = location.belowbar, color = color.teal, size = size.tiny)
plotshape(bearishFlip, "Bearish flip", style = shape.triangledown, location = location.abovebar, color = color.red, size = size.tiny)
`;
