// Ported from DegenView src/model/portfolio/history.rs (GPL-3.0-only).
// Pure portfolio-history builders: the daily rebuild (one snapshot per local day, priced from
// the nearest prior daily candle) and the 1D chart's intraday replay. Everything here is a
// function of its arguments, so callers need no clock, network or database.

import type { Candle, EntityId, EpochMs } from '@md/protocol/base';
import type {
  PortfolioAsset,
  PortfolioTransaction,
  ValuationSnapshot,
} from '@md/protocol/portfolio';
import { divEuclid } from '../../format/index.ts';
import { marketKey } from '../../market/instrument/index.ts';
import { holdingsAndClosed, netContributions, uniqueAssets } from '../accounting/index.ts';
import type { PortfolioLedgerSnapshot, PortfolioQuote, PortfolioSnapshot } from '../types/index.ts';

export const DAY_MS = 86_400_000;
/** A candle older than this is no quote at all: the market was not traded then. */
export const LOOKBACK_MS = 3 * DAY_MS;
/** Spacing of the 1D chart's points. */
export const INTRADAY_STEP_MS = 30 * 60 * 1_000;
/** How far back the 1D chart looks. */
export const INTRADAY_WINDOW_MS = DAY_MS;

/**
 * The UTC offset, in seconds east, in force at an instant. A bare number is a fixed offset;
 * a function of the instant follows daylight saving, so a spring day is 23 hours long.
 */
export type ZoneOffset = number | ((atMs: EpochMs) => number);

/** Daily candles keyed by `marketKey`, accepted as either a `Map` or a plain record. */
export type DailyBarsBook =
  | ReadonlyMap<string, readonly Candle[]>
  | Readonly<Record<string, readonly Candle[]>>;

/** Recent fine-grained candles of one asset, for the 1D chart. */
export interface IntradayBars {
  readonly bars: readonly Candle[];
  /** The length of one candle, in milliseconds. */
  readonly spanMs: number;
}

/** Intraday candles keyed by `marketKey`, accepted as either a `Map` or a plain record. */
export type IntradayBarsBook =
  | ReadonlyMap<string, IntradayBars>
  | Readonly<Record<string, IntradayBars>>;

function offsetSecs(zone: ZoneOffset, atMs: EpochMs): number {
  return typeof zone === 'function' ? zone(atMs) : zone;
}

/** Midnight (local time) at or before `ms`. */
export function startOfDay(ms: EpochMs, zone: ZoneOffset): EpochMs {
  const offsetAtMs = offsetSecs(zone, ms) * 1_000;
  const local = ms + offsetAtMs;
  const midnight = divEuclid(local, DAY_MS) * DAY_MS;
  // The offset in force at that midnight can differ from the one at `ms`.
  const guess = midnight - offsetAtMs;
  return midnight - offsetSecs(zone, guess) * 1_000;
}

const U64_MASK = 0xffff_ffff_ffff_ffffn;
const FNV_OFFSET_BASIS = 0xcbf2_9ce4_8422_2325n;
const FNV_PRIME = 0x0000_0100_0000_01b3n;
const FLOAT_BUF = new Float64Array(1);
const BITS_BUF = new BigUint64Array(FLOAT_BUF.buffer);

function floatBits(value: number): bigint {
  FLOAT_BUF[0] = value;
  return BITS_BUF[0] ?? 0n;
}

function hashU64(state: bigint, value: bigint): bigint {
  let hash = state;
  for (let shift = 0n; shift < 64n; shift += 8n) {
    hash ^= (value >> shift) & 0xffn;
    hash = (hash * FNV_PRIME) & U64_MASK;
  }
  return hash;
}

function hashString(state: bigint, text: string): bigint {
  // Length-prefix every string so adjacent fields cannot alias across boundaries.
  let hash = hashU64(state, BigInt(text.length));
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    hash ^= BigInt(code & 0xff);
    hash = (hash * FNV_PRIME) & U64_MASK;
    hash ^= BigInt(code >>> 8);
    hash = (hash * FNV_PRIME) & U64_MASK;
  }
  return hash;
}

