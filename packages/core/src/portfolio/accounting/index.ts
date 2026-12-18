// Ported from DegenView src/model/portfolio/accounting.rs (GPL-3.0-only).
// Pure weighted-average portfolio accounting. Static accounting changes only with ledger edits;
// live valuation is applied separately so quote ticks never replay transactions.

import type { EntityId, EpochMs } from '@md/protocol/base';
import type {
  PortfolioAsset,
  PortfolioClosedPosition,
  PortfolioHolding,
  PortfolioTransaction,
} from '@md/protocol/portfolio';
import { marketKey } from '../../market/instrument/index.ts';
import { err, ok, type PortfolioQuote, type PortfolioResult } from '../types/index.ts';

/**
 * Quantities are binary floats, so `0.3 - 0.1 - 0.2` is not zero. A remainder (or shortfall)
 * within this fraction of the position's peak quantity is rounding error, not holdings.
 */
export const RELATIVE_TOLERANCE = 1e-12;

/** Quotes older than five minutes are marked stale. */
export const QUOTE_STALE_MS = 300_000;

/** Accounting state for a single asset during or after transaction replay. */
export interface PositionState {
  readonly asset: PortfolioAsset;
  readonly quantity: number;
  /**
   * The largest quantity held since the position was last flat: the scale that float error
   * in `quantity` is measured against.
   */
  readonly peak: number;
  readonly costBasis: number;
  readonly realizedPnl: number;
}

/** Per-asset accounting state keyed by `marketKey`. */
export type PositionBook = ReadonlyMap<string, PositionState>;

/** Quotes keyed by `marketKey`, accepted as either a `Map` or a plain record. */
export type QuoteBook =
  | ReadonlyMap<string, PortfolioQuote>
  | Readonly<Record<string, PortfolioQuote>>;

/** Open holdings and closed positions produced by valuation. */
export interface ValuedHoldings {
  readonly holdings: PortfolioHolding[];
  readonly closed: PortfolioClosedPosition[];
}

interface MutablePosition {
  asset: PortfolioAsset;
  quantity: number;
  peak: number;
  costBasis: number;
  realizedPnl: number;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function lookupQuote(quotes: QuoteBook, key: string): PortfolioQuote | undefined {
  if (quotes instanceof Map) {
    return quotes.get(key);
  }
  return (quotes as Readonly<Record<string, PortfolioQuote>>)[key];
}

function grow(position: MutablePosition, quantity: number): void {
  position.quantity += quantity;
  position.peak = Math.max(position.peak, position.quantity);
}

/**
 * Remove `quantity` at average cost, returning the disposed basis. Removing everything that
 * is held, give or take float error, closes the position exactly.
 */
function remove(quantity: number, position: MutablePosition): PortfolioResult<number> {
  const tolerance = position.peak * RELATIVE_TOLERANCE;
  if (position.quantity + tolerance < quantity) {
    return err({
      kind: 'insufficient_holdings',
      available: position.quantity,
    });
  }
  if (Math.abs(position.quantity - quantity) <= tolerance) {
    const removedBasis = position.costBasis;
    position.quantity = 0;
    position.costBasis = 0;
    return ok(removedBasis);
  }
  const average = position.costBasis / position.quantity;
  const removedBasis = average * quantity;
  position.quantity -= quantity;
  position.costBasis -= removedBasis;
  return ok(removedBasis);
}

function applyMutable(
  transaction: PortfolioTransaction,
  positions: Map<string, MutablePosition>,
): PortfolioResult<void> {
  const price = transaction.price ?? 0;
  const key = marketKey(transaction.asset.market);
  const existing = positions.get(key);
  const position: MutablePosition = existing ?? {
    asset: transaction.asset,
    quantity: 0,
    peak: 0,
    costBasis: 0,
    realizedPnl: 0,
  };

  switch (transaction.type) {
    case 'buy':
    case 'transfer_in':
    case 'reward':
    case 'staking_reward':
    case 'airdrop':
    case 'mining':
    case 'interest':
      grow(position, transaction.quantity);
      position.costBasis += transaction.quantity * price + transaction.fee;
      break;
    case 'sell': {
      const disposed = remove(transaction.quantity, position);
      if (!disposed.ok) return disposed;
      position.realizedPnl += transaction.quantity * price - transaction.fee - disposed.value;
      break;
    }
    case 'transfer_out': {
      const disposed = remove(transaction.quantity, position);
      if (!disposed.ok) return disposed;
      position.costBasis += transaction.fee;
      break;
    }
    case 'fee': {
      const disposed = remove(transaction.quantity, position);
      if (!disposed.ok) return disposed;
      position.realizedPnl -= disposed.value + transaction.fee;
      break;
    }
    case 'adjustment':
      if (transaction.quantity >= 0) {
        grow(position, transaction.quantity);
        position.costBasis += transaction.quantity * price + transaction.fee;
      }
      break;
  }

  if (position.quantity === 0) {
    position.costBasis = 0;
    position.peak = 0;
  }
  positions.set(key, position);
  return ok(undefined);
}

/**
 * The order a ledger replays in: by `time`, then by `createdAt`. Ids never break a tie (they are
 * opaque); transactions equal on both keep the order they were given in, as the sort is stable,
 * so a caller passes the ledger in the order it was entered.
 */
export function transactionOrder(a: PortfolioTransaction, b: PortfolioTransaction): number {
  if (a.time !== b.time) {
    return a.time < b.time ? -1 : 1;
  }
  if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? -1 : 1;
  }
  return 0;
}

