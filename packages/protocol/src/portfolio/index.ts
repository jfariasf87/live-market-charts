// Ported from DegenView src/model/portfolio/{mod.rs,ledger.rs,accounting.rs,statistics.rs,csv.rs} (GPL-3.0-only).
// Portfolios: a ledger of transactions per portfolio, valued at live prices. Weighted-average
// accounting, history and statistics are @md/core's; the server answers what they compute.
import { z } from 'zod';
import { EntityId, EpochMs, MarketRef, Revision } from '../base/index.ts';
import {
  IdParams,
  isDistinct,
  RevisionField,
  RevisionQuery,
  TextFile,
} from '../rest/conventions.ts';
import { defineRoutes } from '../route/index.ts';
import { TimeZoneName } from '../settings/index.ts';

/** The longest portfolio name (`portfolio::MAX_NAME_LENGTH`). */
export const MAX_PORTFOLIO_NAME_CHARS = 40;
/** The longest CSV an import reads. */
export const MAX_IMPORT_CSV_CHARS = 10_000_000;

/** What a portfolio reports in, and a price or fee is stated in (DegenView's `PortfolioCurrency`). */
export const PortfolioCurrency = z.enum(['usd', 'eur', 'gbp', 'jpy', 'chf', 'btc']);
export type PortfolioCurrency = z.infer<typeof PortfolioCurrency>;

/**
 * What a transaction does to a holding (DegenView's `PortfolioTransactionType`). Buy, transfer in,
 * reward, staking reward, airdrop, mining and interest add to it; sell, transfer out and fee take
 * from it; an adjustment adds.
 */
export const PortfolioTransactionType = z.enum([
  'buy',
  'sell',
  'transfer_in',
  'transfer_out',
  'reward',
  'staking_reward',
  'airdrop',
  'mining',
  'interest',
  'fee',
  'adjustment',
]);
export type PortfolioTransactionType = z.infer<typeof PortfolioTransactionType>;

/** Where a transaction came from (`PortfolioSource`). */
export const PortfolioTransactionSource = z.enum([
  'manual',
  'wallet',
  'exchange',
  'csv',
  'coin_market_cap',
]);
export type PortfolioTransactionSource = z.infer<typeof PortfolioTransactionSource>;

/** How a portfolio sorts its holdings table (`PortfolioHoldingsSort`). */
export const PortfolioHoldingsSort = z.enum([
  'current_value',
  'allocation',
  'day_change',
  'profit_loss',
  'profit_loss_percent',
  'asset',
]);
export type PortfolioHoldingsSort = z.infer<typeof PortfolioHoldingsSort>;

/** A portfolio name: trimmed, 1 to `MAX_PORTFOLIO_NAME_CHARS` characters. */
const PortfolioName = z.string().trim().min(1).max(MAX_PORTFOLIO_NAME_CHARS);

/** A portfolio (DegenView's `Portfolio`). Its transactions are their own entities. */
export const Portfolio = z.object({
  id: EntityId,
  revision: Revision,
  /** Unique among portfolios, ignoring case and surrounding spaces. */
  name: PortfolioName,
  /** The currency it reports in (`base_currency`); a view may ask for another. */
  baseCurrency: PortfolioCurrency,
  /** An archived portfolio is kept and left out of "all portfolios". */
  archived: z.boolean(),
  holdingsSort: PortfolioHoldingsSort,
  createdAt: EpochMs,
  updatedAt: EpochMs,
});
export type Portfolio = z.infer<typeof Portfolio>;

/** Every portfolio, in the user's order. */
export const PortfolioList = z.object({ portfolios: z.array(Portfolio).max(200) });
export type PortfolioList = z.infer<typeof PortfolioList>;

/** The body of `POST /portfolios`. Fails with `portfolio_duplicate_name`. */
export const PortfolioCreate = z.object({ name: PortfolioName, baseCurrency: PortfolioCurrency });
export type PortfolioCreate = z.infer<typeof PortfolioCreate>;

/** The body of `PATCH /portfolios/:id`: rename, change currency, archive or re-sort. */
export const PortfolioUpdate = z
  .object({
    ...RevisionField,
    name: PortfolioName.optional(),
    baseCurrency: PortfolioCurrency.optional(),
    archived: z.boolean().optional(),
    holdingsSort: PortfolioHoldingsSort.optional(),
  })
  .refine(
    (update) =>
      update.name !== undefined ||
      update.baseCurrency !== undefined ||
      update.archived !== undefined ||
      update.holdingsSort !== undefined,
    'nothing to change',
  );
