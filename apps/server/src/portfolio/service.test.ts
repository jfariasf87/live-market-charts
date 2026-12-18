// Tests of the portfolio service: ledger edits checked by `@md/core/portfolio` and refused by
// their protocol codes; reorder, duplicate and remap; the valuation from quotes, revalued at most
// every 2 s; statistics; one history point per day; and CSV import and export round-tripping.

import { HEADER } from '@md/core/portfolio/csv';
import type { EntityId, EpochMs, MarketRef } from '@md/protocol/base';
import type { Quote } from '@md/protocol/market';
import type {
  Portfolio,
  PortfolioAsset,
  PortfolioCurrency,
  PortfolioTransactionCreate,
} from '@md/protocol/portfolio';
import { describe, expect, it } from 'vitest';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { MemoryPortfolioRepository } from '../contracts/testing/portfolio.ts';
import { dailyCandle, FakeCandles, FakeQuotes, quoteOf } from '../paper/test/fakes.ts';
import { PARTIAL_RETRY_MS } from './history.ts';
import type { ExchangeRates } from './rates.ts';
import {
  createPortfolioService,
  HISTORY_CHECK_MS,
  type PortfolioOutcome,
  type PortfolioService,
} from './service.ts';

const HOUR = 3_600_000;
const DAY = 86_400_000;
/** 2023-11-15T00:00:00Z. */
const D0: EpochMs = 1_700_006_400_000;
const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const ETH: MarketRef = { source: 'binance', symbol: 'ETHUSDT' };
const BITCOIN: PortfolioAsset = {
  market: BTC,
  symbol: 'BTC/USDT',
  name: 'Bitcoin',
  quoteCurrency: 'usd',
};
const ETHER: PortfolioAsset = {
  market: ETH,
  symbol: 'ETH/USDT',
  name: 'Ether',
  quoteCurrency: 'usd',
};

function value<T>(outcome: PortfolioOutcome<T>): T {
  if (!outcome.ok) throw new Error(`refused: ${JSON.stringify(outcome.error)}`);
  return outcome.value;
}

function code<T>(outcome: PortfolioOutcome<T>): string {
  return outcome.ok ? 'accepted' : outcome.error.code;
}

function rig(options: { readonly rates?: ExchangeRates; readonly start?: EpochMs } = {}) {
  const clock = new ManualClock(options.start ?? D0 + 2 * DAY + HOUR);
  const repo = new MemoryPortfolioRepository();
  const quotes = new FakeQuotes();
  const candles = new FakeCandles();
  let next = 0;
  const service = createPortfolioService({
    portfolios: repo,
    quotes,
    candles,
    clock,
    logger: new RecordingLogger(),
    ...(options.rates === undefined ? {} : { rates: options.rates }),
    mintId: () => {
      next += 1;
      return `pending-${next}`;
    },
  });
  const price = (market: MarketRef, last: number, extra: Partial<Quote> = {}) =>
    quotes.set({ ...quoteOf(market, last, clock.now()), ...extra });
  return { clock, repo, quotes, candles, service, price };
}

function trade(
  type: PortfolioTransactionCreate['type'],
  quantity: number,
  price: number | undefined,
  time: EpochMs,
  extra: Partial<PortfolioTransactionCreate> = {},
): PortfolioTransactionCreate {
  return {
    asset: BITCOIN,
    type,
    quantity,
    ...(price === undefined ? {} : { price }),
    priceCurrency: 'usd',
    fee: 0,
    feeCurrency: 'usd',
    time,
    source: 'manual',
    ...extra,
  };
}

function create(service: PortfolioService, name = 'Main', currency: PortfolioCurrency = 'usd') {
  return value(service.create({ name, baseCurrency: currency }));
}

