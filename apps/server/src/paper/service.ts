// Ported from DegenView src/host/paper/mod.rs (GPL-3.0-only).
// Paper trading on the server (S-08), around the clock and whether or not a browser is open. Each
// change is one engine step of `@md/core/paper` over one account's book: the candidate is computed,
// checked for integrity, committed at the account's revision, and only then published (the leases
// and the quote index move, the answer is given). A refused order the engine recorded for audit is
// committed too, as DegenView saves every candidate it produced. Quotes are never stored: after a
// restart the book is read again and nothing filled is open, so nothing fills twice.
//
// The server holds no snapshot of every account, as DegenView's host does: the store is the state,
// and the service keeps only what the next step needs besides it, the latest quote of each market
// (the marks) and which accounts work orders on which market.
import { randomUUID } from 'node:crypto';
import {
  cancelOrder,
  closePosition,
  computeAccountMetrics,
  createAccount,
  modifyOrder,
  placeOrder,
  processQuote,
  reset,
  updateAccount,
} from '@md/core/paper/engine';
import { integrityIssues } from '@md/core/paper/integrity';
import {
  createEmptyState,
  type EngineResult,
  fromProtocolQuote,
  instrumentKey,
  isOrderWorking,
  type PaperEngineContext,
  type PaperEngineState,
  type PaperQuote,
  type PaperTradingError,
  paperErrorToProtocolCode,
  toEngineOrderRequest,
  toProtocolAccountState,
} from '@md/core/paper/types';
import type { EntityId, MarketRef, Revision } from '@md/protocol/base';
import type { ErrorCode } from '@md/protocol/errors';
import type { Quote } from '@md/protocol/market';
import type {
  PaperAccount,
  PaperAccountCreate,
  PaperAccountList,
  PaperAccountReset,
  PaperAccountState,
  PaperAccountUpdate,
  PaperClosedTrade,
  PaperFill,
  PaperOrder,
  PaperOrderChanges,
  PaperOrderRequest,
  PaperPositionClose,
} from '@md/protocol/paper';
import { MAX_PAGE_SIZE } from '@md/protocol/rest';
import type { Clock } from '../contracts/clock.ts';
import type { Logger } from '../contracts/logger.ts';
import type { Lease, MarketBus, QuotesService } from '../contracts/market.ts';
import type { PaperBook, PaperCommit, PaperRepository } from '../contracts/repositories/paper.ts';
import type { Page, PageRequest, Refusal } from '../contracts/store.ts';
import { paperInstrument } from './instrument.ts';

/** Why the service refused: a protocol code, and what the person is told about this time. */
export type PaperFailure =
  | { readonly code: 'revision_conflict'; readonly revision: Revision }
  | { readonly code: Exclude<ErrorCode, 'revision_conflict'>; readonly detail?: string };

/** What a call of the service answers: the value, or why not. */
export type PaperOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: PaperFailure };

export interface PaperServiceOptions {
  readonly paper: PaperRepository;
  readonly quotes: QuotesService;
  readonly marketBus: MarketBus;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Ids of the orders, fills and trades the engine makes. Default: random UUIDs. */
  readonly mintId?: () => EntityId;
}

