// Ported from DegenView src/model/paper/engine.rs (GPL-3.0-only).
// Pure candidate-based paper trading execution engine. Given a state and an event, every operation
// produces a fresh candidate state and emitted events (or a typed domain error), never mutating the
// input state or touching I/O or wall-clock APIs.

import type { EntityId, MarketRef } from '@md/protocol/base';
import { PAPER_SETTINGS_DEFAULTS } from '@md/protocol/paper';
import {
  DEFAULT_QUOTE_MAX_AGE_MS,
  type EngineOrderRequest,
  type EnginePosition,
  type EngineResult,
  executablePrice,
  instrumentKey,
  isOrderWorking,
  type PaperAccount,
  type PaperAccountSettings,
  type PaperClosedTrade,
  type PaperCurrency,
  type PaperEngineContext,
  type PaperEngineEvent,
  type PaperEngineState,
  type PaperFill,
  type PaperFillPriceSource,
  type PaperJournalEntry,
  type PaperOrder,
  type PaperOrderChanges,
  type PaperOrderEvent,
  type PaperOrderEventKind,
  type PaperOrderRole,
  type PaperOrderSide,
  type PaperOrderType,
  type PaperQuote,
  type PaperQuoteInput,
  type PaperTradingError,
  paperErrors,
  plainNumber,
  positionQuantity,
  remainingQuantity,
} from '../types/index.ts';
import { computeAccountMetrics, computeCommission, effectiveLeverage } from './metrics.ts';
import { onGrid, validatePrice, validateStep } from './step.ts';

// Internal mutable draft cloned from the immutable input state before running a transition.
type MutableState = {
  accounts: PaperAccount[];
  selectedAccountId: EntityId | undefined;
  orders: PaperOrder[];
  fills: PaperFill[];
  positions: EnginePosition[];
  orderEvents: PaperOrderEvent[];
  closedTrades: PaperClosedTrade[];
  journal: PaperJournalEntry[];
  quotes: Record<string, PaperQuote>;
};

function cloneState(state: PaperEngineState): MutableState {
  return {
    accounts: state.accounts.map((account) => ({
      ...account,
      settings: {
        ...account.settings,
        commission: { ...account.settings.commission },
        leverage: { ...account.settings.leverage },
      },
    })),
    selectedAccountId: state.selectedAccountId,
    orders: state.orders.map((order) => ({ ...order })),
    fills: state.fills.map((fill) => ({ ...fill })),
    positions: state.positions.map((position) => ({ ...position })),
    orderEvents: state.orderEvents.map((event) => ({ ...event })),
    closedTrades: state.closedTrades.map((trade) => ({ ...trade })),
    journal: state.journal.map((entry) => ({ ...entry })),
    quotes: { ...state.quotes },
  };
}

function cloneSettings(settings: PaperAccountSettings): PaperAccountSettings {
  return {
    ...settings,
    commission: { ...settings.commission },
    leverage: { ...settings.leverage },
  };
}

function sideLabel(side: PaperOrderSide): string {
  return side === 'buy' ? 'BUY' : 'SELL';
}

function orderTypeLabel(type: PaperOrderType): string {
  switch (type) {
    case 'market':
      return 'Market';
    case 'limit':
      return 'Limit';
    case 'stop':
      return 'Stop';
    case 'stop_limit':
      return 'StopLimit';
  }
}

function roleLabel(role: PaperOrderRole): string {
  switch (role) {
    case 'entry':
      return 'Entry';
    case 'take_profit':
      return 'TakeProfit';
    case 'stop_loss':
      return 'StopLoss';
  }
}

function currencyLabel(currency: PaperCurrency): string {
  return currency.toUpperCase();
}

function stopEligible(order: PaperOrder, executable: number): boolean {
  if (order.stopPrice === undefined) {
    return false;
  }
  return order.side === 'buy' ? executable >= order.stopPrice : executable <= order.stopPrice;
}

function limitEligible(order: PaperOrder, executable: number): boolean {
  if (order.limitPrice === undefined) {
    return false;
  }
  return order.side === 'buy' ? executable <= order.limitPrice : executable >= order.limitPrice;
}

function betterPrice(order: PaperOrder, executable: number): number {
  if (order.limitPrice === undefined) {
    return executable;
  }
  return order.side === 'buy'
    ? Math.min(executable, order.limitPrice)
    : Math.max(executable, order.limitPrice);
}

function quoteMaxAgeMs(ctx: PaperEngineContext): number {
  return ctx.quoteMaxAgeMs ?? DEFAULT_QUOTE_MAX_AGE_MS;
}

function appendJournal(
  draft: MutableState,
  events: PaperEngineEvent[],
  accountId: EntityId,
  message: string,
  ctx: PaperEngineContext,
): void {
  const entry: PaperJournalEntry = {
    id: ctx.nextId(),
    accountId,
    timestamp: ctx.now,
    message,
  };
  draft.journal.push(entry);
  events.push({ type: 'journal', entry });
}

function appendOrderEvent(
  draft: MutableState,
  events: PaperEngineEvent[],
  order: PaperOrder,
  kind: PaperOrderEventKind,
  message: string,
  ctx: PaperEngineContext,
): void {
  const event: PaperOrderEvent = {
    id: ctx.nextId(),
    orderId: order.id,
    accountId: order.accountId,
    kind,
    timestamp: ctx.now,
    message,
    order: { ...order },
  };
  draft.orderEvents.push(event);
  events.push({ type: 'order_event', event });
  appendJournal(draft, events, order.accountId, message, ctx);
}

function replaceOrder(draft: MutableState, order: PaperOrder): void {
  const index = draft.orders.findIndex((candidate) => candidate.id === order.id);
  if (index !== -1) {
    draft.orders[index] = { ...order };
  }
}

function findAccount(draft: PaperEngineState, id: EntityId): PaperAccount | undefined {
  return draft.accounts.find((account) => account.id === id);
}

function findAccountIndex(draft: MutableState, id: EntityId): number {
  return draft.accounts.findIndex((account) => account.id === id);
}

// MARK: Validation and margin checks

