// Ported from DegenView src/host/portfolio/mod.rs (GPL-3.0-only).
// Portfolios on the server (S-09): the ledger edits of `@md/core/portfolio`'s `PortfolioLedger`
// checked on a candidate and written all or none, the valuation of a selection from live quotes
// (revalued for price moves at most every 2 s, at once after an edit), the statistics, the daily
// value history kept by the history keeper, and CSV import (a preview, then the import) and export.
//
// The ledger never bumps a portfolio's revision and allows any name; as the C-10a notes ask, a
// name another portfolio has is refused here (`portfolio_duplicate_name`), and so is an order that
// does not name every portfolio. An import skips a transaction its source and external id show is
// already held, as the protocol says, where DegenView refuses the whole file.
import { randomUUID } from 'node:crypto';
import { marketKey } from '@md/core/market/instrument';
import {
  type CsvPreview,
  exportHistory,
  exportHoldings,
  exportTransactions,
  type ImportedTransaction,
  previewCsv,
} from '@md/core/portfolio/csv';
import { PortfolioLedger } from '@md/core/portfolio/ledger';
import { filterHistoryRange, portfolioStatisticsWithClosed } from '@md/core/portfolio/statistics';
import {
  currencyDisplayName,
  emptyLedgerSnapshot,
  isDuplicateName,
  normalizeName,
  type PortfolioError,
  portfolioErrorMessage,
  uniqueCopyName,
} from '@md/core/portfolio/types';
import {
  type Converted,
  convertHistory,
  openAssets,
  type Valuation,
  valueSelection,
} from '@md/core/portfolio/valuation';
import { type ZoneOffsetAt, zoneOffset } from '@md/core/portfolio/zone';
import type { EntityId, EpochMs, MarketRef, Revision } from '@md/protocol/base';
import type { ErrorCode } from '@md/protocol/errors';
import type {
  Portfolio,
  PortfolioCreate,
  PortfolioCurrency,
  PortfolioExportQuery,
  PortfolioHistory,
  PortfolioHistoryQuery,
  PortfolioHoldings,
  PortfolioHoldingsSort,
  PortfolioImportPreview,
  PortfolioImportResult,
  PortfolioList,
  PortfolioRemap,
  PortfolioRemapResult,
  PortfolioSelection,
  PortfolioStatistics,
  PortfolioTransaction,
  PortfolioTransactionCreate,
  PortfolioTransactionList,
  PortfolioTransactionUpdate,
  PortfolioUpdate,
  ValuationSnapshot,
} from '@md/protocol/portfolio';
import type { TextFile } from '@md/protocol/rest';
import type { Clock, Timer } from '../contracts/clock.ts';
import type { Logger } from '../contracts/logger.ts';
import type { CandleService, Lease, QuotesService } from '../contracts/market.ts';
import type { LedgerEdit, PortfolioRepository } from '../contracts/repositories/portfolio.ts';
import type { Draft, Refusal } from '../contracts/store.ts';
import { createHistoryKeeper } from './history.ts';
import { type ExchangeRates, SAME_CURRENCY_ONLY } from './rates.ts';

/** The most often a valued selection is revalued for price moves alone (`REFRESH_INTERVAL`). */
export const REFRESH_INTERVAL_MS = 2_000;
/** How often the daily histories are looked at, for a new day or an edit to rebuild from. */
export const HISTORY_CHECK_MS = 10 * 60_000;

/** Why the service refused: a protocol code, and what the person is told about this time. */
export type PortfolioFailure =
  | { readonly code: 'revision_conflict'; readonly revision: Revision }
  | { readonly code: Exclude<ErrorCode, 'revision_conflict'>; readonly detail?: string };

/** What a call of the service answers: the value, or why not. */
export type PortfolioOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: PortfolioFailure };

export interface PortfolioServiceOptions {
  readonly portfolios: PortfolioRepository;
  readonly quotes: QuotesService;
  readonly candles: CandleService;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Default: a currency converts only into itself. */
  readonly rates?: ExchangeRates;
  /** Ids the ledger gives transactions it checks before they are stored. Default: random UUIDs. */
  readonly mintId?: () => EntityId;
}

