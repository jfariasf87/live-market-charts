// Ported from DegenView src/model/portfolio/format.rs (GPL-3.0-only).
// How the portfolio screens write amounts: one reporting currency, one privacy switch.
// Amounts mask when privacy mode is on; percentages and a position's share (allocation,
// return) stay readable, matching the Holdings table.

import { PortfolioCurrency } from '@md/protocol/portfolio';
import {
  compact,
  fixed,
  groupThousands,
  printsNonZero,
  roundedText,
  unsignedZero,
} from '../../format/index.ts';

/** What an amount is masked with in privacy mode. */
export const MASK = '••••••••';

/** Real Unicode minus sign (U+2212) used by signed amounts, percentages and outflows. */
const MINUS_SIGN = '−';

/** Every currency a portfolio can report in: the protocol's list, in its order. */
export const PORTFOLIO_CURRENCIES: readonly PortfolioCurrency[] = PortfolioCurrency.options;

/** Green for gains, red for losses. */
export type Tone = 'gain' | 'loss';

/** Sign prefix for quantities (`none`, `plus`, `minus`). */
export type QuantitySign = 'none' | 'plus' | 'minus';

/**
 * `magnitude` with between `min` and `max` fraction digits (trailing zeros trimmed down to
 * `min`) and thousands separators.
 */
function grouped(magnitude: number, min: number, max: number): string {
  // A tie goes to the even digit, judged on the decimal value (docs/values.md, §5).
  let text = roundedText(magnitude, max, 'nearest_even');
  const dot = text.indexOf('.');
  if (dot !== -1) {
    const keep = dot + 1 + min;
    let end = text.length;
    while (end > keep && text.charAt(end - 1) === '0') {
      end -= 1;
    }
    if (end > 0 && text.charAt(end - 1) === '.') {
      end -= 1;
    }
    text = text.slice(0, end);
  }
  const splitDot = text.indexOf('.');
  if (splitDot !== -1) {
    const whole = text.slice(0, splitDot);
    const fraction = text.slice(splitDot + 1);
    return `${groupThousands(whole)}.${fraction}`;
  }
  return groupThousands(text);
}

/**
 * `"-"` for a value that would print as a negative number, `""` otherwise (a value that
 * rounds to zero carries no sign).
 */
function signFor(value: number, rendered: string): '' | '-' {
  return value < 0 && printsNonZero(rendered) ? '-' : '';
}

/** At most two decimals, trailing zeros dropped, no minus on a zero. */
function trimmed(value: number): string {
  const text = fixed(value, 2);
  if (!text.includes('.')) {
    return unsignedZero(text);
  }
  let end = text.length;
  while (end > 0 && text.charAt(end - 1) === '0') {
    end -= 1;
  }
  if (end > 0 && text.charAt(end - 1) === '.') {
    end -= 1;
  }
  return unsignedZero(text.slice(0, end));
}

/** ISO code for a `PortfolioCurrency`. */
export function currencyCode(currency: PortfolioCurrency): string {
  switch (currency) {
    case 'usd':
      return 'USD';
    case 'eur':
      return 'EUR';
    case 'gbp':
      return 'GBP';
    case 'jpy':
      return 'JPY';
    case 'chf':
      return 'CHF';
    case 'btc':
      return 'BTC';
  }
}

function symbolPrefix(currency: PortfolioCurrency): string {
  switch (currency) {
    case 'usd':
      return '$';
    case 'eur':
      return '€';
    case 'gbp':
      return '£';
    case 'jpy':
      return '¥';
    case 'chf':
      return 'CHF ';
    case 'btc':
      return 'BTC ';
  }
}

/** `$1,234.00`; yen has no fraction, bitcoin up to eight decimals. */
export function formatCurrency(currency: PortfolioCurrency, value: number): string {
  let min = 2;
  let max = 2;
  if (currency === 'jpy') {
    min = 0;
    max = 0;
  } else if (currency === 'btc') {
    min = 0;
    max = 8;
  }
  const body = grouped(Math.abs(value), min, max);
  return `${signFor(value, body)}${symbolPrefix(currency)}${body}`;
}