function splitMix64(value: bigint): bigint {
  let z = value & U64_MASK;
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & U64_MASK;
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & U64_MASK;
  return (z ^ (z >> 31n)) & U64_MASK;
}

function hashTransaction(tx: PortfolioTransaction): bigint {
  let hash = FNV_OFFSET_BASIS;
  hash = hashString(hash, tx.id);
  hash = hashString(hash, tx.portfolioId);
  hash = hashString(hash, marketKey(tx.asset.market));
  hash = hashString(hash, tx.type);
  hash = hashU64(hash, floatBits(tx.quantity));
  if (tx.price === undefined) {
    hash = hashU64(hash, 0n);
  } else {
    hash = hashU64(hash, 1n);
    hash = hashU64(hash, floatBits(tx.price));
  }
  hash = hashU64(hash, floatBits(tx.fee));
  hash = hashU64(hash, floatBits(tx.time));
  hash = hashU64(hash, floatBits(tx.updatedAt));
  return splitMix64(hash);
}

/**
 * Identifies the transactions of one portfolio as a history was computed from them: an edit,
 * an addition or a deletion changes it, the order they are listed in does not.
 *
 * Uses 64-bit wrapping addition (as DegenView's `u64::wrapping_add` does) rather than XOR so
 * duplicate entries do not cancel out, and returns a 16-character lowercase hex string.
 */
export function transactionsFingerprint(transactions: readonly PortfolioTransaction[]): string {
  let acc = 0n;
  for (const tx of transactions) {
    acc = (acc + hashTransaction(tx)) & U64_MASK;
  }
  return acc.toString(16).padStart(16, '0');
}

/**
 * Where a portfolio's daily history must be (re)built from, or `undefined` when it is up to date.
 * An edited ledger invalidates from the edit's day; otherwise only the days after the newest
 * stored point are missing; with nothing stored the history starts at the first transaction.
 */
export function rebuildStart(
  portfolioId: EntityId,
  snapshot: PortfolioLedgerSnapshot,
  nowMs: EpochMs,
  zone: ZoneOffset,
): EpochMs | undefined {
  const today = startOfDay(nowMs, zone);
  if (Object.hasOwn(snapshot.invalidatedAfter, portfolioId)) {
    const invalidated = snapshot.invalidatedAfter[portfolioId];
    if (invalidated !== undefined) {
      return Math.min(startOfDay(invalidated, zone), today);
    }
  }

  let latest: EpochMs | undefined;
  for (const point of snapshot.historicalSnapshots) {
    if (point.portfolioId === portfolioId && (latest === undefined || point.time > latest)) {
      latest = point.time;
    }
  }
  if (latest !== undefined) {
    // The next midnight, found from the calendar: a day is not always 24 hours.
    const next = startOfDay(startOfDay(latest, zone) + DAY_MS + DAY_MS / 2, zone);
    return next <= today ? next : undefined;
  }

  let earliest: EpochMs | undefined;
  for (const transaction of snapshot.transactions) {
    if (transaction.portfolioId !== portfolioId) {
      continue;
    }
    const day = startOfDay(transaction.time, zone);
    if (earliest === undefined || day < earliest) {
      earliest = day;
    }
  }
  return earliest;
}

/**
 * The last daily bar that had finished by `ms`, in bars sorted by open time. A bar still
 * forming at `ms` closes later than the holdings it would be paired with.
 */
function lastFinishedBarAt(bars: readonly Candle[], ms: EpochMs): Candle | undefined {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const mid = low + ((high - low) >>> 1);
    const bar = bars[mid];
    if (bar !== undefined && bar.openTime + DAY_MS <= ms) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low > 0 ? bars[low - 1] : undefined;
}