/** Lets the history rebuilds the service started finish. */
async function settled(): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('ledger edits', () => {
  it('refuses a name another portfolio has, whatever its case and spaces', () => {
    const { service } = rig();
    const main = create(service);
    expect(code(service.create({ name: ' main ', baseCurrency: 'eur' }))).toBe(
      'portfolio_duplicate_name',
    );
    const other = create(service, 'Other');
    expect(code(service.update(other.id, { revision: 0, name: 'MAIN' }))).toBe(
      'portfolio_duplicate_name',
    );
    expect(value(service.update(main.id, { revision: 0, name: 'Main ' })).name).toBe('Main');
  });

  it('adds, edits and deletes transactions, refusing to sell more than is held', () => {
    const { service } = rig();
    const main = create(service);
    const bought = value(service.addTransaction(main.id, trade('buy', 2, 100, D0)));
    const refused = service.addTransaction(main.id, trade('sell', 3, 120, D0 + HOUR));
    expect(refused.ok ? undefined : refused.error).toEqual({
      code: 'portfolio_insufficient_holdings',
      detail: 'Insufficient holdings at that date (available: 2).',
    });
    const sold = value(service.addTransaction(main.id, trade('sell', 1, 120, D0 + HOUR)));
    expect(
      code(
        service.updateTransaction(main.id, bought.id, {
          ...trade('buy', 0.5, 100, D0),
          revision: bought.revision,
        }),
      ),
    ).toBe('portfolio_insufficient_holdings');
    const edited = value(
      service.updateTransaction(main.id, bought.id, {
        ...trade('buy', 3, 100, D0),
        revision: bought.revision,
      }),
    );
    expect([edited.quantity, edited.revision]).toEqual([3, 1]);
    expect(code(service.removeTransaction(main.id, bought.id, edited.revision))).toBe(
      'portfolio_insufficient_holdings',
    );
    value(service.removeTransaction(main.id, sold.id, sold.revision));
    value(service.removeTransaction(main.id, bought.id, edited.revision));
    expect(value(service.transactions(main.id)).transactions).toEqual([]);
  });

  it('refuses a transaction imported twice from one source', () => {
    const { service } = rig();
    const main = create(service);
    const imported = trade('buy', 1, 100, D0, { source: 'exchange', externalId: 'fill-1' });
    value(service.addTransaction(main.id, imported));
    expect(code(service.addTransaction(main.id, imported))).toBe(
      'portfolio_duplicate_external_transaction',
    );
  });

  it('refuses a write based on an older revision', () => {
    const { service } = rig();
    const main = create(service);
    const bought = value(service.addTransaction(main.id, trade('buy', 1, 100, D0)));
    value(
      service.updateTransaction(main.id, bought.id, { ...trade('buy', 2, 100, D0), revision: 0 }),
    );
    const stale = service.updateTransaction(main.id, bought.id, {
      ...trade('buy', 3, 100, D0),
      revision: 0,
    });
    expect(stale.ok ? undefined : stale.error).toEqual({ code: 'revision_conflict', revision: 1 });
    expect(code(service.remove(main.id, 4))).toBe('revision_conflict');
    expect(code(service.addTransaction('missing', trade('buy', 1, 100, D0)))).toBe('not_found');
  });

  it('reorders only by a list that names every portfolio', () => {
    const { service } = rig();
    const [a, b, c] = ['A', 'B', 'C'].map((name) => create(service, name)) as [
      Portfolio,
      Portfolio,
      Portfolio,
    ];
    const ordered = value(service.reorder([c.id, a.id, b.id]));
    expect(ordered.portfolios.map((each) => each.name)).toEqual(['C', 'A', 'B']);
    expect(code(service.reorder([a.id, b.id]))).toBe('invalid_request');
    expect(code(service.reorder([a.id, b.id, 'missing']))).toBe('not_found');
    expect(service.list().portfolios.map((each) => each.name)).toEqual(['C', 'A', 'B']);
  });

  it('duplicates a portfolio and its ledger under a copy name', () => {
    const { service } = rig();
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 1, 100, D0)));
    const copy = value(service.duplicate(main.id));
    expect(copy.name).toBe('Main Copy');
    expect(value(service.duplicate(main.id)).name).toBe('Main Copy 2');
    expect(value(service.transactions(copy.id)).transactions.map((each) => each.quantity)).toEqual([
      1,
    ]);
  });

  it('remaps every transaction of a market to another', () => {
    const { service } = rig();
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 2, 100, D0)));
    value(service.addTransaction(main.id, trade('sell', 1, 110, D0 + HOUR)));
    value(service.addTransaction(main.id, { ...trade('buy', 1, 10, D0), asset: ETHER }));
    const coinbase: PortfolioAsset = {
      market: { source: 'coinbase', symbol: 'BTC-USD' },
      symbol: 'BTC-USD',
      name: 'Bitcoin',
      quoteCurrency: 'usd',
    };
    expect(value(service.remap(main.id, { from: BTC, to: coinbase }))).toEqual({ changed: 2 });
    expect(value(service.remap(main.id, { from: BTC, to: coinbase }))).toEqual({ changed: 0 });
    const markets = value(service.transactions(main.id)).transactions.map(
      (each) => each.asset.market.symbol,
    );
    expect(markets.sort()).toEqual(['BTC-USD', 'BTC-USD', 'ETHUSDT']);
  });
});