/**
 * Replay an already-ordered sequence of transactions onto an optional starting `PositionBook`.
 * Used both for full replays (starting empty) and suffix replays (starting from a prefix checkpoint).
 */
export function replayOrderedTransactions(
  ordered: readonly PortfolioTransaction[],
  initial?: PositionBook,
): PortfolioResult<PositionBook> {
  const positions = new Map<string, MutablePosition>();
  if (initial !== undefined) {
    for (const [key, state] of initial) {
      positions.set(key, {
        asset: state.asset,
        quantity: state.quantity,
        peak: state.peak,
        costBasis: state.costBasis,
        realizedPnl: state.realizedPnl,
      });
    }
  }
  for (const transaction of ordered) {
    const applied = applyMutable(transaction, positions);
    if (!applied.ok) return applied;
  }
  return ok(positions);
}

/**
 * Replay matching transactions (for `portfolioIds`, optionally capped inclusively at `through`)
 * into static per-asset positions, without pricing them.
 */
export function replayPositions(
  transactions: readonly PortfolioTransaction[],
  portfolioIds: ReadonlySet<EntityId>,
  through?: EpochMs | null,
): PortfolioResult<PositionBook> {
  const ordered = transactions
    .filter(
      (tx) =>
        portfolioIds.has(tx.portfolioId) &&
        (through === undefined || through === null || tx.time <= through),
    )
    .sort(transactionOrder);
  return replayOrderedTransactions(ordered);
}

/**
 * Value a static `PositionBook` at live `quotes` as of `nowMs`, producing open `holdings`
 * (with unrealized P&L, allocations, and staleness flags) and `closed` positions, each in
 * `marketKey` order.
 */
export function valuePositions(
  positions: PositionBook,
  quotes: QuoteBook,
  nowMs: EpochMs,
): ValuedHoldings {
  const open: [string, PositionState][] = [];
  const closed: [string, PortfolioClosedPosition][] = [];
  for (const [key, position] of positions) {
    if (position.quantity !== 0) {
      open.push([key, position]);
    } else {
      closed.push([key, { asset: position.asset, realizedPnl: position.realizedPnl }]);
    }
  }

  // Positions come out of a map: a fixed order keeps every list built from them from
  // reshuffling between frames.
  closed.sort(([a], [b]) => compareStrings(a, b));
  open.sort(([a], [b]) => compareStrings(a, b));

  const unallocated: PortfolioHolding[] = open.map(([key, position]) => {
    const quote = lookupQuote(quotes, key);
    const value = quote !== undefined ? position.quantity * quote.price : undefined;
    const unrealizedPnl = value !== undefined ? value - position.costBasis : undefined;
    return {
      asset: position.asset,
      quantity: position.quantity,
      costBasis: position.costBasis,
      averageCost: position.costBasis / position.quantity,
      realizedPnl: position.realizedPnl,
      price: quote?.price,
      previousDayPrice: quote?.previousDayPrice,
      value,
      unrealizedPnl,
      allocation: 0,
      priceStale: quote === undefined || nowMs - quote.timestamp > QUOTE_STALE_MS,
    };
  });

  let total = 0;
  for (const holding of unallocated) {
    if (holding.value !== undefined) {
      total += holding.value;
    }
  }

  const holdings =
    total !== 0
      ? unallocated.map((holding) => ({
          ...holding,
          allocation: (holding.value ?? 0) / total,
        }))
      : unallocated;

  return { holdings, closed: closed.map(([, position]) => position) };
}

/**
 * Roll transactions up into per-asset holdings, priced by `quotes`. `through` is the
 * inclusive upper bound on transaction time (`undefined` / `null` = all time). `nowMs` drives the
 * quote staleness flag.
 */
