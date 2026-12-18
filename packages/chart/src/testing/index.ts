// @md/chart/testing: test support for what builds on the chart (the drawing framework's tests):
// an engine on DegenView's test window with its candles and palette, a reader of what reached a
// canvas, and the interaction's pointer rig with a clock and timers the test moves. Only tests
// import it; nothing here runs in the app.
export * from '../engine/testing.ts';
export * from '../interaction/testing.ts';
