// Ported from DegenView src/model/watchlist/quote.rs (GPL-3.0-only).
import type { SourceId } from '@md/protocol/base';
import { Quote } from '@md/protocol/market';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { daysFromCivil } from '../format/index.ts';
import { marketRef } from '../market/instrument/index.ts';
import {
  changeText,
  compactNumber,
  easternOffsetSecs,
  evaluateFreshness,
  isFreshnessCurrent,
  isUsMarketOpen,
  lastText,
  MISSING,
  nthSunday,
  percentText,
  type QuoteValues,
  quoteDirection,
  quoteFromSource,
  type SourceQuote,
  unsupportedQuote,
  volumeText,
  withQuoteFreshness,
} from './quote.ts';

// 2024-01-15 (Monday) 15:00 UTC = 10:00 EST.
const MONDAY_10AM_EST = 1_705_330_800_000;

function sourceQuote(price: number, previousDayPrice?: number): SourceQuote {
  return { price, previousDayPrice };
}

describe('watchlist/quote', () => {
  it('change_is_measured_against_the_provider_reference', () => {
    const quote = quoteFromSource(
      marketRef('binance', 'BTCUSDT'),
      sourceQuote(110.0, 100.0),
      MONDAY_10AM_EST,
    );
    expect(quote.change).toBe(10.0);
    expect(Math.abs((quote.changePercent ?? Number.NaN) - 10.0)).toBeLessThan(1e-9);
    expect(quote.reference?.kind).toBe('rolling_24h');
    expect(quote.freshness).toBe('live');
  });

  it('missing_reference_stays_missing_never_zero', () => {
    const quote = quoteFromSource(
      marketRef('coinbase', 'ETH-USD'),
      sourceQuote(5.0, undefined),
      MONDAY_10AM_EST,
    );
    expect([quote.change, quote.changePercent]).toEqual([undefined, undefined]);
    expect(changeText(quote, undefined)).toBe(MISSING);
    expect(percentText(quote, undefined)).toBe(MISSING);
    // A zero previous price is not a usable reference either.
    const zero = quoteFromSource(
      marketRef('binance', 'BTCUSDT'),
      sourceQuote(5.0, 0.0),
      MONDAY_10AM_EST,
    );
    expect(zero.changePercent).toBeUndefined();
  });

  it('prediction_markets_move_in_percentage_points', () => {
    const quote = quoteFromSource(
      marketRef('polymarket', '42'),
      sourceQuote(0.62, 0.55),
      MONDAY_10AM_EST,
    );
    expect(Math.abs((quote.change ?? Number.NaN) - 0.07)).toBeLessThan(1e-9);
    expect(Math.abs((quote.changePercent ?? Number.NaN) - 7.0)).toBeLessThan(1e-9);
    expect(percentText(quote, 'polymarket')).toBe('+7.0 pp');
    expect(lastText(quote, 'polymarket')).toBe('62.0%');
    // A drop keeps its sign through the price formatter's magnitude-only rules.
    const down = quoteFromSource(
      marketRef('kalshi', 'SERIES/MARKET'),
      sourceQuote(0.4, 0.5),
      MONDAY_10AM_EST,
    );
    expect(percentText(down, 'kalshi')).toBe('-10.0 pp');
  });

  it('freshness_windows_and_market_hours', () => {
    const received = MONDAY_10AM_EST;
    expect(evaluateFreshness('binance', received, received + 45_000)).toBe('live');
    expect(evaluateFreshness('binance', received, received + 46_000)).toBe('stale');
    expect(evaluateFreshness('coinbase', received, received + 90_000)).toBe('live');
    expect(evaluateFreshness('alpaca', received, received)).toBe('live');
    // Sunday 2024-01-14 15:00 UTC: closed, and a closed price is current.
    const sunday = received - 86_400_000;
    const closed = evaluateFreshness('alpaca', sunday, sunday);
    expect(closed).toBe('market_closed');
    expect(isFreshnessCurrent(closed)).toBe(true);
  });

  it('us_market_hours_follow_daylight_time', () => {
    // Monday 2024-01-15 14:29 UTC = 09:29 EST (closed); 14:30 UTC = 09:30 (open).
    expect(isUsMarketOpen(1_705_328_940_000)).toBe(false);
    expect(isUsMarketOpen(1_705_329_000_000)).toBe(true);
    // 21:00 UTC = 16:00 EST: closed again.
    expect(isUsMarketOpen(1_705_352_400_000)).toBe(false);
    // Monday 2024-07-15 13:30 UTC = 09:30 EDT (open); 13:29 UTC is closed.
    expect(isUsMarketOpen(1_721_050_200_000)).toBe(true);
    expect(isUsMarketOpen(1_721_050_140_000)).toBe(false);
    // Saturday 2024-07-13 15:00 UTC.
    expect(isUsMarketOpen(1_720_882_800_000)).toBe(false);
  });

  it('daylight_time_boundaries_for_2024', () => {
    // Second Sunday of March 2024 is the 10th; first Sunday of November is the 3rd.
    expect(nthSunday(2024, 3, 2)).toBe(daysFromCivil(2024, 3, 10));
    expect(nthSunday(2024, 11, 1)).toBe(daysFromCivil(2024, 11, 3));
    const before = daysFromCivil(2024, 3, 10) * 86_400_000 + 6 * 3_600_000;
    const after = daysFromCivil(2024, 3, 10) * 86_400_000 + 7 * 3_600_000;
    expect(easternOffsetSecs(before)).toBe(-5 * 3_600);
    expect(easternOffsetSecs(after)).toBe(-4 * 3_600);
  });

  it('column_text', () => {
    const quote: QuoteValues = {
      last: 67_432.19,
      change: -12.5,
      changePercent: -1.234,
      volume24h: 5_600_000.0,
      volumeUnit: 'quote',
    };
    // Differs from DegenView on purpose (docs/values.md, V1.1 and V7.1): it prints `67,432`, and a
    // change at the places of its own size (`-0.003140` beside that price).
    expect(lastText(quote, undefined)).toBe('67,432.19');
    expect(changeText(quote, undefined)).toBe('-12.50');
    const big: QuoteValues = { ...quote, change: 792.01 };
    expect(changeText(big, undefined)).toBe('+792.01');
    // A move smaller than the price's last place prints as zero, and a zero has no sign.
    const small: QuoteValues = { ...quote, change: -0.003_14 };
    expect(changeText(small, undefined)).toBe('0.00');
    // Without a price to go by, a change keeps the places of its own size.
    expect(changeText({ change: -0.003_14 }, undefined)).toBe('-0.003140');
    expect(percentText(quote, 'binance')).toBe('-1.23%');
    expect(volumeText(quote)).toBe('$5.6M');
    expect(quoteDirection(quote)).toBe('down');
    expect(lastText(undefined, undefined)).toBe(MISSING);
    expect(volumeText(undefined)).toBe(MISSING);
    expect(quoteDirection(undefined)).toBe('flat');
  });

  it('compact_numbers', () => {
    expect(compactNumber(1_234.0)).toBe('1.23K');
    expect(compactNumber(5_600_000.0)).toBe('5.6M');
    expect(compactNumber(2_000_000_000_000.0)).toBe('2T');
    expect(compactNumber(999.0)).toBe('999');
    expect(compactNumber(0.5)).toBe('0.5');
  });
});