export type PortfolioUpdate = z.infer<typeof PortfolioUpdate>;

/** The body of `PUT /portfolio/order`: every portfolio's id, in the new order. */
export const PortfolioOrder = z.object({
  ids: z.array(EntityId).min(1).max(200).refine(isDistinct, 'a portfolio is named twice'),
});
export type PortfolioOrder = z.infer<typeof PortfolioOrder>;

// MARK: Transactions

/**
 * The asset a transaction trades (DegenView's `PortfolioAsset`): the market it is priced from,
 * and the labels a row shows. The market, not the label, is its identity.
 */
export const PortfolioAsset = z.object({
  market: MarketRef,
  /** The stored label: `BTC/USDT` for a pair (`SearchResult::pair_label`), else the symbol. */
  symbol: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(500),
  /** The currency the market's prices are in; dollar stablecoins count as `usd`. */
  quoteCurrency: PortfolioCurrency,
});
export type PortfolioAsset = z.infer<typeof PortfolioAsset>;

/** What a user enters for a transaction (DegenView's `PortfolioTransaction`). */
const TransactionFields = {
  asset: PortfolioAsset,
  type: PortfolioTransactionType,
  /** Always positive; the type says which way it moves the holding. */
  quantity: z.number().positive(),
  /** The unit price, in `priceCurrency`. Zero is allowed (an airdrop); buys and sells need one. */
  price: z.number().min(0).optional(),
  priceCurrency: PortfolioCurrency,
  fee: z.number().min(0),
  /** Must be `priceCurrency` unless the fee is zero. */
  feeCurrency: PortfolioCurrency,
  /** When it happened. */
  time: EpochMs,
  notes: z.string().trim().min(1).max(2_000).optional(),
  source: PortfolioTransactionSource,
  /** The importer's own id for it: an import skips one it already has (same source and id). */
  externalId: z.string().min(1).max(200).optional(),
};

type TransactionShape = {
  type: PortfolioTransactionType;
  price?: number | undefined;
  fee: number;
  priceCurrency: PortfolioCurrency;
  feeCurrency: PortfolioCurrency;
};

/** DegenView's `accounting::validate`, for what one transaction can tell alone. */
function checkTransaction(transaction: TransactionShape, ctx: z.RefinementCtx): void {
  if (
    (transaction.type === 'buy' || transaction.type === 'sell') &&
    transaction.price === undefined
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['price'],
      message: 'A price is required for this transaction type.',
    });
  }
  if (transaction.fee !== 0 && transaction.feeCurrency !== transaction.priceCurrency) {
    ctx.addIssue({
      code: 'custom',
      path: ['feeCurrency'],
      message: 'The fee must be in the currency of the price.',
    });
  }
}

/** A stored transaction. */
export const PortfolioTransaction = z
  .object({
    id: EntityId,
    revision: Revision,
    portfolioId: EntityId,
    ...TransactionFields,
    createdAt: EpochMs,
    updatedAt: EpochMs,
  })
  .superRefine(checkTransaction);
export type PortfolioTransaction = z.infer<typeof PortfolioTransaction>;

/** A portfolio's whole ledger, oldest first (by time, then by when each was entered). */
export const PortfolioTransactionList = z.object({
  transactions: z.array(PortfolioTransaction),
});
export type PortfolioTransactionList = z.infer<typeof PortfolioTransactionList>;

/**
 * The body of `POST /portfolios/:id/transactions`. Fails with `portfolio_insufficient_holdings`
 * when the ledger would sell more than it holds at that date, or
 * `portfolio_duplicate_external_transaction`.
 */
export const PortfolioTransactionCreate = z.object(TransactionFields).superRefine(checkTransaction);
export type PortfolioTransactionCreate = z.infer<typeof PortfolioTransactionCreate>;

/** The body of `PUT /portfolios/:id/transactions/:transactionId`. */
export const PortfolioTransactionUpdate = z
  .object({ ...RevisionField, ...TransactionFields })
  .superRefine(checkTransaction);