function sortedDailyBars(bars: DailyBarsBook): Map<string, Candle[]> {
  const owned = new Map<string, Candle[]>();
  const entries = bars instanceof Map ? bars.entries() : Object.entries(bars);
  for (const [key, series] of entries) {
    const sorted = [...series].sort((a, b) => a.openTime - b.openTime);
    owned.set(key, sorted);
  }
  return owned;
}

function lookupIntradayBars(bars: IntradayBarsBook, key: string): IntradayBars | undefined {
  if (bars instanceof Map) {
    return bars.get(key);
  }
  return Object.hasOwn(bars, key)
    ? (bars as Readonly<Record<string, IntradayBars>>)[key]
    : undefined;
}

function snapshotAt(
  portfolioId: EntityId,
  ids: ReadonlySet<EntityId>,
  transactions: readonly PortfolioTransaction[],
  quotes: ReadonlyMap<string, PortfolioQuote>,
  at: EpochMs,
): PortfolioSnapshot {
  const result = holdingsAndClosed(transactions, ids, at, quotes, at);
  const held = result.ok ? result.value.holdings : undefined;
  const closed = result.ok ? result.value.closed : [];

  const complete = held?.every((holding) => holding.price !== undefined) ?? false;
  let value = 0;
  let cost = 0;
  let realized = 0;
  if (held !== undefined) {
    for (const holding of held) {
      if (holding.value !== undefined) {
        value += holding.value;
      }
      cost += holding.costBasis;
      realized += holding.realizedPnl;
    }
  }
  // Positions closed by `at` still earned what they earned.
  for (const position of closed) {
    realized += position.realizedPnl;
  }

  return {
    portfolioId,
    time: at,
    value,
    netContributions: netContributions(transactions, ids, at),
    realizedPnl: realized,
    unrealizedPnl: value - cost,
    complete,
  };
}

/**
 * One snapshot per day from `start` through `end`, each at that day's local midnight: the
 * holdings after every transaction before it, priced at the close of the last daily candle
 * that had finished by then. `transactions` are the portfolio's own; `bars` are daily candles
 * by asset key. A day with an unpriced holding is flagged incomplete.
 */
export function buildSnapshots(
  portfolioId: EntityId,
  transactions: readonly PortfolioTransaction[],
  assets: readonly PortfolioAsset[],
  bars: DailyBarsBook,
  start: EpochMs,
  end: EpochMs,
  zone: ZoneOffset,
): PortfolioSnapshot[] {
  const owned = sortedDailyBars(bars);
  const ids = new Set<EntityId>([portfolioId]);
  const points: PortfolioSnapshot[] = [];
  let cursor = startOfDay(start, zone);
  while (cursor <= end) {
    const quotes = new Map<string, PortfolioQuote>();
    for (const asset of assets) {
      const key = marketKey(asset.market);
      const series = owned.get(key);
      if (series === undefined) {
        continue;
      }
      const bar = lastFinishedBarAt(series, cursor);
      if (bar !== undefined && cursor - bar.openTime <= LOOKBACK_MS + DAY_MS) {
        quotes.set(key, {
          price: bar.close,
          previousDayPrice: undefined,
          timestamp: bar.openTime,
        });
      }
    }
    points.push(snapshotAt(portfolioId, ids, transactions, quotes, cursor));
    // Midnight to midnight: recomputed so a daylight-saving day is 23 or 25 hours long.
    const next = startOfDay(cursor + DAY_MS + DAY_MS / 2, zone);
    if (next <= cursor) {
      break;
    }
    cursor = next;
  }
  return points;
}

/**
 * How many of the reporting currency one unit of `asset`'s quote currency is worth at `at`, or
 * `undefined` when that is not known.
 */
type IntradayRate = (asset: PortfolioAsset, at: EpochMs) => number | undefined;