/** The portfolios, their ledgers, their valuation, history and statistics. */
export interface PortfolioService {
  /** Leases the held markets and keeps the daily histories from now on. */
  start(): void;
  /** Releases the leases and waits for the rebuilds in flight. */
  stop(): Promise<void>;
  list(): PortfolioList;
  create(body: PortfolioCreate): PortfolioOutcome<Portfolio>;
  get(portfolioId: EntityId): PortfolioOutcome<Portfolio>;
  update(portfolioId: EntityId, body: PortfolioUpdate): PortfolioOutcome<Portfolio>;
  remove(portfolioId: EntityId, basedOn: Revision): PortfolioOutcome<void>;
  duplicate(portfolioId: EntityId): PortfolioOutcome<Portfolio>;
  reorder(ids: readonly EntityId[]): PortfolioOutcome<PortfolioList>;
  transactions(portfolioId: EntityId): PortfolioOutcome<PortfolioTransactionList>;
  addTransaction(
    portfolioId: EntityId,
    body: PortfolioTransactionCreate,
  ): PortfolioOutcome<PortfolioTransaction>;
  updateTransaction(
    portfolioId: EntityId,
    transactionId: EntityId,
    body: PortfolioTransactionUpdate,
  ): PortfolioOutcome<PortfolioTransaction>;
  removeTransaction(
    portfolioId: EntityId,
    transactionId: EntityId,
    basedOn: Revision,
  ): PortfolioOutcome<void>;
  remap(portfolioId: EntityId, body: PortfolioRemap): PortfolioOutcome<PortfolioRemapResult>;
  holdings(selection: PortfolioSelection): PortfolioOutcome<PortfolioHoldings>;
  statistics(selection: PortfolioSelection): PortfolioOutcome<PortfolioStatistics>;
  history(query: PortfolioHistoryQuery): Promise<PortfolioOutcome<PortfolioHistory>>;
  previewImport(csv: string): PortfolioImportPreview;
  importCsv(csv: string): PortfolioOutcome<PortfolioImportResult>;
  exportCsv(query: PortfolioExportQuery): PortfolioOutcome<TextFile>;
}

/** Which portfolios a view covers, in what currency, sorted how. */
interface Scope {
  readonly portfolios: readonly Portfolio[];
  readonly ids: ReadonlySet<EntityId>;
  readonly currency: PortfolioCurrency;
  readonly sort: PortfolioHoldingsSort;
}

/** A valuation kept for the throttle, and when it was made. */
interface Kept {
  readonly at: EpochMs;
  readonly valued: Converted<Valuation>;
}

function ok<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value };
}

function fail(error: PortfolioFailure): { readonly ok: false; readonly error: PortfolioFailure } {
  return { ok: false, error };
}

function refusal(error: Refusal): { readonly ok: false; readonly error: PortfolioFailure } {
  switch (error.code) {
    case 'revision_conflict':
      return fail({ code: 'revision_conflict', revision: error.revision });
    case 'not_found':
      return fail({ code: 'not_found', detail: 'This portfolio or transaction no longer exists.' });
    case 'storage_unavailable':
      return fail({
        code: 'storage_unavailable',
        detail:
          error.reason === 'unreadable'
            ? 'Some portfolio data can’t be read, so changes are refused to protect it.'
            : 'The change couldn’t be saved.',
      });
  }
}

/** A ledger refusal by its protocol code (the C-10a mapping), in the ledger's own words. */
function ledgerFailure(error: PortfolioError): {
  readonly ok: false;
  readonly error: PortfolioFailure;
} {
  const detail = portfolioErrorMessage(error);
  switch (error.kind) {
    case 'insufficient_holdings':
      return fail({ code: 'portfolio_insufficient_holdings', detail });
    case 'duplicate_external_transaction':
      return fail({ code: 'portfolio_duplicate_external_transaction', detail });
    case 'portfolio_not_found':
    case 'transaction_not_found':
      return fail({ code: 'not_found', detail });
    case 'invalid_quantity':
    case 'missing_price':
    case 'invalid_price':
    case 'invalid_asset':
    case 'unsupported_currency':
      return fail({ code: 'invalid_request', detail });
  }
}

function unconvertible(from: PortfolioCurrency, to: PortfolioCurrency): string {
  return `Amounts can’t be shown in ${currencyDisplayName(to)}: no exchange rate from ${currencyDisplayName(from)} is available.`;
}