export type PortfolioTransactionUpdate = z.infer<typeof PortfolioTransactionUpdate>;

/** Path parameters of a route on one transaction of a portfolio. */
export const PortfolioTransactionParams = z.object({ id: EntityId, transactionId: EntityId });
export type PortfolioTransactionParams = z.infer<typeof PortfolioTransactionParams>;

/**
 * The body of `POST /portfolios/:id/remap` (DegenView's `remap_asset`): every transaction of the
 * portfolio on `from` moves to `to`. All or nothing: the whole ledger is checked first.
 */
export const PortfolioRemap = z.object({ from: MarketRef, to: PortfolioAsset });
export type PortfolioRemap = z.infer<typeof PortfolioRemap>;

export const PortfolioRemapResult = z.object({ changed: z.number().int().min(0) });
export type PortfolioRemapResult = z.infer<typeof PortfolioRemapResult>;

// MARK: Views

/**
 * Which portfolios a view covers and in what currency. No `portfolioId` covers every portfolio
 * that is not archived; no `currency` reports in the portfolio's own, or dollars for all of them.
 */
export const PortfolioSelection = z.object({
  portfolioId: EntityId.optional(),
  currency: PortfolioCurrency.optional(),
});
export type PortfolioSelection = z.infer<typeof PortfolioSelection>;

/** How current the prices of a valuation are (DegenView's overview `PriceStatus`). */
export const PortfolioPriceStatus = z.enum([
  /** Every holding has a live price. */
  'live',
  /** Some price is a cached one. */
  'cached',
  /** Some holding has no price. */
  'partial',
  /** The valuation failed. */
  'unavailable',
]);
export type PortfolioPriceStatus = z.infer<typeof PortfolioPriceStatus>;

/** One open holding, priced (DegenView's `PortfolioHolding`). Amounts are in the view's currency. */
export const PortfolioHolding = z
  .object({
    asset: PortfolioAsset,
    quantity: z.number().positive(),
    costBasis: z.number(),
    averageCost: z.number(),
    realizedPnl: z.number(),
    price: z.number().min(0).optional(),
    /** The price 24 hours ago, for the day's change. */
    previousDayPrice: z.number().min(0).optional(),
    /** `quantity × price`; absent with the price. */
    value: z.number().optional(),
    /** `value − costBasis`; absent with the price. */
    unrealizedPnl: z.number().optional(),
    /** Its share of the priced total, 0…1. */
    allocation: z.number().min(0).max(1),
    /** No quote, or one older than five minutes. */
    priceStale: z.boolean(),
  })
  .superRefine((holding, ctx) => {
    const priced = holding.price !== undefined;
    if (
      (holding.value !== undefined) !== priced ||
      (holding.unrealizedPnl !== undefined) !== priced
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'value and unrealized profit come with a price',
      });
    }
  });
export type PortfolioHolding = z.infer<typeof PortfolioHolding>;

/** A position closed completely: nothing held, but what it realized still counts. */
export const PortfolioClosedPosition = z.object({
  asset: PortfolioAsset,
  realizedPnl: z.number(),
});
export type PortfolioClosedPosition = z.infer<typeof PortfolioClosedPosition>;

/** The response of `GET /portfolio/holdings`: the selection valued at current prices. */
export const PortfolioHoldings = z.object({
  currency: PortfolioCurrency,
  /** When the prices were taken. */
  asOf: EpochMs,
  priceStatus: PortfolioPriceStatus,
  /** Ordered by the portfolio's `holdingsSort`; by current value for all of them. */
  holdings: z.array(PortfolioHolding),
  closedPositions: z.array(PortfolioClosedPosition),
});
export type PortfolioHoldings = z.infer<typeof PortfolioHoldings>;

/** How far back the value chart looks (DegenView's `PortfolioHistoryRange`). */
export const PortfolioHistoryRange = z.enum(['1d', '1w', '1m', '1y', 'all']);
export type PortfolioHistoryRange = z.infer<typeof PortfolioHistoryRange>;

/**
 * The selection's value at one instant (DegenView's `PortfolioSnapshot`): the holdings after every
 * transaction before `time`, priced at the close of the last daily candle finished by then, so a
 * point never sees a price from after its holdings.
 */
