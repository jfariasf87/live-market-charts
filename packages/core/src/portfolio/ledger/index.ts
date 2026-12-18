// Ported from DegenView src/model/portfolio/ledger.rs (GPL-3.0-only).
// Stateful portfolio ledger: the mutation surface over `PortfolioLedgerSnapshot`,
// delegating accounting to `portfolio/accounting` and tracking the earliest invalidated
// timestamp so callers only replay the affected suffix.

import type { EntityId, EpochMs, MarketRef } from '@md/protocol/base';
import type {
  Portfolio,
  PortfolioAsset,
  PortfolioCurrency,
  PortfolioTransaction,
} from '@md/protocol/portfolio';
import { marketKey } from '../../market/instrument/index.ts';
import { holdings, transactionOrder, validateTransaction } from '../accounting/index.ts';
import {
  err,
  normalizeName,
  ok,
  type PortfolioLedgerSnapshot,
  type PortfolioResult,
  type PortfolioSnapshot,
  uniqueCopyName,
} from '../types/index.ts';

/**
 * What the ledger cannot know by itself: the time, and the ids of the portfolios and transactions
 * it creates. DegenView counts ids up from the largest one it holds, keeping clear of ids synced
 * from another Mac; here the server assigns opaque ids, so the ledger never reads an id's value
 * and orders nothing by one.
 */
export interface LedgerContext {
  readonly now: () => EpochMs;
  readonly mintId: () => EntityId;
}

/** Where a replay must restart for a portfolio after ledger edits. */
export interface ReplayRestart {
  /** Earliest affected timestamp (inclusive). Every transaction with `time < fromTime` is unchanged. */
  readonly fromTime: EpochMs;
  /** Index in the portfolio's `transactionOrder`-sorted list where the suffix begins. */
  readonly transactionIndex: number;
  /** Id of the first transaction in the suffix, or `null` when the suffix is empty (e.g. tail deletion). */
  readonly transactionId: EntityId | null;
}

/**
 * Given an already `transactionOrder`-sorted transaction list and an invalidation timestamp,
 * find the first transaction where replay must restart.
 */
export function findReplayStart(
  orderedTransactions: readonly PortfolioTransaction[],
  fromTime: EpochMs,
): ReplayRestart {
  let transactionIndex = orderedTransactions.length;
  for (let i = 0; i < orderedTransactions.length; i += 1) {
    const tx = orderedTransactions[i];
    if (tx !== undefined && tx.time >= fromTime) {
      transactionIndex = i;
      break;
    }
  }
  const first = orderedTransactions[transactionIndex];
  return {
    fromTime,
    transactionIndex,
    transactionId: first?.id ?? null,
  };
}

export class PortfolioLedger {
  private portfolios: Portfolio[];
  private transactions: PortfolioTransaction[];
  private historicalSnapshots: PortfolioSnapshot[];
  private selectedPortfolioId: EntityId | null;
  private invalidatedAfter: Record<EntityId, EpochMs>;
  private readonly now: () => EpochMs;
  private readonly mint: () => EntityId;

  constructor(snapshot: PortfolioLedgerSnapshot, context: LedgerContext) {
    this.portfolios = [...snapshot.portfolios];
    this.transactions = [...snapshot.transactions];
    this.historicalSnapshots = [...snapshot.historicalSnapshots];
    this.selectedPortfolioId = snapshot.selectedPortfolioId;
    this.invalidatedAfter = { ...snapshot.invalidatedAfter };
    this.now = context.now;
    this.mint = context.mintId;
  }

  snapshot(): PortfolioLedgerSnapshot {
    return {
      portfolios: [...this.portfolios],
      transactions: [...this.transactions],
      historicalSnapshots: [...this.historicalSnapshots],
      selectedPortfolioId: this.selectedPortfolioId,
      invalidatedAfter: { ...this.invalidatedAfter },
    };
  }

