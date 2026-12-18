// Ported from DegenView src/model/paper/engine.rs (GPL-3.0-only).
// Account metrics, margin, commission and unrealised P&L calculations.

import type { EntityId } from '@md/protocol/base';
import {
  type EnginePosition,
  isOrderWorking,
  leverageForAssetClass,
  type PaperAccount,
  type PaperAccountMetrics,
  type PaperCommission,
  type PaperEngineState,
  type PaperInstrument,
  positionMarkPrice,
  positionQuantity,
  positionUnrealizedPnl,
} from '../types/index.ts';

/** Effective leverage for an instrument on an account (never below 1). */
export function effectiveLeverage(account: PaperAccount, instrument: PaperInstrument): number {
  return Math.max(1, leverageForAssetClass(account.settings.leverage, instrument.assetClass));
}

/** Commission owed for filling `quantity` at `price` (`engine::commission`). */
export function computeCommission(
  config: PaperCommission,
  quantity: number,
  price: number,
  instrument: PaperInstrument,
): number {
  switch (config.kind) {
    case 'none':
      return 0;
    case 'fixed_per_order':
      return config.value;
    case 'percentage':
      return (quantity * price * instrument.contractMultiplier * config.value) / 100;
    case 'per_contract':
      return quantity * config.value;
  }
}

/** Liquidation mark price for a position: bid for long, ask for short, else last. */
export function liquidationPrice(
  state: PaperEngineState,
  position: EnginePosition,
): number | undefined {
  return positionMarkPrice(position, state.quotes);
}

/** Unrealised P&L of a single position at current quotes (`PaperTradingEngine::unrealized_pnl`). */
export function computeUnrealizedPnl(state: PaperEngineState, position: EnginePosition): number {
  return positionUnrealizedPnl(position, state.quotes);
}

/** Zero-valued account metrics returned for an unknown account id. */
export const EMPTY_ACCOUNT_METRICS: Readonly<PaperAccountMetrics> = {
  balance: 0,
  equity: 0,
  realizedPnl: 0,
  unrealizedPnl: 0,
  positionMargin: 0,
  ordersMargin: 0,
  availableFunds: 0,
  marginBuffer: 0,
};

/** Computes live balance, equity, margin and available funds (`PaperTradingEngine::metrics`). */
export function computeAccountMetrics(
  state: PaperEngineState,
  accountId: EntityId,
): PaperAccountMetrics {
  const account = state.accounts.find((candidate) => candidate.id === accountId);
  if (account === undefined) {
    return { ...EMPTY_ACCOUNT_METRICS };
  }
  const positions = state.positions.filter((position) => position.accountId === accountId);
  let unrealizedPnl = 0;
  let positionMargin = 0;
  for (const position of positions) {
    unrealizedPnl += computeUnrealizedPnl(state, position);
    const mark = liquidationPrice(state, position) ?? position.averageEntryPrice;
    const leverage = effectiveLeverage(account, position.instrument);
    positionMargin +=
      (positionQuantity(position) * mark * position.instrument.contractMultiplier) / leverage;
  }
  let ordersMargin = 0;
  for (const order of state.orders) {
    if (order.accountId === accountId && isOrderWorking(order.status)) {
      ordersMargin += order.reservedMargin;
    }
  }
  const equity = account.cashBalance + unrealizedPnl;
  const availableFunds = Math.max(0, equity - positionMargin - ordersMargin);
  const marginBuffer = equity === 0 ? 0 : availableFunds / Math.abs(equity);
  return {
    balance: account.cashBalance,
    equity,
    realizedPnl: account.realizedPnl,
    unrealizedPnl,
    positionMargin,
    ordersMargin,
    availableFunds,
    marginBuffer,
  };
}