/**
 * Portfolio value at every `INTRADAY_STEP_MS` boundary of the trailing `INTRADAY_WINDOW_MS`,
 * replaying the holdings of that moment against the close of the last candle that had finished
 * by then, in the reporting currency: each close converted from its market's quote currency at
 * the slot's own time (`rateToReporting`), so a market quoted in another currency is never added
 * up as if it were the reporting one. DegenView took one rate for every asset; an asset whose rate
 * is not known at a slot goes unpriced there, and the point says it is incomplete.
 */
export function intradaySnapshots(
  transactions: readonly PortfolioTransaction[],
  portfolioId: EntityId,
  bars: IntradayBarsBook,
  rateToReporting: IntradayRate,
  nowMs: EpochMs,
): PortfolioSnapshot[] {
  const own = transactions.filter((transaction) => transaction.portfolioId === portfolioId);
  let first: EpochMs | undefined;
  for (const transaction of own) {
    if (first === undefined || transaction.time < first) {
      first = transaction.time;
    }
  }
  if (first === undefined) {
    return [];
  }

  const assets = uniqueAssets(own);
  const ids = new Set<EntityId>([portfolioId]);
  const end = divEuclid(nowMs, INTRADAY_STEP_MS) * INTRADAY_STEP_MS;
  const points: PortfolioSnapshot[] = [];
  for (let slot = end - INTRADAY_WINDOW_MS; slot <= end; slot += INTRADAY_STEP_MS) {
    if (slot < first) {
      continue;
    }
    const quotes = new Map<string, PortfolioQuote>();
    for (const asset of assets) {
      const key = marketKey(asset.market);
      const series = lookupIntradayBars(bars, key);
      if (series === undefined) {
        continue;
      }
      let bar: Candle | undefined;
      for (let i = series.bars.length - 1; i >= 0; i -= 1) {
        const candidate = series.bars[i];
        if (candidate !== undefined && candidate.openTime + series.spanMs <= slot) {
          bar = candidate;
          break;
        }
      }
      const rate = bar === undefined ? undefined : rateToReporting(asset, slot);
      if (bar !== undefined && rate !== undefined && slot - bar.openTime <= LOOKBACK_MS) {
        quotes.set(key, {
          price: bar.close * rate,
          previousDayPrice: undefined,
          timestamp: bar.openTime,
        });
      }
    }
    points.push(snapshotAt(portfolioId, ids, own, quotes, slot));
  }
  return points;
}

/**
 * Several portfolios' intraday series added up, point for point, oldest first.
 *
 * DegenView returns `PortfolioSnapshot` with sentinel `portfolio_id: 0` for "all portfolios";
 * `@md/protocol/portfolio` represents a multi-portfolio selection's points as `ValuationSnapshot`
 * (no fake id), so this returns `ValuationSnapshot[]` ready for `PortfolioHistory`.
 */
export function sumIntraday(
  series: readonly (readonly ValuationSnapshot[])[],
): ValuationSnapshot[] {
  const byTime = new Map<EpochMs, ValuationSnapshot[]>();
  for (const list of series) {
    for (const point of list) {
      const bucket = byTime.get(point.time);
      if (bucket !== undefined) {
        bucket.push(point);
      } else {
        byTime.set(point.time, [point]);
      }
    }
  }
  const times = Array.from(byTime.keys()).sort((a, b) => a - b);
  return times.map((time) => {
    const points = byTime.get(time) ?? [];
    let value = 0;
    let netContrib = 0;
    let realizedPnl = 0;
    let unrealizedPnl = 0;
    let complete = true;
    for (const point of points) {
      value += point.value;
      netContrib += point.netContributions;
      realizedPnl += point.realizedPnl;
      unrealizedPnl += point.unrealizedPnl;
      complete = complete && point.complete;
    }
    return {
      time,
      value,
      netContributions: netContrib,
      realizedPnl,
      unrealizedPnl,
      complete,
    };
  });
}
