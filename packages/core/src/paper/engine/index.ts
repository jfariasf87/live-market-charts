// Ported from DegenView src/model/paper/engine.rs (GPL-3.0-only).
// Public entry point for `@md/core/paper/engine`.

export {
  type CreateAccountParams,
  cancelOrder,
  closePosition,
  createAccount,
  deleteAccount,
  modifyOrder,
  type OnQuoteOptions,
  onQuote,
  placeOrder,
  processQuote,
  type ResetAccountOptions,
  reset,
  selectAccount,
  type UpdateAccountParams,
  updateAccount,
} from './engine.ts';
export {
  computeAccountMetrics,
  computeCommission,
  computeUnrealizedPnl,
  EMPTY_ACCOUNT_METRICS,
  effectiveLeverage,
  liquidationPrice,
} from './metrics.ts';
export { decimalPlaces, isAligned, onGrid, validatePrice, validateStep } from './step.ts';
