// Ported from DegenView src/model/paper/mod.rs (GPL-3.0-only).
// Paper trading internal engine state, domain errors, helpers and conversions to and from
// @md/protocol/paper shapes.

import {
  type EntityId,
  type EpochMs,
  type MarketRef,
  SOURCE_DISPLAY_NAMES,
  type SourceId,
} from '@md/protocol/base';
import type { ErrorCode } from '@md/protocol/errors';
import { isPredictionSource, type Quote } from '@md/protocol/market';
import {
  OPEN_ORDER_STATUSES,
  PAPER_SETTINGS_DEFAULTS,
  type PaperAccount,
  type PaperAccountList,
  type PaperAccountMetrics,
  type PaperAccountSettings,
  type PaperAccountState,
  type PaperAssetClass,
  type PaperClosedTrade,
  type PaperCommission,
  type PaperCurrency,
  type PaperFill,
  type PaperFillPriceSource,
  type PaperInstrument,
  type PaperLeverage,
  type PaperOrder,
  type PaperOrderChanges,
  type PaperOrderRole,
  type PaperOrderSide,
  type PaperOrderStatus,
  type PaperOrderType,
  type PaperPosition,
  type PaperTimeInForce,
  type PaperOrderRequest as ProtocolOrderRequest,
} from '@md/protocol/paper';
import { fixed, plainNumber } from '../../format/index.ts';

export type {
  PaperAccount,
  PaperAccountList,
  PaperAccountMetrics,
  PaperAccountSettings,
  PaperAccountState,
  PaperAssetClass,
  PaperClosedTrade,
  PaperCommission,
  PaperCurrency,
  PaperFill,
  PaperFillPriceSource,
  PaperInstrument,
  PaperLeverage,
  PaperOrder,
  PaperOrderChanges,
  PaperOrderRole,
  PaperOrderSide,
  PaperOrderStatus,
  PaperOrderType,
  PaperPosition,
  PaperTimeInForce,
  ProtocolOrderRequest,
};

/** Default starting balance of a new paper account (DegenView's `PaperAccount::new`). */
export const DEFAULT_INITIAL_BALANCE = 100_000;

/** Default maximum age of a quote for market-order fills, in milliseconds (30 s). */
export const DEFAULT_QUOTE_MAX_AGE_MS = 30_000;

/**
 * Counter ids stay below this threshold (`1 << 24`), matching DegenView's `ids::LEGACY_LIMIT` so
 * locally minted ids never collide with tagged ids synced from another device.
 */
export const LEGACY_ID_LIMIT = 1 << 24;

/**
 * Tagged ids from another device start here (`1 << 55`), matching DegenView's `ids::GLOBAL_BASE`.
 * Stored as `bigint` because `1 << 55` exceeds 32-bit bitwise shifts and `Number.MAX_SAFE_INTEGER`.
 */
export const GLOBAL_ID_BASE = 1n << 55n;

/** Direction of an open or closed position (`PaperPositionSide`). */
export type PaperPositionSide = 'long' | 'short';

/** Audit lifecycle events emitted for an order (`PaperOrderEventKind`). */
export type PaperOrderEventKind =
  | 'placed'
  | 'accepted'
  | 'partially_filled'
  | 'filled'
  | 'modified'
  | 'canceled'
  | 'rejected'
  | 'expired';

/**
 * Internal position stored in engine state (`PaperPosition` in DegenView).
 * Differs from `@md/protocol/paper`'s `PaperPosition` by omitting transient `markPrice` and
 * `unrealizedPnl`, which are computed dynamically against current quotes at the protocol edge.
 */
export type EnginePosition = {
  readonly accountId: EntityId;
  readonly instrument: PaperInstrument;
  readonly signedQuantity: number;
  readonly averageEntryPrice: number;
  readonly realizedGrossPnl: number;
  readonly commissions: number;
  readonly openedAt: EpochMs;
  readonly updatedAt: EpochMs;
};

