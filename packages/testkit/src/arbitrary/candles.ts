// Candle series as a provider hands them over: one bar a slot, oldest first, prices that a chart
// can draw on any scale (finite and positive), and bars whose high and low hold the body.
import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import * as fc from 'fast-check';

/** The bar lengths a series is drawn at when none is asked for: 1m, 5m, 1h and 1D. */
export const SERIES_SPACINGS_MS = [60_000, 300_000, 3_600_000, 86_400_000] as const;

/** 2010-01-01 and 2035-01-01, in seconds: the span a series starts in. */
const FIRST_START_S = 1_262_304_000;
const LAST_START_S = 2_051_222_400;

/** The shape of the series `candleSeries` draws. */
export interface CandleSeriesOptions {
  /** Default 1. */
  readonly minLength?: number;
  /** Default 60. */
  readonly maxLength?: number;
  /** Every bar's length, whole milliseconds; default one of `SERIES_SPACINGS_MS`. */
  readonly spacingMs?: number;
  /**
   * Whether the newest bar may still be forming (its close time `UNCONFIRMED_CLOSE_TIME`), as
   * the last bar of a live series is. Default `false`.
   */
  readonly forming?: boolean;
}

/** The moves of one bar, as fractions: the body's, then how far the wicks reach past it. */
const barMoves = fc.tuple(
  fc.double({ min: -0.2, max: 0.2, noNaN: true }),
  fc.double({ min: 0, max: 0.1, noNaN: true }),
  fc.double({ min: 0, max: 0.1, noNaN: true }),
  fc.double({ min: 0, max: 1e7, noNaN: true }),
);

/**
 * Valid OHLC series (`Candle[]`): bars on a grid of `spacingMs` from a start aligned to it, each
 * closed a millisecond before the next opens (a provider's `openTime + length - 1`), each open at
 * the close before it, `low <= min(open, close) <= max(open, close) <= high`, every price finite
 * and positive, and volume at least 0. Every candle parses with `Candle`.
 */
export function candleSeries(options: CandleSeriesOptions = {}): fc.Arbitrary<Candle[]> {
  if (
    options.spacingMs !== undefined &&
    !(Number.isInteger(options.spacingMs) && options.spacingMs > 0)
  ) {
    throw new RangeError(
      `A bar length is a whole number of milliseconds, not ${options.spacingMs}.`,
    );
  }
  const spacing =
    options.spacingMs === undefined
      ? fc.constantFrom(...SERIES_SPACINGS_MS)
      : fc.constant(options.spacingMs);
  return spacing.chain((spacingMs) =>
    fc
      .record({
        startS: fc.integer({ min: FIRST_START_S, max: LAST_START_S }),
        // Log-uniform from a millionth to a million, as markets are quoted.
        firstOpen: fc.double({ min: -6, max: 6, noNaN: true }).map((exponent) => 10 ** exponent),
        moves: fc.array(barMoves, {
          minLength: options.minLength ?? 1,
          maxLength: options.maxLength ?? 60,
        }),
        forming: options.forming === true ? fc.boolean() : fc.constant(false),
      })
      .map(({ startS, firstOpen, moves, forming }) => {
        const slot = Math.floor((startS * 1000) / spacingMs);
        const candles: Candle[] = [];
        let open = firstOpen;
        moves.forEach(([body, up, down, volume], index) => {
          const openTime = (slot + index) * spacingMs;
          const close = open * (1 + body);
          candles.push({
            openTime,
            closeTime:
              forming && index === moves.length - 1
                ? UNCONFIRMED_CLOSE_TIME
                : openTime + spacingMs - 1,
            open,
            high: Math.max(open, close) * (1 + up),
            low: Math.min(open, close) * (1 - down),
            close,
            volume,
          });
          open = close;
        });
        return candles;
      }),
  );
}
