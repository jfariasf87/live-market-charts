// HTTP tests of the portfolio routes through `inject()`: every answer is the protocol's shape, and
// every refusal the problem of its code, with the status the protocol gives it.

import { HEADER } from '@md/core/portfolio/csv';
import type { EpochMs, MarketRef } from '@md/protocol/base';
import { Problem } from '@md/protocol/errors';
import {
  Portfolio,
  PortfolioHistory,
  PortfolioHoldings,
  PortfolioImportPreview,
  PortfolioImportResult,
  PortfolioList,
  PortfolioRemapResult,
  PortfolioStatistics,
  PortfolioTransaction,
  PortfolioTransactionList,
} from '@md/protocol/portfolio';
import { TextFile } from '@md/protocol/rest';
import { describe, expect, it } from 'vitest';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { MemoryPortfolioRepository } from '../contracts/testing/portfolio.ts';
import { signedInApp } from '../market/quotes/testing.ts';
import { FakeCandles, FakeQuotes, quoteOf } from '../paper/test/fakes.ts';
import { createPortfolioRoutes } from './routes.ts';
import { createPortfolioService } from './service.ts';

/** 2023-11-15T00:00:00Z. */
const D0: EpochMs = 1_700_006_400_000;
const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };

async function portfolioApp() {
  const clock = new ManualClock(D0 + 86_400_000);
  const quotes = new FakeQuotes();
  quotes.set(quoteOf(BTC, 120, clock.now()));
  const service = createPortfolioService({
    portfolios: new MemoryPortfolioRepository(),
    quotes,
    candles: new FakeCandles(),
    clock,
    logger: new RecordingLogger(),
  });
  const signed = await signedInApp(clock, { extraModules: [createPortfolioRoutes(service)] });
  const call = async (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) => {
    const response = await signed.app.inject({
      method,
      url: `/api${url}`,
      headers: signed.headers,
      ...(payload === undefined ? {} : { payload }),
    });
    return { status: response.statusCode, body: response.body === '' ? null : response.json() };
  };
  return { ...signed, call, service };
}

function transaction(type: 'buy' | 'sell', quantity: number, price: number, time: EpochMs) {
  return {
    asset: { market: BTC, symbol: 'BTC/USDT', name: 'Bitcoin', quoteCurrency: 'usd' },
    type,
    quantity,
    price,
    priceCurrency: 'usd',
    fee: 0,
    feeCurrency: 'usd',
    time,
    source: 'manual',
  };
}

function problemCode(body: unknown): string {
  return Problem.parse(body).code;
}