/** Live executable quote for an instrument (`PaperQuote`). */
export type PaperQuote = {
  readonly instrumentKey: string;
  readonly bid?: number | undefined;
  readonly ask?: number | undefined;
  readonly last?: number | undefined;
  readonly timestamp: EpochMs;
  readonly isMarketOpen: boolean;
};

/** Price argument accepted by `onQuote`: either a single last price or a full bid/ask/last quote. */
export type PaperQuoteInput =
  | number
  | {
      readonly bid?: number | undefined;
      readonly ask?: number | undefined;
      readonly last?: number | undefined;
      readonly timestamp?: EpochMs | undefined;
      readonly isMarketOpen?: boolean | undefined;
    };

/** One order lifecycle audit row (`PaperOrderEvent`). */
export type PaperOrderEvent = {
  readonly id: EntityId;
  readonly orderId: EntityId;
  readonly accountId: EntityId;
  readonly kind: PaperOrderEventKind;
  readonly timestamp: EpochMs;
  readonly message: string;
  readonly order: PaperOrder;
};

/** One human-readable audit journal line (`PaperJournalEntry`). */
export type PaperJournalEntry = {
  readonly id: EntityId;
  readonly accountId: EntityId;
  readonly timestamp: EpochMs;
  readonly message: string;
};

/**
 * Complete pure state of the paper trading engine (`PaperTradingSnapshot`).
 * Persisted as a candidate snapshot by the server before publishing.
 */
export type PaperEngineState = {
  readonly accounts: readonly PaperAccount[];
  readonly selectedAccountId?: EntityId | undefined;
  readonly orders: readonly PaperOrder[];
  readonly fills: readonly PaperFill[];
  readonly positions: readonly EnginePosition[];
  readonly orderEvents: readonly PaperOrderEvent[];
  readonly closedTrades: readonly PaperClosedTrade[];
  readonly journal: readonly PaperJournalEntry[];
  readonly quotes: Readonly<Record<string, PaperQuote>>;
};

/**
 * Fully resolved order request consumed by the engine (`PaperOrderRequest` in DegenView).
 * Differs from `@md/protocol/paper`'s `PaperOrderRequest`, which carries only `market` because the
 * server resolves `accountId` from the route params and `instrument` from the market catalog.
 */
export type EngineOrderRequest = {
  readonly accountId: EntityId;
  readonly instrument: PaperInstrument;
  readonly side: PaperOrderSide;
  readonly type: PaperOrderType;
  readonly quantity: number;
  readonly limitPrice?: number | undefined;
  readonly stopPrice?: number | undefined;
  readonly timeInForce: PaperTimeInForce;
  readonly takeProfit?: number | undefined;
  readonly stopLoss?: number | undefined;
};

/** Injected clock and id generator for pure engine transitions. */
export type PaperEngineContext = {
  readonly now: EpochMs;
  readonly nextId: () => EntityId;
  /** Maximum quote age before market orders fail with `stale_market_data`. Defaults to 30_000 ms. */
  readonly quoteMaxAgeMs?: number | undefined;
};

/** Domain events produced by a single engine transition. */
export type PaperEngineEvent =
  | { readonly type: 'order_event'; readonly event: PaperOrderEvent }
  | { readonly type: 'fill'; readonly fill: PaperFill }
  | { readonly type: 'closed_trade'; readonly trade: PaperClosedTrade }
  | { readonly type: 'journal'; readonly entry: PaperJournalEntry };

/** Domain errors returned by the paper trading engine (`PaperTradingError`). */
export type PaperTradingError =
  | { readonly kind: 'account_not_found'; readonly message: string }
  | { readonly kind: 'order_not_found'; readonly message: string }
  | { readonly kind: 'invalid_transition'; readonly message: string }
  | { readonly kind: 'invalid_quantity'; readonly message: string }
  | { readonly kind: 'invalid_price'; readonly message: string }
  | { readonly kind: 'stale_market_data'; readonly message: string }
  | { readonly kind: 'no_market_data'; readonly message: string }
  | {
      readonly kind: 'unsupported_currency_conversion';
      readonly from: PaperCurrency;
      readonly to: PaperCurrency;
      readonly message: string;
    }
  | {
      readonly kind: 'insufficient_funds';
      readonly required: number;
      readonly available: number;
      readonly message: string;
    }
  | { readonly kind: 'unsupported_symbol'; readonly message: string };