/**
 * A per-unit price. Same as `formatCurrency`, except under one unit it keeps up to eight
 * decimals, so a micro-cap token reads `$0.00002` rather than `$0.00`.
 */
export function formatCurrencyPrice(currency: PortfolioCurrency, value: number): string {
  if (currency === 'btc' || value === 0 || Math.abs(value) >= 1) {
    return formatCurrency(currency, value);
  }
  const body = grouped(Math.abs(value), 2, 8);
  return `${signFor(value, body)}${symbolPrefix(currency)}${body}`;
}

/**
 * Short form for chart axes: `135.84K`, in the unit the rounded number reaches (`999999` is `1M`,
 * where DegenView writes `1000K`). The currency is stated beside the chart.
 */
export function formatCurrencyCompact(currency: PortfolioCurrency, value: number): string {
  if (currency === 'btc') {
    return formatCurrency(currency, value);
  }
  return compact(value, trimmed);
}

export class PortfolioValueFormatter {
  readonly currency: PortfolioCurrency;
  readonly privacy: boolean;

  constructor(currency: PortfolioCurrency, privacy: boolean) {
    this.currency = currency;
    this.privacy = privacy;
  }

  private sensitive(text: string): string {
    return this.privacy ? MASK : text;
  }

  /** A currency amount, masked in privacy mode. */
  money(value: number): string {
    return this.sensitive(formatCurrency(this.currency, value));
  }

  /** A per-unit price (cost, quote), masked in privacy mode. */
  price(value: number): string {
    return this.sensitive(formatCurrencyPrice(this.currency, value));
  }

  /** `"+$1,234.00"` / `"−$12.00"`; zero carries no sign. */
  signedMoney(value: number): string {
    if (this.privacy) {
      return MASK;
    }
    const text = formatCurrency(this.currency, Math.abs(value));
    const roundsToZero = !printsNonZero(text);
    if (value > 0 && !roundsToZero) {
      return `+${text}`;
    }
    if (value < 0 && !roundsToZero) {
      return `${MINUS_SIGN}${text}`;
    }
    return text;
  }

  /** A fraction as a percentage: `0.1234` → `"12.34%"`. */
  percent(fraction: number, digits: number): string {
    return `${unsignedZero(fixed(fraction * 100, digits))}%`;
  }

  /** `"+12.34%"` / `"−3.10%"`. */
  signedPercent(fraction: number, digits: number): string {
    const text = this.percent(Math.abs(fraction), digits);
    const roundsToZero = !printsNonZero(text);
    if (fraction > 0 && !roundsToZero) {
      return `+${text}`;
    }
    if (fraction < 0 && !roundsToZero) {
      return `${MINUS_SIGN}${text}`;
    }
    return text;
  }

  /**
   * An asset quantity: grouped, at most eight decimals, no trailing zeros; masked in
   * privacy mode. `sign` marks inflows and outflows (`"+0.5"`, `"−0.2"`).
   */
  quantity(value: number, sign: QuantitySign = 'none'): string {
    if (this.privacy) {
      return MASK;
    }
    const body = grouped(Math.abs(value), 0, 8);
    const text = `${signFor(value, body)}${body}`;
    switch (sign) {
      case 'none':
        return text;
      case 'plus':
        return `+${text}`;
      case 'minus':
        return `${MINUS_SIGN}${text}`;
    }
  }

  /**
   * Gains and losses, never for zero or unknown, and never while values are hidden — the
   * color would give the sign away.
   */
  tone(value: number | null | undefined): Tone | undefined {
    if (this.privacy || value === null || value === undefined) {
      return undefined;
    }
    if (value > 0) return 'gain';
    if (value < 0) return 'loss';
    return undefined;
  }
}
