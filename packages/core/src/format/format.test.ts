// Ported from DegenView src/format.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import {
  headline,
  iso8601,
  parseIso8601,
  parseTimestamp,
  plural,
  price,
  timestamp,
} from './format.ts';

describe('format', () => {
  it('plural_agrees_with_one_and_with_every_other_count', () => {
    expect(plural(1, 'alert', 'alerts')).toBe('1 alert');
    expect(plural(0, 'alert', 'alerts')).toBe('0 alerts');
    expect(plural(3, 'call', 'calls')).toBe('3 calls');
  });

  it('timestamps_parse_back_to_what_they_were_written_from', () => {
    for (const ms of [0, 86_400_000, 1_700_000_040_000, -86_400_000 * 400, 4_102_444_800_000]) {
      // Seconds are not written, so compare at minute precision.
      const minute = ms - (((ms % 60_000) + 60_000) % 60_000);
      expect(parseTimestamp(timestamp(ms)), String(ms)).toBe(minute);
    }
  });

  it('timestamps_accept_the_usual_spellings_and_refuse_impossible_dates', () => {
    const day = parseTimestamp('2024-02-29');
    expect(day).toBeDefined();
    expect(parseTimestamp('2024-02-29 00:00')).toBe(day);
    expect(parseTimestamp('2024-02-29T00:00:00Z')).toBe(day);
    expect(parseTimestamp('  2024-02-29 12:30  ')).toBe((day ?? 0) + 45_000_000);
    expect(parseTimestamp('1970-01-01 00:00:01')).toBe(1_000);
    for (const bad of [
      '',
      '2023-02-29',
      '2024-13-01',
      '2024-00-10',
      '2024-04-31',
      '2024-01-01 24:00',
      '2024-01-01 12:60',
      '2024-01-01 12:00:60',
      'yesterday',
      '2024-01',
      '2024-01-01-02',
      '2024-01-01 12:00:00:00',
      '0000-01-01',
      '99999-01-01',
      '2024-1-1 x',
    ]) {
      expect(parseTimestamp(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });

  it('headline_uses_currency_or_probability', () => {
    expect(headline(68_432.15, false)).toBe('$68,432.15');
    expect(headline(2.0, false)).toBe('$2.00');
    expect(headline(0.000_012_34, false)).toBe('$0.00001234');
    expect(headline(0.665, true)).toBe('66.5%');
    expect(headline(1.2, true)).toBe('100.0%');
  });

  it('price_precision_tracks_magnitude', () => {
    expect(price(67_432.19)).toBe('67,432.19');
    expect(price(1.23456)).toBe('1.2346');
    expect(price(0.00000278)).toBe('0.00000278');
  });

  it('timestamp_is_utc', () => {
    expect(timestamp(0)).toBe('1970-01-01 00:00');
    expect(timestamp(1_700_000_000_000)).toBe('2023-11-14 22:13');
  });

  it('iso_timestamps_read_back_in_epoch_ms', () => {
    expect(parseIso8601('1970-01-01T00:00:00Z')).toBe(0);
    expect(parseIso8601('2024-01-15T15:00:00Z')).toBe(1_705_330_800_000);
    expect(parseIso8601('2024-01-15T15:00:00.5Z')).toBe(1_705_330_800_500);
    expect(parseIso8601('2024-01-15T15:00:00.123456Z')).toBe(1_705_330_800_123);
    // Kraken's websocket writes nine fractional digits.
    expect(parseIso8601('2026-11-17T10:04:00.000000000Z')).toBe(1_794_909_840_000);
    expect(parseIso8601('yesterday')).toBeUndefined();
  });
});

// Beyond the Rust suite: the edges where JavaScript's own conventions differ from Rust's.
describe('format, where JavaScript and Rust differ', () => {
  it('writes the instant Coinbase is asked for and reads it back', () => {
    expect(iso8601(1_705_330_800_500)).toBe('2024-01-15T15:00:00.000Z');
    expect(iso8601(-1)).toBe('1969-12-31T23:59:59.000Z');
    expect(parseIso8601(iso8601(1_794_909_840_000))).toBe(1_794_909_840_000);
  });

  it('pads a year as Rust does, the sign counting in the width', () => {
    expect(timestamp(-62_198_755_200_000)).toBe('-001-01-01 00:00');
    expect(timestamp(253_402_300_800_000)).toBe('10000-01-01 00:00');
  });

  it('reads integers as Rust does: a plus sign, no spaces, no overflow', () => {
    expect(parseTimestamp('+2024-02-29')).toBe(parseTimestamp('2024-02-29'));
    expect(parseTimestamp('2024-02-29 1 :00')).toBeUndefined();
    expect(parseTimestamp('2024-02-29 0x1:00')).toBeUndefined();
    expect(parseIso8601('99999999999999999999-01-01T00:00:00Z')).toBeUndefined();
    // Rust trims Unicode White_Space: NEL is one, the byte-order mark is not.
    expect(parseTimestamp('\u00852024-02-29\u0085')).toBe(parseTimestamp('2024-02-29'));
    expect(parseTimestamp('﻿2024-02-29')).toBeUndefined();
  });

  it('keeps the sign of a negative zero probability and of a negative price', () => {
    expect(headline(-0, true)).toBe('-0.0%');
    expect(headline(-0.4, true)).toBe('0.0%');
    expect(headline(Number.NaN, true)).toBe('NaN%');
    expect(headline(-1_234.5, false)).toBe('-$1,234.50');
    expect(price(-1_234.567)).toBe('-1,234.57');
    expect(price(Number.POSITIVE_INFINITY)).toBe('inf');
  });
});