/** Result of a pure engine operation. */
export type EngineResult<T = undefined> =
  | {
      readonly ok: true;
      readonly state: PaperEngineState;
      readonly events: readonly PaperEngineEvent[];
      readonly value: T;
    }
  | {
      readonly ok: false;
      readonly error: PaperTradingError;
      /**
       * Candidate state when a domain refusal still recorded an audit trail (for example an order
       * rejected on acceptance for insufficient funds or missing/stale quote). Absent when the
       * state is unchanged.
       */
      readonly state?: PaperEngineState | undefined;
      readonly events?: readonly PaperEngineEvent[] | undefined;
    };

// MARK: Numbers in messages

export { plainNumber };

// MARK: Error constructors and mapping

export const paperErrors = {
  accountNotFound(): PaperTradingError {
    return { kind: 'account_not_found', message: 'Paper account not found.' };
  },
  orderNotFound(): PaperTradingError {
    return { kind: 'order_not_found', message: 'Paper order not found.' };
  },
  invalidTransition(): PaperTradingError {
    return { kind: 'invalid_transition', message: 'The order can no longer be changed.' };
  },
  invalidQuantity(message: string): PaperTradingError {
    return { kind: 'invalid_quantity', message };
  },
  invalidPrice(message: string): PaperTradingError {
    return { kind: 'invalid_price', message };
  },
  staleMarketData(): PaperTradingError {
    return {
      kind: 'stale_market_data',
      message: 'Order cannot be simulated reliably because market data is stale.',
    };
  },
  noMarketData(): PaperTradingError {
    return { kind: 'no_market_data', message: 'No executable market price is available.' };
  },
  unsupportedCurrencyConversion(from: PaperCurrency, to: PaperCurrency): PaperTradingError {
    return {
      kind: 'unsupported_currency_conversion',
      from,
      to,
      message: `FX conversion from ${from.toUpperCase()} to ${to.toUpperCase()} is unavailable.`,
    };
  },
  insufficientFunds(required: number, available: number): PaperTradingError {
    return {
      kind: 'insufficient_funds',
      required,
      available,
      message: `Order rejected: insufficient available funds. Required margin: ${fixed(required, 2)}; available funds: ${fixed(available, 2)}.`,
    };
  },
  unsupportedSymbol(): PaperTradingError {
    return {
      kind: 'unsupported_symbol',
      message: 'This symbol is not supported by Paper Trading.',
    };
  },
} as const;

/** Maps a domain `PaperTradingError` to its closed `@md/protocol/errors` wire code. */
export function paperErrorToProtocolCode(error: PaperTradingError): ErrorCode {
  switch (error.kind) {
    case 'account_not_found':
    case 'order_not_found':
      return 'not_found';
    case 'invalid_transition':
      return 'paper_order_not_modifiable';
    case 'invalid_quantity':
      return 'paper_invalid_quantity';
    case 'invalid_price':
      return 'paper_invalid_price';
    case 'stale_market_data':
      return 'paper_stale_market_data';
    case 'no_market_data':
      return 'paper_no_market_data';
    case 'unsupported_currency_conversion':
      return 'paper_unsupported_currency';
    case 'insufficient_funds':
      return 'paper_insufficient_funds';
    case 'unsupported_symbol':
      return 'paper_unsupported_market';
  }
}

// MARK: Domain helpers (from DegenView mod.rs)

/** Stable source-qualified key `"<sourceDisplayName>:<symbol>"` (DegenView's `PaperInstrument.key`). */
export function instrumentKey(market: MarketRef): string {
  return `${SOURCE_DISPLAY_NAMES[market.source]}:${market.symbol}`;
}