function validateOrderRequest(
  request: EngineOrderRequest,
  account: PaperAccount,
): PaperTradingError | undefined {
  if (!Number.isFinite(request.quantity) || request.quantity < request.instrument.minimumQuantity) {
    return paperErrors.invalidQuantity(
      `Quantity must be at least ${plainNumber(request.instrument.minimumQuantity)}.`,
    );
  }
  const qtyStepError = validateStep(request.quantity, request.instrument.quantityIncrement, false);
  if (qtyStepError !== undefined) {
    return qtyStepError;
  }
  const quoteCurrency = request.instrument.quoteCurrency;
  const usdStableCompatible =
    (quoteCurrency === 'usdt' || quoteCurrency === 'usdc') && account.currency === 'usd';
  if (quoteCurrency !== account.currency && !usdStableCompatible) {
    return paperErrors.unsupportedCurrencyConversion(quoteCurrency, account.currency);
  }
  switch (request.type) {
    case 'market':
      break;
    case 'limit': {
      if (request.limitPrice === undefined) {
        return paperErrors.invalidPrice('A limit price is required.');
      }
      const err = validatePrice(request.limitPrice, request.instrument);
      if (err !== undefined) {
        return err;
      }
      break;
    }
    case 'stop': {
      if (request.stopPrice === undefined) {
        return paperErrors.invalidPrice('A stop price is required.');
      }
      const err = validatePrice(request.stopPrice, request.instrument);
      if (err !== undefined) {
        return err;
      }
      break;
    }
    case 'stop_limit': {
      if (request.limitPrice === undefined || request.stopPrice === undefined) {
        return paperErrors.invalidPrice('Stop and limit prices are required.');
      }
      const limitErr = validatePrice(request.limitPrice, request.instrument);
      if (limitErr !== undefined) {
        return limitErr;
      }
      const stopErr = validatePrice(request.stopPrice, request.instrument);
      if (stopErr !== undefined) {
        return stopErr;
      }
      break;
    }
  }
  if (request.takeProfit !== undefined) {
    const err = validatePrice(request.takeProfit, request.instrument);
    if (err !== undefined) {
      return err;
    }
  }
  if (request.stopLoss !== undefined) {
    const err = validatePrice(request.stopLoss, request.instrument);
    if (err !== undefined) {
      return err;
    }
  }
  return undefined;
}

function referencePrice(
  draft: PaperEngineState,
  order: PaperOrder,
):
  | { readonly ok: true; readonly price: number }
  | { readonly ok: false; readonly error: PaperTradingError } {
  if ((order.type === 'limit' || order.type === 'stop_limit') && order.limitPrice !== undefined) {
    return { ok: true, price: order.limitPrice };
  }
  if (order.type === 'stop' && order.stopPrice !== undefined) {
    return { ok: true, price: order.stopPrice };
  }
  const quote = draft.quotes[instrumentKey(order.instrument.market)];
  const exec = quote !== undefined ? executablePrice(quote, order.side) : undefined;
  if (exec !== undefined) {
    return { ok: true, price: exec.price };
  }
  return { ok: false, error: paperErrors.noMarketData() };
}

function reducibleQuantity(draft: PaperEngineState, order: PaperOrder): number {
  const key = instrumentKey(order.instrument.market);
  const position = draft.positions.find(
    (candidate) =>
      candidate.accountId === order.accountId && instrumentKey(candidate.instrument.market) === key,
  );
  const signed = position?.signedQuantity ?? 0;
  const reduces = (signed > 0 && order.side === 'sell') || (signed < 0 && order.side === 'buy');
  if (!reduces) {
    return 0;
  }
  const orderIndex = draft.orders.findIndex((candidate) => candidate.id === order.id);
  let claimed = 0;
  for (let index = 0; index < draft.orders.length; index += 1) {
    const other = draft.orders[index];
    if (other === undefined) {
      continue;
    }
    if (
      other.id !== order.id &&
      other.accountId === order.accountId &&
      instrumentKey(other.instrument.market) === key &&
      other.side === order.side &&
      other.role === 'entry' &&
      isOrderWorking(other.status) &&
      (other.createdAt < order.createdAt ||
        (other.createdAt === order.createdAt && (orderIndex === -1 || index < orderIndex)))
    ) {
      claimed += remainingQuantity(other);
    }
  }
  return Math.max(0, Math.abs(signed) - claimed);
}

function fundsNeeded(
  draft: PaperEngineState,
  order: PaperOrder,
  account: PaperAccount,
):
  | { readonly ok: true; readonly margin: number; readonly needed: number }
  | { readonly ok: false; readonly error: PaperTradingError } {
  if (order.role !== 'entry') {
    return { ok: true, margin: 0, needed: 0 };
  }
  const ref = referencePrice(draft, order);
  if (!ref.ok) {
    return ref;
  }
  const remaining = remainingQuantity(order);
  const increase = Math.max(0, remaining - reducibleQuantity(draft, order));
  const margin =
    (increase * ref.price * order.instrument.contractMultiplier) /
    effectiveLeverage(account, order.instrument);
  if (increase === 0) {
    return { ok: true, margin, needed: margin };
  }
  const fee = computeCommission(
    account.settings.commission,
    remaining,
    ref.price,
    order.instrument,
  );
  return { ok: true, margin, needed: margin + fee };
}

function availableExcluding(
  draft: PaperEngineState,
  accountId: EntityId,
  orderId: EntityId,
): number {
  const metrics = computeAccountMetrics(draft, accountId);
  const own =
    draft.orders.find((order) => order.id === orderId && isOrderWorking(order.status))
      ?.reservedMargin ?? 0;
  return Math.max(0, metrics.equity - metrics.positionMargin - (metrics.ordersMargin - own));
}

function checkFillFunds(
  draft: PaperEngineState,
  order: PaperOrder,
  account: PaperAccount,
  quantity: number,
  price: number,
): PaperTradingError | undefined {
  if (order.role !== 'entry') {
    return undefined;
  }
  const key = instrumentKey(order.instrument.market);
  const position = draft.positions.find(
    (candidate) =>
      candidate.accountId === order.accountId && instrumentKey(candidate.instrument.market) === key,
  );
  const signed = position?.signedQuantity ?? 0;
  const reduces = (signed > 0 && order.side === 'sell') || (signed < 0 && order.side === 'buy');
  const increase = Math.max(0, quantity - (reduces ? Math.abs(signed) : 0));
  if (increase === 0) {
    return undefined;
  }
  const margin =
    (increase * price * order.instrument.contractMultiplier) /
    effectiveLeverage(account, order.instrument);
  const needed =
    margin + computeCommission(account.settings.commission, quantity, price, order.instrument);
  const available = availableExcluding(draft, account.id, order.id);
  // A fill within half a cent of the available funds is not a deficit worth refusing over.
  if (needed > available + 0.005) {
    return paperErrors.insufficientFunds(needed, available);
  }
  return undefined;
}

