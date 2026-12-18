// @md/testkit/arbitrary: fast-check arbitraries for the shapes tests need most (candle series,
// timeframes, markets, v1 drawings and drawing commands), each producing values its protocol
// schema accepts unchanged. `fc` is the fast-check they are built with, for a workspace that runs
// properties without depending on fast-check itself.
export * as fc from 'fast-check';
export * from './candles.ts';
export * from './command.ts';
export * from './drawing.ts';
export * from './market.ts';
