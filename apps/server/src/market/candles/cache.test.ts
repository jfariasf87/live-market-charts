// Ported from DegenView src/service/cache/mod.rs (GPL-3.0-only).
//
// Skipped tests from service/cache/{disk,lookup,control}.rs (none concern candles):
// - disk.rs (8 tests: a_written_file_reads_back_and_a_rewrite_replaces_it,
//   only_plain_file_names_are_accepted, a_disabled_cache_misses_and_drops_writes,
//   digest_names_are_stable_and_safe, stats_count_each_kind_and_fold_fx_into_lookups,
//   prune_drops_expired_images_then_the_oldest_over_the_cap,
//   prune_sweeps_dead_temporary_files_but_not_live_ones,
//   clear_removes_only_the_cache_directories_and_invalidates_pending_writes) — filesystem blob
//   cache for images, icon lookups, and FX files.
// - lookup.rs (8 tests: an_answer_is_fresh_until_its_ttl_then_stale,
//   a_remembered_miss_is_distinct_from_never_asked, answers_survive_a_relaunch,
//   an_unwritten_put_is_not_on_disk, a_corrupt_or_foreign_file_is_discarded_not_fatal,
//   entries_past_retention_are_dropped_on_load, a_value_of_the_wrong_shape_is_a_miss,
//   clearing_memory_forgets_and_a_pending_flush_does_not_resurrect) — JSON lookup cache for
//   icon URLs, coin index, and provider catalogs.
// - control.rs (0 tests).
import { parseTimeframe } from '@md/core/market/timeframe';
import type { Candle, Timeframe } from '@md/protocol/base';
import { networkError, otherError, statusError } from '@md/providers/provider';
import { describe, expect, it } from 'vitest';
import { ManualClock } from '../../contracts/testing/clock.ts';
import {
  type CachePolicy,
  cachePolicy,
  InMemoryCandleCache,
  patched,
  seriesKey,
  TAIL_LIMIT,
} from './lru.ts';

function candle(openTime: number, close: number): Candle {
  return {
    openTime,
    closeTime: openTime + 9,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1.0,
  };
}

function series(start: number, endExclusive: number): Candle[] {
  const out: Candle[] = [];
  for (let t = start; t < endExclusive; t += 1) {
    out.push(candle(t * 10, t));
  }
  return out;
}

function mustTimeframe(text: string): Timeframe {
  const parsed = parseTimeframe(text);
  if (!parsed.ok) throw new Error(`Invalid test timeframe: ${text}`);
  return parsed.value;
}

const STALE: CachePolicy = { freshMs: 0 };
const LONG: CachePolicy = { freshMs: 3_600_000 };