// MARK: Protection and OCO management

function cancelOcoCounterpart(
  draft: MutableState,
  events: PaperEngineEvent[],
  orderId: EntityId,
  group: EntityId | undefined,
  ctx: PaperEngineContext,
): void {
  if (group === undefined) {
    return;
  }
  for (let index = 0; index < draft.orders.length; index += 1) {
    const candidate = draft.orders[index];
    if (
      candidate !== undefined &&
      candidate.ocoGroupId === group &&
      candidate.id !== orderId &&
      isOrderWorking(candidate.status)
    ) {
      const updated: PaperOrder = {
        ...candidate,
        status: 'canceled',
        reservedMargin: 0,
        updatedAt: ctx.now,
      };
      draft.orders[index] = updated;
      appendOrderEvent(draft, events, updated, 'canceled', 'PAPER OCO counterpart canceled', ctx);
    }
  }
}

function rebalanceProtection(
  draft: MutableState,
  events: PaperEngineEvent[],
  accountId: EntityId,
  key: string,
  ctx: PaperEngineContext,
): void {
  const position = draft.positions.find(
    (candidate) =>
      candidate.accountId === accountId && instrumentKey(candidate.instrument.market) === key,
  );
  const signed = position?.signedQuantity ?? 0;
  const size = Math.abs(signed);
  for (let index = 0; index < draft.orders.length; index += 1) {
    const order = draft.orders[index];
    if (
      order === undefined ||
      order.accountId !== accountId ||
      instrumentKey(order.instrument.market) !== key ||
      order.role === 'entry' ||
      !isOrderWorking(order.status)
    ) {
      continue;
    }
    const reduces = (signed > 0 && order.side === 'sell') || (signed < 0 && order.side === 'buy');
    if (!reduces) {
      const message =
        size === 0
          ? 'PAPER protection canceled; the position is closed'
          : 'PAPER protection canceled; the position reversed';
      const updated: PaperOrder = {
        ...order,
        status: 'canceled',
        reservedMargin: 0,
        updatedAt: ctx.now,
      };
      draft.orders[index] = updated;
      appendOrderEvent(draft, events, updated, 'canceled', message, ctx);
    } else if (order.quantity > order.filledQuantity + size) {
      const updated: PaperOrder = {
        ...order,
        quantity: order.filledQuantity + size,
        updatedAt: ctx.now,
      };
      draft.orders[index] = updated;
      appendOrderEvent(
        draft,
        events,
        updated,
        'modified',
        `PAPER protection resized to the remaining ${plainNumber(size)}`,
        ctx,
      );
    }
  }
}

// DegenView hands an entry's take profit and stop loss only to the evaluation at submission, so an
// entry that rests drops them. This port keeps them from the start as `pending_submission` orders,
// as @md/protocol/paper's PaperOrderStatus describes, so a chart can draw a resting entry's exits.
// They take no part in fills, margin or the OCO link until the entry's fill arms them.

const BRACKETS_CANCELED_WITH_ENTRY = 'PAPER protection canceled with its entry';

function appendPendingBrackets(
  draft: MutableState,
  events: PaperEngineEvent[],
  entry: PaperOrder,
  takeProfit: number | undefined,
  stopLoss: number | undefined,
  ctx: PaperEngineContext,
): void {
  if (takeProfit === undefined && stopLoss === undefined) {
    return;
  }
  const group = ctx.nextId();
  if (takeProfit !== undefined) {
    appendPendingChild(draft, events, entry, group, 'limit', takeProfit, 'take_profit', ctx);
  }
  if (stopLoss !== undefined) {
    appendPendingChild(draft, events, entry, group, 'stop', stopLoss, 'stop_loss', ctx);
  }
}

function appendPendingChild(
  draft: MutableState,
  events: PaperEngineEvent[],
  entry: PaperOrder,
  group: EntityId,
  type: PaperOrderType,
  price: number,
  role: PaperOrderRole,
  ctx: PaperEngineContext,
): void {
  const child: PaperOrder = {
    id: ctx.nextId(),
    accountId: entry.accountId,
    instrument: entry.instrument,
    side: entry.side === 'buy' ? 'sell' : 'buy',
    type,
    quantity: entry.quantity,
    filledQuantity: 0,
    ...(type === 'limit' ? { limitPrice: price } : { stopPrice: price }),
    timeInForce: 'good_til_canceled',
    status: 'pending_submission',
    role,
    parentOrderId: entry.id,
    ocoGroupId: group,
    stopTriggered: false,
    reservedMargin: 0,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  };
  draft.orders.push(child);
  appendOrderEvent(
    draft,
    events,
    child,
    'placed',
    `PAPER ${roleLabel(role)} protection placed; it arms when the entry fills`,
    ctx,
  );
}

function pendingBracketIndices(draft: MutableState, entryId: EntityId): number[] {
  const indices: number[] = [];
  draft.orders.forEach((order, index) => {
    if (order.parentOrderId === entryId && order.status === 'pending_submission') {
      indices.push(index);
    }
  });
  return indices;
}

/**
 * Arms a filled entry's brackets as DegenView's `create_bracket_children` creates them: sized to the
 * position the entry left, on the entry's side, so an entry that only reduced or reversed an
 * existing position never arms an exit larger than it, and one that opened nothing arms none.
 */
function armBrackets(
  draft: MutableState,
  events: PaperEngineEvent[],
  entry: PaperOrder,
  ctx: PaperEngineContext,
): void {
  const indices = pendingBracketIndices(draft, entry.id);
  if (indices.length === 0) {
    return;
  }
  const key = instrumentKey(entry.instrument.market);
  const position = draft.positions.find(
    (candidate) =>
      candidate.accountId === entry.accountId && instrumentKey(candidate.instrument.market) === key,
  );
  const protectedQty =
    position !== undefined && position.signedQuantity > 0 === (entry.side === 'buy')
      ? Math.min(positionQuantity(position), entry.filledQuantity)
      : 0;
  if (protectedQty <= 0) {
    cancelPendingBrackets(
      draft,
      events,
      entry.id,
      'PAPER protection canceled; the entry left no position to protect',
      ctx,
    );
    return;
  }
  for (const index of indices) {
    const child = draft.orders[index];
    if (child === undefined) {
      continue;
    }
    const armed: PaperOrder = {
      ...child,
      status: 'working',
      quantity: protectedQty,
      updatedAt: ctx.now,
    };
    draft.orders[index] = armed;
    appendOrderEvent(
      draft,
      events,
      armed,
      'accepted',
      `PAPER ${roleLabel(armed.role)} protection activated`,
      ctx,
    );
  }
}