/** Paper accounts, their orders and the fills the quotes make. */
export interface PaperService {
  /** Reads every account's book and leases the markets they work orders on or hold. */
  start(): void;
  /** Releases every lease: no quote reaches the books after it. */
  stop(): void;
  accounts(): PaperAccountList;
  createAccount(body: PaperAccountCreate): PaperOutcome<PaperAccount>;
  account(accountId: EntityId): PaperOutcome<PaperAccountState>;
  updateAccount(accountId: EntityId, body: PaperAccountUpdate): PaperOutcome<PaperAccount>;
  removeAccount(accountId: EntityId, basedOn: Revision): PaperOutcome<void>;
  selectAccount(accountId: EntityId): PaperOutcome<PaperAccountList>;
  resetAccount(accountId: EntityId, body: PaperAccountReset): PaperOutcome<PaperAccountState>;
  orders(accountId: EntityId, request: PageRequest): PaperOutcome<Page<PaperOrder>>;
  fills(accountId: EntityId, request: PageRequest): PaperOutcome<Page<PaperFill>>;
  trades(accountId: EntityId, request: PageRequest): PaperOutcome<Page<PaperClosedTrade>>;
  /** Asks for the market's price first, so a market order fills at a current one. */
  placeOrder(accountId: EntityId, request: PaperOrderRequest): Promise<PaperOutcome<PaperOrder>>;
  modifyOrder(
    accountId: EntityId,
    orderId: EntityId,
    changes: PaperOrderChanges,
  ): PaperOutcome<PaperOrder>;
  cancelOrder(accountId: EntityId, orderId: EntityId): PaperOutcome<PaperOrder>;
  /** A market order against the position, placed as `placeOrder` places one. */
  closePosition(
    accountId: EntityId,
    request: PaperPositionClose,
  ): Promise<PaperOutcome<PaperOrder>>;
}

/** What one account needs quoted: the markets it works orders on, and every market it holds. */
interface Tracked {
  /** Instrument keys with a working order (`isOrderWorking`): a quote there may fill. */
  readonly working: ReadonlySet<string>;
  /** Every market of an open order or a position, by instrument key: their marks are kept. */
  readonly markets: ReadonlyMap<string, MarketRef>;
}

interface Watch {
  readonly market: MarketRef;
  readonly leases: readonly Lease[];
}

function ok<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value };
}

function fail(error: PaperFailure): { readonly ok: false; readonly error: PaperFailure } {
  return { ok: false, error };
}

/** A repository's refusal, as the service answers it. */
function refusal(error: Refusal): { readonly ok: false; readonly error: PaperFailure } {
  switch (error.code) {
    case 'revision_conflict':
      return fail({ code: 'revision_conflict', revision: error.revision });
    case 'not_found':
      return fail({ code: 'not_found', detail: 'This paper account no longer exists.' });
    case 'storage_unavailable':
      return fail({
        code: 'storage_unavailable',
        detail:
          error.reason === 'unreadable'
            ? 'Some paper trading data can’t be read, so changes are refused to protect it.'
            : 'The change couldn’t be saved.',
      });
  }
}

/** An engine refusal, by its protocol code, with the engine's own words for the person. */
function engineFailure(error: PaperTradingError): {
  readonly ok: false;
  readonly error: PaperFailure;
} {
  // The engine knows no revisions: none of its errors is a conflict.
  const code = paperErrorToProtocolCode(error) as Exclude<ErrorCode, 'revision_conflict'>;
  return fail({ code, detail: error.message });
}

/** One account's book as the engine's state: oldest order first, as the engine adds them. */
function stateOf(book: PaperBook, marks: ReadonlyMap<string, PaperQuote>): PaperEngineState {
  return {
    ...createEmptyState(),
    accounts: [book.account],
    selectedAccountId: book.account.id,
    orders: book.openOrders.toReversed(),
    positions: book.positions,
    quotes: Object.fromEntries(marks),
  };
}

