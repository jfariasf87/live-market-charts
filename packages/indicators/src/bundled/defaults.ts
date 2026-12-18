// Ported from DegenView src/model/indicators/mod.rs (GPL-3.0-only).
// Default parameter values for the four classic indicators (RSI, Bollinger Bands, Supertrend, EMA).

export const RSI_PERIOD = 14;
export const RSI_OVERBOUGHT = 70;
export const RSI_OVERSOLD = 30;
export const BOLLINGER_PERIOD = 20;
export const BOLLINGER_MULTIPLIER = 2.0;
export const SUPERTREND_PERIOD = 10;
export const SUPERTREND_MULTIPLIER = 3.0;
export const EMA_DEFAULT_PERIOD = 20;
export const EMA_PERIODS = [9, 20, 50, 100, 200] as const;