/** Builds a `PaperInstrument` for a charted market with per-source tick and quantity defaults (`PaperInstrument::chart`). */
export function createChartInstrument(
  symbol: string,
  displayName: string,
  source: SourceId,
): PaperInstrument {
  const assetClass: PaperAssetClass =
    source === 'alpaca' ? 'stock' : isPredictionSource(source) ? 'prediction' : 'crypto';
  const tickSize = source === 'polymarket' ? 0.001 : source === 'kalshi' ? 0.01 : 0.000_000_01;
  const minimumQuantity = source === 'alpaca' ? 1.0 : 0.000_000_01;
  const quantityIncrement = source === 'alpaca' ? 1.0 : 0.000_000_01;
  return {
    market: { source, symbol },
    symbol,
    name: displayName,
    assetClass,
    quoteCurrency: 'usd',
    tickSize,
    minimumQuantity,
    quantityIncrement,
    contractMultiplier: 1.0,
    pointValue: 1.0,
  };
}

/** Whether an order is live in the book (`PaperOrderStatus::is_working`). */
export function isOrderWorking(status: PaperOrderStatus): boolean {
  return status === 'working' || status === 'partially_filled';
}

/** Unfilled quantity left on an order (`PaperOrder::remaining_quantity`). */
export function remainingQuantity(order: Pick<PaperOrder, 'quantity' | 'filledQuantity'>): number {
  return Math.max(0, order.quantity - order.filledQuantity);
}

/** Direction of a position (`PaperPosition::side`). */
export function positionSide(position: Pick<EnginePosition, 'signedQuantity'>): PaperPositionSide {
  return position.signedQuantity >= 0 ? 'long' : 'short';
}

/** Absolute size of a position (`PaperPosition::quantity`). */
export function positionQuantity(position: Pick<EnginePosition, 'signedQuantity'>): number {
  return Math.abs(position.signedQuantity);
}

/** Leverage multiple for an asset class (`PaperLeverageConfiguration::leverage`). */
export function leverageForAssetClass(
  leverage: PaperLeverage,
  assetClass: PaperAssetClass,
): number {
  switch (assetClass) {
    case 'stock':
      return leverage.stocks;
    case 'crypto':
      return leverage.crypto;
    case 'forex':
      return leverage.forex;
    case 'futures':
      return leverage.futures;
    case 'prediction':
      return leverage.prediction;
  }
}

/** Net P&L of a closed trade (`PaperClosedTrade::net_pnl`). */
export function closedTradeNetPnl(
  trade: Pick<PaperClosedTrade, 'grossPnl' | 'commission'>,
): number {
  return trade.grossPnl - trade.commission;
}

/** The price a side executes at on a quote, and which source produced it (`PaperQuote::executable_price`). */
export function executablePrice(
  quote: PaperQuote,
  side: PaperOrderSide,
): { readonly price: number; readonly source: PaperFillPriceSource } | undefined {
  if (side === 'buy' && quote.ask !== undefined) {
    return { price: quote.ask, source: 'bid_ask' };
  }
  if (side === 'sell' && quote.bid !== undefined) {
    return { price: quote.bid, source: 'bid_ask' };
  }
  if (quote.last !== undefined) {
    return { price: quote.last, source: 'last_price_fallback' };
  }
  return undefined;
}

/** The price a position would liquidate at right now: bid for long, ask for short, else last. */
export function positionMarkPrice(
  position: Pick<EnginePosition, 'instrument' | 'signedQuantity'>,
  quotes: Readonly<Record<string, PaperQuote>>,
): number | undefined {
  const quote = quotes[instrumentKey(position.instrument.market)];
  if (quote === undefined) {
    return undefined;
  }
  return position.signedQuantity >= 0 ? (quote.bid ?? quote.last) : (quote.ask ?? quote.last);
}

/** Unrealised P&L of a position against current quotes. */
export function positionUnrealizedPnl(
  position: Pick<EnginePosition, 'instrument' | 'signedQuantity' | 'averageEntryPrice'>,
  quotes: Readonly<Record<string, PaperQuote>>,
): number {
  const liquidation = positionMarkPrice(position, quotes);
  if (liquidation === undefined) {
    return 0;
  }
  const difference =
    position.signedQuantity >= 0
      ? liquidation - position.averageEntryPrice
      : position.averageEntryPrice - liquidation;
  return difference * Math.abs(position.signedQuantity) * position.instrument.pointValue;
}