describe('the valuation', () => {
  it('revalues for price moves at most every 2 s, and at once after an edit', async () => {
    const { service, clock, price } = rig();
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 2, 100, D0)));
    price(BTC, 150);
    const first = value(service.holdings({ portfolioId: main.id }));
    expect([first.priceStatus, first.holdings[0]?.value]).toEqual(['live', 300]);
    price(BTC, 160);
    await clock.advance(1_999);
    expect(value(service.holdings({ portfolioId: main.id })).holdings[0]?.value).toBe(300);
    await clock.advance(1);
    expect(value(service.holdings({ portfolioId: main.id })).holdings[0]?.value).toBe(320);
    price(BTC, 170);
    value(service.addTransaction(main.id, trade('buy', 1, 160, D0 + HOUR)));
    expect(value(service.holdings({ portfolioId: main.id })).holdings[0]?.value).toBe(510);
  });

  it('says when a price is missing, and when one is stale', () => {
    const { service, price, clock } = rig();
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 1, 100, D0)));
    const unpriced = value(service.holdings({ portfolioId: main.id }));
    expect([unpriced.priceStatus, unpriced.holdings[0]?.price]).toEqual(['partial', undefined]);
    price(BTC, 100, { freshness: 'stale', time: clock.now() - 10 * 60_000 });
    value(service.addTransaction(main.id, { ...trade('buy', 1, 10, D0), asset: ETHER }));
    price(ETH, 10);
    const stale = value(service.holdings({ portfolioId: main.id }));
    expect(stale.priceStatus).toBe('cached');
  });

  it('sorts the holdings as the portfolio asks', () => {
    const { service, price } = rig();
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 1, 100, D0)));
    value(service.addTransaction(main.id, { ...trade('buy', 10, 10, D0), asset: ETHER }));
    price(BTC, 100);
    price(ETH, 20);
    const byValue = value(service.holdings({ portfolioId: main.id }));
    expect(byValue.holdings.map((each) => each.asset.name)).toEqual(['Ether', 'Bitcoin']);
    value(service.update(main.id, { revision: 0, holdingsSort: 'asset' }));
    const byAsset = value(service.holdings({ portfolioId: main.id }));
    expect(byAsset.holdings.map((each) => each.asset.name)).toEqual(['Bitcoin', 'Ether']);
  });

  it('converts at the rates it has, and values nothing it cannot convert', () => {
    const halves: ExchangeRates = {
      rate: (from, to) => (from === to ? 1 : from === 'usd' && to === 'eur' ? 0.5 : undefined),
    };
    const converting = rig({ rates: halves });
    const main = create(converting.service);
    value(converting.service.addTransaction(main.id, trade('buy', 2, 100, D0, { fee: 4 })));
    converting.price(BTC, 150);
    const inEuros = value(converting.service.holdings({ portfolioId: main.id, currency: 'eur' }));
    expect(inEuros.holdings.map((each) => [each.costBasis, each.value])).toEqual([[102, 150]]);

    const plain = rig();
    const other = create(plain.service);
    value(plain.service.addTransaction(other.id, trade('buy', 2, 100, D0)));
    const refused = value(plain.service.holdings({ portfolioId: other.id, currency: 'eur' }));
    expect([refused.priceStatus, refused.holdings]).toEqual(['unavailable', []]);
    const statistics = plain.service.statistics({ portfolioId: other.id, currency: 'eur' });
    expect(statistics.ok ? undefined : statistics.error).toEqual({
      code: 'invalid_request',
      detail: 'Amounts can’t be shown in Euro: no exchange rate from US Dollar is available.',
    });
  });

  it('refuses to value a ledger that cannot be replayed', () => {
    const { service, repo } = rig();
    const main = create(service);
    repo.editLedger(main.id, {
      insert: [{ ...trade('sell', 1, 100, D0), portfolioId: main.id, createdAt: 0, updatedAt: 0 }],
    });
    expect(code(service.holdings({ portfolioId: main.id }))).toBe('portfolio_ledger_invalid');
  });

  it('values every active portfolio together, in dollars', () => {
    const { service, price } = rig();
    const main = create(service);
    const other = create(service, 'Other');
    const archived = create(service, 'Old');
    value(service.addTransaction(main.id, trade('buy', 1, 100, D0)));
    value(service.addTransaction(other.id, trade('buy', 2, 100, D0)));
    value(service.addTransaction(archived.id, trade('buy', 5, 100, D0)));
    value(service.update(archived.id, { revision: 0, archived: true }));
    price(BTC, 100);
    const all = value(service.holdings({}));
    expect([all.currency, all.holdings.map((each) => each.quantity)]).toEqual(['usd', [3]]);
  });

  it('leases the markets held, and lets a sold-out one go', () => {
    const { service, quotes } = rig();
    service.start();
    const main = create(service);
    const bought = value(service.addTransaction(main.id, trade('buy', 1, 100, D0)));
    expect(quotes.leased()).toEqual(['BINANCE:BTCUSDT']);
    value(service.addTransaction(main.id, trade('sell', 1, 100, bought.time + HOUR)));
    expect(quotes.leased()).toEqual([]);
  });
});

