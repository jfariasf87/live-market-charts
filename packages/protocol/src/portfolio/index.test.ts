import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  Portfolio,
  PortfolioCreate,
  PortfolioExportQuery,
  PortfolioHistory,
  PortfolioHistoryQuery,
  PortfolioHolding,
  PortfolioHoldings,
  PortfolioImport,
  PortfolioImportPreview,
  PortfolioImportResult,
  PortfolioList,
  PortfolioOrder,
  PortfolioRemap,
  PortfolioStatistics,
  PortfolioTransaction,
  PortfolioTransactionCreate,
  type PortfolioTransactionType,
  PortfolioTransactionUpdate,
  PortfolioUpdate,
} from './index.ts';

function roundTrip<T extends z.ZodType>(schema: T, value: z.output<T>): void {
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
}

/** Refused, with an issue at `path`: the refinement under test fired, not some other check. */
function refused(schema: z.ZodType, value: unknown, path: (string | number)[]): void {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(path);
}

const T0 = 1_763_700_000_000;
const DAY = 86_400_000;

const portfolio: Portfolio = {
  id: 'pf_main',
  revision: 5,
  name: 'Long term',
  baseCurrency: 'eur',
  archived: false,
  holdingsSort: 'current_value',
  createdAt: T0 - 400 * DAY,
  updatedAt: T0,
};

const bitcoin = {
  market: { source: 'binance', symbol: 'BTCUSDT' },
  symbol: 'BTC/USDT',
  name: 'Bitcoin',
  quoteCurrency: 'usd',
} as const;

const buy = {
  asset: bitcoin,
  type: 'buy',
  quantity: 0.5,
  price: 61_250,
  priceCurrency: 'usd',
  fee: 12.5,
  feeCurrency: 'usd',
  time: T0 - 300 * DAY,
  notes: 'DCA',
  source: 'manual',
} as const;

/** A transaction of every type, as DegenView's ledger has them. */
const transactions = {
  buy,
  sell: { ...buy, type: 'sell', quantity: 0.1, price: 98_000, time: T0 - 10 * DAY },
  transfer_in: { ...buy, type: 'transfer_in', quantity: 0.2, price: undefined, fee: 0 },
  transfer_out: { ...buy, type: 'transfer_out', quantity: 0.05, price: undefined, fee: 0.0001 },
  reward: { ...buy, type: 'reward', quantity: 0.001, price: 0, fee: 0 },
  staking_reward: { ...buy, type: 'staking_reward', quantity: 0.002, price: undefined, fee: 0 },
  airdrop: { ...buy, type: 'airdrop', quantity: 1, price: 0, fee: 0 },
  mining: { ...buy, type: 'mining', quantity: 0.01, price: undefined, fee: 0 },
  interest: { ...buy, type: 'interest', quantity: 0.0005, price: undefined, fee: 0 },
  fee: { ...buy, type: 'fee', quantity: 0.0001, price: undefined, fee: 0 },
  adjustment: {
    ...buy,
    type: 'adjustment',
    quantity: 0.3,
    price: 60_000,
    fee: 0,
    source: 'csv',
    externalId: 'row-17',
  },
} satisfies Record<PortfolioTransactionType, z.input<typeof PortfolioTransactionCreate>>;

const holding = {
  asset: bitcoin,
  quantity: 0.4,
  costBasis: 24_510,
  averageCost: 61_275,
  realizedPnl: 3_672.5,
  price: 97_250.5,
  previousDayPrice: 96_000,
  value: 38_900.2,
  unrealizedPnl: 14_390.2,
  allocation: 0.82,
  priceStale: false,
} as const;

const point = (time: number, value: number) => ({
  time,
  value,
  netContributions: 30_000,
  realizedPnl: 3_672.5,
  unrealizedPnl: value - 30_000,
  complete: true,
});