/** Creates an empty engine state (`PaperTradingSnapshot::default`). */
export function createEmptyState(): PaperEngineState {
  return {
    accounts: [],
    selectedAccountId: undefined,
    orders: [],
    fills: [],
    positions: [],
    orderEvents: [],
    closedTrades: [],
    journal: [],
    quotes: {},
  };
}

/** Creates a default `PaperAccount` (`PaperAccount::new`). */
export function createDefaultAccount(
  id: EntityId,
  name: string,
  createdAt: EpochMs,
  revision = 0,
): PaperAccount {
  return {
    id,
    revision,
    name,
    currency: 'usd',
    initialBalance: DEFAULT_INITIAL_BALANCE,
    cashBalance: DEFAULT_INITIAL_BALANCE,
    realizedPnl: 0,
    settings: {
      ...PAPER_SETTINGS_DEFAULTS,
      commission: { ...PAPER_SETTINGS_DEFAULTS.commission },
      leverage: { ...PAPER_SETTINGS_DEFAULTS.leverage },
    },
    createdAt,
  };
}

/**
 * Decodes a snapshot this engine persisted, defaulting any missing collections so older rows decode
 * cleanly (`PaperTradingSnapshot` with `#[serde(default)]`). The records inside are trusted as the
 * engine wrote them; a DegenView (snake_case) snapshot is not this shape.
 */
export function decodeSnapshot(raw: unknown): PaperEngineState {
  if (typeof raw !== 'object' || raw === null) {
    return createEmptyState();
  }
  const record = raw as Record<string, unknown>;
  return {
    accounts: Array.isArray(record.accounts) ? (record.accounts as PaperAccount[]) : [],
    selectedAccountId:
      typeof record.selectedAccountId === 'string' ? record.selectedAccountId : undefined,
    orders: Array.isArray(record.orders) ? (record.orders as PaperOrder[]) : [],
    fills: Array.isArray(record.fills) ? (record.fills as PaperFill[]) : [],
    positions: Array.isArray(record.positions) ? (record.positions as EnginePosition[]) : [],
    orderEvents: Array.isArray(record.orderEvents) ? (record.orderEvents as PaperOrderEvent[]) : [],
    closedTrades: Array.isArray(record.closedTrades)
      ? (record.closedTrades as PaperClosedTrade[])
      : [],
    journal: Array.isArray(record.journal) ? (record.journal as PaperJournalEntry[]) : [],
    quotes:
      typeof record.quotes === 'object' && record.quotes !== null && !Array.isArray(record.quotes)
        ? (record.quotes as Record<string, PaperQuote>)
        : {},
  };
}

/**
 * Builds a sequential numeric-string id generator from an existing state, scanning local ids
 * below `LEGACY_ID_LIMIT` and ignoring tagged ids at or above `LEGACY_ID_LIMIT` (matching
 * `PaperTradingEngine::new` in DegenView).
 */
export function createSequentialIdGenerator(state?: PaperEngineState): () => EntityId {
  const limit = BigInt(LEGACY_ID_LIMIT);
  let maxLocal = 0n;
  if (state !== undefined) {
    const allIds: readonly EntityId[] = [
      ...state.accounts.map((account) => account.id),
      ...state.orders.map((order) => order.id),
      ...state.fills.map((fill) => fill.id),
      ...state.orderEvents.map((event) => event.id),
      ...state.closedTrades.map((trade) => trade.id),
      ...state.journal.map((entry) => entry.id),
    ];
    for (const id of allIds) {
      if (/^\d+$/.test(id)) {
        const parsed = BigInt(id);
        if (parsed < limit && parsed > maxLocal) {
          maxLocal = parsed;
        }
      }
    }
  }
  let next = maxLocal + 1n;
  return (): EntityId => {
    const minted = next;
    next += 1n;
    return minted.toString();
  };
}

// MARK: Protocol edge conversions