describe('statistics', () => {
  it('counts realized and unrealized profit, the day’s move and the activity', () => {
    const { service, price } = rig();
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 2, 100, D0, { fee: 1 })));
    value(service.addTransaction(main.id, trade('sell', 1, 150, D0 + HOUR)));
    price(BTC, 120, { change: 10 });
    const statistics = value(service.statistics({ portfolioId: main.id }));
    expect(statistics).toMatchObject({
      currency: 'usd',
      totalValue: 120,
      costBasis: 100.5,
      realizedPnl: 49.5,
      unrealizedPnl: 19.5,
      unrealizedPercent: 19.5 / 100.5,
      dayChange: { amount: 10, percentage: 10 / 110 },
      winners: 1,
      losers: 0,
      assetCount: 1,
      transactionCount: 2,
      buyCount: 1,
      sellCount: 1,
      firstTransactionAt: D0,
      feesPaid: 1,
    });
  });
});

describe('the daily history', () => {
  function withCandles(candles: FakeCandles): void {
    candles.set(
      BTC,
      '1D',
      Array.from({ length: 20 }, (_, day) => dailyCandle(D0 + (day - 5) * DAY, 100 + day - 5)),
    );
  }

  /** A dollar buys 0.8 euros; a euro, 1.25 dollars (the Astra review's fixture rate). */
  const euroRates: ExchangeRates = {
    rate: (from, to) =>
      from === to ? 1 : from === 'eur' && to === 'usd' ? 1.25 : from === 'usd' ? 0.8 : undefined,
  };
  const quarter = 15 * 60_000;

  /** 120 quarter-hour candles of `market`, all closing at `close`, up to the clock's quarter. */
  function lastDay(candles: FakeCandles, clockNow: EpochMs, market: MarketRef, close: number) {
    const end = Math.floor(clockNow / quarter) * quarter;
    candles.set(
      market,
      '15m',
      Array.from({ length: 120 }, (_, index) => ({
        ...dailyCandle(end - (120 - index) * quarter, close),
        closeTime: end - (119 - index) * quarter - 1,
      })),
    );
  }

  it('keeps one point per day, adding the new day once it has begun', async () => {
    const { service, clock, candles } = rig();
    withCandles(candles);
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 2, 90, D0 + HOUR)));
    service.start();
    await settled();
    const first = value(await service.history({ portfolioId: main.id, range: 'all' }));
    expect(first.rebuilding).toBe(false);
    expect(first.points.map((point) => [point.time, point.value])).toEqual([
      [D0, 0],
      [D0 + DAY, 200],
      [D0 + 2 * DAY, 202],
    ]);
    await clock.advance(HISTORY_CHECK_MS);
    await settled();
    expect(
      value(await service.history({ portfolioId: main.id, range: 'all' })).points,
    ).toHaveLength(3);
    await clock.advance(DAY);
    await settled();
    const next = value(await service.history({ portfolioId: main.id, range: 'all' }));
    expect(next.points.map((point) => point.time)).toEqual([
      D0,
      D0 + DAY,
      D0 + 2 * DAY,
      D0 + 3 * DAY,
    ]);
    expect(next.points.at(-1)?.value).toBe(204);
    await service.stop();
  });

  it('rebuilds from the day an edit touched', async () => {
    const { service, candles } = rig();
    withCandles(candles);
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 2, 90, D0 + HOUR)));
    service.start();
    await settled();
    value(service.addTransaction(main.id, trade('buy', 1, 90, D0 + DAY + HOUR)));
    const rebuilding = value(await service.history({ portfolioId: main.id, range: 'all' }));
    expect(rebuilding.rebuilding).toBe(true);
    await settled();
    const rebuilt = value(await service.history({ portfolioId: main.id, range: 'all' }));
    expect(rebuilt.points.map((point) => point.value)).toEqual([0, 200, 303]);
    await service.stop();
  });

  it('drops a rebuild the ledger changed under, and builds again from the edit', async () => {
    const { service, candles } = rig();
    withCandles(candles);
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 2, 90, D0 + HOUR)));
    service.start();
    // The rebuild is in flight when the edit lands.
    value(service.addTransaction(main.id, trade('buy', 1, 90, D0 + DAY + HOUR)));
    await settled();
    value(await service.history({ portfolioId: main.id, range: 'all' }));
    await settled();
    const rebuilt = value(await service.history({ portfolioId: main.id, range: 'all' }));
    expect(rebuilt.points.map((point) => point.value)).toEqual([0, 200, 303]);
    await service.stop();
  });

  it('keeps a history missing an asset, and builds it again later', async () => {
    const { service, candles, clock } = rig();
    withCandles(candles);
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 2, 90, D0 + HOUR)));
    value(service.addTransaction(main.id, { ...trade('buy', 1, 10, D0 + HOUR), asset: ETHER }));
    service.start();
    await settled();
    const partial = value(await service.history({ portfolioId: main.id, range: 'all' }));
    expect(partial.points.map((point) => [point.value, point.complete])).toEqual([
      [0, true],
      [200, false],
      [202, false],
    ]);
    candles.set(ETH, '1D', [dailyCandle(D0, 20), dailyCandle(D0 + DAY, 30)]);
    await clock.advance(PARTIAL_RETRY_MS - 1);
    await settled();
    expect(value(await service.history({ portfolioId: main.id, range: 'all' })).points).toEqual(
      partial.points,
    );
    await clock.advance(1);
    await settled();
    const whole = value(await service.history({ portfolioId: main.id, range: 'all' }));
    expect(whole.points.map((point) => [point.value, point.complete])).toEqual([
      [0, true],
      [220, true],
      [232, true],
    ]);
    await service.stop();
  });

  it('keeps no history of zeros when no asset can be priced', async () => {
    const { service, candles } = rig();
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 2, 90, D0 + HOUR)));
    service.start();
    await settled();
    expect(candles.asked).toEqual(['binance:BTCUSDT:1D']);
    const history = value(await service.history({ portfolioId: main.id, range: 'all' }));
    expect([history.points, history.rebuilding]).toEqual([[], false]);
    await service.stop();
  });

  it('stamps the points at the midnights of the zone asked for', async () => {
    const { service, candles } = rig();
    withCandles(candles);
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 1, 90, D0 + HOUR)));
    service.start();
    await settled();
    const query = { portfolioId: main.id, range: 'all', timeZone: 'Asia/Tokyo' } as const;
    value(await service.history(query));
    await settled();
    const tokyo = value(await service.history(query));
    // Tokyo is nine hours ahead: its midnights are at 15:00 UTC the day before.
    expect(tokyo.points.map((point) => point.time)).toEqual([
      D0 - DAY + 15 * HOUR,
      D0 + 15 * HOUR,
      D0 + DAY + 15 * HOUR,
    ]);
    expect(code(await service.history({ ...query, timeZone: 'Nowhere/Land' }))).toBe(
      'invalid_request',
    );
    await service.stop();
  });

  it('draws the last day from 15-minute candles', async () => {
    const { service, candles, clock } = rig();
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 1, 90, D0)));
    const quarter = 15 * 60_000;
    const end = Math.floor(clock.now() / quarter) * quarter;
    candles.set(
      BTC,
      '15m',
      Array.from({ length: 120 }, (_, index) => ({
        ...dailyCandle(end - (120 - index) * quarter, 100),
        closeTime: end - (119 - index) * quarter - 1,
      })),
    );
    const day = value(await service.history({ portfolioId: main.id, range: '1d' }));
    expect(day.points).toHaveLength(49);
    expect(day.points.every((point) => point.value === 100)).toBe(true);
  });

  describe('the Astra review, finding 3: the last day of a market quoted in another currency', () => {
    const ETH_EUR: MarketRef = { source: 'kraken', symbol: 'ETHEUR' };
    const ETHER_IN_EUROS: PortfolioAsset = {
      market: ETH_EUR,
      symbol: 'ETH/EUR',
      name: 'Ether',
      quoteCurrency: 'eur',
    };

    it('values a euro-quoted ether in a dollar portfolio at the euro’s rate, not as dollars', async () => {
      const { service, candles, clock } = rig({ rates: euroRates });
      const main = create(service);
      value(service.addTransaction(main.id, trade('buy', 1, 100, D0, { asset: ETHER_IN_EUROS })));
      lastDay(candles, clock.now(), ETH_EUR, 80);
      const day = value(await service.history({ portfolioId: main.id, range: '1d' }));
      expect(day.currency).toBe('usd');
      expect(day.points).toHaveLength(49);
      expect(
        day.points.every(
          (point) => point.value === 100 && point.unrealizedPnl === 0 && point.complete,
        ),
      ).toBe(true);
    });

    it('converts each market’s closes before adding them up, in a portfolio of a third currency', async () => {
      const { service, candles, clock } = rig({ rates: euroRates });
      const main = create(service, 'Main', 'eur');
      value(service.addTransaction(main.id, trade('buy', 1, 80, D0, { priceCurrency: 'eur' })));
      value(
        service.addTransaction(
          main.id,
          trade('buy', 1, 80, D0, { asset: ETHER_IN_EUROS, priceCurrency: 'eur' }),
        ),
      );
      lastDay(candles, clock.now(), BTC, 100);
      lastDay(candles, clock.now(), ETH_EUR, 80);
      const day = value(await service.history({ portfolioId: main.id, range: '1d' }));
      // $100 is €80, and the ether is €80: €160, not ($100 + €80) × 0.8 = €144.
      expect(day.currency).toBe('eur');
      expect(day.points.every((point) => point.value === 160 && point.complete)).toBe(true);
      // Asked for in dollars, the same portfolio is $200.
      const inDollars = value(
        await service.history({ portfolioId: main.id, range: '1d', currency: 'usd' }),
      );
      expect(inDollars.points.every((point) => point.value === 200)).toBe(true);
    });

    it('keeps the cached candles in their own units for portfolios of other currencies', async () => {
      const { service, candles, clock } = rig({ rates: euroRates });
      const dollars = create(service, 'Dollars');
      const euros = create(service, 'Euros', 'eur');
      value(
        service.addTransaction(dollars.id, trade('buy', 1, 100, D0, { asset: ETHER_IN_EUROS })),
      );
      value(
        service.addTransaction(
          euros.id,
          trade('buy', 1, 80, D0, { asset: ETHER_IN_EUROS, priceCurrency: 'eur' }),
        ),
      );
      lastDay(candles, clock.now(), ETH_EUR, 80);
      const values = async (id: EntityId) =>
        value(await service.history({ portfolioId: id, range: '1d' })).points.map(
          (point) => point.value,
        );
      for (let round = 0; round < 2; round += 1) {
        expect(new Set(await values(dollars.id))).toEqual(new Set([100]));
        expect(new Set(await values(euros.id))).toEqual(new Set([80]));
      }
      expect(candles.asked.filter((key) => key.endsWith(':15m'))).toEqual(['kraken:ETHEUR:15m']);
    });

    it('leaves a market unpriced, and says the point is incomplete, when its rate is not known', async () => {
      const dollarsOnly: ExchangeRates = { rate: (from, to) => (from === to ? 1 : undefined) };
      const { service, candles, clock } = rig({ rates: dollarsOnly });
      const main = create(service);
      value(service.addTransaction(main.id, trade('buy', 1, 90, D0)));
      value(service.addTransaction(main.id, trade('buy', 1, 100, D0, { asset: ETHER_IN_EUROS })));
      lastDay(candles, clock.now(), BTC, 100);
      lastDay(candles, clock.now(), ETH_EUR, 80);
      const day = value(await service.history({ portfolioId: main.id, range: '1d' }));
      expect(day.points.length).toBeGreaterThan(0);
      expect(day.points.every((point) => point.value === 100 && !point.complete)).toBe(true);
    });

    it('converts each close at its slot’s rate: a market that stopped trading follows the euro', async () => {
      // The euro goes from 1.25 to 1.5 dollars at midnight; the ether market's last candle closed
      // three hours before it.
      const midnight = D0 + 2 * DAY;
      const stepping: ExchangeRates = {
        rate: (from, to, at) =>
          from === to
            ? 1
            : from === 'eur' && to === 'usd'
              ? (at ?? 0) < midnight
                ? 1.25
                : 1.5
              : undefined,
      };
      const { service, candles } = rig({ rates: stepping });
      const main = create(service);
      value(service.addTransaction(main.id, trade('buy', 1, 100, D0, { asset: ETHER_IN_EUROS })));
      lastDay(candles, midnight - 3 * HOUR, ETH_EUR, 80);
      const day = value(await service.history({ portfolioId: main.id, range: '1d' }));
      expect(day.points.some((point) => point.time >= midnight)).toBe(true);
      for (const point of day.points) {
        expect(point.value, String(point.time)).toBe(80 * (point.time < midnight ? 1.25 : 1.5));
      }
    });
  });

  describe('found during F-20, finding 12: a transaction priced in another currency', () => {
    /** Two bitcoin bought for €72 each, which is $90, in a dollar portfolio. */
    const inEuros = (time: EpochMs = D0 + HOUR) =>
      trade('buy', 2, 72, time, { priceCurrency: 'eur', fee: 2, feeCurrency: 'eur' });
    /** What a point says of the money: its value, what went in, and the gain not yet taken. */
    const money = (point: { value: number; netContributions: number; unrealizedPnl: number }) => [
      point.value,
      point.netContributions,
      point.unrealizedPnl,
    ];

    it('costs the daily history in the portfolio’s currency, at the transaction’s own rate', async () => {
      const { service, candles } = rig({ rates: euroRates });
      withCandles(candles);
      const main = create(service);
      value(service.addTransaction(main.id, inEuros()));
      service.start();
      await settled();
      const history = value(await service.history({ portfolioId: main.id, range: 'all' }));
      // €146 in, with the fee, is $182.50: not 146 dollars.
      expect(history.points.map(money)).toEqual([
        [0, 0, 0],
        [200, 182.5, 17.5],
        [202, 182.5, 19.5],
      ]);
      await service.stop();
    });

    it('costs the last day in the portfolio’s currency too', async () => {
      const { service, candles, clock } = rig({ rates: euroRates });
      const main = create(service);
      value(service.addTransaction(main.id, inEuros(D0)));
      lastDay(candles, clock.now(), BTC, 100);
      const day = value(await service.history({ portfolioId: main.id, range: '1d' }));
      expect(day.points.length).toBeGreaterThan(0);
      expect(day.points.every((point) => point.unrealizedPnl === 200 - 182.5)).toBe(true);
    });

    it('makes no point at all of a transaction whose rate is not known, rather than a wrong one', async () => {
      const dollarsOnly: ExchangeRates = { rate: (from, to) => (from === to ? 1 : undefined) };
      const { service, candles, clock } = rig({ rates: dollarsOnly });
      withCandles(candles);
      const main = create(service);
      value(service.addTransaction(main.id, inEuros()));
      service.start();
      await settled();
      const history = value(await service.history({ portfolioId: main.id, range: 'all' }));
      expect([history.points, history.rebuilding]).toEqual([[], false]);
      lastDay(candles, clock.now(), BTC, 100);
      const day = value(await service.history({ portfolioId: main.id, range: '1d' }));
      expect(day.points).toEqual([]);
      await service.stop();
    });

    it('warms the rates from the oldest transaction in another currency, the newest day alone built', async () => {
      const asked: [EpochMs, EpochMs, boolean][] = [];
      const warming: ExchangeRates = {
        rate: (from, to, at) =>
          euroRates.rate(from, to, at) ?? (from === 'btc' ? 50_000 : undefined),
        ensureRange: async (from, to, involvesBtc) => {
          asked.push([from, to, involvesBtc === true]);
        },
      };
      const { service, candles, clock } = rig({ rates: warming });
      withCandles(candles);
      const main = create(service);
      value(service.addTransaction(main.id, inEuros()));
      service.start();
      await settled();
      expect(asked.at(-1)?.[0]).toBeLessThanOrEqual(D0 + HOUR - DAY);
      expect(asked.at(-1)?.[2]).toBe(false);
      // Days later only the newest day is built, further on than its own lookback reaches, but the
      // euro price of the first day is still costed.
      for (let day = 0; day < 5; day += 1) {
        const before = asked.length;
        await clock.advance(DAY);
        await settled();
        expect(asked.length, `day ${day}`).toBeGreaterThan(before);
      }
      expect(asked.at(-1)?.[0]).toBeLessThanOrEqual(D0 + HOUR - DAY);
      // A fee in bitcoin needs bitcoin's rate too.
      value(
        service.addTransaction(
          main.id,
          trade('buy', 1, 100, D0 + 2 * HOUR, {
            fee: 0.0001,
            feeCurrency: 'btc',
            priceCurrency: 'btc',
          }),
        ),
      );
      await clock.advance(HISTORY_CHECK_MS);
      await settled();
      expect(asked.at(-1)?.[2]).toBe(true);
      await service.stop();
    });

    it('asks for no rate for a ledger all in the portfolio’s currency', async () => {
      const asked: EpochMs[] = [];
      const warming: ExchangeRates = {
        rate: euroRates.rate,
        ensureRange: async (from) => {
          asked.push(from);
        },
      };
      const { service, candles, clock } = rig({ rates: warming });
      withCandles(candles);
      const main = create(service);
      value(service.addTransaction(main.id, trade('buy', 2, 90, D0 + HOUR)));
      service.start();
      await settled();
      expect(asked).toEqual([]);
      // A fee charged in euros, with no price, needs the euro's rate of its day.
      value(
        service.addTransaction(
          main.id,
          trade('fee', 0.1, undefined, D0 + 2 * HOUR, {
            fee: 1,
            feeCurrency: 'eur',
            priceCurrency: 'eur',
          }),
        ),
      );
      await clock.advance(HISTORY_CHECK_MS);
      await settled();
      expect(asked).toHaveLength(1);
      await service.stop();
    });
  });

  it('keeps going when a background refresh of the exchange rates fails', async () => {
    // At start and on every check; a failure (the network, or a read after the server stopped)
    // is the rates' own: it must not escape as an unhandled rejection, which fails this run.
    let refreshes = 0;
    const failing: ExchangeRates = {
      rate: (from, to) => (from === to ? 1 : undefined),
      ensureCurrent: async () => {
        refreshes += 1;
        throw new Error('database is not open');
      },
    };
    const { service, clock } = rig({ rates: failing });
    service.start();
    await clock.advance(HISTORY_CHECK_MS);
    await new Promise((settle) => setTimeout(settle, 0));
    expect(refreshes).toBe(2);
    await service.stop();
  });
});

