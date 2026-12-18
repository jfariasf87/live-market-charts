// Generated from packages/indicators/pine/linear-regression-bands.pine. Do not edit by hand.
export const SOURCE = `//@version=6
// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.
// Linear Regression Bands: least-squares line over the trailing window with bands placed at a
// multiple of the root-mean-square residual above and below it.
indicator("Linear Regression Bands", overlay = true)

length = input.int(100, "Length", minval = 2)
source = input.source(close, "Source")
mult = input.float(2.0, "Deviation multiplier", minval = 0.1, step = 0.1)

mean = ta.sma(source, length)
float reg = na
float upper = na
float lower = na

if not na(mean)
    n = length * 1.0
    xMean = (n - 1.0) * 0.5
    sxx = n * (n * n - 1.0) / 12.0
    float sxy = 0.0
    for i = 0 to length - 1
        sxy += (i - xMean) * (source[i] - mean)
    slope = sxy / sxx
    reg := mean - slope * xMean
    float sse = 0.0
    for i = 0 to length - 1
        residual = source[i] - (reg + slope * i)
        sse += residual * residual
    dev = math.sqrt(sse / n)
    upper := reg + mult * dev
    lower := reg - mult * dev

upperPlot = plot(upper, "Upper", color = color.teal)
plot(reg, "Regression", color = color.orange, linewidth = 2)
lowerPlot = plot(lower, "Lower", color = color.teal)
fill(upperPlot, lowerPlot, color = color.new(color.teal, 90), title = "Bands")
`;