/** Ends the brackets of an entry that will never fill (canceled or rejected), with an audit row. */
function cancelPendingBrackets(
  draft: MutableState,
  events: PaperEngineEvent[],
  entryId: EntityId,
  message: string,
  ctx: PaperEngineContext,
): void {
  for (const index of pendingBracketIndices(draft, entryId)) {
    const child = draft.orders[index];
    if (child === undefined) {
      continue;
    }
    const canceled: PaperOrder = { ...child, status: 'canceled', updatedAt: ctx.now };
    draft.orders[index] = canceled;
    appendOrderEvent(draft, events, canceled, 'canceled', message, ctx);
  }
}

/**
 * Keeps a resting entry's brackets the size of the entry, audited as DegenView audits a protection
 * resize. Growing is right here, unlike for armed protection: what the brackets will cover is the
 * entry, and its fill sizes them to the position anyway.
 */
function resizePendingBrackets(
  draft: MutableState,
  events: PaperEngineEvent[],
  entry: PaperOrder,
  ctx: PaperEngineContext,
): void {
  for (const index of pendingBracketIndices(draft, entry.id)) {
    const child = draft.orders[index];
    if (child === undefined || child.quantity === entry.quantity) {
      continue;
    }
    const resized: PaperOrder = { ...child, quantity: entry.quantity, updatedAt: ctx.now };
    draft.orders[index] = resized;
    appendOrderEvent(
      draft,
      events,
      resized,
      'modified',
      `PAPER protection resized to the entry's ${plainNumber(entry.quantity)}`,
      ctx,
    );
  }
}

// MARK: Position accounting and execution

function applyPosition(
  draft: MutableState,
  events: PaperEngineEvent[],
  fill: PaperFill,
  ctx: PaperEngineContext,
): number {
  const delta = fill.side === 'buy' ? fill.quantity : -fill.quantity;
  const step = fill.instrument.quantityIncrement;
  const key = instrumentKey(fill.instrument.market);
  let index = draft.positions.findIndex(
    (position) =>
      position.accountId === fill.accountId && instrumentKey(position.instrument.market) === key,
  );
  // A position of less than one step is float error an older build left behind, not a holding:
  // the fill opens afresh instead of closing or reversing a sliver.
  const held = draft.positions[index];
  if (held !== undefined && onGrid(held.signedQuantity, step) === 0) {
    draft.positions.splice(index, 1);
    index = -1;
  }
  if (index === -1) {
    draft.positions.push({
      accountId: fill.accountId,
      instrument: fill.instrument,
      signedQuantity: delta,
      averageEntryPrice: fill.price,
      realizedGrossPnl: 0,
      commissions: fill.commission,
      openedAt: fill.at,
      updatedAt: fill.at,
    });
    return 0;
  }

  const existing = draft.positions[index];
  if (existing === undefined) {
    return 0;
  }
  const oldSigned = existing.signedQuantity;
  const sameDirection = (oldSigned >= 0 && delta > 0) || (oldSigned <= 0 && delta < 0);
  if (sameDirection) {
    const total = Math.abs(oldSigned) + Math.abs(delta);
    draft.positions[index] = {
      ...existing,
      averageEntryPrice:
        (existing.averageEntryPrice * Math.abs(oldSigned) + fill.price * Math.abs(delta)) / total,
      signedQuantity: onGrid(existing.signedQuantity + delta, step),
      commissions: existing.commissions + fill.commission,
      updatedAt: fill.at,
    };
    return 0;
  }

  const closedQuantity = Math.min(Math.abs(oldSigned), Math.abs(delta));
  const gross =
    (oldSigned > 0
      ? fill.price - existing.averageEntryPrice
      : existing.averageEntryPrice - fill.price) *
    closedQuantity *
    existing.instrument.pointValue;
  const existingQty = positionQuantity(existing);
  const allocatedEntryCommission =
    existingQty === 0 ? 0 : (existing.commissions * closedQuantity) / existingQty;
  const closingCommission =
    fill.quantity === 0 ? 0 : (fill.commission * closedQuantity) / fill.quantity;
  const openingCommission = Math.max(0, fill.commission - closingCommission);
  const tradeCommission = allocatedEntryCommission + closingCommission;

  const trade: PaperClosedTrade = {
    id: ctx.nextId(),
    accountId: fill.accountId,
    instrument: fill.instrument,
    side: oldSigned > 0 ? 'long' : 'short',
    entryAt: existing.openedAt,
    exitAt: fill.at,
    entryPrice: existing.averageEntryPrice,
    exitPrice: fill.price,
    quantity: closedQuantity,
    grossPnl: gross,
    commission: tradeCommission,
  };
  draft.closedTrades.push(trade);
  events.push({ type: 'closed_trade', trade });

  // Sizes are whole steps: 0.1 + 0.2 - 0.3 is nothing, not 5.55e-17 that could never be closed.
  const newSigned = onGrid(existing.signedQuantity + delta, step);
  if (newSigned === 0) {
    draft.positions.splice(index, 1);
  } else if (oldSigned > 0 !== newSigned > 0) {
    draft.positions[index] = {
      ...existing,
      signedQuantity: newSigned,
      averageEntryPrice: fill.price,
      realizedGrossPnl: existing.realizedGrossPnl + gross,
      commissions: openingCommission,
      openedAt: fill.at,
      updatedAt: fill.at,
    };
  } else {
    draft.positions[index] = {
      ...existing,
      signedQuantity: newSigned,
      realizedGrossPnl: existing.realizedGrossPnl + gross,
      commissions: Math.max(0, existing.commissions - allocatedEntryCommission),
      updatedAt: fill.at,
    };
  }
  rebalanceProtection(draft, events, fill.accountId, key, ctx);
  return gross;
}

