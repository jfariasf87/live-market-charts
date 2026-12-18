// Generated from packages/indicators/pine/adx-dmi.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Wilder's Directional Movement Index (+DI, -DI) and Average Directional Index (ADX) with a trend
// strength threshold line.
indicator("ADX / DMI", overlay = false)

diLength = input.int(14, "DI length", minval = 1)
adxSmoothing = input.int(14, "ADX smoothing", minval = 1)
threshold = input.int(25, "Trend threshold", minval = 1)

upMove = high - high[1]
downMove = low[1] - low
trueRange = na(close[1]) ? na : math.max(high - low, math.max(math.abs(high - close[1]), math.abs(low - close[1])))
plusDM = na(upMove) ? na : (upMove > downMove and upMove > 0.0 ? upMove : 0.0)
minusDM = na(downMove) ? na : (downMove > upMove and downMove > 0.0 ? downMove : 0.0)

smoothedTR = ta.rma(trueRange, diLength)
smoothedPlus = ta.rma(plusDM, diLength)
smoothedMinus = ta.rma(minusDM, diLength)

plusDI = na(smoothedTR) ? na : (smoothedTR == 0.0 ? 0.0 : 100.0 * smoothedPlus / smoothedTR)
minusDI = na(smoothedTR) ? na : (smoothedTR == 0.0 ? 0.0 : 100.0 * smoothedMinus / smoothedTR)
diSum = plusDI + minusDI
dx = na(diSum) ? na : (diSum == 0.0 ? 0.0 : 100.0 * math.abs(plusDI - minusDI) / diSum)
adx = ta.rma(dx, adxSmoothing)

plot(adx, "ADX", color = color.purple, linewidth = 2)
plot(plusDI, "+DI", color = color.green, linewidth = 1)
plot(minusDI, "-DI", color = color.maroon, linewidth = 1)
hline(threshold, "Threshold", color = color.silver)
`;
