// Ported from DegenView src/service/market/candles.rs (GPL-3.0-only).
import type { Candle, SourceId } from '@md/protocol/base';
import { candleSeries, fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import { sourcePlan, sourceServes } from '../natives/index.ts';
import { parseTimeframe } from '../timeframe/index.ts';
import { normalizeCandles } from './index.ts';

const DAY_MS = 86_400_000;

/** Midnight UTC of a date, as DegenView's `days_from_civil` gives it. */
function day(year: number, month: number, date: number): number {
  return Date.UTC(year, month - 1, date);
}

function daily(start: number, count: number): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const openTime = start + index * DAY_MS;
    const price = 100 + index;
    return {
      openTime,
      closeTime: openTime + DAY_MS - 1,
      open: price,
      high: price + 5,
      low: price - 5,
      close: price + 1,
      volume: 2,
    };
  });
}

/** The candle at `index`, which the test knows is there. */
function nth(candles: readonly Candle[], index: number): Candle {
  const candle = candles[index];
  if (candle === undefined) throw new Error(`no candle ${index} of ${candles.length}`);
  return candle;
}

/** Lengths a user may pick, short to long, odd ones among them. */
const TABLE = [
  '1m',
  '2m',
  '3m',
  '5m',
  '7m',
  '22m',
  '30m',
  '1h',
  '3h',
  '24h',
  '1D',
  '3D',
  '1W',
  '1M',
  '1Y',
];

describe('normalize', () => {
  it('normalizing_sorts_dedupes_and_repairs', () => {
    const a = daily(day(2024, 1, 1), 3).reverse();
    a.push({ ...nth(a, 0), open: 500 });
    a[1] = { ...nth(a, 1), high: Number.NaN };
    a.push({ ...nth(a, 2), openTime: day(2024, 2, 1), high: 1 });
    const out = normalizeCandles(a);
    // The NaN candle is gone; the duplicate of the newest keeps the later copy.
    expect(out.map((candle) => candle.openTime)).toEqual([
      day(2024, 1, 1),
      day(2024, 1, 3),
      day(2024, 2, 1),
    ]);
    expect(nth(out, 1).open).toBe(500);
    // The range holds the open and close.
    const repaired = nth(out, 2);
    expect(repaired.high >= repaired.open && repaired.high >= repaired.close).toBe(true);
  });

  it('a_candle_sources_planner_agrees_with_what_it_serves', () => {
    const sources: readonly SourceId[] = [
      'binance',
      'coinbase',
      'okx',
      'kraken',
      'bybit',
      'gate',
      'mexc',
      'alpaca',
      'dex_screener',
    ];
    for (const source of sources) {
      for (const text of TABLE) {
        const parsed = parseTimeframe(text);
        expect(parsed.ok, text).toBe(true);
        if (!parsed.ok) continue;
        const plan = sourcePlan(source, parsed.value);
        expect(
          sourceServes(source, parsed.value),
          `${source} ${text}: ${JSON.stringify(plan)}`,
        ).toBe(plan !== null);
      }
    }
  });
});

describe('normalize properties', () => {
  /** A provider's answer: shuffled, with repeats, and some prices and volumes broken. */
  const messy = candleSeries({ maxLength: 40 }).chain((candles) =>
    fc
      .array(
        fc.record({
          index: fc.nat({ max: Math.max(candles.length - 1, 0) }),
          price: fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1e9),
          field: fc.constantFrom('open', 'high', 'low', 'close', 'volume'),
        }),
        { maxLength: 8 },
      )
      .chain((breaks) =>
        fc.shuffledSubarray(
          [
            ...candles,
            ...breaks.flatMap(({ index, price, field }) => {
              const candle = candles[index];
              return candle === undefined ? [] : [{ ...candle, [field]: price }];
            }),
          ],
          { minLength: 0 },
        ),
      ),
  );

  it('answers ascending, unique, finite bars whose range holds their body', () => {
    fc.assert(
      fc.property(messy, (input) => {
        const out = normalizeCandles(input);
        for (let index = 1; index < out.length; index += 1) {
          expect(nth(out, index).openTime).toBeGreaterThan(nth(out, index - 1).openTime);
        }
        for (const candle of out) {
          for (const price of [candle.open, candle.high, candle.low, candle.close, candle.volume]) {
            expect(Number.isFinite(price)).toBe(true);
          }
          expect(candle.high).toBeGreaterThanOrEqual(Math.max(candle.open, candle.close));
          expect(candle.low).toBeLessThanOrEqual(Math.min(candle.open, candle.close));
        }
        expect(normalizeCandles(out)).toEqual(out);
      }),
    );
  });

  it('keeps the last finite copy of each open time', () => {
    fc.assert(
      fc.property(messy, (input) => {
        const out = normalizeCandles(input);
        const finite = input.filter((candle) =>
          [candle.open, candle.high, candle.low, candle.close].every(Number.isFinite),
        );
        for (const candle of out) {
          const last = finite.findLast((other) => other.openTime === candle.openTime);
          expect(candle.open).toBe(last?.open);
          expect(candle.close).toBe(last?.close);
        }
        expect(out).toHaveLength(new Set(finite.map((candle) => candle.openTime)).size);
      }),
    );
  });
});