function fillOrder(
  draft: MutableState,
  events: PaperEngineEvent[],
  order: PaperOrder,
  quantity: number,
  price: number,
  source: PaperFillPriceSource,
  ctx: PaperEngineContext,
): PaperTradingError | undefined {
  if (quantity <= 0 || !isOrderWorking(order.status)) {
    return undefined;
  }
  const accountIndex = findAccountIndex(draft, order.accountId);
  const account = draft.accounts[accountIndex];
  if (account === undefined) {
    return paperErrors.accountNotFound();
  }
  const fundsError = checkFillFunds(draft, order, account, quantity, price);
  if (fundsError !== undefined) {
    return fundsError;
  }
  const fee = computeCommission(account.settings.commission, quantity, price, order.instrument);
  const fill: PaperFill = {
    id: ctx.nextId(),
    orderId: order.id,
    accountId: order.accountId,
    instrument: order.instrument,
    side: order.side,
    quantity,
    price,
    commission: fee,
    priceSource: source,
    at: ctx.now,
  };
  const priorFilled = order.filledQuantity;
  const filledQuantity = priorFilled + quantity;
  const averageFillPrice =
    ((order.averageFillPrice ?? 0) * priorFilled + price * quantity) / filledQuantity;
  const remaining = Math.max(0, order.quantity - filledQuantity);
  const updatedOrder: PaperOrder = {
    ...order,
    filledQuantity,
    averageFillPrice,
    status: remaining === 0 ? 'filled' : 'partially_filled',
    reservedMargin: 0,
    updatedAt: ctx.now,
  };
  replaceOrder(draft, updatedOrder);
  draft.fills.push(fill);
  events.push({ type: 'fill', fill });

  const realized = applyPosition(draft, events, fill, ctx);
  const currentAccount = draft.accounts[accountIndex];
  if (currentAccount === undefined) {
    return paperErrors.accountNotFound();
  }
  draft.accounts[accountIndex] = {
    ...currentAccount,
    cashBalance: currentAccount.cashBalance + realized - fee,
    realizedPnl: currentAccount.realizedPnl + realized - fee,
  };

  const eventKind: PaperOrderEventKind =
    updatedOrder.status === 'filled' ? 'filled' : 'partially_filled';
  appendOrderEvent(
    draft,
    events,
    updatedOrder,
    eventKind,
    `Filled ${plainNumber(quantity)} ${order.instrument.symbol} @ ${plainNumber(price)} [${source}]; commission ${plainNumber(fee)}`,
    ctx,
  );
  if (realized !== 0) {
    appendJournal(
      draft,
      events,
      order.accountId,
      `Realized gross P&L ${plainNumber(realized)} before commission`,
      ctx,
    );
  }
  if (updatedOrder.status === 'filled') {
    cancelOcoCounterpart(draft, events, updatedOrder.id, updatedOrder.ocoGroupId, ctx);
    if (updatedOrder.role === 'entry') {
      armBrackets(draft, events, updatedOrder, ctx);
    }
  }
  return undefined;
}

function evaluateOrder(
  draft: MutableState,
  events: PaperEngineEvent[],
  orderId: EntityId,
  ctx: PaperEngineContext,
): PaperTradingError | undefined {
  const existing = draft.orders.find((candidate) => candidate.id === orderId);
  if (existing === undefined || !isOrderWorking(existing.status)) {
    return undefined;
  }
  let order = { ...existing };
  const quote = draft.quotes[instrumentKey(order.instrument.market)];
  if (quote === undefined) {
    return order.type === 'market' ? paperErrors.noMarketData() : undefined;
  }
  if (!quote.isMarketOpen) {
    return undefined;
  }
  if (ctx.now - quote.timestamp > quoteMaxAgeMs(ctx)) {
    return order.type === 'market' ? paperErrors.staleMarketData() : undefined;
  }
  const exec = executablePrice(quote, order.side);
  if (exec === undefined) {
    return undefined;
  }

  let fillPrice: number | undefined;
  switch (order.type) {
    case 'market':
      fillPrice = exec.price;
      break;
    case 'limit':
      if (limitEligible(order, exec.price)) {
        fillPrice = betterPrice(order, exec.price);
      }
      break;
    case 'stop':
      if (stopEligible(order, exec.price)) {
        fillPrice = exec.price;
      }
      break;
    case 'stop_limit':
      if (!order.stopTriggered && stopEligible(order, exec.price)) {
        order = { ...order, stopTriggered: true, updatedAt: ctx.now };
        replaceOrder(draft, order);
        appendOrderEvent(
          draft,
          events,
          order,
          'modified',
          'Stop triggered; PAPER stop-limit activated',
          ctx,
        );
      }
      if (order.stopTriggered && limitEligible(order, exec.price)) {
        fillPrice = betterPrice(order, exec.price);
      }
      break;
  }
  if (fillPrice === undefined) {
    return undefined;
  }
  const account = findAccount(draft, order.accountId);
  const ticks = account?.settings.slippageTicks ?? 0;
  let price = fillPrice;
  if (ticks !== 0) {
    const direction = order.side === 'buy' ? 1 : -1;
    price += direction * ticks * order.instrument.tickSize;
  }
  return fillOrder(draft, events, order, remainingQuantity(order), price, exec.source, ctx);
}

function rejectWorking(
  draft: MutableState,
  events: PaperEngineEvent[],
  orderId: EntityId,
  error: PaperTradingError,
  ctx: PaperEngineContext,
): void {
  const existing = draft.orders.find(
    (candidate) => candidate.id === orderId && isOrderWorking(candidate.status),
  );
  if (existing === undefined) {
    return;
  }
  const updated: PaperOrder = {
    ...existing,
    status: 'rejected',
    rejectionReason: error.message,
    reservedMargin: 0,
    updatedAt: ctx.now,
  };
  replaceOrder(draft, updated);
  appendOrderEvent(draft, events, updated, 'rejected', error.message, ctx);
  cancelPendingBrackets(draft, events, orderId, BRACKETS_CANCELED_WITH_ENTRY, ctx);
}

// MARK: Public account operations

export type CreateAccountParams = {
  readonly name?: string | undefined;
  readonly currency: PaperCurrency;
  readonly initialBalance: number;
  readonly settings?: PaperAccountSettings | undefined;
};

