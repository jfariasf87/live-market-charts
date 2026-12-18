// Portfolios (a document table in the user's order), each with its ledger and its daily value
// history (DegenView's `portfolio`, `portfolio_transaction` and `portfolio_snapshot`, and the
// `invalidated_after` mark), deleted with it.
import type { EntityId, EpochMs, Revision } from '@md/protocol/base';
import { Portfolio, PortfolioTransaction, ValuationSnapshot } from '@md/protocol/portfolio';
import type {
  LedgerEdit,
  PortfolioHistoryRecord,
  PortfolioRepository,
} from '../contracts/repositories/portfolio.ts';
import type { Draft, StoreResult } from '../contracts/store.ts';
import { ok, refused } from '../contracts/store.ts';
import { SqliteDocumentStore } from './documents.ts';
import {
  type Context,
  checked,
  newId,
  payloadOf,
  read,
  recordOf,
  unavailable,
  write,
} from './rows.ts';

/** A ledger row: the transaction when this version can read it, and when it was entered. */
interface Entry {
  readonly id: EntityId;
  readonly revision: Revision;
  readonly time: EpochMs;
  readonly transaction: PortfolioTransaction | undefined;
}

function earliest(times: readonly EpochMs[]): EpochMs | undefined {
  return times.length === 0 ? undefined : Math.min(...times);
}

/**
 * Writes to the list (a new portfolio, an edit, a delete, the order) are refused while a portfolio
 * cannot be read, as DegenView saves the list whole. A ledger and a history are read whole or
 * refused, and so is every write that starts from one; deleting a portfolio deletes both, so it is
 * refused while either holds a row this version cannot read.
 */
