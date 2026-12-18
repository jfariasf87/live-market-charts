// What a quote request costs the providers, for a server whose requests come from strangers (F1
// of the 2026-11-28 review): `requestPages` says it before asking, `request` asks again no market
// the provider refused a moment ago, and a request's isolation budget bounds what a batch of
// unknown symbols costs.
import type { MarketRef } from '@md/protocol/base';
import { createFixtureProvider } from '@md/providers/fixture';
import { type MarketProvider, otherError, type QuoteSource } from '@md/providers/provider';
import { afterEach, describe, expect, it } from 'vitest';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { createQuotesService, type QuotesServiceHandle } from './service.ts';

const T0 = 1_700_000_000_000;
const MINUTE = 60_000;

const services: QuotesServiceHandle[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.close();
});

const market = (symbol: string, source: MarketRef['source'] = 'binance'): MarketRef => ({
  source,
  symbol,
});

/**
 * A REST-only exchange that knows the symbols in `known`, in batches of `maxSymbols`, and refuses a
 * whole batch for one symbol it does not know (as Binance does); every request it was asked.
 */
function exchange(clock: ManualClock, known: readonly string[], maxSymbols = 100) {
  const fixture = createFixtureProvider({ source: 'binance', clock });
  const asked: string[][] = [];
  const quotes: QuoteSource = {
    maxSymbols,
    fetch: async (symbols, options) => {
      asked.push([...symbols]);
      const unknown = symbols.find((symbol) => !known.includes(symbol));
      if (unknown !== undefined) {
        return {
          ok: false,
          error: { ...otherError('binance', `Invalid symbol ${unknown}`), kind: 'unknown_market' },
        };
      }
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
  return { provider, asked };
}

function start(providers: MarketProvider[], clock: ManualClock, enabled = (_: string) => true) {
  const service = createQuotesService({
    providers,
    clock,
    logger: new RecordingLogger(),
    isEnabled: enabled,
  });
  services.push(service);
  return service;
}

describe('a quote request from strangers', () => {
  it('says what it would ask each provider, a request per batch of what it does not hold', async () => {
    const clock = new ManualClock(T0);
    const { provider } = exchange(
      clock,
      ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'ADAUSDT'],
      2,
    );
    const coinbase: MarketProvider = { ...provider, source: 'coinbase' };
    const okx: MarketProvider = { ...provider, source: 'okx' };
    // An exchange with no REST quotes is never asked.
    const kraken: MarketProvider = {
      source: 'kraken',
      natives: provider.natives,
      limits: provider.limits,
      fetchCandles: provider.fetchCandles,
      markets: provider.markets,
    };
    const service = start([provider, coinbase, okx, kraken], clock, (source) => source !== 'okx');
    const five = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'ADAUSDT'].map((symbol) =>
      market(symbol),
    );
    expect(service.requestPages(five)).toEqual(new Map([['binance', 3]]));
    expect(
      service.requestPages([
        market('BTCUSDT'),
        market('BTC-USD', 'coinbase'),
        market('XBTUSD', 'kraken'),
        market('BTC-USDT', 'okx'),
      ]),
    ).toEqual(
      new Map([
        ['binance', 1],
        ['coinbase', 1],
      ]),
    );
    // What it holds fresh is not asked again: three are, two are left, one batch.
    await service.request(five.slice(0, 3), { lane: 'interactive' });
    expect(service.requestPages(five)).toEqual(new Map([['binance', 1]]));
    expect(service.requestPages([])).toEqual(new Map());
  });

  it('asks no market the provider refused by name a moment ago, until its retry time', async () => {
    const clock = new ManualClock(T0);
    const { provider, asked } = exchange(clock, ['BTCUSDT']);
    const service = start([provider], clock);
    const [btc, nope] = await service.request([market('BTCUSDT'), market('NOPEUSDT')], {
      lane: 'interactive',
    });
    expect(btc?.freshness).toBe('live');
    expect(nope).toMatchObject({ freshness: 'unavailable' });
    expect(asked).toEqual([['BTCUSDT', 'NOPEUSDT'], ['BTCUSDT'], ['NOPEUSDT']]);
    asked.length = 0;

    const [again] = await service.request([market('NOPEUSDT')], { lane: 'interactive' });
    expect(asked).toEqual([]);
    expect(again).toEqual(nope);
    expect(service.requestPages([market('NOPEUSDT')])).toEqual(new Map());

    // Ten minutes on, it is asked again.
    await clock.advance(10 * MINUTE);
    await service.request([market('NOPEUSDT')], { lane: 'interactive' });
    expect(asked).toEqual([['NOPEUSDT']]);
  });

  it('spends at most its isolation budget more on a batch of symbols the provider refuses', async () => {
    const clock = new ManualClock(T0);
    const invented = Array.from({ length: 100 }, (_, index) => market(`FAKE${index}USDT`));
    const small = exchange(clock, []);
    await start([small.provider], clock).request(invented, {
      lane: 'interactive',
      isolationBudget: 4,
    });
    // The batch, then two halvings of two requests each.
    expect(small.asked).toHaveLength(5);
    const whole = exchange(clock, []);
    await start([whole.provider], clock).request(invented, { lane: 'interactive' });
    expect(whole.asked).toHaveLength(65);
  });
});
