// HTTP tests of the paper trading routes through `inject()`: every answer is the protocol's shape,
// and every refusal the problem of its code, with the status the protocol gives it.
import type { EpochMs, MarketRef } from '@md/protocol/base';
import { Problem } from '@md/protocol/errors';
import {
  PaperAccount,
  PaperAccountList,
  PaperAccountState,
  PaperFillPage,
  PaperOrder,
  PaperOrderPage,
  PaperTradePage,
} from '@md/protocol/paper';
import { describe, expect, it } from 'vitest';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { MemoryMarketBus } from '../contracts/testing/market-bus.ts';
import { MemoryPaperRepository } from '../contracts/testing/paper.ts';
import { signedInApp } from '../market/quotes/testing.ts';
import { createPaperRoutes } from './routes.ts';
import { createPaperService } from './service.ts';
import { FakeQuotes, quoteOf } from './test/fakes.ts';

const T0: EpochMs = 1_700_000_000_000;
const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };

async function paperApp() {
  const clock = new ManualClock(T0);
  const quotes = new FakeQuotes();
  const bus = new MemoryMarketBus();
  const service = createPaperService({
    paper: new MemoryPaperRepository(),
    quotes,
    marketBus: bus,
    clock,
    logger: new RecordingLogger(),
  });
  service.start();
  const signed = await signedInApp(clock, { extraModules: [createPaperRoutes(service)] });
  const call = async (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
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
  const tick = (last: number) => {
    const quote = quoteOf(BTC, last, clock.now());
    quotes.set(quote);
    bus.publish({ type: 'quote', quote });
  };
  return { ...signed, call, tick, service };
}

function problemCode(body: unknown): string {
  return Problem.parse(body).code;
}

describe('paper trading routes', () => {
  it('creates an account, lists it selected, and answers its state', async () => {
    const { call, close } = await paperApp();
    try {
      const created = await call('POST', '/paper/accounts', {
        name: 'Main',
        currency: 'usd',
        initialBalance: 10_000,
      });
      expect(created.status).toBe(200);
      const account = PaperAccount.parse(created.body);
      const list = PaperAccountList.parse((await call('GET', '/paper/accounts')).body);
      expect(list).toEqual({ accounts: [account], selectedId: account.id });
      const state = PaperAccountState.parse(
        (await call('GET', `/paper/accounts/${account.id}`)).body,
      );
      expect(state.metrics.availableFunds).toBe(10_000);
    } finally {
      await close();
    }
  });

  it('places, fills, edits and cancels orders, and pages the histories', async () => {
    const { call, close, tick } = await paperApp();
    try {
      const account = PaperAccount.parse(
        (await call('POST', '/paper/accounts', { currency: 'usd', initialBalance: 10_000 })).body,
      );
      tick(100);
      const base = `/paper/accounts/${account.id}`;
      const market = { market: BTC, side: 'buy', timeInForce: 'good_til_canceled' };
      const filled = PaperOrder.parse(
        (await call('POST', `${base}/orders`, { ...market, type: 'market', quantity: 1 })).body,
      );
      expect(filled.status).toBe('filled');
      const resting = PaperOrder.parse(
        (
          await call('POST', `${base}/orders`, {
            ...market,
            type: 'limit',
            quantity: 1,
            limitPrice: 90,
          })
        ).body,
      );
      const edited = PaperOrder.parse(
        (await call('PATCH', `${base}/orders/${resting.id}`, { limitPrice: 91 })).body,
      );
      expect(edited.limitPrice).toBe(91);
      const canceled = PaperOrder.parse(
        (await call('POST', `${base}/orders/${resting.id}/cancel`)).body,
      );
      expect(canceled.status).toBe('canceled');
      const closed = PaperOrder.parse(
        (await call('POST', `${base}/positions/close`, { market: BTC, reverse: false })).body,
      );
      expect(closed.side).toBe('sell');

      const orders = PaperOrderPage.parse((await call('GET', `${base}/orders?limit=2`)).body);
      expect(orders.items.map((order) => order.id)).toEqual([closed.id, resting.id]);
      expect(orders.nextCursor).toBeDefined();
      const fills = PaperFillPage.parse((await call('GET', `${base}/fills`)).body);
      expect(fills.items.map((fill) => fill.side)).toEqual(['sell', 'buy']);
      const trades = PaperTradePage.parse((await call('GET', `${base}/trades`)).body);
      expect(trades.items.map((trade) => trade.side)).toEqual(['long']);
    } finally {
      await close();
    }
  });

  it('renames, resets, selects and deletes accounts at their revisions', async () => {
    const { call, close } = await paperApp();
    try {
      const first = PaperAccount.parse(
        (await call('POST', '/paper/accounts', { currency: 'usd', initialBalance: 1_000 })).body,
      );
      const second = PaperAccount.parse(
        (await call('POST', '/paper/accounts', { currency: 'usd', initialBalance: 2_000 })).body,
      );
      const renamed = PaperAccount.parse(
        (await call('PATCH', `/paper/accounts/${first.id}`, { revision: 0, name: 'Swing' })).body,
      );
      expect(renamed.name).toBe('Swing');
      const reset = PaperAccountState.parse(
        (
          await call('POST', `/paper/accounts/${first.id}/reset`, {
            revision: 1,
            currency: 'eur',
            initialBalance: 500,
          })
        ).body,
      );
      expect([reset.account.name, reset.account.currency]).toEqual(['Swing', 'eur']);
      const selected = PaperAccountList.parse(
        (await call('POST', `/paper/accounts/${first.id}/select`)).body,
      );
      expect(selected.selectedId).toBe(first.id);
      const removed = await call('DELETE', `/paper/accounts/${second.id}?revision=0`);
      expect([removed.status, removed.body]).toEqual([204, null]);
      const list = PaperAccountList.parse((await call('GET', '/paper/accounts')).body);
      expect(list.accounts.map((account) => account.id)).toEqual([first.id]);
    } finally {
      await close();
    }
  });

  it('answers each refusal with its code and status', async () => {
    const { call, close } = await paperApp();
    try {
      const account = PaperAccount.parse(
        (await call('POST', '/paper/accounts', { currency: 'usd', initialBalance: 100 })).body,
      );
      const base = `/paper/accounts/${account.id}`;
      const order = { market: BTC, side: 'buy', type: 'market', timeInForce: 'day', quantity: 1 };

      const noPrice = await call('POST', `${base}/orders`, order);
      expect([noPrice.status, problemCode(noPrice.body)]).toEqual([409, 'paper_no_market_data']);

      const unsupported = await call('POST', `${base}/orders`, {
        ...order,
        market: { source: 'coin_market_cap', symbol: 'total' },
      });
      expect([unsupported.status, problemCode(unsupported.body)]).toEqual([
        422,
        'paper_unsupported_market',
      ]);

      const conflict = await call('PATCH', base, { revision: 5, name: 'Late' });
      expect(conflict.status).toBe(409);
      expect(Problem.parse(conflict.body)).toMatchObject({
        code: 'revision_conflict',
        revision: 1,
      });

      const missing = await call('POST', `${base}/orders/nope/cancel`);
      expect([missing.status, problemCode(missing.body)]).toEqual([404, 'not_found']);

      const invalid = await call('POST', `${base}/orders`, { ...order, type: 'limit' });
      expect([invalid.status, problemCode(invalid.body)]).toEqual([400, 'invalid_request']);

      const gone = await call('GET', '/paper/accounts/nope');
      expect([gone.status, problemCode(gone.body)]).toEqual([404, 'not_found']);
    } finally {
      await close();
    }
  });

  it('refuses every route without a session', async () => {
    const { app, origin, close } = await paperApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/paper/accounts',
        headers: origin,
      });
      expect(response.statusCode).toBe(401);
    } finally {
      await close();
    }
  });
});