export class SqlitePortfolioRepository
  extends SqliteDocumentStore<Portfolio>
  implements PortfolioRepository
{
  constructor(context: Context) {
    super(context, 'portfolio', Portfolio);
  }

  override remove(
    id: EntityId,
    basedOn: Revision,
  ): StoreResult<void, 'not_found' | 'revision_conflict'> {
    return write(this.context, 'portfolio.remove', () => {
      const unreadable =
        this.#entries(id).some((entry) => entry.transaction === undefined) ||
        this.#points(id) === undefined;
      return unreadable ? unavailable('unreadable') : super.remove(id, basedOn);
    });
  }

  reorder(ids: readonly EntityId[]): StoreResult<Portfolio[], 'not_found'> {
    return write(this.context, 'portfolio.reorder', () => {
      if (this.holdsUnreadable()) return unavailable('unreadable');
      const held = this.rows().map((row) => row.id);
      const known = new Set(held);
      if (ids.some((id) => !known.has(id))) return refused({ code: 'not_found' });
      const order = [...new Set([...ids, ...held])];
      order.forEach((id, position) => {
        this.context.database.run('UPDATE portfolio SET position = ? WHERE id = ?', position, id);
      });
      return ok(this.list());
    });
  }

  duplicate(id: EntityId, copy: Draft<Portfolio>): StoreResult<Portfolio, 'not_found'> {
    return write(this.context, 'portfolio.duplicate', () => {
      if (this.holdsUnreadable()) return unavailable('unreadable');
      const ledger = this.#ledger(id);
      if (!ledger.ok) return ledger;
      const inserted = this.insertRow(copy);
      if (!inserted.ok) return inserted;
      const portfolioId = inserted.value.id;
      for (const transaction of ledger.value) {
        const entered = this.#enter(portfolioId, transaction);
        if (!entered.ok) return entered;
      }
      const staleFrom = earliest(ledger.value.map((transaction) => transaction.time));
      this.#markStale(portfolioId, staleFrom ?? null);
      return inserted;
    });
  }

  ledger(portfolioId: EntityId): StoreResult<PortfolioTransaction[], 'not_found'> {
    return read(this.context, 'portfolio.ledger', () => this.#ledger(portfolioId));
  }

  editLedger(
    portfolioId: EntityId,
    edit: LedgerEdit,
  ): StoreResult<PortfolioTransaction[], 'not_found' | 'revision_conflict'> {
    return write(this.context, 'portfolio.editLedger', () => {
      const ledger = this.#ledger(portfolioId);
      if (!ledger.ok) return ledger;
      const entries = new Map(ledger.value.map((transaction) => [transaction.id, transaction]));
      const checks = [
        ...(edit.update ?? []).map(({ transaction, basedOn }) => ({ id: transaction.id, basedOn })),
        ...(edit.remove ?? []),
      ];
      for (const { id, basedOn } of checks) {
        const held = entries.get(id);
        if (held === undefined) return refused({ code: 'not_found' });
        if (held.revision !== basedOn) {
          return refused({ code: 'revision_conflict', revision: held.revision });
        }
      }
      const { database } = this.context;
      const touched: EpochMs[] = [];
      for (const { id } of edit.remove ?? []) {
        const held = entries.get(id);
        if (held === undefined) continue;
        touched.push(held.time);
        entries.delete(id);
        database.run('DELETE FROM portfolio_transaction WHERE id = ?', id);
      }
      for (const { transaction } of edit.update ?? []) {
        const held = entries.get(transaction.id);
        if (held === undefined) continue;
        touched.push(held.time, transaction.time);
        const updated = { ...transaction, portfolioId, revision: held.revision + 1 };
        const invalid = checked(
          this.context,
          'portfolio_transaction',
          PortfolioTransaction,
          updated,
        );
        if (invalid !== undefined) return invalid;
        database.run(
          'UPDATE portfolio_transaction SET time = ?, revision = ?, payload = ? WHERE id = ?',
          updated.time,
          updated.revision,
          payloadOf(updated),
          updated.id,
        );
      }
      for (const draft of edit.insert ?? []) {
        const entered = this.#enter(portfolioId, draft);
        if (!entered.ok) return entered;
        touched.push(draft.time);
      }
      const from = earliest(touched);
      if (from !== undefined) {
        database.run(
          'DELETE FROM portfolio_snapshot WHERE portfolio_id = ? AND time >= ?',
          portfolioId,
          from,
        );
        database.run(
          `INSERT INTO portfolio_history (portfolio_id, stale_from) VALUES (?, ?)
           ON CONFLICT (portfolio_id)
           DO UPDATE SET stale_from = MIN(COALESCE(stale_from, excluded.stale_from), excluded.stale_from)`,
          portfolioId,
          from,
        );
      }
      return this.#ledger(portfolioId);
    });
  }

  history(portfolioId: EntityId): StoreResult<PortfolioHistoryRecord, 'not_found'> {
    return read(this.context, 'portfolio.history', () => {
      const portfolio = this.#portfolio(portfolioId);
      if (!portfolio.ok) return portfolio;
      const points = this.#points(portfolioId);
      if (points === undefined) return unavailable('unreadable');
      const staleFrom = this.context.database.get(
        'SELECT stale_from FROM portfolio_history WHERE portfolio_id = ?',
        portfolioId,
      )?.stale_from;
      return ok(
        staleFrom === undefined || staleFrom === null
          ? { points }
          : { points, staleFrom: Number(staleFrom) },
      );
    });
  }

  saveHistory(
    portfolioId: EntityId,
    from: EpochMs,
    points: readonly ValuationSnapshot[],
    staleFrom?: EpochMs,
  ): StoreResult<void, 'not_found'> {
    return write(this.context, 'portfolio.saveHistory', () => {
      const portfolio = this.#portfolio(portfolioId);
      if (!portfolio.ok) return portfolio;
      if (this.#points(portfolioId) === undefined) return unavailable('unreadable');
      const { database } = this.context;
      database.run(
        'DELETE FROM portfolio_snapshot WHERE portfolio_id = ? AND time >= ?',
        portfolioId,
        from,
      );
      for (const point of points) {
        const invalid = checked(this.context, 'portfolio_snapshot', ValuationSnapshot, point);
        if (invalid !== undefined) return invalid;
        database.run(
          'INSERT INTO portfolio_snapshot (portfolio_id, time, payload) VALUES (?, ?, ?)',
          portfolioId,
          point.time,
          JSON.stringify(point),
        );
      }
      this.#markStale(portfolioId, staleFrom ?? null);
      return ok(undefined);
    });
  }

  /** The portfolio, unless it is missing or cannot be read. */
  #portfolio(portfolioId: EntityId): StoreResult<Portfolio, 'not_found'> {
    const held = this.row(portfolioId);
    if (held === undefined) return refused({ code: 'not_found' });
    return held.document === undefined ? unavailable('unreadable') : ok(held.document);
  }

  /** The ledger, oldest first, whole: refused when a transaction cannot be read. */
  #ledger(portfolioId: EntityId): StoreResult<PortfolioTransaction[], 'not_found'> {
    const portfolio = this.#portfolio(portfolioId);
    if (!portfolio.ok) return portfolio;
    const transactions: PortfolioTransaction[] = [];
    for (const entry of this.#entries(portfolioId)) {
      if (entry.transaction === undefined) return unavailable('unreadable');
      transactions.push(entry.transaction);
    }
    return ok(transactions);
  }

  #entries(portfolioId: EntityId): Entry[] {
    return this.context.database
      .all(
        `SELECT id, time, revision, payload FROM portfolio_transaction WHERE portfolio_id = ?
         ORDER BY time, seq`,
        portfolioId,
      )
      .map((row) => {
        const id = String(row.id);
        const revision = Number(row.revision);
        return {
          id,
          revision,
          time: Number(row.time),
          transaction: recordOf<PortfolioTransaction>(PortfolioTransaction, row.payload, {
            id,
            revision,
            portfolioId,
          }),
        };
      });
  }

  /** The value points, oldest first; nothing when one of them cannot be read. */
  #points(portfolioId: EntityId): ValuationSnapshot[] | undefined {
    const points: ValuationSnapshot[] = [];
    for (const row of this.context.database.iterate(
      'SELECT payload FROM portfolio_snapshot WHERE portfolio_id = ? ORDER BY time, seq',
      portfolioId,
    )) {
      const point = recordOf<ValuationSnapshot>(ValuationSnapshot, row.payload, {});
      if (point === undefined) return undefined;
      points.push(point);
    }
    return points;
  }

  /** Enters `transaction` into the ledger under a new id at revision 0. */
  #enter(
    portfolioId: EntityId,
    transaction: Draft<PortfolioTransaction>,
  ): StoreResult<PortfolioTransaction> {
    const entered = { ...transaction, id: newId(), revision: 0, portfolioId };
    const invalid = checked(this.context, 'portfolio_transaction', PortfolioTransaction, entered);
    if (invalid !== undefined) return invalid;
    this.context.database.run(
      `INSERT INTO portfolio_transaction (id, portfolio_id, time, revision, payload)
       VALUES (?, ?, ?, 0, ?)`,
      entered.id,
      portfolioId,
      entered.time,
      payloadOf(entered),
    );
    return ok(entered);
  }

  #markStale(portfolioId: EntityId, staleFrom: EpochMs | null): void {
    this.context.database.run(
      `INSERT INTO portfolio_history (portfolio_id, stale_from) VALUES (?, ?)
       ON CONFLICT (portfolio_id) DO UPDATE SET stale_from = excluded.stale_from`,
      portfolioId,
      staleFrom,
    );
  }
}
