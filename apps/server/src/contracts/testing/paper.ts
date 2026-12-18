import type { EntityId, Revision } from '@md/protocol/base';
import {
  OPEN_ORDER_STATUSES,
  type PaperAccount,
  type PaperClosedTrade,
  type PaperFill,
  type PaperOrder,
  type PaperOrderStatus,
} from '@md/protocol/paper';
import type {
  PaperBook,
  PaperCommit,
  PaperRepository,
  StoredPaperPosition,
} from '../repositories/paper.ts';
import type {
  Draft,
  Page,
  PageRequest,
  StorageFault,
  StoreResult,
  Unrevisioned,
} from '../store.ts';
import { ok, refused } from '../store.ts';
import { copy, IdSequence, pageOf, type Sequenced, stamp, unavailable } from './shared.ts';

/** What one account holds besides itself. */
interface Holdings {
  readonly orders: Map<EntityId, Sequenced<PaperOrder>>;
  readonly fills: Sequenced<PaperFill>[];
  readonly trades: Sequenced<PaperClosedTrade>[];
  positions: StoredPaperPosition[];
}

/** An account and what it holds, as the double keeps them. */
interface Held {
  readonly account: PaperAccount;
  readonly holdings: Holdings;
}

function emptyHoldings(): Holdings {
  return { orders: new Map(), fills: [], trades: [], positions: [] };
}

const OPEN: readonly PaperOrderStatus[] = OPEN_ORDER_STATUSES;

/**
 * Paper accounts and their engine state in memory. `fault` refuses every write, and
 * `unreadable` also the reads that must be whole (the book and the histories).
 */
export class MemoryPaperRepository implements PaperRepository {
  fault: StorageFault | undefined;
  readonly #accounts = new Map<EntityId, PaperAccount>();
  readonly #holdings = new Map<EntityId, Holdings>();
  readonly #ids = new IdSequence('paper-account');
  #selected: EntityId | undefined;
  #seq = 0;

  accounts(): PaperAccount[] {
    return [...this.#accounts.values()].map(copy);
  }

  selectedAccountId(): EntityId | undefined {
    return this.#selected;
  }

  select(accountId: EntityId): StoreResult<void, 'not_found'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    if (!this.#accounts.has(accountId)) return refused({ code: 'not_found' });
    this.#selected = accountId;
    return ok(undefined);
  }

  createAccount(draft: Draft<PaperAccount>): StoreResult<PaperAccount> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const account = stamp<PaperAccount>(draft, this.#ids.next(), 0);
    this.#accounts.set(account.id, account);
    this.#holdings.set(account.id, emptyHoldings());
    this.#selected = account.id;
    return ok(copy(account));
  }

  removeAccount(
    accountId: EntityId,
    basedOn: Revision,
  ): StoreResult<void, 'not_found' | 'revision_conflict'> {
    const checked = this.#check(accountId, basedOn);
    if (!checked.ok) return checked;
    this.#accounts.delete(accountId);
    this.#holdings.delete(accountId);
    if (this.#selected === accountId) this.#selected = undefined;
    return ok(undefined);
  }

  book(accountId: EntityId): StoreResult<PaperBook, 'not_found'> {
    const held = this.#read(accountId);
    if (!held.ok) return held;
    const { account, holdings } = held.value;
    const openOrders = [...holdings.orders.values()]
      .filter(({ item }) => OPEN.includes(item.status))
      .toSorted((a, b) => b.at - a.at || b.seq - a.seq)
      .map(({ item }) => copy(item));
    return ok({ account: copy(account), openOrders, positions: copy(holdings.positions) });
  }

  commit(
    commit: PaperCommit,
    basedOn: Revision,
  ): StoreResult<PaperBook, 'not_found' | 'revision_conflict'> {
    const checked = this.#check(commit.account.id, basedOn);
    if (!checked.ok) return checked;
    const { account, holdings } = checked.value;
    this.#accounts.set(account.id, {
      ...copy(commit.account),
      revision: account.revision + 1,
    });
    for (const order of commit.orders ?? []) {
      const held = holdings.orders.get(order.id);
      holdings.orders.set(order.id, {
        at: order.createdAt,
        seq: held?.seq ?? this.#nextSeq(),
        item: copy(order),
      });
    }
    for (const fill of commit.fills ?? []) {
      holdings.fills.push({ at: fill.at, seq: this.#nextSeq(), item: copy(fill) });
    }
    for (const trade of commit.trades ?? []) {
      holdings.trades.push({ at: trade.exitAt, seq: this.#nextSeq(), item: copy(trade) });
    }
    if (commit.positions !== undefined) holdings.positions = copy([...commit.positions]);
    return this.book(account.id);
  }

  reset(
    account: Unrevisioned<PaperAccount>,
    basedOn: Revision,
  ): StoreResult<PaperBook, 'not_found' | 'revision_conflict'> {
    const checked = this.#check(account.id, basedOn);
    if (!checked.ok) return checked;
    this.#accounts.set(account.id, {
      ...copy(account),
      revision: checked.value.account.revision + 1,
    });
    this.#holdings.set(account.id, emptyHoldings());
    return this.book(account.id);
  }

  orders(accountId: EntityId, request: PageRequest): StoreResult<Page<PaperOrder>, 'not_found'> {
    const held = this.#read(accountId);
    return held.ok ? ok(pageOf([...held.value.holdings.orders.values()], request)) : held;
  }

  fills(accountId: EntityId, request: PageRequest): StoreResult<Page<PaperFill>, 'not_found'> {
    const held = this.#read(accountId);
    return held.ok ? ok(pageOf(held.value.holdings.fills, request)) : held;
  }

  trades(
    accountId: EntityId,
    request: PageRequest,
  ): StoreResult<Page<PaperClosedTrade>, 'not_found'> {
    const held = this.#read(accountId);
    return held.ok ? ok(pageOf(held.value.holdings.trades, request)) : held;
  }

  /** The account and its holdings, unless they are missing or cannot be read whole. */
  #read(accountId: EntityId): StoreResult<Held, 'not_found'> {
    if (this.fault === 'unreadable') return unavailable(this.fault);
    const account = this.#accounts.get(accountId);
    const holdings = this.#holdings.get(accountId);
    if (account === undefined || holdings === undefined) return refused({ code: 'not_found' });
    return ok({ account, holdings });
  }

  /** The account and its holdings, if a write based on `basedOn` may go ahead. */
  #check(
    accountId: EntityId,
    basedOn: Revision,
  ): StoreResult<Held, 'not_found' | 'revision_conflict'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const held = this.#read(accountId);
    if (!held.ok) return held;
    const { revision } = held.value.account;
    return revision === basedOn ? held : refused({ code: 'revision_conflict', revision });
  }

  #nextSeq(): number {
    this.#seq += 1;
    return this.#seq;
  }
}
