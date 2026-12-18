// The quotes service end to end, on the fixture provider and a manual clock: ticker sockets, REST
// rounds, backoffs, idle markets, `request`, the bus through the stream manager, and the route.
import type { MarketRef, SourceId } from '@md/protocol/base';
import { type Quote, QuotesResponse } from '@md/protocol/market';
import { createFixtureProvider, type FixtureProvider } from '@md/providers/fixture';
import type { MarketProvider, ProviderError, QuoteSource } from '@md/providers/provider';
import { afterEach, describe, expect, it } from 'vitest';
import type { QuoteEvent } from '../../contracts/market.ts';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { createStreamManager, type StreamManager } from '../stream/manager.ts';
import { createQuotesService, type QuotesServiceHandle } from './service.ts';
import { type SignedInApp, signedInApp } from './testing.ts';

const T0 = 1_700_000_000_000;
const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const ETH: MarketRef = { source: 'binance', symbol: 'ETHUSDT' };

const services: QuotesServiceHandle[] = [];
const managers: StreamManager[] = [];
let signed: SignedInApp | undefined;
afterEach(async () => {
  for (const service of services.splice(0)) service.close();
  for (const manager of managers.splice(0)) manager.close();
  await signed?.close();
  signed = undefined;
});

function start(providers: MarketProvider[], clock: ManualClock) {
  const published: Quote[] = [];
  const service = createQuotesService({
    providers,
    clock,
    logger: new RecordingLogger(),
    publish: (quote) => published.push(quote),
  });
  services.push(service);
  return { service, published };
}

/** `fixture` without its ticker socket, its REST quotes counted and, while `failure` is set, failing. */
function restOnly(fixture: FixtureProvider) {
  const state: { calls: string[][]; failure: ProviderError | null } = { calls: [], failure: null };
  const quotes: QuoteSource = {
    maxSymbols: fixture.quotes.maxSymbols,
    fetch: async (symbols, options) => {
      state.calls.push([...symbols]);
      if (state.failure !== null) return { ok: false, error: state.failure };
      return fixture.quotes.fetch(symbols, options);
    },
  };
  const provider: MarketProvider = {
    source: fixture.source,
    natives: fixture.natives,
    limits: fixture.limits,
    fetchCandles: (request, options) => fixture.fetchCandles(request, options),
    markets: fixture.markets,
    quotes,
  };
  return { provider, state };
}

const lastOf = (quotes: readonly Quote[], market: MarketRef) =>
  quotes
    .filter((quote) => quote.market.symbol.toUpperCase() === market.symbol.toUpperCase())
    .at(-1);

describe('ticker sockets and REST rounds', () => {
  it("a leased market's ticks reach the bus, and REST fills one the socket never answered", async () => {
    const clock = new ManualClock(T0);
    const fixture = createFixtureProvider({ source: 'binance', clock });
    const { service, published } = start([fixture], clock);
    service.lease([BTC, ETH]);
    await clock.advance(1_000);
    fixture.pushQuote({ symbol: 'BTCUSDT', quote: { price: 105, referencePrice: 100 } });
    await clock.advance(250);
    const btc = lastOf(published, BTC);
    expect(btc?.freshness).toBe('live');
    expect(btc?.last).toBe(105);
    expect(btc?.changePercent).toBeCloseTo(5, 9);
    expect(lastOf(published, ETH), 'REST waits for the socket first').toBeUndefined();
    // The socket never answered ETH: REST fills it at the first 5 s round after the 6 s fallback
    // delay (DegenView's coordinator rounds the same way).
    await clock.advance(9_000);
    expect(lastOf(published, ETH)?.freshness).toBe('live');
    // A holder's spelling is kept.
    expect(service.current([{ source: 'binance', symbol: 'btcusdt' }])[0]).toMatchObject({
      market: { source: 'binance', symbol: 'btcusdt' },
      last: 105,
    });
  });

  it('a market nobody asked for in ten minutes is forgotten and shows no old price', async () => {
    const clock = new ManualClock(T0);
    const fixture = createFixtureProvider({ source: 'binance', clock });
    const { service } = start([fixture], clock);
    const lease = service.lease([BTC]);
    await clock.advance(1_000);
    fixture.pushQuote({ symbol: 'BTCUSDT', quote: { price: 105 } });
    await clock.advance(250);
    expect(service.current([BTC])[0]?.last).toBe(105);
    lease.release();
    await clock.advance(60_000);
    expect(service.current([BTC])[0]?.last, 'kept through the grace period').toBe(105);
    await clock.advance(600_000);
    expect(service.current([BTC])[0]).toEqual({ market: BTC, freshness: 'unavailable' });
  });

  it('a failing source backs off 5 s, then 10 s; a rate limit 15 s', async () => {
    const clock = new ManualClock(T0);
    const { provider, state } = restOnly(createFixtureProvider({ source: 'binance', clock }));
    state.failure = { kind: 'network', source: 'binance', message: 'offline' } as ProviderError;
    start([provider], clock).service.lease([BTC]);
    await clock.advance(250);
    expect(state.calls).toHaveLength(1);
    await clock.advance(4_500);
    expect(state.calls, 'within the first backoff').toHaveLength(1);
    await clock.advance(500);
    expect(state.calls).toHaveLength(2);
    await clock.advance(9_000);
    expect(state.calls, 'the backoff doubled').toHaveLength(2);
    await clock.advance(1_250);
    expect(state.calls).toHaveLength(3);

    const limited = restOnly(createFixtureProvider({ source: 'binance', clock }));
    limited.state.failure = { kind: 'rate_limited', source: 'binance', message: 'HTTP 429' };
    start([limited.provider], clock).service.lease([BTC]);
    await clock.advance(250);
    await clock.advance(14_500);
    expect(limited.state.calls, 'a rate limit waits 15 s').toHaveLength(1);
    await clock.advance(1_000);
    expect(limited.state.calls).toHaveLength(2);
  });
});

