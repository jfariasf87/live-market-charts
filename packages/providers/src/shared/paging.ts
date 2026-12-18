// Ported from DegenView src/service/market/paging.rs and the parallel window pager of
// src/service/market/binance.rs (GPL-3.0-only).
// Paging older candle history page by page (or in parallel fixed-width windows where an exchange
// allows it).
import { baseCount, type FoldPlan } from '@md/core/market/bucket';
import type { Candle, EpochMs } from '@md/protocol/base';
import type { ProviderLimits, ProviderResult } from '../provider/index.ts';
import { type ProviderClock, systemClock } from './clock.ts';

/** How an exchange's history is paged (`paging::Paging`). */
export interface PagingConfig {
  /** The most rows one request returns (`Paging::page`). */
  readonly page: number;
  /** The most base candles one request pages back to (`Paging::max_candles`). */
  readonly maxCandles: number;
  /** Optional explicit max page count; defaults to `Math.ceil(maxCandles / page)`. */
  readonly maxPages?: number;
  /** Pause between consecutive pages in milliseconds (`Paging::pause`). Default 0. */
  readonly pauseMs?: number;
}

/** Builds a `PagingConfig` from a provider's declared `ProviderLimits`. */
export function pagingFromLimits(limits: ProviderLimits, pauseMs = 0): PagingConfig {
  return {
    page: limits.pageSize,
    maxCandles: limits.pageSize * limits.maxPages,
    maxPages: limits.maxPages,
    pauseMs,
  };
}

/**
 * The base candles to ask for to end with `limit` candles of `plan`'s target (`Paging::requested`):
 * what the fold needs, capped at `paging.maxCandles` before folding so a truncated answer drops its
 * first fragment.
 */
export function requestedCandles(paging: PagingConfig, plan: FoldPlan, limit: number): number {
  return Math.min(baseCount(plan, limit), paging.maxCandles);
}

export interface PageBackOptions {
  readonly startMs: EpochMs;
  readonly endMs: EpochMs;
  readonly requested: number;
  readonly clock?: ProviderClock;
  readonly signal?: AbortSignal;
}

/**
 * The newest `requested` candles that open in `[startMs, endMs)`, oldest first, paged back from
 * `endMs` (`Paging::back`). `fetch(after, wanted)` returns up to `wanted` candles older than
 * `after`, oldest first; a short or empty page marks the start of the market's history.
 */
export async function pageBack(
  paging: PagingConfig,
  options: PageBackOptions,
  fetch: (after: EpochMs, wanted: number) => Promise<ProviderResult<Candle[]>>,
): Promise<ProviderResult<Candle[]>> {
  const { startMs, endMs, requested, signal } = options;
  const clock = options.clock ?? systemClock;
  const pauseMs = paging.pauseMs ?? 0;
  const maxPages = paging.maxPages ?? Math.ceil(paging.maxCandles / Math.max(paging.page, 1));

  // Pages arrive newest-batch first; reversing once at the end yields oldest-first in O(N).
  const pages: Candle[][] = [];
  let collected = 0;
  let after = endMs;

  for (let page = 0; page < maxPages; page += 1) {
    if (signal?.aborted) {
      throw signal.reason;
    }
    if (collected >= requested || after <= startMs) {
      break;
    }
    if (page > 0 && pauseMs > 0) {
      await clock.sleep(pauseMs, signal);
    }
    const wanted = Math.min(requested - collected, paging.page);
    const response = await fetch(after, wanted);
    if (!response.ok) {
      return response;
    }
    const raw = response.value;
    const exhausted = raw.length < wanted;
    const batch = raw.filter((candle) => candle.openTime >= startMs && candle.openTime < after);
    const oldest = batch[0]?.openTime;
    if (oldest === undefined) {
      break;
    }
    after = oldest;
    pages.push(batch);
    collected += batch.length;
    if (exhausted) {
      break;
    }
  }

  pages.reverse();
  const candles = pages.flat();
  if (candles.length > requested) {
    return { ok: true, value: candles.slice(candles.length - requested) };
  }
  return { ok: true, value: candles };
}

export interface ParallelRangeOptions {
  readonly startMs: EpochMs;
  readonly endMs: EpochMs;
  readonly requested: number;
  /** Nominal length of one base candle in milliseconds (`nominalMs(plan.base)`). */
  readonly stepMs: number;
  /** Candles per window request (`ProviderLimits.pageSize`). */
  readonly pageSize: number;
  /** Requests kept in flight at once (`ProviderLimits.parallelRequests`). */
  readonly parallelRequests: number;
  /** Optional cap on total window requests (`ProviderLimits.maxPages`). */
  readonly maxPages?: number;
  readonly signal?: AbortSignal;
}

/**
 * Fetches `[startMs, endMs)` in fixed-width windows, up to `parallelRequests` side by side (as
 * Binance does in `binance.rs`), returning the newest `requested` unique candles oldest first.
 */
export async function pageRangeParallel(
  options: ParallelRangeOptions,
  fetchWindow: (from: EpochMs, to: EpochMs, limit: number) => Promise<ProviderResult<Candle[]>>,
): Promise<ProviderResult<Candle[]>> {
  const { startMs, endMs, requested, stepMs, pageSize, signal } = options;
  if (requested <= 0 || endMs <= startMs || pageSize <= 0 || stepMs <= 0) {
    return { ok: true, value: [] };
  }

  const pageMs = stepMs * pageSize;
  let first = Math.max(endMs - stepMs * requested, startMs);
  if (options.maxPages !== undefined) {
    first = Math.max(first, endMs - pageMs * options.maxPages);
  }

  const starts: EpochMs[] = [];
  for (let from = first; from < endMs; from += pageMs) {
    starts.push(from);
  }

  const concurrency = Math.max(1, options.parallelRequests);
  const candles: Candle[] = [];

  for (let index = 0; index < starts.length; index += concurrency) {
    if (signal?.aborted) {
      throw signal.reason;
    }
    const batch = starts.slice(index, index + concurrency);
    const results = await Promise.all(
      batch.map((from) => {
        const to = Math.min(from + pageMs, endMs) - 1;
        return fetchWindow(from, to, pageSize);
      }),
    );
    for (const page of results) {
      if (!page.ok) {
        return page;
      }
      for (const candle of page.value) {
        if (candle.openTime >= startMs && candle.openTime < endMs) {
          candles.push(candle);
        }
      }
    }
  }

  candles.sort((a, b) => a.openTime - b.openTime);
  const unique: Candle[] = [];
  for (const candle of candles) {
    if (unique.at(-1)?.openTime !== candle.openTime) {
      unique.push(candle);
    }
  }
  if (unique.length > requested) {
    return { ok: true, value: unique.slice(unique.length - requested) };
  }
  return { ok: true, value: unique };
}