describe('import and export', () => {
  it('exports the ledger and imports it back into a portfolio of the same name', () => {
    const { service } = rig();
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 2, 100, D0, { notes: 'first, "best"' })));
    value(service.addTransaction(main.id, trade('sell', 1, 120, D0 + HOUR, { fee: 0.5 })));
    const exported = value(service.exportCsv({ portfolioId: main.id, kind: 'transactions' }));
    expect(exported.fileName).toBe('portfolio-transactions.csv');
    const before = value(service.transactions(main.id)).transactions;
    value(service.remove(main.id, 0));
    const again = create(service);

    const preview = service.previewImport(exported.text);
    expect(preview.errors).toEqual([]);
    expect(preview.transactions.map((each) => each.portfolioId)).toEqual([again.id, again.id]);
    expect(preview.warnings.map((warning) => warning.line)).toEqual([2, 3]);

    expect(value(service.importCsv(exported.text))).toEqual({ imported: 2 });
    const after = value(service.transactions(again.id)).transactions;
    const fields = (list: typeof before) =>
      list.map(({ asset, type, quantity, price, fee, time, notes }) => ({
        asset,
        type,
        quantity,
        price,
        fee,
        time,
        notes,
      }));
    expect(fields(after)).toEqual(fields(before));
    expect(after.map((each) => each.source)).toEqual(['csv', 'csv']);
  });

  it('skips what it already imported, saying so', () => {
    const { service } = rig();
    create(service);
    const csv = [
      HEADER,
      'Main,Binance:BTCUSDT,BTC/USDT,Bitcoin,Binance,Buy,1,100,USD,0,USD,2023-11-15T01:00:00Z,,fill-1',
      'Main,Binance:BTCUSDT,BTC/USDT,Bitcoin,Binance,Buy,1,100,USD,0,USD,2023-11-15T02:00:00Z,,fill-1',
    ].join('\n');
    expect(value(service.importCsv(csv))).toEqual({ imported: 1 });
    const preview = service.previewImport(csv);
    expect(preview.transactions).toEqual([]);
    expect(preview.warnings.map((warning) => warning.message)).toEqual([
      'Line 2: already imported; it is skipped.',
      'Line 3: already imported; it is skipped.',
    ]);
    expect(value(service.importCsv(csv))).toEqual({ imported: 0 });
  });

  it('refuses a file with errors, and one its ledger cannot take', () => {
    const { service } = rig();
    create(service);
    const invalid = service.importCsv(`${HEADER}\nNowhere,k,S,N,Binance,Buy,1,1,USD,0,USD,x,,`);
    expect(invalid.ok ? undefined : invalid.error).toEqual({
      code: 'portfolio_import_invalid',
      detail: 'Line 2: unknown portfolio.',
    });
    const oversold = service.importCsv(
      `${HEADER}\nMain,Binance:BTCUSDT,BTC,Bitcoin,Binance,Sell,1,100,USD,0,USD,2023-11-15T01:00:00Z,,s-1`,
    );
    expect(code(oversold)).toBe('portfolio_insufficient_holdings');
  });

  it('exports the holdings and the value history', async () => {
    const { service, candles, price } = rig();
    candles.set(BTC, '1D', [dailyCandle(D0, 100), dailyCandle(D0 + DAY, 110)]);
    const main = create(service);
    value(service.addTransaction(main.id, trade('buy', 2, 90, D0 + HOUR)));
    price(BTC, 120);
    service.start();
    await settled();
    const holdings = value(service.exportCsv({ portfolioId: main.id, kind: 'holdings' }));
    expect(holdings.text.split('\n')[1]).toBe(
      'Main,Binance:BTCUSDT,BTC/USDT,2,90,120,240,0,60,2023-11-17T01:00:00Z',
    );
    const history = value(service.exportCsv({ kind: 'history' }));
    expect(history.text.split('\n').slice(1)).toEqual([
      'all,2023-11-15T00:00:00Z,0,0,0,0,true',
      'all,2023-11-16T00:00:00Z,200,180,0,20,true',
      'all,2023-11-17T00:00:00Z,220,180,0,40,true',
    ]);
    await service.stop();
  });
});

describe('whose portfolio', () => {
  it('answers not found for a portfolio that does not exist', async () => {
    const { service } = rig();
    const missing: EntityId = 'missing';
    expect(code(service.get(missing))).toBe('not_found');
    expect(code(service.transactions(missing))).toBe('not_found');
    expect(code(service.holdings({ portfolioId: missing }))).toBe('not_found');
    expect(code(await service.history({ portfolioId: missing, range: 'all' }))).toBe('not_found');
    expect(code(service.duplicate(missing))).toBe('not_found');
  });
});