/** Converts a protocol `PaperOrderRequest` + resolved account & instrument to an `EngineOrderRequest`. */
export function toEngineOrderRequest(
  accountId: EntityId,
  request: ProtocolOrderRequest,
  instrument: PaperInstrument,
): EngineOrderRequest {
  return {
    accountId,
    instrument,
    side: request.side,
    type: request.type,
    quantity: request.quantity,
    limitPrice: request.limitPrice,
    stopPrice: request.stopPrice,
    timeInForce: request.timeInForce,
    takeProfit: request.takeProfit,
    stopLoss: request.stopLoss,
  };
}

/**
 * Converts a `@md/protocol/market` `Quote` to an engine `PaperQuote`.
 * Watchlist quotes carry only `last` (no bid/ask), and `market_closed` maps to `isMarketOpen: false`.
 * A quote without a price (`unavailable`, `unsupported`) gives nothing: fed to the engine it would
 * replace the last priced quote, so open positions would lose their mark until the next price.
 */
export function fromProtocolQuote(quote: Quote, fallbackNow: EpochMs): PaperQuote | undefined {
  if (quote.last === undefined) {
    return undefined;
  }
  return {
    instrumentKey: instrumentKey(quote.market),
    last: quote.last,
    timestamp: quote.time ?? fallbackNow,
    isMarketOpen: quote.freshness !== 'market_closed',
  };
}

/** Projects an internal `EnginePosition` onto the `@md/protocol/paper` `PaperPosition` shape. */
export function toProtocolPosition(
  position: EnginePosition,
  quotes: Readonly<Record<string, PaperQuote>>,
): PaperPosition {
  const mark = positionMarkPrice(position, quotes);
  const base: PaperPosition = {
    accountId: position.accountId,
    instrument: position.instrument,
    signedQuantity: position.signedQuantity,
    averageEntryPrice: position.averageEntryPrice,
    realizedGrossPnl: position.realizedGrossPnl,
    commissions: position.commissions,
    openedAt: position.openedAt,
    updatedAt: position.updatedAt,
  };
  if (mark !== undefined && Number.isFinite(mark) && mark > 0) {
    return {
      ...base,
      markPrice: mark,
      unrealizedPnl: positionUnrealizedPnl(position, quotes),
    };
  }
  return base;
}

/** Strips transient valuation fields from a protocol `PaperPosition` to restore `EnginePosition`. */
export function fromProtocolPosition(position: PaperPosition): EnginePosition {
  return {
    accountId: position.accountId,
    instrument: position.instrument,
    signedQuantity: position.signedQuantity,
    averageEntryPrice: position.averageEntryPrice,
    realizedGrossPnl: position.realizedGrossPnl,
    commissions: position.commissions,
    openedAt: position.openedAt,
    updatedAt: position.updatedAt,
  };
}

/** Projects the engine state's account directory onto `@md/protocol/paper`'s `PaperAccountList`. */
export function toProtocolAccountList(state: PaperEngineState): PaperAccountList {
  return state.selectedAccountId !== undefined
    ? { accounts: [...state.accounts], selectedId: state.selectedAccountId }
    : { accounts: [...state.accounts] };
}

/** Projects one account's live state onto `@md/protocol/paper`'s `PaperAccountState`. */
export function toProtocolAccountState(
  state: PaperEngineState,
  accountId: EntityId,
  metrics: PaperAccountMetrics,
): PaperAccountState | undefined {
  const account = state.accounts.find((candidate) => candidate.id === accountId);
  if (account === undefined) {
    return undefined;
  }
  const openStatusSet: ReadonlySet<PaperOrderStatus> = new Set(OPEN_ORDER_STATUSES);
  const positions = state.positions
    .filter((position) => position.accountId === accountId)
    .map((position) => toProtocolPosition(position, state.quotes));
  const openOrders = state.orders
    .map((order, index) => ({ order, index }))
    .filter(({ order }) => order.accountId === accountId && openStatusSet.has(order.status))
    .sort((a, b) => b.order.createdAt - a.order.createdAt || b.index - a.index)
    .map(({ order }) => order);
  return {
    account,
    metrics,
    positions,
    openOrders,
  };
}
