// Ported from DegenView src/model/paper/format.rs (GPL-3.0-only).
import { PaperCurrency } from '@md/protocol/paper';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createChartInstrument, type PaperInstrument } from '../types/index.ts';
import {
  currencyCode,
  decimalPlaces,
  marginBufferLevel,
  money,
  orderEventKindLabel,
  orderEventKindTone,
  orderRoleBadgeText,
  orderSideBadgeText,
  orderSideLabel,
  orderTypeBadgeText,
  orderTypeLabel,
  PAPER_CURRENCIES,
  percent,
  pnlTone,
  positionSideBadgeText,
  positionSideLabel,
  price,
  quantity,
  signedMoney,
  signedPercent,
  timestamp,
} from './index.ts';

function instrument(tick: number, step: number): PaperInstrument {
  return {
    ...createChartInstrument('BTCUSDT', 'Bitcoin', 'binance'),
    tickSize: tick,
    quantityIncrement: step,
  };
}

describe('paper/format (ported from DegenView model/paper/format.rs)', () => {
  it('increments_give_their_decimal_places', () => {
    const cases: readonly (readonly [number, number])[] = [
      [1.0, 0],
      [10.0, 0],
      [0.1, 1],
      [0.01, 2],
      [0.001, 3],
      [0.000_000_01, 8],
      [0.25, 2],
      [0.0, 0],
      [-1.0, 0],
      [Number.NaN, 0],
    ];
    for (const [increment, places] of cases) {
      expect(decimalPlaces(increment), `${increment}`).toBe(places);
    }
  });

  it('money_groups_digits_and_rounds_half_even', () => {
    expect(money(1_234.5, 'usd')).toBe('$1,234.50');
    expect(money(-12.0, 'usd')).toBe('-$12.00');
    expect(money(0.125, 'usd'), 'half-even: 12 is even').toBe('$0.12');
    expect(money(0.135, 'usd')).toBe('$0.14');
    expect(money(2.5, 'jpy')).toBe('¥2');
    expect(money(3.5, 'jpy')).toBe('¥4');
    expect(money(100_000.0, 'usdt')).toBe('USDT 100,000.00');
    expect(money(-0.001, 'usd'), 'a negative that rounds to zero has no sign').toBe('$0.00');
    expect(money(5.0, 'eur')).toBe('€5.00');
    // Differs from DegenView on purpose (docs/values.md, §5): a tie is judged on the decimal
    // value. Each of these is stored a hair off its tie, and rounding the double gave $1.01,
    // $2.67 and $1,234.57.
    expect(money(1.015, 'usd')).toBe('$1.02');
    expect(money(2.675, 'usd')).toBe('$2.68');
    expect(money(1_234.565, 'usd')).toBe('$1,234.56');
    expect(money(1.005, 'usd')).toBe('$1.00');
  });

  it('only_gains_get_a_plus', () => {
    expect(signedMoney(12.0, 'usd')).toBe('+$12.00');
    expect(signedMoney(-12.0, 'usd')).toBe('-$12.00');
    expect(signedMoney(0.0, 'usd')).toBe('$0.00');
    expect(signedMoney(0.001, 'usd')).toBe('$0.00');
    expect(signedMoney(0.01, 'usd')).toBe('+$0.01');
  });

  it('percentages_keep_two_decimals', () => {
    expect(percent(0.233_49)).toBe('23.35%');
    expect(percent(-0.041)).toBe('-4.10%');
    expect(percent(0.0)).toBe('0.00%');
    expect(signedPercent(0.233_49)).toBe('+23.35%');
    expect(signedPercent(-0.041)).toBe('-4.10%');
    expect(signedPercent(0.0)).toBe('0.00%');
    // A ratio that prints as zero has no sign, whichever side of zero it is on.
    expect(percent(-0.000_01)).toBe('0.00%');
    expect(signedPercent(-0.000_01)).toBe('0.00%');
    expect(signedPercent(0.000_01)).toBe('0.00%');
    expect(percent(-0)).toBe('0.00%');
    expect(signedPercent(-0.000_06)).toBe('-0.01%');
    expect(signedPercent(0.000_06)).toBe('+0.01%');
  });

  it('prices_and_quantities_follow_the_instruments_increments', () => {
    const btc = instrument(0.01, 0.000_001);
    expect(price(67_432.1, btc), 'trailing zeros are dropped').toBe('67,432.1');
    expect(price(67_432.126, btc)).toBe('67,432.13');
    expect(quantity(0.5, btc)).toBe('0.5');
    expect(quantity(0.123_456_789, btc)).toBe('0.123457');
    const share = instrument(0.01, 1.0);
    expect(quantity(10.0, share)).toBe('10');
    expect(quantity(1_500.0, share)).toBe('1,500');
    expect(price(-0.004, share), 'rounds to zero without a sign').toBe('0');
    expect(price(-3.0, share)).toBe('-3');
  });

  it('timestamps_are_month_day_and_a_clock_in_the_viewers_zone', () => {
    // 2024-01-15 23:30:07 UTC.
    const ms = 1_705_361_407_000;
    expect(timestamp(ms, 0)).toBe('Jan 15, 23:30:07');
    expect(timestamp(ms, 2 * 3_600)).toBe('Jan 16, 01:30:07');
    expect(timestamp(0, 0)).toBe('Jan 1, 00:00:00');
  });

  it('labels_match_the_swift_app', () => {
    expect(orderSideBadgeText('buy')).toBe('BUY');
    expect(positionSideBadgeText('short')).toBe('SHORT');
    expect(orderTypeLabel('stop_limit')).toBe('Stop Limit');
    expect(orderTypeBadgeText('stop_limit')).toBe('STP LMT');
    expect(orderRoleBadgeText('take_profit')).toBe('TP');
    expect(orderEventKindLabel('partially_filled')).toBe('Partial fill');
    expect(currencyCode('usdc')).toBe('USDC');
    // Cover remaining label variants and currency catalog.
    expect(orderSideLabel('sell')).toBe('Sell');
    expect(positionSideLabel('long')).toBe('Long');
    expect(PAPER_CURRENCIES).toEqual(PaperCurrency.options);
  });

  it('events_are_toned', () => {
    expect(orderEventKindTone('modified')).toBe('warning');
    expect(orderEventKindTone('canceled')).toBe('neutral');
    expect(orderEventKindTone('filled')).toBe('good');
    expect(orderEventKindTone('rejected')).toBe('bad');
  });

  it('pnl_and_margin_buffer_tones', () => {
    expect(pnlTone(1.0)).toBe('profit');
    expect(pnlTone(-1.0)).toBe('loss');
    expect(pnlTone(0.0)).toBe('flat');
    expect(marginBufferLevel(0.05)).toBe('critical');
    expect(marginBufferLevel(0.1)).toBe('thin');
    expect(marginBufferLevel(0.2499)).toBe('thin');
    expect(marginBufferLevel(0.25)).toBe('normal');
  });

  it('property: money never shows a negative zero and signedMoney adds + only for nonzero gains', () => {
    const currencyArb = fc.constantFrom<PaperCurrency>(...PAPER_CURRENCIES);
    fc.assert(
      fc.property(
        fc.double({ min: -1e9, max: 1e9, noNaN: true, noDefaultInfinity: true }),
        currencyArb,
        (value, currency) => {
          const rendered = money(value, currency);
          const signed = signedMoney(value, currency);
          const hasNonZero = /[1-9]/.test(rendered);
          if (!hasNonZero) {
            expect(rendered.startsWith('-')).toBe(false);
            expect(signed).toBe(rendered);
          } else if (value > 0) {
            expect(signed).toBe(`+${rendered}`);
          } else {
            expect(rendered.startsWith('-')).toBe(true);
            expect(signed).toBe(rendered);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