  createPortfolio(name: string, currency: PortfolioCurrency): PortfolioResult<EntityId> {
    const trimmed = normalizeName(name);
    const finalName = trimmed.length === 0 ? 'Unnamed Portfolio' : trimmed;
    const now = this.now();
    const id = this.mint();
    const portfolio: Portfolio = {
      id,
      revision: 0,
      name: finalName,
      baseCurrency: currency,
      archived: false,
      holdingsSort: 'current_value',
      createdAt: now,
      updatedAt: now,
    };
    this.portfolios.push(portfolio);
    this.selectedPortfolioId = id;
    return ok(id);
  }

  select(id: EntityId | null): PortfolioResult<void> {
    if (id !== null && !this.portfolios.some((p) => p.id === id)) {
      return err({ kind: 'portfolio_not_found' });
    }
    this.selectedPortfolioId = id;
    return ok(undefined);
  }

  updatePortfolio(portfolio: Portfolio): PortfolioResult<void> {
    const index = this.portfolios.findIndex((p) => p.id === portfolio.id);
    if (index === -1) {
      return err({ kind: 'portfolio_not_found' });
    }
    this.portfolios[index] = { ...portfolio, updatedAt: this.now() };
    return ok(undefined);
  }

  duplicatePortfolio(id: EntityId): PortfolioResult<EntityId> {
    const original = this.portfolios.find((p) => p.id === id);
    if (original === undefined) {
      return err({ kind: 'portfolio_not_found' });
    }
    const now = this.now();
    const copyId = this.mint();
    const copy: Portfolio = {
      id: copyId,
      revision: 0,
      name: uniqueCopyName(original.name, this.portfolioNames()),
      baseCurrency: original.baseCurrency,
      archived: false,
      holdingsSort: original.holdingsSort,
      createdAt: now,
      updatedAt: now,
    };

    const sources = this.transactions.filter((tx) => tx.portfolioId === id);
    const copied: PortfolioTransaction[] = sources.map((tx) => ({
      id: this.mint(),
      revision: 0,
      portfolioId: copyId,
      asset: tx.asset,
      type: tx.type,
      quantity: tx.quantity,
      price: tx.price,
      priceCurrency: tx.priceCurrency,
      fee: tx.fee,
      feeCurrency: tx.feeCurrency,
      time: tx.time,
      notes: tx.notes,
      source: 'manual',
      externalId: undefined,
      createdAt: now,
      updatedAt: now,
    }));

    let start = now;
    if (copied.length > 0) {
      let earliest = copied[0]?.time ?? now;
      for (const tx of copied) {
        if (tx.time < earliest) earliest = tx.time;
      }
      start = earliest;
    }

    this.portfolios.push(copy);
    this.transactions.push(...copied);
    this.selectedPortfolioId = copyId;
    this.invalidate(copyId, start);
    return ok(copyId);
  }

  reorder(from: readonly number[], destination: number): void {
    const moving: Portfolio[] = [];
    for (const index of from) {
      const item = this.portfolios[index];
      if (item !== undefined) {
        moving.push(item);
      }
    }
    const descending = [...from].sort((a, b) => b - a);
    for (const index of descending) {
      if (index >= 0 && index < this.portfolios.length) {
        this.portfolios.splice(index, 1);
      }
    }
    const removedBefore = from.filter((index) => index < destination).length;
    const insertAt = Math.max(0, destination - removedBefore);
    this.portfolios.splice(insertAt, 0, ...moving);
  }

  /** Reorder portfolios by an explicit list of ids (for protocol `PUT /portfolio/order`). */
  reorderByIds(ids: readonly EntityId[]): PortfolioResult<void> {
    const byId = new Map<EntityId, Portfolio>();
    for (const portfolio of this.portfolios) {
      byId.set(portfolio.id, portfolio);
    }
    const seen = new Set<EntityId>();
    const ordered: Portfolio[] = [];
    for (const id of ids) {
      const portfolio = byId.get(id);
      if (portfolio === undefined || seen.has(id)) {
        return err({ kind: 'portfolio_not_found' });
      }
      seen.add(id);
      ordered.push(portfolio);
    }
    for (const portfolio of this.portfolios) {
      if (!seen.has(portfolio.id)) {
        ordered.push(portfolio);
      }
    }
    this.portfolios = ordered;
    return ok(undefined);
  }