export const ValuationSnapshot = z.object({
  time: EpochMs,
  value: z.number(),
  /** Money moved in less money moved out, so a deposit is not read as profit. */
  netContributions: z.number(),
  realizedPnl: z.number(),
  unrealizedPnl: z.number(),
  /** Whether every asset had a price at that instant. */
  complete: z.boolean(),
});
export type ValuationSnapshot = z.infer<typeof ValuationSnapshot>;

/** The query of `GET /portfolio/history`. */
export const PortfolioHistoryQuery = PortfolioSelection.extend({
  range: PortfolioHistoryRange,
  /**
   * The zone whose midnights stamp the daily points (a daylight-saving day is 23 or 25 hours);
   * the client sends the zone it shows times in. Default `UTC`.
   */
  timeZone: TimeZoneName.optional(),
});
export type PortfolioHistoryQuery = z.infer<typeof PortfolioHistoryQuery>;

/** The value history of the selection over a range, oldest first. */
export const PortfolioHistory = z.object({
  currency: PortfolioCurrency,
  range: PortfolioHistoryRange,
  points: z.array(ValuationSnapshot).refine(
    (points) =>
      points.every((point, index) => {
        const previous = points[index - 1];
        return previous === undefined || point.time > previous.time;
      }),
    'points are in time order',
  ),
  /** Whether points are still being built (the history rebuilds after a ledger edit). */
  rebuilding: z.boolean(),
});
export type PortfolioHistory = z.infer<typeof PortfolioHistory>;

/** A move between two values; `percentage` is absent when it started from zero. */
export const ValueChange = z.object({ amount: z.number(), percentage: z.number().optional() });
export type ValueChange = z.infer<typeof ValueChange>;

/** One asset's result (`AssetResult`). */
export const AssetResult = z.object({
  asset: PortfolioAsset,
  totalPnl: z.number(),
  pnlPercent: z.number().optional(),
});
export type AssetResult = z.infer<typeof AssetResult>;

/** The highest or lowest point of the value history. */
const Extreme = z.object({ value: z.number(), time: EpochMs });

/** The response of `GET /portfolio/statistics` (DegenView's `PortfolioStatistics`), closed positions included. */
export const PortfolioStatistics = z.object({
  currency: PortfolioCurrency,
  totalValue: z.number(),
  costBasis: z.number(),
  realizedPnl: z.number(),
  unrealizedPnl: z.number(),
  /** Unrealized profit over the cost basis of the assets that have a price. */
  unrealizedPercent: z.number().optional(),
  /** Value now against 24 hours ago, at today's quantities; absent when nothing has both prices. */
  dayChange: ValueChange.optional(),
  best: AssetResult.optional(),
  worst: AssetResult.optional(),
  /** Every priced asset, best total profit first. */
  assetResults: z.array(AssetResult),
  winners: z.number().int().min(0),
  losers: z.number().int().min(0),
  high: Extreme.optional(),
  low: Extreme.optional(),
  assetCount: z.number().int().min(0),
  transactionCount: z.number().int().min(0),
  buyCount: z.number().int().min(0),
  sellCount: z.number().int().min(0),
  firstTransactionAt: EpochMs.optional(),
  /** Fees paid, converted to `currency`. */
  feesPaid: z.number().min(0),
});
export type PortfolioStatistics = z.infer<typeof PortfolioStatistics>;

// MARK: Import and export

/**
 * The body of both import routes: CSV in the app's own transaction format (DegenView's
 * `csv::HEADER`: portfolio, asset_id, symbol, name, source, type, quantity, price, currency, fee,
 * fee_currency, date, notes, external_id). Each row names its portfolio by name.
 */
export const PortfolioImport = z.object({ csv: z.string().min(1).max(MAX_IMPORT_CSV_CHARS) });
export type PortfolioImport = z.infer<typeof PortfolioImport>;

/** A problem an import found; a line number when it is about one row. */
export const ImportProblem = z.object({
  line: z.number().int().min(1).optional(),
  message: z.string().min(1).max(500),
});
export type ImportProblem = z.infer<typeof ImportProblem>;

/**
 * What an import would write (DegenView's `CsvPreview`): the transactions it read, oldest first,
 * and the problems. Errors block the import; warnings do not. A bad row is an error and is left
 * out, so the preview shows everything wrong at once.
 */
