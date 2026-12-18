// Paper accounts (a document table) and what each holds: orders, fills, positions and closed
// trades, one payload row each (DegenView's `paper_*` tables, saved in one transaction by
// `save_paper_trading`). An engine step is committed whole at the account's revision.
import type { EntityId, Revision } from '@md/protocol/base';
import {
  OPEN_ORDER_STATUSES,
  PaperAccount,
  PaperClosedTrade,
  PaperFill,
  PaperOrder,
  type PaperOrderStatus,
  PaperPosition,
} from '@md/protocol/paper';
import { type ZodType, z } from 'zod';
import type {
  PaperBook,
  PaperCommit,
  PaperRepository,
  StoredPaperPosition,
} from '../contracts/repositories/paper.ts';
import type { Draft, Page, PageRequest, StoreResult, Unrevisioned } from '../contracts/store.ts';
import { ok, refused } from '../contracts/store.ts';
import { type DocumentRow, SqliteDocumentStore } from './documents.ts';
import { readKeyed, removeKeyed, SETTING_KEYS, writeKeyed } from './keyed.ts';
import {
  type Context,
  checked,
  pageOf,
  read,
  readable,
  recordOf,
  unavailable,
  write,
} from './rows.ts';
import type { SqlRow } from './sqlite.ts';

const OPEN: readonly PaperOrderStatus[] = OPEN_ORDER_STATUSES;

const SelectedAccount = z.string().min(1);

/** The tables of what an account holds, and how each row is read. */
const HOLDINGS = [
  { table: 'paper_order', schema: PaperOrder },
  { table: 'paper_fill', schema: PaperFill },
  { table: 'paper_trade', schema: PaperClosedTrade },
  { table: 'paper_position', schema: PaperPosition },
] as const;

function decoder<T>(schema: ZodType): (row: SqlRow) => T | undefined {
  return (row) => recordOf<T>(schema, row.payload, {});
}

const orderOf = decoder<PaperOrder>(PaperOrder);
const fillOf = decoder<PaperFill>(PaperFill);
const tradeOf = decoder<PaperClosedTrade>(PaperClosedTrade);
const positionOf = decoder<StoredPaperPosition>(PaperPosition);

/** The accounts' document table, with the parts of it the repository writes through. */
class AccountTable extends SqliteDocumentStore<PaperAccount> {
  constructor(context: Context) {
    super(context, 'paper_account', PaperAccount);
  }

  held(id: EntityId): DocumentRow<PaperAccount> | undefined {
    return this.row(id);
  }

  unreadable(): boolean {
    return this.holdsUnreadable();
  }

  add(draft: Draft<PaperAccount>): StoreResult<PaperAccount> {
    return this.insertRow(draft);
  }

  put(account: Unrevisioned<PaperAccount>, revision: Revision): StoreResult<PaperAccount> {
    return this.updateRow(account, revision);
  }
}

/**
 * Every write is refused (`unreadable`) while an account cannot be read, as DegenView saves the
 * accounts whole. What the engine continues from is whole or refused: the book (the account, its
 * working orders and its positions), each page of a history, and a reset or a delete, which would
 * take every row of the account with it.
 */
export class SqlitePaperRepository implements PaperRepository {
  readonly #context: Context;
  readonly #accounts: AccountTable;

  constructor(context: Context) {
    this.#context = context;
    this.#accounts = new AccountTable(context);
  }

  accounts(): PaperAccount[] {
    return this.#accounts.list();
  }

