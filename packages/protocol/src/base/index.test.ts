import { describe, expect, it } from 'vitest';
import {
  BAR_FIELDS,
  BAR_STRIDE,
  Candle,
  MarketRef,
  PackedColor,
  SOURCE_DISPLAY_NAMES,
  SOURCE_IDS,
  SOURCE_SLUGS,
  StoredInput,
  Timeframe,
  UNCONFIRMED_CLOSE_TIME,
} from './index.ts';

describe('base', () => {
  it('names and slugs every source exactly once', () => {
    expect(Object.keys(SOURCE_DISPLAY_NAMES).sort()).toEqual([...SOURCE_IDS].sort());
    expect(Object.keys(SOURCE_SLUGS).sort()).toEqual([...SOURCE_IDS].sort());
    expect(new Set(Object.values(SOURCE_SLUGS)).size).toBe(SOURCE_IDS.length);
  });

  it('accepts every unit at both ends of its range', () => {
    for (const text of ['1m', '22m', '999m', '1000m', '1439m', '1440m', '1h', '24h', '1D', '99D']) {
      expect(Timeframe.safeParse(text).success, text).toBe(true);
    }
    for (const text of ['100D', '365D', '1W', '52W', '1M', '11M', '1Y']) {
      expect(Timeframe.safeParse(text).success, text).toBe(true);
    }
  });

  it('refuses lengths outside the ranges, seconds, years and lower-case days', () => {
    const refused = [
      '0m',
      '1441m',
      '25h',
      '366D',
      '53W',
      '12M',
      '2Y',
      '1d',
      '1w',
      '1s',
      'm',
      '1.5h',
    ];
    for (const text of [...refused, '', '01m', ' 1h']) {
      expect(Timeframe.safeParse(text).success, JSON.stringify(text)).toBe(false);
    }
  });

  it('trims market symbols and refuses empty ones', () => {
    expect(MarketRef.parse({ source: 'binance', symbol: ' BTCUSDT ' })).toEqual({
      source: 'binance',
      symbol: 'BTCUSDT',
    });
    expect(MarketRef.safeParse({ source: 'binance', symbol: '  ' }).success).toBe(false);
    expect(MarketRef.safeParse({ source: 'nyse', symbol: 'IBM' }).success).toBe(false);
  });

  it('round-trips a candle and lays bars out seven values wide', () => {
    const candle = {
      openTime: 1_700_000_000_000,
      closeTime: 1_700_000_059_999,
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
      volume: 10,
    };
    expect(Candle.parse(JSON.parse(JSON.stringify(candle)))).toEqual(candle);
    expect(BAR_STRIDE).toBe(7);
    expect(BAR_FIELDS[0]).toBe('openTime');
    expect(UNCONFIRMED_CLOSE_TIME).toBe(2 ** 53 - 1);
  });

  it('reads stored inputs in the engine shape and packed RGBA colours', () => {
    const inputs = [
      { kind: 'int', value: 14 },
      { kind: 'float', value: 2.5 },
      { kind: 'bool', value: true },
      { kind: 'string', value: 'EMA' },
      { kind: 'color', value: 0xff0000ff },
      { kind: 'source', value: 'close' },
    ];
    for (const input of inputs) expect(StoredInput.parse(input)).toEqual(input);
    expect(StoredInput.safeParse({ kind: 'int', value: 1.5 }).success).toBe(false);
    expect(StoredInput.safeParse({ kind: 'color', value: 0x1_0000_0000 }).success).toBe(false);
    expect(PackedColor.safeParse(-1).success).toBe(false);
  });
});