export function holdings(
  transactions: readonly PortfolioTransaction[],
  portfolioIds: ReadonlySet<EntityId>,
  through: EpochMs | null | undefined,
  quotes: QuoteBook,
  nowMs: EpochMs,
): PortfolioResult<PortfolioHolding[]> {
  const result = holdingsAndClosed(transactions, portfolioIds, through, quotes, nowMs);
  if (!result.ok) return result;
  return ok(result.value.holdings);
}

/**
 * `holdings` plus the positions that were closed completely, with what they realized.
 * Realized profit of the whole portfolio is the sum over both lists.
 */
export function holdingsAndClosed(
  transactions: readonly PortfolioTransaction[],
  portfolioIds: ReadonlySet<EntityId>,
  through: EpochMs | null | undefined,
  quotes: QuoteBook,
  nowMs: EpochMs,
): PortfolioResult<ValuedHoldings> {
  const positions = replayPositions(transactions, portfolioIds, through);
  if (!positions.ok) return positions;
  return ok(valuePositions(positions.value, quotes, nowMs));
}

/** A ledger may contain many events for the same asset; keep the first-seen asset per key. */
export function uniqueAssets(transactions: readonly PortfolioTransaction[]): PortfolioAsset[] {
  const seen = new Map<string, PortfolioAsset>();
  for (const transaction of transactions) {
    const key = marketKey(transaction.asset.market);
    if (!seen.has(key)) {
      seen.set(key, transaction.asset);
    }
  }
  return Array.from(seen.values());
}

/**
 * Validate a transaction against the ledger it will join. `replacingId` is the id of
 * the transaction being replaced (`undefined` when adding a new one).
 */
export function validateTransaction(
  transaction: PortfolioTransaction,
  replacingId: EntityId | undefined,
  transactions: readonly PortfolioTransaction[],
): PortfolioResult<void> {
  // DegenView refuses a blank asset key; a market's key is blank only with a blank symbol.
  if (transaction.asset.market.symbol.trim().length === 0) {
    return err({ kind: 'invalid_asset' });
  }
  if (!Number.isFinite(transaction.quantity) || transaction.quantity <= 0) {
    return err({ kind: 'invalid_quantity' });
  }
  // A price of zero is allowed (airdrops, rewards); a negative one is not.
  if (
    transaction.price !== undefined &&
    (!Number.isFinite(transaction.price) || transaction.price < 0)
  ) {
    return err({ kind: 'invalid_price' });
  }
  if (
    (transaction.type === 'buy' || transaction.type === 'sell') &&
    transaction.price === undefined
  ) {
    return err({ kind: 'missing_price' });
  }
  if (!Number.isFinite(transaction.fee) || transaction.fee < 0) {
    return err({ kind: 'invalid_quantity' });
  }
  if (transaction.priceCurrency !== transaction.feeCurrency && transaction.fee !== 0) {
    return err({
      kind: 'unsupported_currency',
      from: transaction.feeCurrency,
      to: transaction.priceCurrency,
    });
  }
  if (transaction.source !== 'manual' && transaction.externalId !== undefined) {
    const duplicate = transactions.some(
      (tx) =>
        replacingId !== tx.id &&
        tx.portfolioId === transaction.portfolioId &&
        tx.source === transaction.source &&
        tx.externalId === transaction.externalId,
    );
    if (duplicate) {
      return err({ kind: 'duplicate_external_transaction' });
    }
  }
  const prospective = transactions.filter(
    (tx) => replacingId !== tx.id && tx.portfolioId === transaction.portfolioId,
  );
  prospective.push(transaction);
  const check = holdings(prospective, new Set([transaction.portfolioId]), undefined, new Map(), 0);
  if (!check.ok) return check;
  return ok(undefined);
}

/** Net cash added to (or withdrawn from) a portfolio over its history. */
export function netContributions(
  transactions: readonly PortfolioTransaction[],
  portfolioIds: ReadonlySet<EntityId>,
  through?: EpochMs | null,
): number {
  let result = 0;
  for (const tx of transactions) {
    if (
      !portfolioIds.has(tx.portfolioId) ||
      (through !== undefined && through !== null && tx.time > through)
    ) {
      continue;
    }
    const gross = tx.quantity * (tx.price ?? 0);
    // Left to right, as DegenView adds: `result + gross + fee` is not `result + (gross + fee)`
    // in floating point.
    switch (tx.type) {
      case 'buy':
      case 'transfer_in':
        result = result + gross + tx.fee;
        break;
      case 'sell':
      case 'transfer_out':
        result = result - gross + tx.fee;
        break;
      default:
        result += tx.fee;
        break;
    }
  }
  return result;
}
