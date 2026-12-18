// Ported from DegenView src/ui/pine/chart_render.rs (GPL-3.0-only).
// @md/chart/pine/strategy: a strategy's trades on the price chart. `attachPineSeries` paints them
// after each script's visuals, in front of the candles; the strategy report shares their colours.
export { entryArrow, LOSS_COLOR, paintStrategyTrades, WIN_COLOR } from './paint.ts';
