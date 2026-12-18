// The chart every script runs on in the parity harness, and the bars of each step: closed hourly
// bars from the corpus' deterministic walk, then the steps of `engine.test.ts` (three ticks of the
// next bar, the second repeated a millisecond later, its close, one more closed bar).
import type { Candle } from '@md/protocol/base';
import { UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import type { SecurityDataSource, SymbolInfo } from '@md/protocol/pine';
import {
  CORPUS_START_MS,
  SECURITY_HISTORY_BARS,
  SyntheticSecurityData,
  syntheticBars,
  toBarBlock,
} from '@md/testkit/candles';
import type { StepName } from './compare.ts';

/** The chart's bar length. */
export const HOUR_MS = 3_600_000;
/** How far apart the ticks of the forming bar are. */
const TICK_MS = 60_000;
const TICKS = 3;

/** The chart's symbol, as the engine tests have it. */
export const PARITY_SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: null,
  chart: 'standard',
};

/** One step: the bars it splices into the feed first, and the wall clock it runs at. */
export interface StepPlan {
  readonly step: StepName;
  readonly splice: { readonly from: number; readonly bars: Float64Array } | null;
  readonly nowMs: number;
}

/** The feed's first bars, the steps after them, and the `request.security` data over them. */
export interface ParityFeed {
  /** The closed bars of the history step, as a bar block. */
  readonly history: Float64Array;
  readonly steps: readonly StepPlan[];
  readonly security: SecurityDataSource;
}

/**
 * `count` hourly bars: DegenView's corpus walk (`syntheticBars`) without a seed; with one, the
 * corpus' per-symbol walk of the symbol `SEED:<seed>`, which is as deterministic and needs no copy
 * of the walk's formula.
 */
function walk(count: number, seed: number | null): Candle[] {
  if (seed === null) return syntheticBars(count, { spacingMs: HOUR_MS });
  // A security walk starts `SECURITY_HISTORY_BARS` before its range and ends at the range's end.
  const data = new SyntheticSecurityData(
    CORPUS_START_MS + SECURITY_HISTORY_BARS * HOUR_MS,
    CORPUS_START_MS + (count - 1) * HOUR_MS,
  );
  return data.klines({ symbol: `SEED:${seed}`, interval: HOUR_MS / 1000 }) ?? [];
}

/** The forming bar after `tick` of the ticks: its close walks from the open to the bar's close. */
function forming(bar: Candle, tick: number): Candle {
  const close = bar.open + ((bar.close - bar.open) * tick) / TICKS;
  return {
    openTime: bar.openTime,
    closeTime: UNCONFIRMED_CLOSE_TIME,
    open: bar.open,
    high: Math.max(bar.open, close),
    low: Math.min(bar.open, close),
    close,
    volume: (bar.volume * tick) / TICKS,
  };
}

/** The feed of `history` closed bars and the steps that follow them. */
export function parityFeed(history: number, seed: number | null): ParityFeed {
  const bars = walk(history + 2, seed);
  const next = bars[history];
  const after = bars[history + 1];
  if (next === undefined || after === undefined) {
    throw new RangeError(`The walk gave ${bars.length} bars, not ${history + 2}.`);
  }
  const tick = (n: number): StepPlan => ({
    step: n === 1 ? 'tick 1' : n === 2 ? 'tick 2' : 'tick 3',
    splice: { from: history, bars: toBarBlock([forming(next, n)]) },
    nowMs: next.openTime + n * TICK_MS,
  });
  return {
    history: toBarBlock(bars.slice(0, history)),
    steps: [
      { step: 'history', splice: null, nowMs: next.openTime },
      tick(1),
      tick(2),
      { step: 'tick 2 again', splice: null, nowMs: next.openTime + 2 * TICK_MS + 1 },
      tick(3),
      { step: 'close', splice: { from: history, bars: toBarBlock([next]) }, nowMs: next.closeTime },
      {
        step: 'next bar',
        splice: { from: history + 1, bars: toBarBlock([after]) },
        nowMs: after.closeTime,
      },
    ],
    security: SyntheticSecurityData.over(bars),
  };
}
