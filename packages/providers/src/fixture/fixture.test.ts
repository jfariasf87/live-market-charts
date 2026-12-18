// Contract tests for FixtureProvider: bit-for-bit parity with @md/testkit's LCG, candle folding,
// history paging, controllable stream ordering/drop/fail, and protocol schema compliance.
import { foldCandles } from '@md/core/market/bucket';
import { PROVIDER_ERROR_KINDS, SearchResult } from '@md/protocol/market';
import { syntheticBars, CORPUS_SEED as TESTKIT_SEED } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import type { StreamKline } from '../provider/index.ts';
import { ManualClock } from '../shared/index.ts';
import {
  CORPUS_SEED,
  createFixtureProvider,
  DEFAULT_FIXTURE_START_MS,
  type FixtureStreamEvent,
} from './index.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

describe('FixtureProvider', () => {
  it('generates candles bit-for-bit identical to @md/testkit syntheticBars when seeded with CORPUS_SEED', async () => {
    expect(CORPUS_SEED).toBe(TESTKIT_SEED);
    const count = 200;
    const startMs = DEFAULT_FIXTURE_START_MS;
    const clock = new ManualClock(startMs + count * MINUTE_MS);
    const provider = createFixtureProvider({
      clock,
      startMs,
      seed: CORPUS_SEED,
    });

    const result = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1m', limit: count },
      { lane: 'interactive' },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const expected = syntheticBars(count, { startMs, spacingMs: MINUTE_MS });
    expect(result.value).toHaveLength(count);
    for (let i = 0; i < count; i += 1) {
      const actual = result.value[i];
      const ref = expected[i];
      expect(actual).toBeDefined();
      expect(ref).toBeDefined();
      if (actual === undefined || ref === undefined) continue;
      expect(actual.openTime).toBe(ref.openTime);
      expect(actual.closeTime).toBe(ref.openTime + MINUTE_MS - 1);
      expect(actual.open).toBe(ref.open);
      expect(actual.high).toBe(ref.high);
      expect(actual.low).toBe(ref.low);
      expect(actual.close).toBe(ref.close);
      expect(actual.volume).toBe(ref.volume);
    }
  });

  it('folds non-native timeframes accurately and rejects unsupported timeframes', async () => {
    // 100 minutes from midnight UTC -> 33 complete 3m bars + 1 forming minute (34 buckets total).
    const startMs = DEFAULT_FIXTURE_START_MS;
    const clock = new ManualClock(startMs + 100 * MINUTE_MS);
    const provider = createFixtureProvider({
      clock,
      startMs,
      natives: ['1m', '5m', '1h', '1D'],
    });

    const baseRes = await provider.fetchCandles(
      { symbol: 'ETHUSDT', timeframe: '1m', limit: 100 },
      { lane: 'interactive' },
    );
    const foldedRes = await provider.fetchCandles(
      { symbol: 'ETHUSDT', timeframe: '3m', limit: 10 },
      { lane: 'interactive' },
    );
    expect(baseRes.ok).toBe(true);
    expect(foldedRes.ok).toBe(true);
    if (!baseRes.ok || !foldedRes.ok) return;

    const expectedFolded = foldCandles(baseRes.value, '3m', false).slice(-10);
    expect(foldedRes.value).toEqual(expectedFolded);

    // Asking for 1m on a provider whose finest native is 5m returns unsupported_timeframe.
    const coarse = createFixtureProvider({
      clock,
      startMs,
      natives: ['5m', '1h', '1D'],
    });
    const unsupported = await coarse.fetchCandles(
      { symbol: 'ETHUSDT', timeframe: '1m', limit: 10 },
      { lane: 'interactive' },
    );
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok) {
      expect(unsupported.error.kind).toBe('unsupported_timeframe');
    }
  });

  it('serves continuous older history via fetchCandlesRange and ends cleanly before startMs', async () => {
    const startMs = DEFAULT_FIXTURE_START_MS;
    const clock = new ManualClock(startMs + 48 * HOUR_MS);
    const provider = createFixtureProvider({ clock, startMs });

    const newest = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1h', limit: 20 },
      { lane: 'interactive' },
    );
    expect(newest.ok).toBe(true);
    if (!newest.ok) return;
    expect(newest.value).toHaveLength(20);

    const firstOpen = newest.value[0]?.openTime ?? 0;
    const older = await provider.fetchCandlesRange(
      { symbol: 'BTCUSDT', timeframe: '1h', startMs, endMs: firstOpen, max: 20 },
      { lane: 'background' },
    );
    expect(older.ok).toBe(true);
    if (!older.ok) return;
    expect(older.value).toHaveLength(20);
    // Seamless random-walk continuity across pages.
    expect(older.value.at(-1)?.close).toBe(newest.value[0]?.open);
    expect(older.value.at(-1)?.openTime).toBe(firstOpen - HOUR_MS);

    // Asking before startMs returns an empty page.
    const exhausted = await provider.fetchCandlesRange(
      {
        symbol: 'BTCUSDT',
        timeframe: '1h',
        startMs: startMs - 10 * HOUR_MS,
        endMs: startMs,
        max: 20,
      },
      { lane: 'background' },
    );
    expect(exhausted).toEqual({ ok: true, value: [] });
  });

  it('delivers push events in order and round-trips through candleStream.parse, plus drop and fail', () => {
    const provider = createFixtureProvider({ source: 'binance' });
    const received: FixtureStreamEvent[] = [];
    const unsubscribe = provider.stream.subscribe((event) => received.push(event));

    const k1: StreamKline = {
      symbol: 'BTCUSDT',
      base: '1m',
      candle: {
        openTime: DEFAULT_FIXTURE_START_MS,
        closeTime: DEFAULT_FIXTURE_START_MS + MINUTE_MS - 1,
        open: 100,
        high: 105,
        low: 99,
        close: 104,
        volume: 500,
      },
    };
    const k2: StreamKline = {
      symbol: 'BTCUSDT',
      base: '1m',
      candle: {
        openTime: DEFAULT_FIXTURE_START_MS + MINUTE_MS,
        closeTime: DEFAULT_FIXTURE_START_MS + 2 * MINUTE_MS - 1,
        open: 104,
        high: 106,
        low: 103,
        close: 105,
        volume: 650,
      },
    };

    provider.push(k1);
    provider.push(k2);
    provider.drop();
    provider.fail('rate_limited');
    unsubscribe();
    // No events after unsubscribe.
    provider.push(k1);

    expect(received).toHaveLength(4);
    expect(received[0]?.kind).toBe('kline');
    expect(received[1]?.kind).toBe('kline');
    if (received[0]?.kind === 'kline' && received[1]?.kind === 'kline') {
      expect(received[0].kline).toEqual(k1);
      expect(received[1].kline).toEqual(k2);
      // Frames parse identically through the provider's StreamSpec.
      expect(provider.candleStream.parse(received[0].frame)).toEqual([k1]);
      expect(provider.candleStream.parse(received[1].frame)).toEqual([k2]);
    }
    expect(received[2]).toEqual({ kind: 'drop' });
    expect(received[3]?.kind).toBe('error');
    if (received[3]?.kind === 'error') {
      expect(received[3].error.kind).toBe('rate_limited');
      expect(received[3].error.source).toBe('binance');
    }

    // Verify fail() produces every protocol ProviderErrorKind cleanly.
    const errors: string[] = [];
    const unsubAll = provider.stream.subscribe((event) => {
      if (event.kind === 'error') errors.push(event.error.kind);
    });
    for (const kind of PROVIDER_ERROR_KINDS) {
      provider.fail(kind);
    }
    unsubAll();
    expect(errors).toEqual([...PROVIDER_ERROR_KINDS]);
  });

  it('serves valid market listings, quotes, failure injection and abort handling', async () => {
    const provider = createFixtureProvider({ strictMarkets: true });
    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind !== 'listed') return;

    const listed = await provider.markets.list({ lane: 'background' });
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value.length).toBeGreaterThanOrEqual(3);
      for (const entry of listed.value) {
        expect(SearchResult.safeParse(entry).success).toBe(true);
      }
    }

    const quotes = await provider.quotes.fetch(['BTCUSDT', 'UNKNOWN'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      expect(quotes.value.quotes.get('BTCUSDT')?.price).toBeGreaterThan(0);
      expect(quotes.value.rejected).toEqual(['UNKNOWN']);
    }

    provider.setFailure('network', 'injected outage');
    const failed = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1m', limit: 10 },
      { lane: 'interactive' },
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.kind).toBe('network');
      expect(failed.error.message).toContain('injected outage');
    }

    provider.setFailure(null);
    const controller = new AbortController();
    const reason = new Error('aborted');
    controller.abort(reason);
    await expect(
      provider.fetchCandles(
        { symbol: 'BTCUSDT', timeframe: '1m', limit: 10 },
        { lane: 'interactive', signal: controller.signal },
      ),
    ).rejects.toBe(reason);
  });
});
