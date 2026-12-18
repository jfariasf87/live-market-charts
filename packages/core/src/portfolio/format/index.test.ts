// Ported from DegenView src/model/portfolio/format.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import {
  currencyCode,
  formatCurrency,
  formatCurrencyCompact,
  formatCurrencyPrice,
  MASK,
  PORTFOLIO_CURRENCIES,
  PortfolioValueFormatter,
} from './index.ts';

describe('portfolio format (DegenView format.rs)', () => {
  it('currencies_format_like_the_swift_app', () => {
    expect(formatCurrency('usd', 1_234.5)).toBe('$1,234.50');
    expect(formatCurrency('usd', -12.0)).toBe('-$12.00');
    expect(formatCurrency('usd', 0.0)).toBe('$0.00');
    expect(formatCurrency('eur', 1_000_000.0)).toBe('€1,000,000.00');
    expect(formatCurrency('gbp', 0.5)).toBe('£0.50');
    expect(formatCurrency('chf', 10.0)).toBe('CHF 10.00');
    expect(formatCurrency('jpy', 10_234.6)).toBe('¥10,235');
    expect(formatCurrency('btc', 0.123_456_789_9)).toBe('BTC 0.12345679');
    expect(formatCurrency('btc', 2.0)).toBe('BTC 2');
  });

  it('a_negative_that_rounds_to_zero_has_no_sign', () => {
    expect(formatCurrency('usd', -0.001)).toBe('$0.00');
    expect(formatCurrency('jpy', -0.4)).toBe('¥0');
  });

  it('unit_prices_keep_the_decimals_of_sub_unit_assets', () => {
    expect(formatCurrencyPrice('usd', 0.000_02)).toBe('$0.00002');
    expect(formatCurrencyPrice('usd', 0.5)).toBe('$0.50');
    expect(formatCurrencyPrice('usd', 0.123_456_789)).toBe('$0.12345679');
    expect(formatCurrencyPrice('usd', 1.5), 'one unit and up reads as money').toBe('$1.50');
    expect(formatCurrencyPrice('usd', 0.0)).toBe('$0.00');
    expect(formatCurrencyPrice('usd', -0.00005)).toBe('-$0.00005');
    expect(formatCurrencyPrice('btc', 0.5)).toBe('BTC 0.5');
  });

  it('axis_labels_are_compact', () => {
    expect(formatCurrencyCompact('usd', 135_840.0)).toBe('135.84K');
    expect(formatCurrencyCompact('usd', 2_500_000.0)).toBe('2.5M');
    expect(formatCurrencyCompact('usd', 3_000_000_000.0)).toBe('3B');
    expect(formatCurrencyCompact('usd', 999.0)).toBe('999');
    expect(formatCurrencyCompact('usd', -1_500.0)).toBe('-1.5K');
    expect(formatCurrencyCompact('btc', 1_500.0)).toBe('BTC 1,500');
  });

  it('privacy_masks_amounts_but_not_shares', () => {
    const open = new PortfolioValueFormatter('usd', false);
    const hidden = new PortfolioValueFormatter('usd', true);
    expect(open.money(1_234.5)).toBe('$1,234.50');
    expect(hidden.money(1_234.5)).toBe(MASK);
    expect(hidden.price(1.0)).toBe(MASK);
    expect(hidden.signedMoney(5.0)).toBe(MASK);
    expect(hidden.quantity(1.5, 'plus')).toBe(MASK);
    expect(hidden.percent(0.255, 1), 'allocation stays readable').toBe('25.5%');
    expect(hidden.signedPercent(-0.031, 2)).toBe('−3.10%');
    expect(hidden.tone(5.0), 'a colour would give the sign away').toBeUndefined();
    expect(open.tone(5.0)).toBe('gain');
  });

  it('signed_amounts_use_a_real_minus_and_no_sign_for_zero', () => {
    const f = new PortfolioValueFormatter('usd', false);
    expect(f.signedMoney(1_234.0)).toBe('+$1,234.00');
    expect(f.signedMoney(-12.0)).toBe('−$12.00');
    expect(f.signedMoney(0.0)).toBe('$0.00');
    expect(f.signedMoney(0.001), 'rounds to zero, no plus').toBe('$0.00');
    expect(f.signedPercent(0.1234, 2)).toBe('+12.34%');
    expect(f.signedPercent(-0.031, 2)).toBe('−3.10%');
    expect(f.signedPercent(0.0, 2)).toBe('0.00%');
    expect(f.signedPercent(0.000_001, 2)).toBe('0.00%');
    expect(f.percent(0.5, 0)).toBe('50%');
  });

  it('quantities_are_grouped_with_up_to_a_satoshi_of_precision', () => {
    const f = new PortfolioValueFormatter('usd', false);
    expect(f.quantity(1_234.5, 'none')).toBe('1,234.5');
    expect(f.quantity(0.000_000_01, 'none')).toBe('0.00000001');
    expect(f.quantity(0.000_000_001, 'none')).toBe('0');
    expect(f.quantity(10.0, 'plus')).toBe('+10');
    expect(f.quantity(0.2, 'minus')).toBe('−0.2');
    expect(f.quantity(-3.0, 'none')).toBe('-3');
  });

  it('tones_ignore_zero_and_unknown', () => {
    const f = new PortfolioValueFormatter('usd', false);
    expect(f.tone(-0.01)).toBe('loss');
    expect(f.tone(0.0)).toBeUndefined();
    expect(f.tone(undefined)).toBeUndefined();
  });

  it('codes_and_the_list_of_currencies_agree', () => {
    const codes = PORTFOLIO_CURRENCIES.map((c) => currencyCode(c));
    expect(codes).toEqual(['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'BTC']);
  });
});

// Expected values printed by DegenView's format.rs itself: Rust's `{:.N}` breaks an exact tie
// to the even neighbour and never uses exponent form, where `toFixed` rounds the tie up.
describe('portfolio format writes numbers as Rust does', () => {
  it('rounds an amount exactly halfway to the even neighbour', () => {
    const f = new PortfolioValueFormatter('usd', false);
    expect(formatCurrency('jpy', 10_234.5)).toBe('¥10,234');
    expect(formatCurrency('jpy', 2.5)).toBe('¥2');
    expect(formatCurrency('jpy', 3.5)).toBe('¥4');
    expect(formatCurrency('jpy', -2.5)).toBe('-¥2');
    expect(formatCurrency('usd', 0.125)).toBe('$0.12');
    expect(formatCurrency('usd', 0.375)).toBe('$0.38');
    expect(formatCurrency('usd', -0.125)).toBe('-$0.12');
    expect(formatCurrency('btc', 0.000_000_125)).toBe('BTC 0.00000012');
    expect(formatCurrencyPrice('usd', 0.000_000_125)).toBe('$0.00000012');
    expect(formatCurrencyCompact('usd', 0.125)).toBe('0.12');
    expect(f.signedMoney(0.125)).toBe('+$0.12');
    expect(f.percent(0.125, 0)).toBe('12%');
    expect(f.signedPercent(0.005, 0)).toBe('0%');
  });

  it('writes infinities, huge amounts and negative zero in full', () => {
    const f = new PortfolioValueFormatter('usd', false);
    expect(formatCurrency('usd', 1e21)).toBe('$1,000,000,000,000,000,000,000.00');
    expect(formatCurrency('usd', Number.POSITIVE_INFINITY)).toBe('$inf');
    expect(formatCurrency('usd', Number.NEGATIVE_INFINITY)).toBe('$inf');
    expect(formatCurrency('usd', Number.NaN)).toBe('$NaN');
    expect(formatCurrencyCompact('usd', Number.POSITIVE_INFINITY)).toBe('infT');
    expect(formatCurrencyCompact('usd', 1e30)).toBe('1000000000000000000T');
    expect(f.percent(Number.POSITIVE_INFINITY, 2)).toBe('inf%');
    expect(f.quantity(1e21, 'none')).toBe('1,000,000,000,000,000,000,000');
    expect(f.quantity(Number.POSITIVE_INFINITY, 'none')).toBe('inf');
  });

  it('a value that prints as zero has no sign', () => {
    const f = new PortfolioValueFormatter('usd', false);
    expect(formatCurrencyCompact('usd', -0)).toBe('0');
    expect(formatCurrencyCompact('usd', -0.001)).toBe('0');
    expect(f.percent(-0, 2)).toBe('0.00%');
    expect(f.percent(-0.000_01, 2)).toBe('0.00%');
    expect(f.percent(-0.000_06, 2)).toBe('-0.01%');
    expect(f.quantity(-0.000_000_001, 'none')).toBe('0');
    expect(f.quantity(-0.5, 'none')).toBe('-0.5');
    expect(formatCurrency('usd', -0.004)).toBe('$0.00');
  });

  it('a compact amount never reaches a thousand of its unit', () => {
    expect(formatCurrencyCompact('usd', 999_999)).toBe('1M');
    expect(formatCurrencyCompact('usd', 999_994)).toBe('999.99K');
    expect(formatCurrencyCompact('usd', 999_995_000)).toBe('1B');
    expect(formatCurrencyCompact('usd', 999.999)).toBe('1K');
    expect(formatCurrencyCompact('usd', -999_999)).toBe('-1M');
    expect(formatCurrencyCompact('usd', 2_500_000_000_000)).toBe('2.5T');
  });

  it('rounds a tie by the decimal value, to the even cent', () => {
    // Each is stored a hair off the tie; rounding the double gave $1.01, $2.67 and $1.00.
    expect(formatCurrency('usd', 1.015)).toBe('$1.02');
    expect(formatCurrency('usd', 2.675)).toBe('$2.68');
    expect(formatCurrency('usd', 1.005)).toBe('$1.00');
    expect(formatCurrency('usd', 1_234.565)).toBe('$1,234.56');
    expect(formatCurrency('usd', 1_234.575)).toBe('$1,234.58');
    expect(formatCurrencyPrice('usd', 0.123_456_785)).toBe('$0.12345678');
  });
});