/** `value` as JSON with every object's keys sorted, so equal records read equal. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, held: unknown) =>
    held !== null && typeof held === 'object' && !Array.isArray(held)
      ? Object.fromEntries(Object.entries(held).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : held,
  );
}

/** What `after` holds that `before` did not, for the account: what the step writes. */
function commitOf(
  before: PaperEngineState,
  after: PaperEngineState,
  accountId: EntityId,
): PaperCommit | undefined {
  const account = after.accounts.find((candidate) => candidate.id === accountId);
  if (account === undefined) return undefined;
  const { revision: _revision, ...unrevisioned } = account;
  const held = new Map(before.orders.map((order) => [order.id, canonical(order)]));
  const orders = after.orders.filter(
    (order) => order.accountId === accountId && held.get(order.id) !== canonical(order),
  );
  const knownFills = new Set(before.fills.map((fill) => fill.id));
  const fills = after.fills.filter((fill) => !knownFills.has(fill.id));
  const knownTrades = new Set(before.closedTrades.map((trade) => trade.id));
  const trades = after.closedTrades.filter((trade) => !knownTrades.has(trade.id));
  const positions = after.positions.filter((position) => position.accountId === accountId);
  const positionsMoved = canonical(positions) !== canonical(before.positions);
  return {
    account: unrevisioned,
    ...(orders.length === 0 ? {} : { orders }),
    ...(fills.length === 0 ? {} : { fills }),
    ...(trades.length === 0 ? {} : { trades }),
    ...(positionsMoved ? { positions } : {}),
  };
}

/** Whether a step changed anything stored: the account, an order, a fill, a trade, a position. */
function changesAnything(before: PaperBook, commit: PaperCommit): boolean {
  const { revision: _revision, ...account } = before.account;
  return (
    commit.orders !== undefined ||
    commit.fills !== undefined ||
    commit.trades !== undefined ||
    commit.positions !== undefined ||
    canonical(commit.account) !== canonical(account)
  );
}

/**
 * The step's state as `integrityIssues` can judge it. A book holds the open orders only, so a
 * bracket's entry that has filled is not in it, and the bracket's link to it cannot be followed
 * from here: every other relation (fills to orders, owners, sizes, prices) is checked as DegenView
 * checks a whole snapshot.
 */
function checkable(state: PaperEngineState): PaperEngineState {
  const ids = new Set(state.orders.map((order) => order.id));
  return {
    ...state,
    orders: state.orders.map((order) => {
      if (order.parentOrderId === undefined || ids.has(order.parentOrderId)) return order;
      const { parentOrderId: _parent, ...unlinked } = order;
      return unlinked;
    }),
  };
}

function trackedOf(book: PaperBook): Tracked {
  const working = new Set<string>();
  const markets = new Map<string, MarketRef>();
  for (const order of book.openOrders) {
    const key = instrumentKey(order.instrument.market);
    markets.set(key, order.instrument.market);
    if (isOrderWorking(order.status)) working.add(key);
  }
  for (const position of book.positions) {
    markets.set(instrumentKey(position.instrument.market), position.instrument.market);
  }
  return { working, markets };
}