describe('service/cache/mod.rs (DegenView candle cache ports)', () => {
  it('a_tail_that_reaches_the_series_replaces_its_end', () => {
    const held = series(0, 10);
    const tail = series(8, 12);
    const tail0 = tail[0];
    if (tail0 === undefined) throw new Error('expected tail[0]');
    tail[0] = { ...tail0, close: 99.0 };
    const merged = patched(held, tail);
    expect(merged).not.toBeNull();
    if (merged === null) return;
    const times = merged.map((c) => c.openTime / 10);
    expect(times).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(merged[8]?.close).toBe(99.0);

    // A candle the tail skips stays: [2, 4] over [2, 3, 4] keeps 3.
    const gapped = [...series(2, 3), ...series(4, 5)];
    const mergedGapped = patched(series(2, 5), gapped);
    expect(mergedGapped).not.toBeNull();
    expect(mergedGapped?.map((c) => c.openTime / 10)).toEqual([2, 3, 4]);

    // One candle past the end still joins.
    expect(patched(held, series(10, 12))).toBeNull();
    expect(patched(held, series(9, 12))).not.toBeNull();
    // A tail older than the series.
    expect(patched(held, series(2, 5))).toBeNull();
    expect(patched([], tail)).toBeNull();
    expect(patched(held, [])).toBeNull();
  });

  it('fresh_candles_are_not_fetched_again_and_stale_ones_are_patched', async () => {
    const clock = new ManualClock(1_000_000);
    const cache = new InMemoryCandleCache({ clock });
    let calls = 0;
    const asked: number[] = [];
    const provider = async (limit: number) => {
      calls += 1;
      asked.push(limit);
      return {
        ok: true as const,
        value: limit === TAIL_LIMIT ? series(8, 12) : series(0, 10),
      };
    };

    const first = await cache.fetch('coinbase', 'patch-test', '1h', 10, LONG, provider);
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.value).toHaveLength(10);

    // Served from memory.
    const second = await cache.fetch('coinbase', 'patch-test', '1h', 10, LONG, provider);
    expect(second.ok).toBe(true);
    expect(calls).toBe(1);

    // No longer fresh: only the tail is asked for, and the series keeps its length.
    const patchedRes = await cache.fetch('coinbase', 'patch-test', '1h', 10, STALE, provider);
    expect(asked).toEqual([10, TAIL_LIMIT]);
    expect(patchedRes.ok).toBe(true);
    if (patchedRes.ok) {
      expect(patchedRes.value).toHaveLength(10);
      expect(patchedRes.value.at(-1)?.openTime).toBe(110);
    }

    // More than was held needs a whole fetch.
    const larger = await cache.fetch('coinbase', 'patch-test', '1h', 50, LONG, provider);
    expect(larger.ok).toBe(true);
    expect(asked).toEqual([10, TAIL_LIMIT, 50]);
  });

  it('a_tail_that_leaves_a_gap_is_followed_by_a_whole_fetch', async () => {
    const clock = new ManualClock(1_000_000);
    const cache = new InMemoryCandleCache({ clock });
    const asked: number[] = [];
    const provider = async (limit: number) => {
      asked.push(limit);
      return {
        ok: true as const,
        value: limit === TAIL_LIMIT ? series(50, 54) : series(0, 10),
      };
    };

    const first = await cache.fetch('alpaca', 'gap-test', '1D', 10, STALE, provider);
    expect(first.ok).toBe(true);
    const second = await cache.fetch('alpaca', 'gap-test', '1D', 10, STALE, provider);
    expect(second.ok).toBe(true);
    expect(asked).toEqual([10, TAIL_LIMIT, 10]);
  });

  it('a_failed_tail_falls_back_to_a_whole_fetch', async () => {
    const clock = new ManualClock(1_000_000);
    const cache = new InMemoryCandleCache({ clock });
    const asked: number[] = [];
    const provider = async (limit: number) => {
      asked.push(limit);
      if (limit === TAIL_LIMIT) {
        return { ok: false as const, error: otherError('alpaca', 'No data in that window') };
      }
      return { ok: true as const, value: series(0, 10) };
    };

    const first = await cache.fetch('alpaca', 'tail-error-test', '1h', 10, STALE, provider);
    expect(first.ok).toBe(true);
    const refreshed = await cache.fetch('alpaca', 'tail-error-test', '1h', 10, STALE, provider);
    expect(refreshed.ok).toBe(true);
    if (refreshed.ok) expect(refreshed.value).toHaveLength(10);
    expect(asked).toEqual([10, TAIL_LIMIT, 10]);
  });

  it('a_rate_limited_tail_is_an_error_without_a_whole_fetch', async () => {
    const clock = new ManualClock(1_000_000);
    const cache = new InMemoryCandleCache({ clock });
    const asked: number[] = [];
    const provider = async (limit: number) => {
      asked.push(limit);
      if (limit === TAIL_LIMIT) {
        return { ok: false as const, error: statusError('coinbase', 429) };
      }
      return { ok: true as const, value: series(0, 10) };
    };

    const first = await cache.fetch('coinbase', 'tail-limit-test', '1h', 10, STALE, provider);
    expect(first.ok).toBe(true);
    const refreshed = await cache.fetch('coinbase', 'tail-limit-test', '1h', 10, STALE, provider);
    expect(refreshed.ok).toBe(false);
    if (!refreshed.ok) {
      expect(refreshed.error.kind).toBe('rate_limited');
    }
    expect(asked).toEqual([10, TAIL_LIMIT]);
  });

  it('a_failed_refresh_is_an_error_not_a_stale_answer', async () => {
    const clock = new ManualClock(1_000_000);
    const cache = new InMemoryCandleCache({ clock });
    const okProvider = async () => ({ ok: true as const, value: series(0, 10) });
    const first = await cache.fetch('coinbase', 'error-test', '1h', 10, STALE, okProvider);
    expect(first.ok).toBe(true);

    const brokenProvider = async () => ({
      ok: false as const,
      error: networkError('coinbase', 'down'),
    });
    const second = await cache.fetch('coinbase', 'error-test', '1h', 10, STALE, brokenProvider);
    expect(second.ok).toBe(false);
  });

  it('concurrent_requests_for_one_series_make_one_call', async () => {
    const clock = new ManualClock(1_000_000);
    const cache = new InMemoryCandleCache({ clock });
    let calls = 0;

    const pending = Array.from({ length: 4 }, () =>
      cache.fetch('dex_screener', 'flight-test', '1h', 10, LONG, async () => {
        calls += 1;
        await clock.sleep(60);
        return { ok: true as const, value: series(0, 10) };
      }),
    );

    await clock.advance(60);
    const results = await Promise.all(pending);
    for (const res of results) {
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.value).toHaveLength(10);
    }
    expect(calls).toBe(1);
  });

  it('clearing_forgets_every_series', async () => {
    const clock = new ManualClock(1_000_000);
    const cache = new InMemoryCandleCache({ clock });
    let calls = 0;
    const provider = async () => {
      calls += 1;
      return { ok: true as const, value: series(0, 10) };
    };

    const first = await cache.fetch('coin_gecko', 'clear-test', '1D', 10, LONG, provider);
    expect(first.ok).toBe(true);
    cache.forgetWhere((key) => key.includes('clear-test'));
    const second = await cache.fetch('coin_gecko', 'clear-test', '1D', 10, LONG, provider);
    expect(second.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it('only_the_slow_providers_are_cached', () => {
    expect(cachePolicy('binance', '1h')).toBeNull();
    expect(cachePolicy('polymarket', '1h')).toBeNull();
    expect(cachePolicy('dex_screener', '1h')).not.toBeNull();
  });

  it('binance_is_cached_only_where_a_series_is_folded_from_finer_candles', () => {
    for (const native of ['1m', '1h', '4h', '1d', '1w', '1M']) {
      const timeframe = mustTimeframe(native);
      expect(cachePolicy('binance', timeframe), native).toBeNull();
    }
    for (const folded of ['22m', '3h', '3d', '2w', '3M', '1Y']) {
      const timeframe = mustTimeframe(folded);
      expect(cachePolicy('binance', timeframe), folded).not.toBeNull();
    }
  });

  it('a_series_is_held_per_timeframe', () => {
    const keyOf = (tf: Timeframe) => seriesKey('coinbase', 'BTC-USD', tf);
    expect(keyOf('1D')).toBe(keyOf('1D'));
    expect(keyOf('1D')).not.toBe(keyOf('1h'));
    // Lengths of one duration are two series: a calendar day is not 24 hours.
    expect(keyOf('1D')).not.toBe(keyOf(mustTimeframe('24h')));
    expect(keyOf(mustTimeframe('22m'))).not.toBe(keyOf(mustTimeframe('2m')));
  });
});