describe('asking for quotes now', () => {
  it('a held fresh quote is answered at once, the rest are asked of the provider together', async () => {
    const clock = new ManualClock(T0);
    const { provider, state } = restOnly(createFixtureProvider({ source: 'binance', clock }));
    const { service } = start([provider], clock);
    service.lease([BTC]);
    await clock.advance(250);
    expect(state.calls).toEqual([['BTCUSDT']]);
    const quotes = await service.request([BTC, ETH], { lane: 'interactive' });
    expect(state.calls.at(-1), 'only what was not held fresh').toEqual(['ETHUSDT']);
    expect(quotes.map((quote) => [quote.market.symbol, quote.freshness])).toEqual([
      ['BTCUSDT', 'live'],
      ['ETHUSDT', 'live'],
    ]);
  });

  it('a market whose provider has no quotes, or none here, is unsupported', async () => {
    const clock = new ManualClock(T0);
    const { service } = start([createFixtureProvider({ source: 'binance', clock })], clock);
    const market: MarketRef = { source: 'kalshi' as SourceId, symbol: 'FED-25DEC' };
    expect(await service.request([market], { lane: 'interactive' })).toEqual([
      { market, freshness: 'unsupported', note: 'This provider has no quotes' },
    ]);
    expect(service.current([market])).toEqual([{ market, freshness: 'unavailable' }]);
  });

  it('a closed service holds nothing more', async () => {
    const clock = new ManualClock(T0);
    const fixture = createFixtureProvider({ source: 'binance', clock });
    const { service, published } = start([fixture], clock);
    service.close();
    service.lease([BTC]);
    await clock.advance(10_000);
    expect(published).toEqual([]);
  });
});

describe('on the market bus', () => {
  it("the stream manager's quote subscriptions lease the service and hear its quotes", async () => {
    const clock = new ManualClock(T0);
    const fixture = createFixtureProvider({ source: 'binance', clock });
    let manager: StreamManager | undefined;
    const service = createQuotesService({
      providers: [fixture],
      clock,
      logger: new RecordingLogger(),
      publish: (quote) => manager?.publishQuote(quote),
    });
    services.push(service);
    manager = createStreamManager({
      providers: [fixture],
      clock,
      logger: new RecordingLogger(),
      quotesService: service,
    });
    managers.push(manager);
    const heard: QuoteEvent[] = [];
    const subscription = manager.quotes([BTC], (event) => heard.push(event));
    await clock.advance(1_000);
    fixture.pushQuote({ symbol: 'BTCUSDT', quote: { price: 99 } });
    await clock.advance(250);
    expect(heard.map((event) => event.quote.last)).toEqual([99]);
    subscription.release();
    fixture.pushQuote({ symbol: 'BTCUSDT', quote: { price: 98 } });
    await clock.advance(250);
    expect(heard, 'a released subscription hears nothing more').toHaveLength(1);
  });
});

describe('the quotes route', () => {
  it('POST /api/market/quotes answers a signed-in browser and refuses one without a session', async () => {
    const clock = new ManualClock(T0);
    const { service } = start([createFixtureProvider({ source: 'binance', clock })], clock);
    signed = await signedInApp(clock, { quotes: service });
    const payload = { markets: [BTC] };
    const refused = await signed.app.inject({
      method: 'POST',
      url: '/api/market/quotes',
      headers: signed.origin,
      payload,
    });
    expect(refused.statusCode).toBe(401);
    const answered = await signed.app.inject({
      method: 'POST',
      url: '/api/market/quotes',
      headers: signed.headers,
      payload,
    });
    expect(answered.statusCode).toBe(200);
    const body = QuotesResponse.parse(answered.json());
    expect(body.quotes.map((quote) => [quote.market.symbol, quote.freshness])).toEqual([
      ['BTCUSDT', 'live'],
    ]);
  });
});
