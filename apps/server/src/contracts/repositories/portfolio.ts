import type { EntityId, EpochMs, Revision } from '@md/protocol/base';
import type { Portfolio, PortfolioTransaction, ValuationSnapshot } from '@md/protocol/portfolio';
import type { DocumentStore, Draft, StoreResult, Unrevisioned } from '../store.ts';

/**
 * A change to one portfolio's ledger, written all or none: an entry, an edit, a delete, an import
 * (many inserts), a remap (many updates). The service checks the ledger that would result with
 * `@md/core/portfolio` (no sale of more than is held, no repeated external id) before writing it,
 * as DegenView validates a ledger change before `save_portfolio_ledger` writes it in one
 * transaction. Every transaction it writes is the portfolio's: its `portfolioId` is set to it.
 */
export interface LedgerEdit {
  /** New transactions of this portfolio, stored under new ids at revision 0. */
  readonly insert?: readonly Draft<PortfolioTransaction>[];
  readonly update?: readonly {
    readonly transaction: Unrevisioned<PortfolioTransaction>;
    readonly basedOn: Revision;
  }[];
  readonly remove?: readonly { readonly id: EntityId; readonly basedOn: Revision }[];
}

/**
 * A portfolio's stored value history (DegenView's `portfolio_snapshot` rows and its
 * `invalidated_after` mark): daily points, oldest first, and from when they are to be rebuilt.
 */
export interface PortfolioHistoryRecord {
  readonly points: ValuationSnapshot[];
  /** The earliest moment whose points a ledger change invalidated; absent when up to date. */
  readonly staleFrom?: EpochMs;
}

/**
 * Portfolios in the user's order, each with its ledger and value history (DegenView's `portfolio`
 * document table, `portfolio_transaction` and `portfolio_snapshot`). `list()` is in the user's
 * order; a new portfolio goes last; `remove` deletes the portfolio's ledger and history with it.
 *
 * A ledger or history read is whole or refused: dropping one transaction would silently change
 * every balance after it.
 */
export interface PortfolioRepository extends DocumentStore<Portfolio> {
  /**
   * Puts the portfolios named first, in that order, and the others after them as they were. An
   * id of no portfolio is refused (`not_found`) and changes nothing.
   */
  reorder(ids: readonly EntityId[]): StoreResult<Portfolio[], 'not_found'>;
  /**
   * Copies the portfolio and its whole ledger under new ids, all or none; the copy goes last. Its
   * history is to be built: stale from its first transaction.
   */
  duplicate(id: EntityId, copy: Draft<Portfolio>): StoreResult<Portfolio, 'not_found'>;
  /** The ledger, oldest first: by time, then by when each was entered. */
  ledger(portfolioId: EntityId): StoreResult<PortfolioTransaction[], 'not_found'>;
  /**
   * Applies `edit` to the ledger, all or none, and answers the ledger after it. Each update and
   * delete is checked against its `basedOn`. The history is invalidated from the earliest moment
   * the edit touched (an edited transaction's old or new time): later points go, and `staleFrom`
   * moves back to it.
   */
  editLedger(
    portfolioId: EntityId,
    edit: LedgerEdit,
  ): StoreResult<PortfolioTransaction[], 'not_found' | 'revision_conflict'>;
  history(portfolioId: EntityId): StoreResult<PortfolioHistoryRecord, 'not_found'>;
  /**
   * Replaces the points at or after `from` with `points` (a rebuild), and records what is still to
   * rebuild: `staleFrom`, or nothing. Touches no transaction.
   */
  saveHistory(
    portfolioId: EntityId,
    from: EpochMs,
    points: readonly ValuationSnapshot[],
    staleFrom?: EpochMs,
  ): StoreResult<void, 'not_found'>;
}
