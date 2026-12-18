// Generated from packages/indicators/pine/volatility-squeeze.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Volatility Squeeze: dots on the zero line, coloured while volatility is coiled (a squeeze) and
// grey once it is released, over a histogram of momentum that shows which way the move goes.
// Methods: the squeeze as John Carter tests it (Bollinger Bands inside Keltner Channels; his
// settings as Barchart gives them: 20 bars, 2 deviations, 1.5 times the ATR, one 20-bar average
// for both), or as John Bollinger tests it (Bollinger on Bollinger Bands, 2001: BandWidth, the
// bands' width over their middle, at its lowest of about six months, 125 bars). Both on Wilder's
// ATR and the population deviation. The momentum is this script's own: the close's distance from
// the 20-bar average, brighter while it grows.
indicator("Volatility Squeeze", overlay = false)

length = input.int(20, "Length", minval = 2)
bandDeviations = input.float(2.0, "Band deviations", minval = 0.1, step = 0.1)
channelMultiple = input.float(1.5, "Channel ATR multiple", minval = 0.1, step = 0.1)
test = input.string("Bands inside channel", "Squeeze test", options = ["Bands inside channel", "Band width low"])
lookback = input.int(125, "Band width lookback", minval = 2, active = test == "Band width low")
squeezeColor = input.color(#ff9800, "Squeeze on")
releasedColor = input.color(#787b86, "Squeeze off")

basis = ta.sma(close, length)
deviation = ta.stdev(close, length)
volatility = ta.atr(length)
upperBand = basis + bandDeviations * deviation
lowerBand = basis - bandDeviations * deviation
upperChannel = basis + channelMultiple * volatility
lowerChannel = basis - channelMultiple * volatility
width = basis != 0 ? (upperBand - lowerBand) / basis : na
// The low of a whole window: a BandWidth needs \`lookback\` of them before it can be the lowest.
lowestWidth = ta.lowest(width, lookback)
narrowest = na(width[lookback - 1]) ? na : lowestWidth
inside = upperBand < upperChannel and lowerBand > lowerChannel
squeezed = test == "Bands inside channel" ? inside : width <= narrowest
momentum = close - basis
growing = momentum > nz(momentum[1])

plot(momentum, "Momentum", style = plot.style_columns, color = momentum >= 0 ? (growing ? #26a69a : color.new(#26a69a, 55)) : (growing ? color.new(#ef5350, 55) : #ef5350))
plot(na(basis) ? na : 0.0, "Squeeze", style = plot.style_circles, linewidth = 3, color = squeezed ? squeezeColor : releasedColor)
alertcondition(squeezed and not squeezed[1], "Squeeze on", "Volatility coiled: the squeeze is on.")
alertcondition(not squeezed and squeezed[1], "Squeeze off", "The squeeze released.")
`;