describe('portfolio', () => {
  it('round-trips portfolios and their write bodies', () => {
    roundTrip(Portfolio, portfolio);
    roundTrip(PortfolioList, {
      portfolios: [portfolio, { ...portfolio, id: 'pf_2', archived: true }],
    });
    roundTrip(PortfolioCreate, { name: 'Trading', baseCurrency: 'btc' });
    roundTrip(PortfolioUpdate, { revision: 5, archived: true, holdingsSort: 'profit_loss' });
    roundTrip(PortfolioOrder, { ids: ['pf_2', 'pf_main'] });
    roundTrip(PortfolioRemap, {
      from: { source: 'coin_gecko', symbol: 'bitcoin' },
      to: bitcoin,
    });
  });

  it('keeps a portfolio name within 40 characters', () => {
    refused(PortfolioCreate, { name: 'x'.repeat(41), baseCurrency: 'usd' }, ['name']);
    refused(PortfolioCreate, { name: '   ', baseCurrency: 'usd' }, ['name']);
  });

  it('refuses an update that changes nothing, and an order naming a portfolio twice', () => {
    refused(PortfolioUpdate, { revision: 5 }, []);
    refused(PortfolioOrder, { ids: ['pf_main', 'pf_main'] }, ['ids']);
  });

  it('round-trips a transaction of every type', () => {
    for (const [type, transaction] of Object.entries(transactions)) {
      const stored = JSON.parse(JSON.stringify(transaction));
      expect(PortfolioTransactionCreate.parse(stored), type).toEqual(stored);
    }
    roundTrip(PortfolioTransaction, {
      id: 'tx_1',
      revision: 0,
      portfolioId: 'pf_main',
      ...buy,
      createdAt: T0 - 300 * DAY,
      updatedAt: T0 - 300 * DAY,
    });
    roundTrip(PortfolioTransactionUpdate, { revision: 0, ...buy, notes: 'First buy' });
  });

  it('refuses a buy or a sell without a price', () => {
    const { price: _, ...unpriced } = buy;
    refused(PortfolioTransactionCreate, unpriced, ['price']);
    refused(PortfolioTransactionCreate, { ...unpriced, type: 'sell' }, ['price']);
  });

  it('refuses a fee in another currency than the price, unless it is zero', () => {
    refused(PortfolioTransactionCreate, { ...buy, feeCurrency: 'eur' }, ['feeCurrency']);
    const free = { ...buy, fee: 0, feeCurrency: 'eur' };
    expect(PortfolioTransactionCreate.parse(free)).toEqual(free);
  });

  it('refuses a quantity that is not positive and a negative price or fee', () => {
    refused(PortfolioTransactionCreate, { ...buy, quantity: 0 }, ['quantity']);
    refused(PortfolioTransactionCreate, { ...buy, price: -1 }, ['price']);
    refused(PortfolioTransactionCreate, { ...buy, fee: -0.5 }, ['fee']);
  });

  it('round-trips holdings, history and statistics', () => {
    roundTrip(PortfolioHoldings, {
      currency: 'usd',
      asOf: T0,
      priceStatus: 'partial',
      holdings: [
        holding,
        {
          asset: {
            market: {
              source: 'dex_screener',
              symbol: 'solana/7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm',
            },
            symbol: 'WIF/SOL',
            name: 'dogwifhat',
            quoteCurrency: 'usd',
          },
          quantity: 1_000,
          costBasis: 2_500,
          averageCost: 2.5,
          realizedPnl: 0,
          allocation: 0,
          priceStale: true,
        },
      ],
      closedPositions: [
        {
          asset: {
            market: { source: 'coinbase', symbol: 'ETH-USD' },
            symbol: 'ETH-USD',
            name: 'Ethereum',
            quoteCurrency: 'usd',
          },
          realizedPnl: -120,
        },
      ],
    });
    roundTrip(PortfolioHistory, {
      currency: 'eur',
      range: '1m',
      points: [point(T0 - 2 * DAY, 41_000), point(T0 - DAY, 42_500)],
      rebuilding: false,
    });
    roundTrip(PortfolioStatistics, {
      currency: 'usd',
      totalValue: 47_400.2,
      costBasis: 27_010,
      realizedPnl: 3_552.5,
      unrealizedPnl: 14_390.2,
      unrealizedPercent: 58.71,
      dayChange: { amount: 500.2, percentage: 1.07 },
      best: { asset: bitcoin, totalPnl: 18_062.7, pnlPercent: 73.69 },
      assetResults: [{ asset: bitcoin, totalPnl: 18_062.7, pnlPercent: 73.69 }],
      winners: 1,
      losers: 1,
      high: { value: 52_000, time: T0 - 40 * DAY },
      low: { value: 25_000, time: T0 - 300 * DAY },
      assetCount: 2,
      transactionCount: 14,
      buyCount: 9,
      sellCount: 2,
      firstTransactionAt: T0 - 300 * DAY,
      feesPaid: 61.25,
    });
  });

  it('refuses a value or unrealized profit on a holding without a price', () => {
    const { price: _, ...unpriced } = holding;
    refused(PortfolioHolding, unpriced, ['value']);
  });

  it('refuses history points out of time order', () => {
    const history = {
      currency: 'eur',
      range: 'all',
      points: [point(T0, 1), point(T0 - DAY, 2)],
      rebuilding: true,
    };
    refused(PortfolioHistory, history, ['points']);
  });

  it('reads the view queries from query-string text', () => {
    expect(
      PortfolioHistoryQuery.parse({
        portfolioId: 'pf_main',
        range: '1y',
        timeZone: 'Europe/Madrid',
      }),
    ).toEqual({ portfolioId: 'pf_main', range: '1y', timeZone: 'Europe/Madrid' });
    expect(PortfolioHistoryQuery.parse({ range: 'all' })).toEqual({ range: 'all' });
    refused(PortfolioHistoryQuery, { range: '3m' }, ['range']);
    expect(PortfolioExportQuery.parse({ kind: 'holdings', currency: 'chf' })).toEqual({
      kind: 'holdings',
      currency: 'chf',
    });
  });

  it('round-trips an import preview and its result', () => {
    roundTrip(PortfolioImport, {
      csv: 'portfolio,asset_id,symbol,name,source,type,quantity,price,currency,fee,fee_currency,date,notes,external_id\n',
    });
    roundTrip(PortfolioImportPreview, {
      transactions: [{ portfolioId: 'pf_main', ...buy, source: 'csv', externalId: 'l2' }],
      errors: [{ line: 3, message: 'Line 3: unknown portfolio.' }],
      warnings: [{ message: 'The file has no notes column.' }],
    });
    roundTrip(PortfolioImportResult, { imported: 12 });
  });

  it('checks the transactions an import preview reads like any other', () => {
    const { price: _, ...unpriced } = buy;
    const preview = {
      transactions: [{ portfolioId: 'pf_main', ...unpriced }],
      errors: [],
      warnings: [],
    };
    refused(PortfolioImportPreview, preview, ['transactions', 0, 'price']);
  });
});
