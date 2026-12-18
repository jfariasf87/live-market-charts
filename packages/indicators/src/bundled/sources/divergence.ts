// Generated from packages/indicators/pine/divergence.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Divergence: where price and an oscillator disagree between two swings. Regular bullish: price
// makes a lower low and the oscillator a higher low; regular bearish: a higher high against a lower
// high. Hidden bullish: a higher low against a lower low; hidden bearish: a lower high against a
// higher high. Each is drawn as a line between the two swings on the oscillator and on the price
// chart, with a label, once the second swing is confirmed.
// Method: the divergence reading taught with oscillators since Wilder (New Concepts in Technical
// Trading Systems, 1978) and as StockCharts explains it: swings are pivots of the bars' highs and
// lows (the highest of \`left\` bars before and \`right\` bars after), so a divergence is known
// \`right\` bars after its second swing, never before, and is never redrawn. The oscillators:
// Wilder's RSI, Appel's MACD line (12, 26), Granville's OBV, Lane's Stochastic %K smoothed by 3,
// Lambert's CCI of the typical price, Quong and Soudack's MFI.
indicator("Divergence", overlay = false, max_lines_count = 500, max_labels_count = 500)

oscillator = input.string("RSI", "Oscillator", options = ["RSI", "MACD", "OBV", "Stochastic", "CCI", "MFI"])
length = input.int(14, "Length", minval = 2, active = oscillator != "MACD" and oscillator != "OBV")
left = input.int(5, "Swing bars before", minval = 1)
right = input.int(5, "Swing bars after", minval = 1, tooltip = "A swing, and so a divergence, is confirmed this many bars after it.")
maxGap = input.int(60, "Most bars between swings", minval = 2)
showHidden = input.bool(true, "Hidden divergences")
onPrice = input.bool(true, "Lines on the price chart")
bullColor = input.color(#26a69a, "Bullish")
bearColor = input.color(#ef5350, "Bearish")
lineColor = input.color(#ff9800, "Oscillator")

// The oscillator is an input, the same on every bar, so only its branch runs, on every bar.
value = switch oscillator
    "MACD" => ta.ema(close, 12) - ta.ema(close, 26)
    "OBV" => ta.cum(math.sign(nz(ta.change(close))) * nz(volume))
    "Stochastic" => ta.sma(ta.stoch(close, high, low, length), 3)
    "CCI" => ta.cci(hlc3, length)
    "MFI" => ta.mfi(hlc3, length)
    => ta.rsi(close, length)

swingHigh = ta.pivothigh(high, left, right)
swingLow = ta.pivotlow(low, left, right)

var int lowBar = na
var float lowPrice = na
var float lowValue = na
var int highBar = na
var float highPrice = na
var float highValue = na

// Draws one divergence between the swings at \`fromBar\` and \`toBar\` (bar indices).
mark(int fromBar, float fromPrice, float fromValue, int toBar, float toPrice, float toValue, bool bullish, bool hidden) =>
    tone = bullish ? bullColor : bearColor
    style = hidden ? line.style_dashed : line.style_solid
    line.new(fromBar, fromValue, toBar, toValue, color = tone, width = 2, style = style)
    if onPrice
        line.new(fromBar, fromPrice, toBar, toPrice, color = tone, width = 2, style = style, force_overlay = true)
    name = hidden ? (bullish ? "Hidden bull" : "Hidden bear") : bullish ? "Bull" : "Bear"
    label.new(toBar, toValue, name, style = bullish ? label.style_label_up : label.style_label_down, color = color.new(tone, 20), textcolor = color.white, size = size.small, tooltip = "Confirmed " + str.tostring(right) + " bars after this swing")

bool bullish = false
bool hiddenBullish = false
bool bearish = false
bool hiddenBearish = false

if not na(swingLow)
    bar = bar_index - right
    price = low[right]
    level = value[right]
    if not na(lowBar) and not na(level) and not na(lowValue) and bar - lowBar <= maxGap
        if price < lowPrice and level > lowValue
            bullish := true
            mark(lowBar, lowPrice, lowValue, bar, price, level, true, false)
        else if showHidden and price > lowPrice and level < lowValue
            hiddenBullish := true
            mark(lowBar, lowPrice, lowValue, bar, price, level, true, true)
    lowBar := bar
    lowPrice := price
    lowValue := level

if not na(swingHigh)
    bar = bar_index - right
    price = high[right]
    level = value[right]
    if not na(highBar) and not na(level) and not na(highValue) and bar - highBar <= maxGap
        if price > highPrice and level < highValue
            bearish := true
            mark(highBar, highPrice, highValue, bar, price, level, false, false)
        else if showHidden and price < highPrice and level > highValue
            hiddenBearish := true
            mark(highBar, highPrice, highValue, bar, price, level, false, true)
    highBar := bar
    highPrice := price
    highValue := level

plot(value, "Oscillator", color = lineColor, linewidth = 1)
alertcondition(bullish, "Bullish divergence", "A regular bullish divergence was confirmed.")
alertcondition(bearish, "Bearish divergence", "A regular bearish divergence was confirmed.")
alertcondition(hiddenBullish, "Hidden bullish divergence", "A hidden bullish divergence was confirmed.")
alertcondition(hiddenBearish, "Hidden bearish divergence", "A hidden bearish divergence was confirmed.")
`;