/** `transaction` as the store takes a new one. */
function draftOf(transaction: PortfolioTransaction): Draft<PortfolioTransaction> {
  const { id: _id, revision: _revision, ...draft } = transaction;
  return draft;
}

/** One portfolio's ledger as `PortfolioLedger` mutates it. */
function ledgerFor(
  portfolio: Portfolio,
  transactions: readonly PortfolioTransaction[],
  now: () => EpochMs,
  mintId: () => EntityId,
): PortfolioLedger {
  return new PortfolioLedger(
    { ...emptyLedgerSnapshot(), portfolios: [portfolio], transactions },
    { now, mintId },
  );
}

/** Whether a transaction with this source and external id is held: an import skips it. */
function held(
  transactions: readonly Pick<PortfolioTransaction, 'portfolioId' | 'source' | 'externalId'>[],
  candidate: Pick<PortfolioTransaction, 'portfolioId' | 'source' | 'externalId'>,
): boolean {
  return (
    candidate.externalId !== undefined &&
    transactions.some(
      (transaction) =>
        transaction.portfolioId === candidate.portfolioId &&
        transaction.source === candidate.source &&
        transaction.externalId === candidate.externalId,
    )
  );
}

/** Creates the portfolio service. Call `start()` once the server listens. */
export function createPortfolioService(options: PortfolioServiceOptions): PortfolioService {
  const { portfolios, quotes, clock } = options;
  const rates = options.rates ?? SAME_CURRENCY_ONLY;
  const mintId = options.mintId ?? randomUUID;
  const log = options.logger.child({ module: 'portfolio' });
  const keeper = createHistoryKeeper({
    portfolios,
    candles: options.candles,
    rates,
    clock,
    logger: options.logger,
  });
  const now = () => clock.now();

  /** Valuations of the ledgers as they are now: every write empties it. */
  const kept = new Map<string, Kept>();
  const leases = new Map<string, Lease>();
  /** The zone the person reads times in, as the last history request said; UTC before one. */
  let zone: ZoneOffsetAt = () => 0;
  let timer: Timer | undefined;

  function ledger(portfolioId: EntityId): PortfolioOutcome<PortfolioTransaction[]> {
    const read = portfolios.ledger(portfolioId);
    return read.ok ? read : refusal(read.error);
  }

  function portfolio(portfolioId: EntityId): PortfolioOutcome<Portfolio> {
    const found = portfolios.get(portfolioId);
    return found === undefined
      ? fail({ code: 'not_found', detail: 'This portfolio doesn’t exist.' })
      : ok(found);
  }

  function active(): Portfolio[] {
    return portfolios.list().filter((each) => !each.archived);
  }

  /** Keeps every market an active portfolio holds leased, so its quote stays current. */
  function syncLeases(): void {
    if (timer === undefined) return;
    const needed = new Map<string, MarketRef>();
    for (const each of active()) {
      const read = portfolios.ledger(each.id);
      if (!read.ok) continue;
      for (const asset of openAssets(read.value, new Set([each.id]))) {
        needed.set(marketKey(asset.market), asset.market);
      }
    }
    for (const [key, lease] of leases) {
      if (needed.has(key)) continue;
      leases.delete(key);
      lease.release();
    }
    for (const [key, market] of needed) {
      if (!leases.has(key)) leases.set(key, quotes.lease([market]));
    }
  }

  function refreshHistories(): void {
    for (const each of active()) keeper.refresh(each, zone);
  }

  /** After a write: older valuations are void, the leases and the history follow the ledger. */
  function changed(): void {
    kept.clear();
    syncLeases();
    if (timer !== undefined) refreshHistories();
  }

  function scope(selection: PortfolioSelection): PortfolioOutcome<Scope> {
    if (selection.portfolioId !== undefined) {
      const found = portfolio(selection.portfolioId);
      if (!found.ok) return found;
      return ok({
        portfolios: [found.value],
        ids: new Set([found.value.id]),
        currency: selection.currency ?? found.value.baseCurrency,
        sort: found.value.holdingsSort,
      });
    }
    const all = active();
    return ok({
      portfolios: all,
      ids: new Set(all.map((each) => each.id)),
      currency: selection.currency ?? 'usd',
      sort: 'current_value',
    });
  }

  function ledgers(selected: Scope): PortfolioOutcome<PortfolioTransaction[]> {
    const transactions: PortfolioTransaction[] = [];
    for (const each of selected.portfolios) {
      const read = ledger(each.id);
      if (!read.ok) return read;
      transactions.push(...read.value);
    }
    return ok(transactions);
  }

  /** The selection valued now, or as it was valued less than the refresh interval ago. */
  function valuation(selected: Scope): PortfolioOutcome<Kept> {
    const key = `${[...selected.ids].join(',')}|${selected.currency}|${selected.sort}`;
    const at = clock.now();
    const previous = kept.get(key);
    if (previous !== undefined && at - previous.at < REFRESH_INTERVAL_MS) return ok(previous);
    const read = ledgers(selected);
    if (!read.ok) return read;
    const markets = openAssets(read.value, selected.ids).map((asset) => asset.market);
    const valued = valueSelection(
      read.value,
      selected.ids,
      quotes.current(markets),
      selected.currency,
      selected.sort,
      rates,
      at,
    );
    if (valued === undefined) {
      return fail({
        code: 'portfolio_ledger_invalid',
        detail:
          'A sale, transfer or fee takes more than was held at its date, so nothing is valued.',
      });
    }
    const next: Kept = { at, valued };
    kept.set(key, next);
    return ok(next);
  }

  function storedHistory(selected: Scope): PortfolioOutcome<Converted<PortfolioHistory['points']>> {
    const series: { baseCurrency: PortfolioCurrency; points: PortfolioHistory['points'] }[] = [];
    for (const each of selected.portfolios) {
      const read = portfolios.history(each.id);
      if (!read.ok) return refusal(read.error);
      series.push({ baseCurrency: each.baseCurrency, points: read.value.points });
    }
    return ok(convertHistory(series, selected.currency, rates));
  }

  /** The import a CSV makes: its rows, less those already held, with a warning for each. */
  function preview(csv: string): CsvPreview {
    const read = previewCsv(csv, portfolios.list());
    const transactions: ImportedTransaction[] = [];
    const warnings = [...read.warnings];
    const ledgersById = new Map<EntityId, readonly PortfolioTransaction[]>();
    const heldBy = (portfolioId: EntityId): readonly PortfolioTransaction[] => {
      const known = ledgersById.get(portfolioId);
      if (known !== undefined) return known;
      // A ledger that cannot be read holds nothing to skip here; the import itself refuses it.
      const read = portfolios.ledger(portfolioId);
      const existing = read.ok ? read.value : [];
      ledgersById.set(portfolioId, existing);
      return existing;
    };
    for (const row of read.transactions) {
      const existing = heldBy(row.transaction.portfolioId);
      const earlier = transactions.map((each) => each.transaction);
      if (held(existing, row.transaction) || held(earlier, row.transaction)) {
        warnings.push({
          line: row.line,
          message: `Line ${row.line}: already imported; it is skipped.`,
        });
      } else {
        transactions.push(row);
      }
    }
    return {
      transactions,
      errors: read.errors,
      warnings: warnings.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0)),
    };
  }

  /** Writes `edit`, then answers the ledger after it. */
  function write(
    portfolioId: EntityId,
    edit: LedgerEdit,
  ): PortfolioOutcome<PortfolioTransaction[]> {
    const written = portfolios.editLedger(portfolioId, edit);
    if (!written.ok) return refusal(written.error);
    changed();
    return written;
  }

  /**
   * Refreshes the day's exchange rates in the background. A refresh that fails (the network, or a
   * read that outlives the server's stop) leaves the rates it had: it is logged, never thrown.
   */
  function warmRates(): void {
    rates.ensureCurrent?.().catch((error: unknown) => {
      log.debug({ err: String(error) }, 'Exchange rates were not refreshed');
    });
  }

  return {
    start() {
      if (timer !== undefined) return;
      warmRates();
      timer = clock.every(HISTORY_CHECK_MS, () => {
        warmRates();
        refreshHistories();
      });
      syncLeases();
      refreshHistories();
    },

    async stop() {
      timer?.cancel();
      timer = undefined;
      for (const lease of leases.values()) lease.release();
      leases.clear();
      await keeper.stop();
    },

    list() {
      return { portfolios: portfolios.list() };
    },

    create(body) {
      const names = portfolios.list().map((each) => each.name);
      if (isDuplicateName(body.name, names)) {
        return fail({ code: 'portfolio_duplicate_name', detail: 'Choose another name.' });
      }
      const at = clock.now();
      const inserted = portfolios.insert({
        name: normalizeName(body.name),
        baseCurrency: body.baseCurrency,
        archived: false,
        holdingsSort: 'current_value',
        createdAt: at,
        updatedAt: at,
      });
      if (!inserted.ok) return refusal(inserted.error);
      changed();
      return ok(inserted.value);
    },

    get: portfolio,

    update(portfolioId, body) {
      const found = portfolio(portfolioId);
      if (!found.ok) return found;
      const current = found.value;
      if (current.revision !== body.revision) {
        return fail({ code: 'revision_conflict', revision: current.revision });
      }
      if (body.name !== undefined) {
        const others = portfolios
          .list()
          .filter((each) => each.id !== portfolioId)
          .map((each) => each.name);
        if (isDuplicateName(body.name, others)) {
          return fail({ code: 'portfolio_duplicate_name', detail: 'Choose another name.' });
        }
      }
      const { revision: _revision, ...unrevisioned } = current;
      const updated = portfolios.update(
        {
          ...unrevisioned,
          ...(body.name === undefined ? {} : { name: normalizeName(body.name) }),
          ...(body.baseCurrency === undefined ? {} : { baseCurrency: body.baseCurrency }),
          ...(body.archived === undefined ? {} : { archived: body.archived }),
          ...(body.holdingsSort === undefined ? {} : { holdingsSort: body.holdingsSort }),
          updatedAt: Math.max(clock.now(), current.updatedAt),
        },
        body.revision,
      );
      if (!updated.ok) return refusal(updated.error);
      changed();
      return ok(updated.value);
    },

    remove(portfolioId, basedOn) {
      const removed = portfolios.remove(portfolioId, basedOn);
      if (!removed.ok) return refusal(removed.error);
      changed();
      return ok(undefined);
    },

    duplicate(portfolioId) {
      const found = portfolio(portfolioId);
      if (!found.ok) return found;
      const original = found.value;
      const at = clock.now();
      const copy = portfolios.duplicate(portfolioId, {
        name: uniqueCopyName(
          original.name,
          portfolios.list().map((each) => each.name),
        ),
        baseCurrency: original.baseCurrency,
        archived: false,
        holdingsSort: original.holdingsSort,
        createdAt: at,
        updatedAt: at,
      });
      if (!copy.ok) return refusal(copy.error);
      changed();
      return ok(copy.value);
    },

    reorder(ids) {
      const all = new Set(portfolios.list().map((each) => each.id));
      if (ids.some((id) => !all.has(id))) {
        return fail({ code: 'not_found', detail: 'A portfolio in the order doesn’t exist.' });
      }
      if (ids.length !== all.size) {
        return fail({ code: 'invalid_request', detail: 'The order must name every portfolio.' });
      }
      const ordered = portfolios.reorder(ids);
      if (!ordered.ok) return refusal(ordered.error);
      changed();
      return ok({ portfolios: ordered.value });
    },

    transactions(portfolioId) {
      const found = portfolio(portfolioId);
      if (!found.ok) return found;
      const read = ledger(portfolioId);
      return read.ok ? ok({ transactions: read.value }) : read;
    },

    addTransaction(portfolioId, body) {
      const found = portfolio(portfolioId);
      if (!found.ok) return found;
      const read = ledger(portfolioId);
      if (!read.ok) return read;
      const at = clock.now();
      const transaction: PortfolioTransaction = {
        ...body,
        id: mintId(),
        revision: 0,
        portfolioId,
        createdAt: at,
        updatedAt: at,
      };
      const checked = ledgerFor(found.value, read.value, now, mintId).addTransaction(transaction);
      if (!checked.ok) return ledgerFailure(checked.error);
      const before = new Set(read.value.map((each) => each.id));
      const written = write(portfolioId, { insert: [draftOf(transaction)] });
      if (!written.ok) return written;
      const created = written.value.find((each) => !before.has(each.id));
      return created === undefined ? fail({ code: 'internal_error' }) : ok(created);
    },

    updateTransaction(portfolioId, transactionId, body) {
      const found = portfolio(portfolioId);
      if (!found.ok) return found;
      const read = ledger(portfolioId);
      if (!read.ok) return read;
      const current = read.value.find((each) => each.id === transactionId);
      if (current === undefined) {
        return fail({ code: 'not_found', detail: 'This transaction doesn’t exist.' });
      }
      if (current.revision !== body.revision) {
        return fail({ code: 'revision_conflict', revision: current.revision });
      }
      const { revision, ...fields } = body;
      const transaction: PortfolioTransaction = {
        ...fields,
        id: transactionId,
        revision,
        portfolioId,
        createdAt: current.createdAt,
        updatedAt: Math.max(clock.now(), current.updatedAt),
      };
      const checked = ledgerFor(found.value, read.value, now, mintId).updateTransaction(
        transaction,
      );
      if (!checked.ok) return ledgerFailure(checked.error);
      const { revision: _held, ...unrevisioned } = transaction;
      const written = write(portfolioId, {
        update: [{ transaction: unrevisioned, basedOn: revision }],
      });
      if (!written.ok) return written;
      const saved = written.value.find((each) => each.id === transactionId);
      return saved === undefined ? fail({ code: 'not_found' }) : ok(saved);
    },

    removeTransaction(portfolioId, transactionId, basedOn) {
      const found = portfolio(portfolioId);
      if (!found.ok) return found;
      const read = ledger(portfolioId);
      if (!read.ok) return read;
      const checked = ledgerFor(found.value, read.value, now, mintId).deleteTransaction(
        transactionId,
      );
      if (!checked.ok) return ledgerFailure(checked.error);
      const written = write(portfolioId, { remove: [{ id: transactionId, basedOn }] });
      return written.ok ? ok(undefined) : written;
    },

    remap(portfolioId, body) {
      const found = portfolio(portfolioId);
      if (!found.ok) return found;
      const read = ledger(portfolioId);
      if (!read.ok) return read;
      const candidate = ledgerFor(found.value, read.value, now, mintId);
      const remapped = candidate.remapAsset(body.from, body.to, new Set([portfolioId]));
      if (!remapped.ok) return ledgerFailure(remapped.error);
      if (remapped.value === 0) return ok({ changed: 0 });
      const before = new Map(read.value.map((each) => [each.id, each]));
      const update = candidate
        .snapshot()
        .transactions.filter((each) => before.get(each.id)?.asset !== each.asset)
        .map((each) => {
          const { revision, ...transaction } = each;
          return { transaction, basedOn: revision };
        });
      const written = write(portfolioId, { update });
      return written.ok ? ok({ changed: remapped.value }) : written;
    },

    holdings(selection) {
      const selected = scope(selection);
      if (!selected.ok) return selected;
      const valued = valuation(selected.value);
      if (!valued.ok) return valued;
      const { at } = valued.value;
      const { currency } = selected.value;
      const result = valued.value.valued;
      return ok(
        result.ok
          ? {
              currency,
              asOf: at,
              priceStatus: result.value.priceStatus,
              holdings: result.value.holdings,
              closedPositions: result.value.closed,
            }
          : { currency, asOf: at, priceStatus: 'unavailable', holdings: [], closedPositions: [] },
      );
    },

    statistics(selection) {
      const selected = scope(selection);
      if (!selected.ok) return selected;
      const valued = valuation(selected.value);
      if (!valued.ok) return valued;
      const { currency } = selected.value;
      const result = valued.value.valued;
      if (!result.ok) {
        return fail({ code: 'invalid_request', detail: unconvertible(result.from, currency) });
      }
      const history = storedHistory(selected.value);
      if (!history.ok) return history;
      return ok(
        portfolioStatisticsWithClosed(
          currency,
          result.value.holdings,
          result.value.closed,
          pointsOf(history.value),
          result.value.transactions,
        ),
      );
    },

    async history(query) {
      const offset = zoneOffset(query.timeZone ?? 'UTC');
      if (offset === undefined) {
        return fail({ code: 'invalid_request', detail: 'This time zone isn’t known here.' });
      }
      zone = offset;
      const selected = scope(query);
      if (!selected.ok) return selected;
      const { currency } = selected.value;
      const { range } = query;
      if (range === '1d') {
        await rates.ensureCurrent?.();
        const series: { baseCurrency: PortfolioCurrency; points: ValuationSnapshot[] }[] = [];
        for (const each of selected.value.portfolios) {
          const read = ledger(each.id);
          if (!read.ok) return read;
          // Each portfolio's 1D points are in its own currency (DegenView took every candle as
          // dollars, so a market quoted in euros was valued as if its euros were dollars).
          series.push({
            baseCurrency: each.baseCurrency,
            points: await keeper.intraday(each, read.value),
          });
        }
        const converted = convertHistory(series, currency, rates);
        return ok({ currency, range, points: pointsOf(converted), rebuilding: false });
      }
      let rebuilding = false;
      for (const each of selected.value.portfolios) {
        if (keeper.refresh(each, zone)) rebuilding = true;
      }
      const stored = storedHistory(selected.value);
      if (!stored.ok) return stored;
      return ok({
        currency,
        range,
        points: filterHistoryRange(range, pointsOf(stored.value), clock.now()),
        rebuilding,
      });
    },

    previewImport(csv) {
      const read = preview(csv);
      return {
        transactions: read.transactions.map((row) => row.transaction),
        errors: read.errors,
        warnings: read.warnings,
      };
    },

    importCsv(csv) {
      const read = preview(csv);
      const first = read.errors[0];
      if (first !== undefined) {
        const more = read.errors.length - 1;
        return fail({
          code: 'portfolio_import_invalid',
          detail: more === 0 ? first.message : `${first.message} (and ${more} more)`,
        });
      }
      // Every portfolio's ledger is checked before any is written.
      const at = clock.now();
      const edits: {
        readonly portfolioId: EntityId;
        readonly insert: Draft<PortfolioTransaction>[];
      }[] = [];
      const byPortfolio = Map.groupBy(read.transactions, (row) => row.transaction.portfolioId);
      for (const [portfolioId, rows] of byPortfolio) {
        const found = portfolio(portfolioId);
        if (!found.ok) return found;
        const own = ledger(portfolioId);
        if (!own.ok) return own;
        const incoming: PortfolioTransaction[] = rows.map((row) => ({
          ...row.transaction,
          id: mintId(),
          revision: 0,
          createdAt: at,
          updatedAt: at,
        }));
        const checked = ledgerFor(found.value, own.value, now, mintId).importTransactions(incoming);
        if (!checked.ok) return ledgerFailure(checked.error);
        edits.push({ portfolioId, insert: incoming.map(draftOf) });
      }
      let imported = 0;
      for (const edit of edits) {
        const written = write(edit.portfolioId, { insert: edit.insert });
        if (!written.ok) {
          log.error(
            { portfolioId: edit.portfolioId, imported },
            'Import stopped part way: a ledger could not be written',
          );
          return written;
        }
        imported += edit.insert.length;
      }
      return ok({ imported });
    },

    exportCsv(query) {
      const selected = scope(query);
      if (!selected.ok) return selected;
      const name =
        query.portfolioId === undefined
          ? 'All Portfolios'
          : (selected.value.portfolios[0]?.name ?? '');
      switch (query.kind) {
        case 'transactions': {
          const read = ledgers(selected.value);
          if (!read.ok) return read;
          return ok({
            fileName: 'portfolio-transactions.csv',
            text: exportTransactions(read.value, portfolios.list()),
          });
        }
        case 'holdings': {
          const valued = valuation(selected.value);
          if (!valued.ok) return valued;
          const result = valued.value.valued;
          if (!result.ok) {
            return fail({
              code: 'invalid_request',
              detail: unconvertible(result.from, selected.value.currency),
            });
          }
          return ok({
            fileName: 'portfolio-holdings.csv',
            text: exportHoldings(result.value.holdings, name, valued.value.at),
          });
        }
        case 'history': {
          const stored = storedHistory(selected.value);
          if (!stored.ok) return stored;
          if (!stored.value.ok) {
            return fail({
              code: 'invalid_request',
              detail: unconvertible(stored.value.from, selected.value.currency),
            });
          }
          return ok({
            fileName: 'portfolio-history.csv',
            text: exportHistory(query.portfolioId ?? 'all', stored.value.value),
          });
        }
      }
    },
  };
}

/** The points of a converted history; none when it could not be converted. */
function pointsOf(converted: Converted<ValuationSnapshot[]>): ValuationSnapshot[] {
  return converted.ok ? converted.value : [];
}
