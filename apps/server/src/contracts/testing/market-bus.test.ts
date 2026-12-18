import type { Candle, MarketRef } from '@md/protocol/base';
import type { Quote } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import type { BarEvent, MarketBus, MarketEvent, QuoteEvent, SeriesResetEvent } from '../market.ts';
import { MemoryMarketBus } from './market-bus.ts';

const btc: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const eth: MarketRef = { source: 'binance', symbol: 'ETHUSDT' };
const candle: Candle = {
  openTime: 1_794_873_600_000,
  closeTime: 1_794_877_199_999,
  open: 1,
  high: 2,
  low: 0.5,
  close: 1.5,
  volume: 10,
};
const bar = (market: MarketRef, timeframe: string, final = false): BarEvent => ({
  type: 'bar',
  market,
  timeframe,
  candle,
  final,
});
const quote = (market: MarketRef): QuoteEvent => {
  const value: Quote = { market, freshness: 'live', last: 1.5 };
  return { type: 'quote', quote: value };
};

describe('MemoryMarketBus', () => {
  it('meets MarketBus and hands each event to the leases it concerns, in order', () => {
    const memory = new MemoryMarketBus();
    const bus: MarketBus = memory;
    const heard: string[] = [];
    const record = (who: string) => (event: MarketEvent) => heard.push(`${who}:${event.type}`);
    bus.bars({ market: btc, timeframe: '1h' }, record('alerts'));
    bus.bars({ market: btc, timeframe: '1h' }, record('pine'));
    bus.bars({ market: btc, timeframe: '4h' }, record('other-timeframe'));
    bus.bars({ market: eth, timeframe: '1h' }, record('other-market'));
    bus.quotes([eth, btc], record('paper'));
    const reset: SeriesResetEvent = {
      type: 'reset',
      market: btc,
      timeframe: '1h',
      reason: 'upstream_gap',
    };
    memory.publish(bar(btc, '1h'));
    memory.publish(reset);
    memory.publish(quote(btc));
    memory.publish(quote({ source: 'okx', symbol: 'BTC-USDT' }));
    expect(heard).toEqual(['alerts:bar', 'pine:bar', 'alerts:reset', 'pine:reset', 'paper:quote']);
  });

  it('stops a released lease, and releasing twice does nothing', () => {
    const bus = new MemoryMarketBus();
    const heard: boolean[] = [];
    const lease = bus.bars({ market: btc, timeframe: '1h' }, (event) => {
      if (event.type === 'bar') heard.push(event.final);
    });
    bus.publish(bar(btc, '1h'));
    lease.release();
    lease.release();
    bus.publish(bar(btc, '1h', true));
    expect(heard).toEqual([false]);
  });

  it('skips a listener released by an earlier one during the same event', () => {
    const bus = new MemoryMarketBus();
    const heard: string[] = [];
    bus.quotes([btc], () => {
      heard.push('first');
      second.release();
    });
    const second = bus.quotes([btc], () => heard.push('second'));
    bus.publish(quote(btc));
    expect(heard).toEqual(['first']);
  });

  it('says what the leases ask to stream, each once', () => {
    const bus = new MemoryMarketBus();
    const first = bus.bars({ market: btc, timeframe: '1h' }, () => {});
    bus.bars({ market: btc, timeframe: '1h' }, () => {});
    bus.bars({ market: eth, timeframe: '5m' }, () => {});
    const quotes = bus.quotes([btc, eth], () => {});
    bus.quotes([eth], () => {});
    expect(bus.barDemand()).toEqual([
      { market: btc, timeframe: '1h' },
      { market: eth, timeframe: '5m' },
    ]);
    expect(bus.quoteDemand()).toEqual([btc, eth]);
    first.release();
    quotes.release();
    expect(bus.barDemand()).toHaveLength(2);
    expect(bus.quoteDemand()).toEqual([eth]);
  });

  it('hands every listener its own copy', () => {
    const bus = new MemoryMarketBus();
    const seen: Candle[] = [];
    bus.bars({ market: btc, timeframe: '1h' }, (event) => {
      if (event.type === 'bar') {
        seen.push(event.candle);
        Object.assign(event.candle, { close: 0 });
      }
    });
    bus.bars({ market: btc, timeframe: '1h' }, (event) => {
      if (event.type === 'bar') seen.push(event.candle);
    });
    bus.publish(bar(btc, '1h'));
    expect(seen[1]?.close).toBe(1.5);
    expect(candle.close).toBe(1.5);
  });
});