describe('portfolio routes', () => {
  it('keeps portfolios and their ledgers', async () => {
    const { call, close } = await portfolioApp();
    try {
      const main = Portfolio.parse(
        (await call('POST', '/portfolios', { name: 'Main', baseCurrency: 'usd' })).body,
      );
      const other = Portfolio.parse(
        (await call('POST', '/portfolios', { name: 'Other', baseCurrency: 'eur' })).body,
      );
      expect(Portfolio.parse((await call('GET', `/portfolios/${main.id}`)).body)).toEqual(main);
      const renamed = Portfolio.parse(
        (await call('PATCH', `/portfolios/${other.id}`, { revision: 0, name: 'Euro' })).body,
      );
      expect(renamed.name).toBe('Euro');
      const ordered = PortfolioList.parse(
        (await call('PUT', '/portfolio/order', { ids: [other.id, main.id] })).body,
      );
      expect(ordered.portfolios.map((each) => each.name)).toEqual(['Euro', 'Main']);

      const added = PortfolioTransaction.parse(
        (await call('POST', `/portfolios/${main.id}/transactions`, transaction('buy', 2, 100, D0)))
          .body,
      );
      const edited = PortfolioTransaction.parse(
        (
          await call('PUT', `/portfolios/${main.id}/transactions/${added.id}`, {
            ...transaction('buy', 3, 100, D0),
            revision: 0,
          })
        ).body,
      );
      expect(edited.quantity).toBe(3);
      const ledger = PortfolioTransactionList.parse(
        (await call('GET', `/portfolios/${main.id}/transactions`)).body,
      );
      expect(ledger.transactions.map((each) => each.id)).toEqual([added.id]);
      const remapped = PortfolioRemapResult.parse(
        (
          await call('POST', `/portfolios/${main.id}/remap`, {
            from: BTC,
            to: {
              market: { source: 'coinbase', symbol: 'BTC-USD' },
              symbol: 'BTC-USD',
              name: 'Bitcoin',
              quoteCurrency: 'usd',
            },
          })
        ).body,
      );
      expect(remapped).toEqual({ changed: 1 });
      const copy = Portfolio.parse((await call('POST', `/portfolios/${main.id}/duplicate`)).body);
      expect(copy.name).toBe('Main Copy');
      const removed = await call(
        'DELETE',
        `/portfolios/${main.id}/transactions/${added.id}?revision=2`,
      );
      expect(removed.status).toBe(204);
      expect((await call('DELETE', `/portfolios/${copy.id}?revision=0`)).status).toBe(204);
    } finally {
      await close();
    }
  });

  it('values, counts and charts a selection', async () => {
    const { call, close } = await portfolioApp();
    try {
      const main = Portfolio.parse(
        (await call('POST', '/portfolios', { name: 'Main', baseCurrency: 'usd' })).body,
      );
      await call('POST', `/portfolios/${main.id}/transactions`, transaction('buy', 2, 100, D0));
      const holdings = PortfolioHoldings.parse(
        (await call('GET', `/portfolio/holdings?portfolioId=${main.id}`)).body,
      );
      expect(holdings.holdings.map((each) => each.value)).toEqual([240]);
      const statistics = PortfolioStatistics.parse(
        (await call('GET', '/portfolio/statistics')).body,
      );
      expect(statistics.unrealizedPnl).toBe(40);
      const history = PortfolioHistory.parse(
        (await call('GET', '/portfolio/history?range=1m&timeZone=Europe/Madrid')).body,
      );
      expect(history.range).toBe('1m');
      const exported = TextFile.parse(
        (await call('GET', `/portfolio/export?kind=holdings&portfolioId=${main.id}`)).body,
      );
      expect(exported.fileName).toBe('portfolio-holdings.csv');
    } finally {
      await close();
    }
  });

  it('previews and imports a CSV', async () => {
    const { call, close } = await portfolioApp();
    try {
      await call('POST', '/portfolios', { name: 'Main', baseCurrency: 'usd' });
      const csv = `${HEADER}\nMain,Binance:BTCUSDT,BTC/USDT,Bitcoin,Binance,Buy,1,100,USD,0,USD,2023-11-15T01:00:00Z,,f-1`;
      const preview = PortfolioImportPreview.parse(
        (await call('POST', '/portfolio/import/preview', { csv })).body,
      );
      expect([preview.transactions.length, preview.errors, preview.warnings]).toEqual([1, [], []]);
      const imported = PortfolioImportResult.parse(
        (await call('POST', '/portfolio/import', { csv })).body,
      );
      expect(imported).toEqual({ imported: 1 });
    } finally {
      await close();
    }
  });

  it('answers each refusal with its code and status', async () => {
    const { call, close } = await portfolioApp();
    try {
      const main = Portfolio.parse(
        (await call('POST', '/portfolios', { name: 'Main', baseCurrency: 'usd' })).body,
      );
      const twin = await call('POST', '/portfolios', { name: 'MAIN', baseCurrency: 'usd' });
      expect([twin.status, problemCode(twin.body)]).toEqual([409, 'portfolio_duplicate_name']);

      const oversold = await call(
        'POST',
        `/portfolios/${main.id}/transactions`,
        transaction('sell', 1, 100, D0),
      );
      expect([oversold.status, problemCode(oversold.body)]).toEqual([
        422,
        'portfolio_insufficient_holdings',
      ]);

      const imported = { ...transaction('buy', 1, 100, D0), source: 'exchange', externalId: 'x' };
      await call('POST', `/portfolios/${main.id}/transactions`, imported);
      const again = await call('POST', `/portfolios/${main.id}/transactions`, imported);
      expect([again.status, problemCode(again.body)]).toEqual([
        409,
        'portfolio_duplicate_external_transaction',
      ]);

      const invalid = await call('POST', '/portfolio/import', { csv: 'not,a,file' });
      expect([invalid.status, problemCode(invalid.body)]).toEqual([
        422,
        'portfolio_import_invalid',
      ]);

      const partial = await call('PUT', '/portfolio/order', { ids: [main.id, main.id] });
      expect([partial.status, problemCode(partial.body)]).toEqual([400, 'invalid_request']);

      const conflict = await call('DELETE', `/portfolios/${main.id}?revision=3`);
      expect(Problem.parse(conflict.body)).toMatchObject({
        code: 'revision_conflict',
        revision: 0,
      });

      const missing = await call('GET', '/portfolio/holdings?portfolioId=nope');
      expect([missing.status, problemCode(missing.body)]).toEqual([404, 'not_found']);
    } finally {
      await close();
    }
  });
});
