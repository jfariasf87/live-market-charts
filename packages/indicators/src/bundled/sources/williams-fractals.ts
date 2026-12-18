// Generated from packages/indicators/pine/williams-fractals.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Williams Fractals: marks local swing highs and lows whose extreme strictly exceeds the bars on
// both sides, offset back onto the fractal bar once confirmed.
indicator("Williams Fractals", overlay = true)

periods = input.int(2, "Bars on each side", minval = 1)

bool upFractal = false
bool downFractal = false

if bar_index >= 2 * periods
    pivotHigh = high[periods]
    pivotLow = low[periods]
    isUp = true
    isDown = true
    for i = 1 to periods
        if high[periods - i] >= pivotHigh or high[periods + i] >= pivotHigh
            isUp := false
        if low[periods - i] <= pivotLow or low[periods + i] <= pivotLow
            isDown := false
    upFractal := isUp
    downFractal := isDown

plotshape(upFractal, "Up fractal", style = shape.triangleup, location = location.abovebar, color = #26a69a, size = size.tiny, offset = -periods)
plotshape(downFractal, "Down fractal", style = shape.triangledown, location = location.belowbar, color = #ef5350, size = size.tiny, offset = -periods)
`;