  deletePortfolio(id: EntityId): PortfolioResult<void> {
    if (!this.portfolios.some((p) => p.id === id)) {
      return err({ kind: 'portfolio_not_found' });
    }
    this.portfolios = this.portfolios.filter((p) => p.id !== id);
    this.transactions = this.transactions.filter((tx) => tx.portfolioId !== id);
    this.historicalSnapshots = this.historicalSnapshots.filter((s) => s.portfolioId !== id);
    delete this.invalidatedAfter[id];
    if (this.selectedPortfolioId === id) {
      this.selectedPortfolioId = this.portfolios[0]?.id ?? null;
    }
    return ok(undefined);
  }

  addTransaction(transaction: PortfolioTransaction): PortfolioResult<void> {
    const portfolioCheck = this.requirePortfolio(transaction.portfolioId);
    if (!portfolioCheck.ok) return portfolioCheck;
    const validated = validateTransaction(transaction, undefined, this.transactions);
    if (!validated.ok) return validated;
    this.transactions.push(transaction);
    this.touch(transaction.portfolioId);
    this.invalidate(transaction.portfolioId, transaction.time);
    return ok(undefined);
  }

  updateTransaction(transaction: PortfolioTransaction): PortfolioResult<void> {
    const index = this.transactions.findIndex((tx) => tx.id === transaction.id);
    if (index === -1) {
      return err({ kind: 'transaction_not_found' });
    }
    const old = this.transactions[index];
    if (old === undefined) {
      return err({ kind: 'transaction_not_found' });
    }
    const portfolioCheck = this.requirePortfolio(transaction.portfolioId);
    if (!portfolioCheck.ok) return portfolioCheck;
    const validated = validateTransaction(transaction, transaction.id, this.transactions);
    if (!validated.ok) return validated;
    if (old.portfolioId !== transaction.portfolioId) {
      // Leaving a portfolio takes the transaction out of its ledger: sales there that
      // relied on it must still be covered.
      const remaining = this.transactions.filter((tx) => tx.id !== old.id);
      const checkOld = holdings(remaining, new Set([old.portfolioId]), undefined, new Map(), 0);
      if (!checkOld.ok) return checkOld;
    }
    this.transactions[index] = transaction;
    this.touch(transaction.portfolioId);
    this.invalidate(old.portfolioId, Math.min(old.time, transaction.time));
    if (old.portfolioId !== transaction.portfolioId) {
      this.invalidate(transaction.portfolioId, transaction.time);
    }
    return ok(undefined);
  }

  deleteTransaction(id: EntityId): PortfolioResult<void> {
    const transaction = this.transactions.find((tx) => tx.id === id);
    if (transaction === undefined) {
      return err({ kind: 'transaction_not_found' });
    }
    const remaining = this.transactions.filter((tx) => tx.id !== id);
    const check = holdings(remaining, new Set([transaction.portfolioId]), undefined, new Map(), 0);
    if (!check.ok) return check;
    this.transactions = remaining;
    this.touch(transaction.portfolioId);
    this.invalidate(transaction.portfolioId, transaction.time);
    return ok(undefined);
  }

