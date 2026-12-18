import type { EntityId, Revision } from '@md/protocol/base';
import type {
  PaperAccount,
  PaperClosedTrade,
  PaperFill,
  PaperOrder,
  PaperPosition,
} from '@md/protocol/paper';
import type { Draft, Page, PageRequest, StoreResult, Unrevisioned } from '../store.ts';

/** An open position as stored: without its valuation, which follows the current price. */
export type StoredPaperPosition = Omit<PaperPosition, 'markPrice' | 'unrealizedPnl'>;

/**
 * What the engine needs of one account to go on: the account, its working orders, its positions
 * (the part of DegenView's `PaperTradingSnapshot` that one account's next step reads).
 */
export interface PaperBook {
  readonly account: PaperAccount;
  /** Orders that are not finished (`OPEN_ORDER_STATUSES`), brackets included, newest first. */
  readonly openOrders: PaperOrder[];
  readonly positions: StoredPaperPosition[];
}

/**
 * What one engine step changed in one account, written all or none: the account as it now is
 * (cash, realized profit, settings), the orders it placed or changed (by id), the fills and closed
 * trades it made, and the open positions after it. Omitted parts are unchanged. DegenView's
 * `PaperTradingEngine` saves its whole snapshot in one transaction (`save_paper_trading`); a step
 * here writes only what it changed, as atomically.
 */
export interface PaperCommit {
  readonly account: Unrevisioned<PaperAccount>;
  readonly orders?: readonly PaperOrder[];
  readonly fills?: readonly PaperFill[];
  readonly trades?: readonly PaperClosedTrade[];
  /** Every open position of the account after the step, replacing those before. */
  readonly positions?: readonly StoredPaperPosition[];
}

/**
 * Paper accounts and what they hold (DegenView's `paper_account` documents and its order, fill,
 * position and closed-trade tables, one transaction per save). Orders, fills and positions are the
 * engine's state: the service computes the next state with `@md/core/paper`, commits it at the
 * account's revision, and only then publishes it. Reads that the engine continues from are whole or
 * refused: dropping a fill or an order would silently change the cash and the positions.
 */
export interface PaperRepository {
  /** Every account, in the order they were made. */
  accounts(): PaperAccount[];
  /** The account the app trades in (DegenView's `selected_account_id`), if one is selected. */
  selectedAccountId(): EntityId | undefined;
  select(accountId: EntityId): StoreResult<void, 'not_found'>;
  /** Stores a new account under a new id at revision 0, and selects it. */
  createAccount(draft: Draft<PaperAccount>): StoreResult<PaperAccount>;
  /** Deletes the account and all it holds, if still at `basedOn`; a selection of it is cleared. */
  removeAccount(
    accountId: EntityId,
    basedOn: Revision,
  ): StoreResult<void, 'not_found' | 'revision_conflict'>;
  /** The account's book, or `storage_unavailable` when any row of it cannot be read. */
  book(accountId: EntityId): StoreResult<PaperBook, 'not_found'>;
  /** Writes one engine step if the account is still at `basedOn`; its revision goes up by one. */
  commit(
    commit: PaperCommit,
    basedOn: Revision,
  ): StoreResult<PaperBook, 'not_found' | 'revision_conflict'>;
  /**
   * Starts the account over as `account` (its new balance, currency and settings), deleting every
   * order, fill, position and trade, if it is still at `basedOn`.
   */
  reset(
    account: Unrevisioned<PaperAccount>,
    basedOn: Revision,
  ): StoreResult<PaperBook, 'not_found' | 'revision_conflict'>;
  /** The order history, working and finished, newest first. */
  orders(accountId: EntityId, request: PageRequest): StoreResult<Page<PaperOrder>, 'not_found'>;
  fills(accountId: EntityId, request: PageRequest): StoreResult<Page<PaperFill>, 'not_found'>;
  trades(
    accountId: EntityId,
    request: PageRequest,
  ): StoreResult<Page<PaperClosedTrade>, 'not_found'>;
}
