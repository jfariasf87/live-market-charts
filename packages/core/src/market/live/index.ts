// Ported from DegenView src/model/market/live/mod.rs (GPL-3.0-only).
// Public entry point for `@md/core/market/live`: live candle folding, REST snapshot merging and
// bar-finality checks.

export {
  applyLive,
  isBarFinal,
  isLastBarClosed,
  LiveFold,
  type LiveFoldResult,
  type LiveMark,
  liveMark,
  liveMarkGuardFor,
  mergeFetched,
} from './live.ts';
export { replayLive } from './replay.ts';
