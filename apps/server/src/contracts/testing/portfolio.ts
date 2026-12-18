import type { EntityId, EpochMs, Revision } from '@md/protocol/base';
import type { Portfolio, PortfolioTransaction, ValuationSnapshot } from '@md/protocol/portfolio';
import type {
  LedgerEdit,
  PortfolioHistoryRecord,
  PortfolioRepository,
} from '../repositories/portfolio.ts';
import type { Draft, StoreResult } from '../store.ts';
import { ok, refused } from '../store.ts';
import { MemoryDocumentStore } from './documents.ts';
import { copy, IdSequence, unavailable } from './shared.ts';

/** A transaction and the order it was entered in. */
interface Entry {
  readonly seq: number;
  readonly transaction: PortfolioTransaction;
}

interface History {
  points: ValuationSnapshot[];
  staleFrom: EpochMs | undefined;
}

function byTime(a: Entry, b: Entry): number {
  return a.transaction.time - b.transaction.time || a.seq - b.seq;
}

function earliest(times: readonly EpochMs[]): EpochMs | undefined {
  return times.length === 0 ? undefined : Math.min(...times);
}

/**
 * Portfolios, ledgers and value histories in memory. `fault` refuses every write, and
 * `unreadable` also the reads that must be whole (a ledger, a history).
 */
export class MemoryPortfolioRepository
  extends MemoryDocumentStore<Portfolio>
  implements PortfolioRepository
{
  readonly #ledgers = new Map<EntityId, Entry[]>();
  readonly #histories = new Map<EntityId, History>();
  readonly #transactionIds = new IdSequence('transaction');
  #seq = 0;

  constructor() {
    super('portfolio');
  }

  override remove(
    id: EntityId,
    basedOn: Revision,
  ): StoreResult<void, 'not_found' | 'revision_conflict'> {
    const removed = super.remove(id, basedOn);
    if (removed.ok) {
      this.#ledgers.delete(id);
      this.#histories.delete(id);
    }
    return removed;
  }

  reorder(ids: readonly EntityId[]): StoreResult<Portfolio[], 'not_found'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    if (ids.some((id) => !this.rows.has(id))) return refused({ code: 'not_found' });
    const named = new Set(ids);
    const order = [...ids, ...[...this.rows.keys()].filter((id) => !named.has(id))];
    const held = new Map(this.rows);
    this.rows.clear();
    for (const id of order) {
      const row = held.get(id);
      if (row !== undefined) this.rows.set(id, row);
    }
    return ok(this.list());
  }

  duplicate(id: EntityId, copyDraft: Draft<Portfolio>): StoreResult<Portfolio, 'not_found'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    if (!this.rows.has(id)) return refused({ code: 'not_found' });
    const inserted = this.insert(copyDraft);
    if (!inserted.ok) return inserted;
    const portfolio = inserted.value;
    const entries = this.#entries(id).map((entry) => this.#entry(entry.transaction, portfolio.id));
    this.#ledgers.set(portfolio.id, entries);
    this.#histories.set(portfolio.id, {
      points: [],
      staleFrom: earliest(entries.map((entry) => entry.transaction.time)),
    });
    return ok(portfolio);
  }

  ledger(portfolioId: EntityId): StoreResult<PortfolioTransaction[], 'not_found'> {
    if (this.fault === 'unreadable') return unavailable(this.fault);
    if (!this.rows.has(portfolioId)) return refused({ code: 'not_found' });
    return ok(this.#sorted(portfolioId));
  }

  editLedger(
    portfolioId: EntityId,
    edit: LedgerEdit,
  ): StoreResult<PortfolioTransaction[], 'not_found' | 'revision_conflict'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    if (!this.rows.has(portfolioId)) return refused({ code: 'not_found' });
    const entries = new Map(
      this.#entries(portfolioId).map((entry) => [entry.transaction.id, entry]),
    );
    const touched: EpochMs[] = [];
    const checks = [
      ...(edit.update ?? []).map(({ transaction, basedOn }) => ({ id: transaction.id, basedOn })),
      ...(edit.remove ?? []),
    ];
    for (const { id, basedOn } of checks) {
      const held = entries.get(id);
      if (held === undefined) return refused({ code: 'not_found' });
      if (held.transaction.revision !== basedOn) {
        return refused({ code: 'revision_conflict', revision: held.transaction.revision });
      }
    }
    for (const { id } of edit.remove ?? []) {
      const held = entries.get(id);
      if (held !== undefined) touched.push(held.transaction.time);
      entries.delete(id);
    }
    for (const { transaction } of edit.update ?? []) {
      const held = entries.get(transaction.id);
      if (held === undefined) continue;
      touched.push(held.transaction.time, transaction.time);
      entries.set(transaction.id, {
        seq: held.seq,
        transaction: {
          ...copy(transaction),
          portfolioId,
          revision: held.transaction.revision + 1,
        },
      });
    }
    for (const draft of edit.insert ?? []) {
      const entry = this.#entry(draft, portfolioId);
      touched.push(entry.transaction.time);
      entries.set(entry.transaction.id, entry);
    }
    this.#ledgers.set(portfolioId, [...entries.values()]);
    const from = earliest(touched);
    if (from !== undefined) this.#invalidate(portfolioId, from);
    return ok(this.#sorted(portfolioId));
  }

  history(portfolioId: EntityId): StoreResult<PortfolioHistoryRecord, 'not_found'> {
    if (this.fault === 'unreadable') return unavailable(this.fault);
    if (!this.rows.has(portfolioId)) return refused({ code: 'not_found' });
    const { points, staleFrom } = this.#history(portfolioId);
    return ok(
      staleFrom === undefined ? { points: copy(points) } : { points: copy(points), staleFrom },
    );
  }

  saveHistory(
    portfolioId: EntityId,
    from: EpochMs,
    points: readonly ValuationSnapshot[],
    staleFrom?: EpochMs,
  ): StoreResult<void, 'not_found'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    if (!this.rows.has(portfolioId)) return refused({ code: 'not_found' });
    const kept = this.#history(portfolioId).points.filter((point) => point.time < from);
    this.#histories.set(portfolioId, {
      points: [...kept, ...copy([...points])].toSorted((a, b) => a.time - b.time),
      staleFrom,
    });
    return ok(undefined);
  }

  #entries(portfolioId: EntityId): Entry[] {
    return this.#ledgers.get(portfolioId) ?? [];
  }

  #sorted(portfolioId: EntityId): PortfolioTransaction[] {
    return this.#entries(portfolioId)
      .toSorted(byTime)
      .map((entry) => copy(entry.transaction));
  }

  /** `transaction` entered now into `portfolioId`'s ledger under a new id, at revision 0. */
  #entry(transaction: Draft<PortfolioTransaction>, portfolioId: EntityId): Entry {
    this.#seq += 1;
    return {
      seq: this.#seq,
      transaction: {
        ...copy(transaction),
        id: this.#transactionIds.next(),
        revision: 0,
        portfolioId,
      },
    };
  }

  #history(portfolioId: EntityId): History {
    return this.#histories.get(portfolioId) ?? { points: [], staleFrom: undefined };
  }

  /** A ledger change at `from`: later points go, and the history is stale from there. */
  #invalidate(portfolioId: EntityId, from: EpochMs): void {
    const { points, staleFrom } = this.#history(portfolioId);
    this.#histories.set(portfolioId, {
      points: points.filter((point) => point.time < from),
      staleFrom: staleFrom === undefined ? from : Math.min(staleFrom, from),
    });
  }
}
