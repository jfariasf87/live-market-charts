// What the bundled scripts' tests share: running a script on candles through the app's engine,
// and the candles they run on.
import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import { PineOutputStore } from '@md/pine-bridge/output-store';
import type { Candle } from '@md/protocol/base';
import {
  CHART_THEME_DARK,
  type InputValues,
  type PineEngine,
  type SymbolInfo,
} from '@md/protocol/pine';
import { toBarBlock } from '@md/testkit/candles';
import { expect } from 'vitest';

export const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: null,
  chart: 'standard',
};

export async function runScript(
  engine: PineEngine,
  feedId: string,
  candles: readonly Candle[],
  source: string,
  inputs: InputValues = {},
  /** The open times of the first and last bar in view, for a script that reads them. */
  visibleRange: readonly [number, number] | null = null,
): Promise<{ output: DecodedOutputSnapshot; error: string | null }> {
  await engine.createFeed(feedId, SYMBOL, toBarBlock(candles));
  const instanceId = `inst-${feedId}`;
  try {
    const created = await engine.createInstance(instanceId, {
      feed: feedId,
      source,
      inputs,
      theme: CHART_THEME_DARK,
      alertMode: false,
      logs: false,
      styleOverrides: {},
      visibleRange: visibleRange === null ? null : [visibleRange[0], visibleRange[1]],
    });
    expect(created.kind).toBe('created');
    const lastClose = candles.at(-1)?.closeTime ?? 0;
    const runResult = await engine.run(instanceId, { nowMs: lastClose });
    expect(runResult.kind).toBe('output');
    if (runResult.kind !== 'output') {
      throw new Error(`unexpected run result: ${runResult.kind}`);
    }
    const store = new PineOutputStore();
    const applied = store.apply(runResult.delta);
    expect(applied.kind).toBe('applied');
    if (store.output === null) {
      throw new Error('output store remained empty after apply');
    }
    return {
      output: store.output,
      error: runResult.error?.message ?? null,
    };
  } finally {
    await engine.dropInstance(instanceId);
    await engine.dropFeed(feedId);
  }
}

/**
 * Each candle split into the intrabars a lower-timeframe request asks for: a walk from the open
 * through the high and the low to the close, the candle's volume shared out evenly.
 */
export function intrabarsOf(candles: readonly Candle[], seconds: number): Candle[] {
  const out: Candle[] = [];
  for (const candle of candles) {
    const span = candle.closeTime + 1 - candle.openTime;
    const count = Math.max(1, Math.round(span / (seconds * 1000)));
    const path = [candle.open, candle.high, candle.low, candle.close];
    const at = (t: number) => {
      const position = t * (path.length - 1);
      const index = Math.min(path.length - 2, Math.floor(position));
      const from = path[index] ?? candle.open;
      const to = path[index + 1] ?? candle.close;
      return from + (to - from) * (position - index);
    };
    for (let k = 0; k < count; k += 1) {
      const open = at(k / count);
      const close = at((k + 1) / count);
      out.push({
        openTime: candle.openTime + k * seconds * 1000,
        closeTime: candle.openTime + (k + 1) * seconds * 1000 - 1,
        open,
        high: Math.max(open, close),
        low: Math.min(open, close),
        close,
        volume: candle.volume / count,
      });
    }
  }
  return out;
}

/** One candle of `spacingMs` at `index`, from a start at a UTC midnight. */
export function candleAt(
  index: number,
  spacingMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
): Candle {
  // 2023-11-14 00:00 UTC, so daily bars start at midnight.
  const start = 1_699_920_000_000;
  return {
    openTime: start + index * spacingMs,
    closeTime: start + (index + 1) * spacingMs - 1,
    open,
    high,
    low,
    close,
    volume,
  };
}

/** Bars folded from consecutive candles, `count` to a bar. */
export function foldBars(candles: readonly Candle[], count: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i + count <= candles.length; i += count) {
    const group = candles.slice(i, i + count);
    const first = group[0];
    const last = group[count - 1];
    if (first === undefined || last === undefined) continue;
    out.push({
      openTime: first.openTime,
      closeTime: last.closeTime,
      open: first.open,
      high: Math.max(...group.map((candle) => candle.high)),
      low: Math.min(...group.map((candle) => candle.low)),
      close: last.close,
      volume: group.reduce((sum, candle) => sum + candle.volume, 0),
    });
  }
  return out;
}

/**
 * The bundled scripts' common test bars, DegenView's `bars(count)`: hourly from 2023-11-14 22:13 UTC,
 * a sine-and-cosine swing on a slow climb, volume swinging between 900 and 1,600.
 */
export function bars(count: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = i;
    const base = 100.0 + Math.sin(t * 0.17) * 9.0 + Math.cos(t * 0.05) * 6.0 + t * 0.04;
    out.push({
      openTime: 1_700_000_000_000 + i * 3_600_000,
      open: base - 0.4,
      high: base + 1.8 + Math.abs(Math.sin(t * 0.3)),
      low: base - 1.8 - Math.abs(Math.cos(t * 0.2)),
      close: base + 0.5,
      volume: 900.0 + Math.abs(Math.sin(t * 0.4)) * 700.0,
      closeTime: 1_700_000_000_000 + (i + 1) * 3_600_000 - 1,
    });
  }
  return out;
}