/** Creates a new paper trading account and selects it (`PaperTradingEngine::create_account`). */
export function createAccount(
  state: PaperEngineState,
  params: CreateAccountParams,
  ctx: PaperEngineContext,
): EngineResult<EntityId> {
  if (!Number.isFinite(params.initialBalance) || params.initialBalance <= 0) {
    return {
      ok: false,
      error: paperErrors.invalidQuantity('Initial balance must be greater than zero.'),
    };
  }
  const draft = cloneState(state);
  const events: PaperEngineEvent[] = [];
  const id = ctx.nextId();
  const trimmedName = params.name?.trim() ?? '';
  const account: PaperAccount = {
    id,
    revision: 0,
    name: trimmedName.length === 0 ? 'Paper Trading' : trimmedName,
    currency: params.currency,
    initialBalance: params.initialBalance,
    cashBalance: params.initialBalance,
    realizedPnl: 0,
    settings: cloneSettings(params.settings ?? PAPER_SETTINGS_DEFAULTS),
    createdAt: ctx.now,
  };
  draft.accounts.push(account);
  draft.selectedAccountId = id;
  appendJournal(
    draft,
    events,
    id,
    `PAPER account created with ${plainNumber(params.initialBalance)} ${currencyLabel(params.currency)}`,
    ctx,
  );
  return { ok: true, state: draft, events, value: id };
}

/** Selects an existing account (`PaperTradingEngine::select_account`). */
export function selectAccount(state: PaperEngineState, accountId: EntityId): EngineResult {
  if (!state.accounts.some((account) => account.id === accountId)) {
    return { ok: false, error: paperErrors.accountNotFound() };
  }
  const draft = cloneState(state);
  draft.selectedAccountId = accountId;
  return { ok: true, state: draft, events: [], value: undefined };
}

export type UpdateAccountParams = {
  readonly name?: string | undefined;
  readonly settings?: PaperAccountSettings | undefined;
};

/** Updates an account's name and/or settings and increments its revision. */
export function updateAccount(
  state: PaperEngineState,
  accountId: EntityId,
  patch: UpdateAccountParams,
): EngineResult<PaperAccount> {
  const index = state.accounts.findIndex((account) => account.id === accountId);
  const existing = state.accounts[index];
  if (existing === undefined) {
    return { ok: false, error: paperErrors.accountNotFound() };
  }
  const draft = cloneState(state);
  const trimmedName = patch.name?.trim();
  const updated: PaperAccount = {
    ...existing,
    revision: existing.revision + 1,
    name: trimmedName !== undefined && trimmedName.length > 0 ? trimmedName : existing.name,
    settings:
      patch.settings !== undefined
        ? cloneSettings(patch.settings)
        : cloneSettings(existing.settings),
  };
  draft.accounts[index] = updated;
  return { ok: true, state: draft, events: [], value: updated };
}

export type ResetAccountOptions = {
  readonly accountId?: EntityId | undefined;
  readonly currency?: PaperCurrency | undefined;
  readonly initialBalance?: number | undefined;
  readonly settings?: PaperAccountSettings | undefined;
};

/**
 * Resets an account (defaults to the selected account) to a fresh balance and clears all of its
 * orders, fills, positions, order events, closed trades and journal entries
 * (`PaperTradingEngine::reset_account`).
 */
export function reset(
  state: PaperEngineState,
  ctx: PaperEngineContext,
  options?: ResetAccountOptions,
): EngineResult {
  const targetId = options?.accountId ?? state.selectedAccountId;
  if (targetId === undefined) {
    return { ok: false, error: paperErrors.accountNotFound() };
  }
  const index = state.accounts.findIndex((account) => account.id === targetId);
  const existing = state.accounts[index];
  if (existing === undefined) {
    return { ok: false, error: paperErrors.accountNotFound() };
  }
  const initialBalance = options?.initialBalance ?? existing.initialBalance;
  if (!Number.isFinite(initialBalance) || initialBalance <= 0) {
    return {
      ok: false,
      error: paperErrors.invalidQuantity('Initial balance must be greater than zero.'),
    };
  }
  const currency = options?.currency ?? existing.currency;
  const settings = cloneSettings(options?.settings ?? existing.settings);
  const draft = cloneState(state);
  const events: PaperEngineEvent[] = [];

  draft.accounts[index] = {
    id: targetId,
    revision: existing.revision + 1,
    name: existing.name,
    currency,
    initialBalance,
    cashBalance: initialBalance,
    realizedPnl: 0,
    settings,
    createdAt: ctx.now,
  };
  draft.orders = draft.orders.filter((order) => order.accountId !== targetId);
  draft.fills = draft.fills.filter((fill) => fill.accountId !== targetId);
  draft.positions = draft.positions.filter((position) => position.accountId !== targetId);
  draft.orderEvents = draft.orderEvents.filter((event) => event.accountId !== targetId);
  draft.closedTrades = draft.closedTrades.filter((trade) => trade.accountId !== targetId);
  draft.journal = draft.journal.filter((entry) => entry.accountId !== targetId);
  appendJournal(
    draft,
    events,
    targetId,
    `PAPER account reset to ${plainNumber(initialBalance)} ${currencyLabel(currency)}`,
    ctx,
  );
  return { ok: true, state: draft, events, value: undefined };
}

/** Deletes an account and all records belonging to it (`PaperTradingEngine::delete_account`). */
export function deleteAccount(state: PaperEngineState, accountId: EntityId): EngineResult {
  if (!state.accounts.some((account) => account.id === accountId)) {
    return { ok: false, error: paperErrors.accountNotFound() };
  }
  const draft = cloneState(state);
  draft.accounts = draft.accounts.filter((account) => account.id !== accountId);
  draft.orders = draft.orders.filter((order) => order.accountId !== accountId);
  draft.fills = draft.fills.filter((fill) => fill.accountId !== accountId);
  draft.positions = draft.positions.filter((position) => position.accountId !== accountId);
  draft.orderEvents = draft.orderEvents.filter((event) => event.accountId !== accountId);
  draft.closedTrades = draft.closedTrades.filter((trade) => trade.accountId !== accountId);
  draft.journal = draft.journal.filter((entry) => entry.accountId !== accountId);
  if (draft.selectedAccountId === accountId) {
    draft.selectedAccountId = draft.accounts[0]?.id;
  }
  return { ok: true, state: draft, events: [], value: undefined };
}

