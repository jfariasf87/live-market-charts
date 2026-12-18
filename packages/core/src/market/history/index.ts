// Ported from DegenView src/model/market/history/mod.rs (GPL-3.0-only).
// Public entry point for `@md/core/market/history`: older-history paging state machine and merge
// rules.

export {
  applyOlderPage,
  HISTORY_PAGE_SIZE,
  HISTORY_RETRY_AFTER_MS,
  INITIAL_OLDER_HISTORY,
  isLoadingOlder,
  isUntouched,
  keepsOlder,
  MAX_HISTORY_CANDLES,
  type OlderHistoryContext,
  type OlderHistoryEvent,
  type OlderHistoryState,
  type OlderHistoryStep,
  type OlderPageRequest,
  olderPageArrived,
  olderRequestAbandoned,
  olderRequestFailed,
  olderRequestStarted,
  pageEnd,
  prependPage,
  shouldRequestOlder,
  stepOlderHistory,
  withOlder,
} from './history.ts';
