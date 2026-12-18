// Ported from DegenView src/model/chart/synthetic/ticker.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { DEFAULT_SIZE_RULE, type ResolvedSizeRule } from '../kind/index.ts';
import { after, closes } from './testing.ts';
import { apply, encode, sizeRule, split, type TickerModifier } from './ticker.ts';

function traditional(amount: number): ResolvedSizeRule {
  return { ...DEFAULT_SIZE_RULE, method: 'traditional', amount };
}

describe('synthetic ticker', () => {
  it('every_modifier_round_trips_through_the_ticker_string', () => {
    const modifiers: readonly TickerModifier[] = [
      { kind: 'heikin_ashi' },
      {
        kind: 'renko',
        size: traditional(0.25),
        wicks: true,
        source: 'high_low',
      },
      {
        kind: 'renko',
        size: DEFAULT_SIZE_RULE,
        wicks: false,
        source: 'close',
      },
      {
        kind: 'kagi',
        size: traditional(12.5),
      },
      { kind: 'line_break', lines: 4 },
      {
        kind: 'point_and_figure',
        size: { ...DEFAULT_SIZE_RULE, method: 'percent', percent: 0.75 },
        reversal: 3,
        source: 'close',
      },
    ];
    for (const modifier of modifiers) {
      const encoded = encode('BINANCE:BTCUSDT', modifier);
      const [base, parsed] = split(encoded);
      expect(base, encoded).toBe('BINANCE:BTCUSDT');
      expect(parsed, encoded).toEqual(modifier);
    }
  });

  it('a_plain_or_unknown_ticker_carries_nothing', () => {
    expect(split('BINANCE:BTCUSDT')).toEqual(['BINANCE:BTCUSDT', null]);
    expect(split('A@nonsense(1)')).toEqual(['A@nonsense(1)', null]);
    expect(split('A@renko(atr,x,false,close)')[1]).toBeNull();
    expect(split('A@renko(atr,14,false,close,extra)')[1]).toBeNull();
  });

  it('modifying_a_modified_ticker_replaces_the_modifier', () => {
    const once = encode('BINANCE:BTCUSDT', { kind: 'heikin_ashi' });
    const twice = encode(once, { kind: 'line_break', lines: 3 });
    expect(split(twice)[0]).toBe('BINANCE:BTCUSDT');
    expect(split(twice)[1]).toEqual({ kind: 'line_break', lines: 3 });
  });

  it('applying_a_modifier_builds_the_chart_s_bars', () => {
    const source = closes([10, 12.5, 11, 9]);
    const now = after(source);
    const ha = apply({ kind: 'heikin_ashi' }, source, now);
    expect(ha).toHaveLength(source.length);
    expect(ha[1]?.close, '(12.5 * 4) / 4').toBe(12.5);
    const renko = apply(
      {
        kind: 'renko',
        size: traditional(1),
        wicks: false,
        source: 'close',
      },
      source,
      now,
    );
    expect(renko.map((bar) => bar.close)).toEqual([11, 12, 10, 9]);
    for (let i = 0; i < renko.length - 1; i += 1) {
      expect(renko[i]?.openTime ?? 0).toBeLessThan(renko[i + 1]?.openTime ?? 0);
    }
  });

  it('the_style_and_param_pair_follows_pines_names', () => {
    expect(sizeRule('Traditional', 5)).toEqual(traditional(5));
    const atr = sizeRule('ATR', 14);
    expect(atr ? [atr.method, atr.atrLength] : null).toEqual(['atr', 14]);
    expect(sizeRule('PercentageLTP', 2)?.percent).toBe(2);
    expect(sizeRule('Bogus', 1)).toBeNull();
    expect(sizeRule('ATR', 0)).toBeNull();
  });
});