// MARK: Public order and quote operations

/**
 * Validates, submits, accepts and evaluates a new entry order (`PaperTradingEngine::submit`).
 * Returns `{ ok: true, state, events, value: orderId }` when accepted (working or filled), or
 * `{ ok: false, error, state?, events? }` on validation or acceptance failure. Acceptance failures
 * include the candidate `state` and `events` with the rejected audit row. The request names its
 * account and instrument, which the server resolves from the route and the market
 * (`toEngineOrderRequest`), so an order never lands on whichever account happens to be selected.
 */
export function placeOrder(
  state: PaperEngineState,
  resolved: EngineOrderRequest,
  ctx: PaperEngineContext,
): EngineResult<EntityId> {
  const account = findAccount(state, resolved.accountId);
  if (account === undefined) {
    return { ok: false, error: paperErrors.accountNotFound() };
  }
  const validationError = validateOrderRequest(resolved, account);
  if (validationError !== undefined) {
    return { ok: false, error: validationError };
  }

  const draft = cloneState(state);
  const events: PaperEngineEvent[] = [];
  const id = ctx.nextId();
  const usesLimit = resolved.type === 'limit' || resolved.type === 'stop_limit';
  const usesStop = resolved.type === 'stop' || resolved.type === 'stop_limit';
  let order: PaperOrder = {
    id,
    accountId: resolved.accountId,
    instrument: resolved.instrument,
    side: resolved.side,
    type: resolved.type,
    quantity: resolved.quantity,
    filledQuantity: 0,
    ...(usesLimit && resolved.limitPrice !== undefined ? { limitPrice: resolved.limitPrice } : {}),
    ...(usesStop && resolved.stopPrice !== undefined ? { stopPrice: resolved.stopPrice } : {}),
    timeInForce: resolved.timeInForce,
    status: 'pending_submission',
    role: 'entry',
    stopTriggered: false,
    reservedMargin: 0,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  };
  draft.orders.push(order);
  appendOrderEvent(
    draft,
    events,
    order,
    'placed',
    `${sideLabel(resolved.side)} ${plainNumber(resolved.quantity)} ${resolved.instrument.symbol} ${orderTypeLabel(resolved.type)} order submitted`,
    ctx,
  );

  const reject = (error: PaperTradingError): EngineResult<EntityId> => {
    const rejected: PaperOrder = {
      ...order,
      status: 'rejected',
      rejectionReason: error.message,
      reservedMargin: 0,
      updatedAt: ctx.now,
    };
    replaceOrder(draft, rejected);
    appendOrderEvent(draft, events, rejected, 'rejected', error.message, ctx);
    cancelPendingBrackets(draft, events, id, BRACKETS_CANCELED_WITH_ENTRY, ctx);
    return { ok: false, error, state: draft, events };
  };

  const funds = fundsNeeded(draft, order, account);
  if (!funds.ok) {
    return reject(funds.error);
  }
  const available = availableExcluding(draft, account.id, order.id);
  if (funds.needed > available) {
    return reject(paperErrors.insufficientFunds(funds.needed, available));
  }

  order = {
    ...order,
    reservedMargin: funds.margin,
    status: 'working',
    updatedAt: ctx.now,
  };
  replaceOrder(draft, order);
  appendOrderEvent(draft, events, order, 'accepted', 'PAPER order accepted', ctx);

  appendPendingBrackets(draft, events, order, resolved.takeProfit, resolved.stopLoss, ctx);

  const evalError = evaluateOrder(draft, events, order.id, ctx);
  if (evalError !== undefined) {
    return reject(evalError);
  }
  return { ok: true, state: draft, events, value: id };
}

/** Cancels a working order (`PaperTradingEngine::cancel`). */
export function cancelOrder(
  state: PaperEngineState,
  orderId: EntityId,
  ctx: PaperEngineContext,
): EngineResult {
  const existing = state.orders.find((candidate) => candidate.id === orderId);
  if (existing === undefined) {
    return { ok: false, error: paperErrors.orderNotFound() };
  }
  if (!isOrderWorking(existing.status)) {
    return { ok: false, error: paperErrors.invalidTransition() };
  }
  const draft = cloneState(state);
  const events: PaperEngineEvent[] = [];
  const canceled: PaperOrder = {
    ...existing,
    status: 'canceled',
    reservedMargin: 0,
    updatedAt: ctx.now,
  };
  replaceOrder(draft, canceled);
  appendOrderEvent(draft, events, canceled, 'canceled', 'PAPER order canceled', ctx);
  cancelPendingBrackets(draft, events, orderId, BRACKETS_CANCELED_WITH_ENTRY, ctx);
  return { ok: true, state: draft, events, value: undefined };
}