  /**
   * Rebind every event for an asset within the requested portfolios (the protocol's
   * `PortfolioRemap`: `from` a market, `to` an asset). This changes canonical identity, so the
   * complete prospective ledger is validated before commit. Says how many transactions moved.
   */
  remapAsset(
    from: MarketRef,
    destination: PortfolioAsset,
    portfolioIds: ReadonlySet<EntityId>,
  ): PortfolioResult<number> {
    const sourceKey = marketKey(from);
    if (sourceKey === marketKey(destination.market)) {
      return ok(0);
    }
    const affected = new Map<EntityId, EpochMs>();
    let changed = 0;
    const now = this.now();
    const candidate = this.transactions.map((tx) => {
      if (portfolioIds.has(tx.portfolioId) && marketKey(tx.asset.market) === sourceKey) {
        const current = affected.get(tx.portfolioId);
        affected.set(tx.portfolioId, current === undefined ? tx.time : Math.min(current, tx.time));
        changed += 1;
        return {
          ...tx,
          asset: destination,
          updatedAt: now,
        };
      }
      return tx;
    });
    if (changed === 0) {
      return ok(0);
    }
    for (const portfolioId of affected.keys()) {
      const check = holdings(candidate, new Set([portfolioId]), undefined, new Map(), 0);
      if (!check.ok) return check;
    }
    this.transactions = candidate;
    for (const [portfolioId, start] of affected) {
      this.touch(portfolioId);
      this.invalidate(portfolioId, start);
    }
    return ok(changed);
  }

  /** Import is all-or-nothing: validate the complete candidate ledger before committing. */
  importTransactions(values: readonly PortfolioTransaction[]): PortfolioResult<number> {
    const candidate = [...this.transactions];
    const chronological = [...values].sort(transactionOrder);
    for (const value of chronological) {
      const portfolioCheck = this.requirePortfolio(value.portfolioId);
      if (!portfolioCheck.ok) return portfolioCheck;
      const validated = validateTransaction(value, undefined, candidate);
      if (!validated.ok) return validated;
      candidate.push(value);
    }
    this.transactions = candidate;
    for (const value of chronological) {
      this.touch(value.portfolioId);
      this.invalidate(value.portfolioId, value.time);
    }
    return ok(chronological.length);
  }

  storeSnapshots(
    snapshots: readonly PortfolioSnapshot[],
    portfolioId: EntityId,
    from: EpochMs,
  ): PortfolioResult<void> {
    this.historicalSnapshots = this.historicalSnapshots.filter(
      (snapshot) => snapshot.portfolioId !== portfolioId || snapshot.time < from,
    );
    this.historicalSnapshots.push(...snapshots);
    delete this.invalidatedAfter[portfolioId];
    return ok(undefined);
  }

  /** Transactions for the requested portfolios in canonical `transactionOrder`. */
  orderedTransactions(portfolioIds: ReadonlySet<EntityId>): PortfolioTransaction[] {
    return this.transactions
      .filter((tx) => portfolioIds.has(tx.portfolioId))
      .sort(transactionOrder);
  }

  /**
   * Where a replay of `portfolioId` must restart after edits, or `null` if nothing has been
   * invalidated since the last snapshot store / clear.
   */
  replayRestartFrom(portfolioId: EntityId): ReplayRestart | null {
    const fromTime = this.invalidatedAfter[portfolioId];
    if (fromTime === undefined) {
      return null;
    }
    const ordered = this.orderedTransactions(new Set([portfolioId]));
    return findReplayStart(ordered, fromTime);
  }

  private portfolioNames(): string[] {
    return this.portfolios.map((portfolio) => portfolio.name);
  }

  private requirePortfolio(id: EntityId): PortfolioResult<void> {
    if (this.portfolios.some((p) => p.id === id)) {
      return ok(undefined);
    }
    return err({ kind: 'portfolio_not_found' });
  }

  private invalidate(id: EntityId, date: EpochMs): void {
    const current = this.invalidatedAfter[id];
    this.invalidatedAfter[id] = current === undefined ? date : Math.min(current, date);
    this.historicalSnapshots = this.historicalSnapshots.filter(
      (snapshot) => snapshot.portfolioId !== id || snapshot.time < date,
    );
  }

  private touch(id: EntityId): void {
    const index = this.portfolios.findIndex((p) => p.id === id);
    const portfolio = this.portfolios[index];
    if (index !== -1 && portfolio !== undefined) {
      this.portfolios[index] = { ...portfolio, updatedAt: this.now() };
    }
  }
}