/** Creates the paper trading service. Call `start()` once the server listens. */
export function createPaperService(options: PaperServiceOptions): PaperService {
  const { paper, quotes, marketBus, clock } = options;
  const mintId = options.mintId ?? randomUUID;
  const log = options.logger.child({ module: 'paper' });

  /** The latest priced quote of each watched market, by instrument key. */
  const marks = new Map<string, PaperQuote>();
  const tracked = new Map<EntityId, Tracked>();
  const watches = new Map<string, Watch>();
  let running = false;

  const context = (): PaperEngineContext => ({ now: clock.now(), nextId: mintId });

  /** Keeps `quote` as its market's mark unless an older one; the mark it now holds. */
  function absorb(quote: Quote): PaperQuote | undefined {
    const mark = fromProtocolQuote(quote, clock.now());
    if (mark === undefined) return undefined;
    const held = marks.get(mark.instrumentKey);
    if (held !== undefined && mark.timestamp < held.timestamp) return undefined;
    marks.set(mark.instrumentKey, mark);
    return mark;
  }

  function syncWatches(): void {
    if (!running) return;
    const needed = new Map<string, MarketRef>();
    for (const account of tracked.values()) {
      for (const [key, market] of account.markets) needed.set(key, market);
    }
    for (const [key, watch] of watches) {
      if (needed.has(key)) continue;
      watches.delete(key);
      marks.delete(key);
      for (const lease of watch.leases) lease.release();
    }
    for (const [key, market] of needed) {
      if (watches.has(key)) continue;
      watches.set(key, {
        market,
        leases: [
          quotes.lease([market]),
          marketBus.quotes([market], (event) => onQuote(event.quote)),
        ],
      });
      for (const quote of quotes.current([market])) absorb(quote);
    }
  }

  /** Makes `book` what the service goes on from: its markets watched, its orders indexed. */
  function publish(book: PaperBook): void {
    tracked.set(book.account.id, trackedOf(book));
    syncWatches();
  }

  function forget(accountId: EntityId): void {
    tracked.delete(accountId);
    syncWatches();
  }

  /**
   * Commits the step from `before` to `after` at the book's revision when it changed anything,
   * then publishes the committed book. Nothing is published when the commit is refused.
   */
  function persist(
    book: PaperBook,
    before: PaperEngineState,
    after: PaperEngineState,
  ): PaperOutcome<PaperBook> {
    const accountId = book.account.id;
    const commit = commitOf(before, after, accountId);
    if (commit === undefined) return fail({ code: 'not_found' });
    if (!changesAnything(book, commit)) return ok(book);
    const issues = integrityIssues(checkable(after));
    if (issues.length > 0) {
      log.error({ accountId, issues }, 'Paper trading step failed its consistency check');
      return fail({
        code: 'internal_error',
        detail: 'Paper trading data failed a consistency check, so nothing was saved.',
      });
    }
    const committed = paper.commit(commit, book.account.revision);
    if (!committed.ok) return refusal(committed.error);
    publish(committed.value);
    return ok(committed.value);
  }

  /** Persists what an engine call produced, then answers as the call did. */
  function settle<T>(
    book: PaperBook,
    before: PaperEngineState,
    result: EngineResult<T>,
  ): PaperOutcome<{ readonly state: PaperEngineState; readonly value: T }> {
    if (!result.ok && result.state === undefined) return engineFailure(result.error);
    const after = result.state ?? before;
    const saved = persist(book, before, after);
    if (!saved.ok) return saved;
    return result.ok ? ok({ state: after, value: result.value }) : engineFailure(result.error);
  }

  /** The order `orderId` in the state, as the step left it. */
  function orderIn(state: PaperEngineState, orderId: EntityId): PaperOutcome<PaperOrder> {
    const order = state.orders.find((candidate) => candidate.id === orderId);
    return order === undefined ? fail({ code: 'not_found' }) : ok(order);
  }

  function readBook(accountId: EntityId): PaperOutcome<PaperBook> {
    const read = paper.book(accountId);
    return read.ok ? read : refusal(read.error);
  }

  /** The book valued at the marks: what the trading panel shows of the account. */
  function stateAnswer(book: PaperBook): PaperOutcome<PaperAccountState> {
    const state = stateOf(book, marks);
    const metrics = computeAccountMetrics(state, book.account.id);
    const answer = toProtocolAccountState(state, book.account.id, metrics);
    return answer === undefined ? fail({ code: 'not_found' }) : ok(answer);
  }

  /** Fills what `mark` reaches in one account, committing before anything else sees it. */
  function fillFrom(accountId: EntityId, mark: PaperQuote): void {
    const read = paper.book(accountId);
    if (!read.ok) {
      if (read.error.code === 'not_found') forget(accountId);
      else log.warn({ accountId, reason: read.error.reason }, 'Paper book unreadable; not filled');
      return;
    }
    const before = stateOf(read.value, marks);
    const result = processQuote(before, mark, context());
    const saved = persist(read.value, before, result.state ?? before);
    if (!saved.ok) {
      log.warn(
        { accountId, code: saved.error.code },
        'Paper fills not saved; they are tried again',
      );
    }
  }

  // Only a watch's bus subscription calls it, and `stop` releases every one: a released listener
  // hears nothing more (`MarketBus`), so no quote reaches a stopped service.
  function onQuote(quote: Quote): void {
    const mark = absorb(quote);
    if (mark === undefined) return;
    for (const [accountId, account] of [...tracked]) {
      if (account.working.has(mark.instrumentKey)) fillFrom(accountId, mark);
    }
  }

  /** Asks the providers for the market's price now, so the step works from a current one. */
  async function refreshMark(market: MarketRef): Promise<void> {
    for (const quote of await quotes.request([market], { lane: 'interactive' })) absorb(quote);
  }

  /** Whether the account ever had `orderId`, looking through its whole order history. */
  function hadOrder(accountId: EntityId, orderId: EntityId): PaperOutcome<boolean> {
    let cursor: string | undefined;
    for (;;) {
      const page = paper.orders(accountId, {
        limit: MAX_PAGE_SIZE,
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (!page.ok) return refusal(page.error);
      if (page.value.items.some((order) => order.id === orderId)) return ok(true);
      if (page.value.nextCursor === undefined) return ok(false);
      cursor = page.value.nextCursor;
    }
  }

  /** The book, if `orderId` is open in it; otherwise why it cannot be acted on. */
  function bookWithOrder(accountId: EntityId, orderId: EntityId): PaperOutcome<PaperBook> {
    const read = readBook(accountId);
    if (!read.ok) return read;
    if (read.value.openOrders.some((order) => order.id === orderId)) return read;
    const had = hadOrder(accountId, orderId);
    if (!had.ok) return had;
    return had.value
      ? fail({ code: 'paper_order_not_modifiable', detail: 'The order has already finished.' })
      : fail({ code: 'not_found', detail: 'This order doesn’t exist.' });
  }

  function accountList(): PaperAccountList {
    const accounts = paper.accounts();
    const selectedId = paper.selectedAccountId();
    return selectedId === undefined ? { accounts } : { accounts, selectedId };
  }

  return {
    start(): void {
      if (running) return;
      running = true;
      for (const account of paper.accounts()) {
        const read = paper.book(account.id);
        if (read.ok) tracked.set(account.id, trackedOf(read.value));
        else log.warn({ accountId: account.id }, 'Paper book unreadable at start; not watched');
      }
      syncWatches();
    },

    stop(): void {
      if (!running) return;
      running = false;
      for (const watch of watches.values()) {
        for (const lease of watch.leases) lease.release();
      }
      watches.clear();
      marks.clear();
      tracked.clear();
    },

    accounts: accountList,

    createAccount(body) {
      const made = createAccount(
        createEmptyState(),
        {
          name: body.name,
          currency: body.currency,
          initialBalance: body.initialBalance,
          settings: body.settings,
        },
        context(),
      );
      if (!made.ok) return engineFailure(made.error);
      const account = made.state.accounts[0];
      if (account === undefined) return fail({ code: 'internal_error' });
      const { id: _id, revision: _revision, ...draft } = account;
      const created = paper.createAccount(draft);
      if (!created.ok) return refusal(created.error);
      return ok(created.value);
    },

    account(accountId) {
      const read = readBook(accountId);
      return read.ok ? stateAnswer(read.value) : read;
    },

    updateAccount(accountId, body) {
      const read = readBook(accountId);
      if (!read.ok) return read;
      const { account } = read.value;
      if (account.revision !== body.revision) {
        return fail({ code: 'revision_conflict', revision: account.revision });
      }
      const updated = updateAccount(stateOf(read.value, marks), accountId, {
        name: body.name,
        settings: body.settings,
      });
      if (!updated.ok) return engineFailure(updated.error);
      const { revision: _revision, ...unrevisioned } = updated.value;
      const committed = paper.commit({ account: unrevisioned }, body.revision);
      if (!committed.ok) return refusal(committed.error);
      publish(committed.value);
      return ok(committed.value.account);
    },

    removeAccount(accountId, basedOn) {
      const removed = paper.removeAccount(accountId, basedOn);
      if (!removed.ok) return refusal(removed.error);
      forget(accountId);
      // DegenView's `delete_account` selects the first account left.
      const first = paper.accounts()[0];
      if (paper.selectedAccountId() === undefined && first !== undefined) {
        const selected = paper.select(first.id);
        if (!selected.ok) log.warn({ accountId: first.id }, 'Could not select the account left');
      }
      return ok(undefined);
    },

    selectAccount(accountId) {
      const selected = paper.select(accountId);
      return selected.ok ? ok(accountList()) : refusal(selected.error);
    },

    resetAccount(accountId, body) {
      const read = readBook(accountId);
      if (!read.ok) return read;
      if (read.value.account.revision !== body.revision) {
        return fail({ code: 'revision_conflict', revision: read.value.account.revision });
      }
      const started = reset(stateOf(read.value, marks), context(), {
        accountId,
        currency: body.currency,
        initialBalance: body.initialBalance,
        settings: body.settings,
      });
      if (!started.ok) return engineFailure(started.error);
      const account = started.state.accounts[0];
      if (account === undefined) return fail({ code: 'not_found' });
      const { revision: _revision, ...unrevisioned } = account;
      const written = paper.reset(unrevisioned, body.revision);
      if (!written.ok) return refusal(written.error);
      publish(written.value);
      return stateAnswer(written.value);
    },

    orders(accountId, request) {
      const page = paper.orders(accountId, request);
      return page.ok ? page : refusal(page.error);
    },

    fills(accountId, request) {
      const page = paper.fills(accountId, request);
      return page.ok ? page : refusal(page.error);
    },

    trades(accountId, request) {
      const page = paper.trades(accountId, request);
      return page.ok ? page : refusal(page.error);
    },

    async placeOrder(accountId, request) {
      const instrument = paperInstrument(request.market);
      if (instrument === undefined) {
        return fail({
          code: 'paper_unsupported_market',
          detail: 'Paper trading can’t settle this market in any account currency.',
        });
      }
      const exists = readBook(accountId);
      if (!exists.ok) return exists;
      await refreshMark(request.market);
      // Read again after the wait: a quote may have filled something meanwhile.
      const read = readBook(accountId);
      if (!read.ok) return read;
      const before = stateOf(read.value, marks);
      const placed = placeOrder(
        before,
        toEngineOrderRequest(accountId, request, instrument),
        context(),
      );
      const settled = settle(read.value, before, placed);
      return settled.ok ? orderIn(settled.value.state, settled.value.value) : settled;
    },

    modifyOrder(accountId, orderId, changes) {
      const read = bookWithOrder(accountId, orderId);
      if (!read.ok) return read;
      const before = stateOf(read.value, marks);
      const settled = settle(read.value, before, modifyOrder(before, orderId, changes, context()));
      return settled.ok ? orderIn(settled.value.state, orderId) : settled;
    },

    cancelOrder(accountId, orderId) {
      const read = bookWithOrder(accountId, orderId);
      if (!read.ok) return read;
      const before = stateOf(read.value, marks);
      const settled = settle(read.value, before, cancelOrder(before, orderId, context()));
      return settled.ok ? orderIn(settled.value.state, orderId) : settled;
    },

    async closePosition(accountId, request) {
      const key = instrumentKey(request.market);
      const exists = readBook(accountId);
      if (!exists.ok) return exists;
      const held = (book: PaperBook) =>
        book.positions.some((position) => instrumentKey(position.instrument.market) === key);
      if (!held(exists.value)) {
        return fail({ code: 'not_found', detail: 'There is no open position in this market.' });
      }
      await refreshMark(request.market);
      const read = readBook(accountId);
      if (!read.ok) return read;
      if (!held(read.value)) {
        return fail({
          code: 'not_found',
          detail: 'The position closed while the price was asked.',
        });
      }
      const before = stateOf(read.value, marks);
      const placed = closePosition(before, accountId, request.market, request.reverse, context());
      const settled = settle(read.value, before, placed);
      return settled.ok ? orderIn(settled.value.state, settled.value.value) : settled;
    },
  };
}