describe('watchlist/quote beyond the DegenView tests', () => {
  it('column text rounds an exact tie to the even digit, as Rust formatting does', () => {
    expect(lastText({ last: 1_000.125 }, 'binance')).toBe('1,000.12');
    expect(lastText({ last: 2_000_000.375 }, 'binance')).toBe('2,000,000.38');
    expect(lastText({ last: 1.125 }, 'binance')).toBe('1.12');
    expect(changeText({ change: -0.625 }, 'binance')).toBe('-0.6250');
    expect(percentText({ change: 0.125, changePercent: 0.125 }, 'binance')).toBe('+0.12%');
    expect(percentText({ change: -0.375, changePercent: -0.375 }, 'binance')).toBe('-0.38%');
    expect(compactNumber(1_125)).toBe('1.12K');
    expect(lastText({ last: 0.0025 }, 'polymarket')).toBe('0.2%');
    expect(changeText({ change: -0.0025 }, 'kalshi')).toBe('-0.2 pp');
  });

  it('a probability is clamped to 0…100 percent', () => {
    expect(lastText({ last: 1.02 }, 'polymarket')).toBe('100.0%');
    expect(lastText({ last: -0.01 }, 'polymarket')).toBe('0.0%');
  });

  it('a value that prints as zero has no sign', () => {
    expect(percentText({ change: -0, changePercent: -0 }, 'binance')).toBe('0.00%');
    expect(percentText({ changePercent: 0 }, 'binance')).toBe('0.00%');
    expect(percentText({ changePercent: -0.001 }, 'binance')).toBe('0.00%');
    expect(percentText({ changePercent: 0.004 }, 'binance')).toBe('0.00%');
    expect(percentText({ changePercent: -0.006 }, 'binance')).toBe('-0.01%');
    expect(changeText({ last: 59_190.01, change: -0.004 }, 'binance')).toBe('0.00');
    expect(changeText({ last: 0.62, change: -0.000_4 }, 'kalshi')).toBe('0.0 pp');
    expect(compactNumber(-0)).toBe('0');
    expect(compactNumber(-0.001)).toBe('0');
  });

  it('a change has the decimals of the price beside it', () => {
    expect(changeText({ last: 59_202, change: -1_287.5 }, 'binance')).toBe('-1,287.50');
    expect(changeText({ last: 59_202, change: 0.4 }, 'binance')).toBe('+0.40');
    expect(changeText({ last: 0.9197, change: -0.0293 }, 'binance')).toBe('-0.0293');
    expect(changeText({ last: 68.87, change: -2.955 }, 'binance')).toBe('-2.96');
    // Beside a price that counts its zeros, the change counts its own.
    expect(changeText({ last: 0.000_014_37, change: 0.000_000_12 }, 'binance')).toBe('+0.0₆1200');
  });

  it('a compact number never reaches a thousand of its unit', () => {
    expect(compactNumber(999_999)).toBe('1M');
    expect(compactNumber(999_994)).toBe('999.99K');
    expect(compactNumber(999_995_000)).toBe('1B');
    expect(compactNumber(999.999)).toBe('1K');
    expect(compactNumber(-999_999)).toBe('-1M');
    expect(compactNumber(999_999_999_999_999)).toBe('1000T');
  });

  it('only a quote with a price takes a priced freshness', () => {
    const live = quoteFromSource(marketRef('binance', 'BTCUSDT'), { price: 1 }, MONDAY_10AM_EST);
    expect(withQuoteFreshness(live, 'stale').freshness).toBe('stale');
    const none = unsupportedQuote(marketRef('coin_market_cap', 'total'), ' ');
    expect(none).toEqual({
      market: { source: 'coin_market_cap', symbol: 'total' },
      freshness: 'unsupported',
    });
    expect(withQuoteFreshness(none, 'stale')).toBe(none);
    expect(unsupportedQuote(marketRef('alpaca', 'AAPL'), 'é'.repeat(600)).note).toHaveLength(500);
  });

  it('property: every provider answer becomes a valid protocol Quote', () => {
    const number = fc.oneof(
      fc.double(),
      fc.constantFrom(0, -0, 1e-300, 1e300, Number.NaN, Number.POSITIVE_INFINITY),
    );
    const sources: readonly SourceId[] = [
      'binance',
      'alpaca',
      'polymarket',
      'kalshi',
      'coin_gecko',
    ];
    fc.assert(
      fc.property(
        fc.constantFrom(...sources),
        number,
        fc.option(number, { nil: undefined }),
        fc.option(number, { nil: undefined }),
        fc.option(fc.constantFrom('quote' as const, 'shares' as const, 'base' as const), {
          nil: undefined,
        }),
        fc.integer({ min: 0, max: 4_102_444_800_000 }),
        (source, price, previousDayPrice, volume24h, volumeUnit, receivedAtMs) => {
          const market = marketRef(source, 'X');
          const quote = quoteFromSource(
            market,
            { price, previousDayPrice, volume24h, volumeUnit },
            receivedAtMs,
          );
          expect(Quote.safeParse(quote).success, JSON.stringify(quote)).toBe(true);
          expect(quote.last).toBe(Number.isFinite(price) ? price : undefined);
        },
      ),
    );
  });
});