/** Modifies quantity, limit price, and/or stop price of a working order (`PaperTradingEngine::modify`). */
export function modifyOrder(
  state: PaperEngineState,
  orderId: EntityId,
  changes: PaperOrderChanges,
  ctx: PaperEngineContext,
): EngineResult {
  const existing = state.orders.find((candidate) => candidate.id === orderId);
  if (existing === undefined) {
    return { ok: false, error: paperErrors.orderNotFound() };
  }
  if (!isOrderWorking(existing.status)) {
    return { ok: false, error: paperErrors.invalidTransition() };
  }

  let updated: PaperOrder = { ...existing };
  if (changes.quantity !== undefined) {
    if (
      !Number.isFinite(changes.quantity) ||
      changes.quantity < updated.filledQuantity ||
      changes.quantity <= 0
    ) {
      return {
        ok: false,
        error: paperErrors.invalidQuantity('Quantity cannot be below the already-filled quantity.'),
      };
    }
    const stepErr = validateStep(changes.quantity, updated.instrument.quantityIncrement, false);
    if (stepErr !== undefined) {
      return { ok: false, error: stepErr };
    }
    updated = { ...updated, quantity: changes.quantity };
  }
  // DegenView stores whatever price it is given, but a protocol `PaperOrder` carries only the
  // prices its type uses: a limit on a stop order would make the order unreadable on the wire.
  if (
    changes.limitPrice !== undefined &&
    updated.type !== 'limit' &&
    updated.type !== 'stop_limit'
  ) {
    return { ok: false, error: paperErrors.invalidPrice('This order type takes no limit price.') };
  }
  if (changes.stopPrice !== undefined && updated.type !== 'stop' && updated.type !== 'stop_limit') {
    return { ok: false, error: paperErrors.invalidPrice('This order type takes no stop price.') };
  }
  if (changes.limitPrice !== undefined) {
    const priceErr = validatePrice(changes.limitPrice, updated.instrument);
    if (priceErr !== undefined) {
      return { ok: false, error: priceErr };
    }
    updated = { ...updated, limitPrice: changes.limitPrice };
  }
  if (changes.stopPrice !== undefined) {
    const priceErr = validatePrice(changes.stopPrice, updated.instrument);
    if (priceErr !== undefined) {
      return { ok: false, error: priceErr };
    }
    updated = { ...updated, stopPrice: changes.stopPrice };
  }

  const account = findAccount(state, updated.accountId);
  if (account === undefined) {
    return { ok: false, error: paperErrors.accountNotFound() };
  }
  const funds = fundsNeeded(state, updated, account);
  if (!funds.ok) {
    return { ok: false, error: funds.error };
  }
  const available = availableExcluding(state, account.id, updated.id);
  if (funds.needed > available) {
    return { ok: false, error: paperErrors.insufficientFunds(funds.needed, available) };
  }

  const draft = cloneState(state);
  const events: PaperEngineEvent[] = [];
  updated = { ...updated, reservedMargin: funds.margin, updatedAt: ctx.now };
  replaceOrder(draft, updated);
  appendOrderEvent(draft, events, updated, 'modified', 'PAPER order modified', ctx);
  resizePendingBrackets(draft, events, updated, ctx);

  const evalError = evaluateOrder(draft, events, updated.id, ctx);
  if (evalError !== undefined) {
    if (evalError.kind === 'insufficient_funds') {
      rejectWorking(draft, events, updated.id, evalError, ctx);
    }
    return { ok: false, error: evalError, state: draft, events };
  }
  return { ok: true, state: draft, events, value: undefined };
}

export type OnQuoteOptions = {
  /** Accounts whose orders should not be evaluated on this quote (`process_except`). */
  readonly skipAccountIds?: ReadonlySet<EntityId> | undefined;
};

/**
 * Feeds a live `PaperQuote` and evaluates every working order on that instrument
 * (`PaperTradingEngine::process_except`).
 */
export function processQuote(
  state: PaperEngineState,
  quote: PaperQuote,
  ctx: PaperEngineContext,
  options?: OnQuoteOptions,
): EngineResult {
  const previous = state.quotes[quote.instrumentKey];
  if (previous !== undefined && quote.timestamp < previous.timestamp) {
    return { ok: true, state, events: [], value: undefined };
  }
  const draft = cloneState(state);
  const events: PaperEngineEvent[] = [];
  const key = quote.instrumentKey;
  draft.quotes[key] = { ...quote };

  const skip = options?.skipAccountIds;
  // A position of less than one step is float error an older build left behind (docs/values.md,
  // V1.5). No order can close it, so the next price on its market takes it off the books.
  for (let index = draft.positions.length - 1; index >= 0; index -= 1) {
    const position = draft.positions[index];
    if (
      position !== undefined &&
      instrumentKey(position.instrument.market) === key &&
      !(skip?.has(position.accountId) ?? false) &&
      onGrid(position.signedQuantity, position.instrument.quantityIncrement) === 0
    ) {
      draft.positions.splice(index, 1);
    }
  }
  const workingIds = draft.orders
    .filter(
      (order) =>
        instrumentKey(order.instrument.market) === key &&
        isOrderWorking(order.status) &&
        !(skip?.has(order.accountId) ?? false),
    )
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((order) => order.id);

  // One order's failure must not leave the rest of the quote's orders unevaluated.
  let firstError: PaperTradingError | undefined;
  for (const id of workingIds) {
    const err = evaluateOrder(draft, events, id, ctx);
    if (err === undefined) {
      continue;
    }
    if (err.kind === 'insufficient_funds') {
      // Reserved at a better price than it filled at (a gap through a stop, slippage, a
      // commission): the order is refused, not filled into a deficit.
      rejectWorking(draft, events, id, err, ctx);
    } else if (firstError === undefined) {
      firstError = err;
    }
  }
  if (firstError !== undefined) {
    return { ok: false, error: firstError, state: draft, events };
  }
  return { ok: true, state: draft, events, value: undefined };
}

/**
 * Feeds a live price or bid/ask quote for `market` and evaluates working orders on it.
 * Accepts a `MarketRef` or preformatted instrument key string, and either a single numeric price or
 * a `{ bid, ask, last, timestamp, isMarketOpen }` object.
 */
export function onQuote(
  state: PaperEngineState,
  market: MarketRef | string,
  price: PaperQuoteInput,
  ctx: PaperEngineContext,
  options?: OnQuoteOptions,
): EngineResult {
  const key = typeof market === 'string' ? market : instrumentKey(market);
  const quote: PaperQuote =
    typeof price === 'number'
      ? {
          instrumentKey: key,
          last: price,
          timestamp: ctx.now,
          isMarketOpen: true,
        }
      : {
          instrumentKey: key,
          bid: price.bid,
          ask: price.ask,
          last: price.last,
          timestamp: price.timestamp ?? ctx.now,
          isMarketOpen: price.isMarketOpen ?? true,
        };
  return processQuote(state, quote, ctx, options);
}

/**
 * Places a market order against an open position: 1x its size to close it, or 2x to reverse it
 * (`PaperHost::market_against_position`).
 */
export function closePosition(
  state: PaperEngineState,
  accountId: EntityId,
  market: MarketRef | string,
  reverse: boolean,
  ctx: PaperEngineContext,
): EngineResult<EntityId> {
  const key = typeof market === 'string' ? market : instrumentKey(market);
  const position = state.positions.find(
    (candidate) =>
      candidate.accountId === accountId && instrumentKey(candidate.instrument.market) === key,
  );
  if (position === undefined) {
    return { ok: false, error: paperErrors.unsupportedSymbol() };
  }
  const side: PaperOrderSide = position.signedQuantity > 0 ? 'sell' : 'buy';
  const quantity = positionQuantity(position) * (reverse ? 2 : 1);
  return placeOrder(
    state,
    {
      accountId,
      instrument: position.instrument,
      side,
      type: 'market',
      quantity,
      timeInForce: 'good_til_canceled',
    },
    ctx,
  );
}