  selectedAccountId(): EntityId | undefined {
    const held = readKeyed(this.#context.database, SETTING_KEYS.selectedPaperAccount);
    return readable<EntityId>(SelectedAccount, held?.value);
  }

  select(accountId: EntityId): StoreResult<void, 'not_found'> {
    return write(this.#context, 'paper.select', () => {
      if (this.#accounts.unreadable()) return unavailable('unreadable');
      if (this.#accounts.held(accountId) === undefined) return refused({ code: 'not_found' });
      writeKeyed(this.#context.database, SETTING_KEYS.selectedPaperAccount, accountId, 0);
      return ok(undefined);
    });
  }

  createAccount(draft: Draft<PaperAccount>): StoreResult<PaperAccount> {
    return write(this.#context, 'paper.create', () => {
      if (this.#accounts.unreadable()) return unavailable('unreadable');
      const created = this.#accounts.add(draft);
      if (!created.ok) return created;
      writeKeyed(this.#context.database, SETTING_KEYS.selectedPaperAccount, created.value.id, 0);
      return created;
    });
  }

  removeAccount(
    accountId: EntityId,
    basedOn: Revision,
  ): StoreResult<void, 'not_found' | 'revision_conflict'> {
    return write(this.#context, 'paper.remove', () => {
      const checkedAccount = this.#writable(accountId, basedOn);
      if (!checkedAccount.ok) return checkedAccount;
      if (this.#holdsUnreadable(accountId)) return unavailable('unreadable');
      this.#context.database.run('DELETE FROM paper_account WHERE id = ?', accountId);
      if (this.selectedAccountId() === accountId) {
        removeKeyed(this.#context.database, SETTING_KEYS.selectedPaperAccount);
      }
      return ok(undefined);
    });
  }

  book(accountId: EntityId): StoreResult<PaperBook, 'not_found'> {
    return read(this.#context, 'paper.book', () => this.#book(accountId));
  }

  commit(
    commit: PaperCommit,
    basedOn: Revision,
  ): StoreResult<PaperBook, 'not_found' | 'revision_conflict'> {
    const accountId = commit.account.id;
    return write(this.#context, 'paper.commit', () => {
      const checkedAccount = this.#writable(accountId, basedOn);
      if (!checkedAccount.ok) return checkedAccount;
      // The step was computed from the book: it must still read whole.
      const book = this.#book(accountId);
      if (!book.ok) return book;
      const { database } = this.#context;
      for (const order of commit.orders ?? []) {
        const held = database.get(
          'SELECT payload FROM paper_order WHERE account_id = ? AND id = ?',
          accountId,
          order.id,
        );
        if (held !== undefined && orderOf(held) === undefined) return unavailable('unreadable');
      }
      const account = this.#accounts.put(commit.account, basedOn + 1);
      if (!account.ok) return account;
      for (const order of commit.orders ?? []) {
        const invalid = checked(this.#context, 'paper_order', PaperOrder, order);
        if (invalid !== undefined) return invalid;
        database.run(
          `INSERT INTO paper_order (account_id, id, at, open, payload) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (account_id, id)
           DO UPDATE SET at = excluded.at, open = excluded.open, payload = excluded.payload`,
          accountId,
          order.id,
          order.createdAt,
          OPEN.includes(order.status) ? 1 : 0,
          JSON.stringify(order),
        );
      }
      for (const fill of commit.fills ?? []) {
        const invalid = checked(this.#context, 'paper_fill', PaperFill, fill);
        if (invalid !== undefined) return invalid;
        database.run(
          'INSERT INTO paper_fill (account_id, at, payload) VALUES (?, ?, ?)',
          accountId,
          fill.at,
          JSON.stringify(fill),
        );
      }
      for (const trade of commit.trades ?? []) {
        const invalid = checked(this.#context, 'paper_trade', PaperClosedTrade, trade);
        if (invalid !== undefined) return invalid;
        database.run(
          'INSERT INTO paper_trade (account_id, at, payload) VALUES (?, ?, ?)',
          accountId,
          trade.exitAt,
          JSON.stringify(trade),
        );
      }
      if (commit.positions !== undefined) {
        const replaced = this.#replacePositions(accountId, commit.positions);
        if (!replaced.ok) return replaced;
      }
      return this.#book(accountId);
    });
  }

  reset(
    account: Unrevisioned<PaperAccount>,
    basedOn: Revision,
  ): StoreResult<PaperBook, 'not_found' | 'revision_conflict'> {
    return write(this.#context, 'paper.reset', () => {
      const checkedAccount = this.#writable(account.id, basedOn);
      if (!checkedAccount.ok) return checkedAccount;
      if (this.#holdsUnreadable(account.id)) return unavailable('unreadable');
      const written = this.#accounts.put(account, basedOn + 1);
      if (!written.ok) return written;
      for (const { table } of HOLDINGS) {
        this.#context.database.run(`DELETE FROM ${table} WHERE account_id = ?`, account.id);
      }
      return this.#book(account.id);
    });
  }

  orders(accountId: EntityId, request: PageRequest): StoreResult<Page<PaperOrder>, 'not_found'> {
    return this.#page(accountId, 'paper_order', request, orderOf);
  }

  fills(accountId: EntityId, request: PageRequest): StoreResult<Page<PaperFill>, 'not_found'> {
    return this.#page(accountId, 'paper_fill', request, fillOf);
  }

  trades(
    accountId: EntityId,
    request: PageRequest,
  ): StoreResult<Page<PaperClosedTrade>, 'not_found'> {
    return this.#page(accountId, 'paper_trade', request, tradeOf);
  }

  /** The account, read whole: missing, or refused when it cannot be read. */
  #account(accountId: EntityId): StoreResult<PaperAccount, 'not_found'> {
    const held = this.#accounts.held(accountId);
    if (held === undefined) return refused({ code: 'not_found' });
    return held.document === undefined ? unavailable('unreadable') : ok(held.document);
  }

  /** Whether a write based on `basedOn` may change the account. */
  #writable(
    accountId: EntityId,
    basedOn: Revision,
  ): StoreResult<void, 'not_found' | 'revision_conflict'> {
    if (this.#accounts.unreadable()) return unavailable('unreadable');
    const held = this.#accounts.held(accountId);
    if (held === undefined) return refused({ code: 'not_found' });
    if (held.revision !== basedOn) {
      return refused({ code: 'revision_conflict', revision: held.revision });
    }
    return ok(undefined);
  }

  #book(accountId: EntityId): StoreResult<PaperBook, 'not_found'> {
    const account = this.#account(accountId);
    if (!account.ok) return account;
    const { database } = this.#context;
    const openOrders = database
      .all(
        `SELECT payload FROM paper_order WHERE account_id = ? AND open = 1
         ORDER BY at DESC, seq DESC`,
        accountId,
      )
      .map(orderOf);
    const positions = database
      .all('SELECT payload FROM paper_position WHERE account_id = ? ORDER BY seq', accountId)
      .map(positionOf);
    if (openOrders.includes(undefined) || positions.includes(undefined)) {
      return unavailable('unreadable');
    }
    return ok({
      account: account.value,
      openOrders: openOrders.filter((order) => order !== undefined),
      positions: positions.filter((position) => position !== undefined),
    });
  }

  #replacePositions(
    accountId: EntityId,
    positions: readonly StoredPaperPosition[],
  ): StoreResult<void> {
    this.#context.database.run('DELETE FROM paper_position WHERE account_id = ?', accountId);
    for (const position of positions) {
      const invalid = checked(this.#context, 'paper_position', PaperPosition, position);
      if (invalid !== undefined) return invalid;
      this.#context.database.run(
        'INSERT INTO paper_position (account_id, payload) VALUES (?, ?)',
        accountId,
        JSON.stringify(position),
      );
    }
    return ok(undefined);
  }

  /** Whether any row the account holds cannot be read. */
  #holdsUnreadable(accountId: EntityId): boolean {
    return HOLDINGS.some(({ table, schema }) => {
      for (const row of this.#context.database.iterate(
        `SELECT payload FROM ${table} WHERE account_id = ?`,
        accountId,
      )) {
        if (recordOf(schema, row.payload, {}) === undefined) return true;
      }
      return false;
    });
  }

  #page<T>(
    accountId: EntityId,
    table: (typeof HOLDINGS)[number]['table'],
    request: PageRequest,
    decode: (row: SqlRow) => T | undefined,
  ): StoreResult<Page<T>, 'not_found'> {
    return read(this.#context, `${table}.page`, () => {
      const account = this.#account(accountId);
      if (!account.ok) return account;
      const page = pageOf(
        this.#context.database,
        { sql: `SELECT seq, at, payload FROM ${table} WHERE account_id = ?`, params: [accountId] },
        request,
        decode,
        'refuse',
      );
      return page === undefined ? unavailable('unreadable') : ok(page);
    });
  }
}