export const PortfolioImportPreview = z.object({
  transactions: z.array(
    z.object({ portfolioId: EntityId, ...TransactionFields }).superRefine(checkTransaction),
  ),
  errors: z.array(ImportProblem),
  warnings: z.array(ImportProblem),
});
export type PortfolioImportPreview = z.infer<typeof PortfolioImportPreview>;

/** What a committed import wrote. All or nothing: the whole ledger is checked first. */
export const PortfolioImportResult = z.object({ imported: z.number().int().min(0) });
export type PortfolioImportResult = z.infer<typeof PortfolioImportResult>;

/** The query of `GET /portfolio/export`: what to export, of which selection. */
export const PortfolioExportQuery = PortfolioSelection.extend({
  /** The ledger (the import format), the holdings now, or the value history. */
  kind: z.enum(['transactions', 'holdings', 'history']),
});
export type PortfolioExportQuery = z.infer<typeof PortfolioExportQuery>;

// MARK: Routes

export const routes = defineRoutes({
  list: { method: 'GET', path: '/portfolios', response: PortfolioList },
  create: { method: 'POST', path: '/portfolios', body: PortfolioCreate, response: Portfolio },
  get: { method: 'GET', path: '/portfolios/:id', params: IdParams, response: Portfolio },
  update: {
    method: 'PATCH',
    path: '/portfolios/:id',
    params: IdParams,
    body: PortfolioUpdate,
    response: Portfolio,
  },
  /** Deletes the portfolio and its transactions. */
  remove: {
    method: 'DELETE',
    path: '/portfolios/:id',
    params: IdParams,
    query: RevisionQuery,
    response: null,
  },
  /** Copies the portfolio and its ledger under "<name> Copy" (DegenView's `unique_copy_name`). */
  duplicate: {
    method: 'POST',
    path: '/portfolios/:id/duplicate',
    params: IdParams,
    response: Portfolio,
  },
  reorder: {
    method: 'PUT',
    path: '/portfolio/order',
    body: PortfolioOrder,
    response: PortfolioList,
  },
  transactions: {
    method: 'GET',
    path: '/portfolios/:id/transactions',
    params: IdParams,
    response: PortfolioTransactionList,
  },
  addTransaction: {
    method: 'POST',
    path: '/portfolios/:id/transactions',
    params: IdParams,
    body: PortfolioTransactionCreate,
    response: PortfolioTransaction,
  },
  updateTransaction: {
    method: 'PUT',
    path: '/portfolios/:id/transactions/:transactionId',
    params: PortfolioTransactionParams,
    body: PortfolioTransactionUpdate,
    response: PortfolioTransaction,
  },
  /** Fails with `portfolio_insufficient_holdings` when a later sale would then sell more than is held. */
  removeTransaction: {
    method: 'DELETE',
    path: '/portfolios/:id/transactions/:transactionId',
    params: PortfolioTransactionParams,
    query: RevisionQuery,
    response: null,
  },
  remap: {
    method: 'POST',
    path: '/portfolios/:id/remap',
    params: IdParams,
    body: PortfolioRemap,
    response: PortfolioRemapResult,
  },
  /** Fails with `portfolio_ledger_invalid` when the ledger cannot be replayed. */
  holdings: {
    method: 'GET',
    path: '/portfolio/holdings',
    query: PortfolioSelection,
    response: PortfolioHoldings,
  },
  statistics: {
    method: 'GET',
    path: '/portfolio/statistics',
    query: PortfolioSelection,
    response: PortfolioStatistics,
  },
  history: {
    method: 'GET',
    path: '/portfolio/history',
    query: PortfolioHistoryQuery,
    response: PortfolioHistory,
  },
  /** Reads the CSV and says what it would import; writes nothing. */
  previewImport: {
    method: 'POST',
    path: '/portfolio/import/preview',
    body: PortfolioImport,
    response: PortfolioImportPreview,
  },
  /** Imports the CSV. Fails with `portfolio_import_invalid` when its preview has errors. */
  importCsv: {
    method: 'POST',
    path: '/portfolio/import',
    body: PortfolioImport,
    response: PortfolioImportResult,
  },
  exportCsv: {
    method: 'GET',
    path: '/portfolio/export',
    query: PortfolioExportQuery,
    response: TextFile,
  },
});
