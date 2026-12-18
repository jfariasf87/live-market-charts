// Ported from DegenView src/model/paper/format.rs (GPL-3.0-only).
// Presentation of paper-trading values: labels for the enums, the number formats, and the
// colour rules. The engine keeps full precision; only what the screens show is rounded here.

import type { EpochMs } from '@md/protocol/base';
import {
  PaperCurrency,
  type PaperInstrument,
  type PaperOrderRole,
  type PaperOrderSide,
  type PaperOrderType,
} from '@md/protocol/paper';
import {
  civilFromDays,
  divEuclid,
  fixed,
  groupThousands,
  printsNonZero,
  remEuclid,
  roundedText,
  unsignedZero,
} from '../../format/index.ts';
import { decimalPlaces } from '../engine/index.ts';
import type { PaperOrderEventKind, PaperPositionSide } from '../types/index.ts';

export { decimalPlaces };

/** Every currency a paper account can be denominated in, in protocol order (`PaperCurrency::ALL`). */
export const PAPER_CURRENCIES: readonly PaperCurrency[] = PaperCurrency.options;

/** How a status or event badge is toned (`BadgeTone`). */
export type BadgeTone = 'good' | 'warning' | 'bad' | 'neutral';

/** Direction tone for a profit-and-loss figure (`PnlTone`). */
export type PnlTone = 'profit' | 'loss' | 'flat';

/** Health level for an account's margin buffer (`BufferLevel`). */
export type BufferLevel = 'normal' | 'thin' | 'critical';

// MARK: Labels and badges

export function orderSideLabel(side: PaperOrderSide): string {
  switch (side) {
    case 'buy':
      return 'Buy';
    case 'sell':
      return 'Sell';
  }
}

export function orderSideBadgeText(side: PaperOrderSide): string {
  switch (side) {
    case 'buy':
      return 'BUY';
    case 'sell':
      return 'SELL';
  }
}

export function isBuySide(side: PaperOrderSide): boolean {
  return side === 'buy';
}

export function positionSideLabel(side: PaperPositionSide): string {
  switch (side) {
    case 'long':
      return 'Long';
    case 'short':
      return 'Short';
  }
}

export function positionSideBadgeText(side: PaperPositionSide): string {
  switch (side) {
    case 'long':
      return 'LONG';
    case 'short':
      return 'SHORT';
  }
}

export function isLongPosition(side: PaperPositionSide): boolean {
  return side === 'long';
}

export function orderTypeLabel(type: PaperOrderType): string {
  switch (type) {
    case 'market':
      return 'Market';
    case 'limit':
      return 'Limit';
    case 'stop':
      return 'Stop';
    case 'stop_limit':
      return 'Stop Limit';
  }
}

export function orderTypeBadgeText(type: PaperOrderType): string {
  switch (type) {
    case 'market':
      return 'MKT';
    case 'limit':
      return 'LMT';
    case 'stop':
      return 'STP';
    case 'stop_limit':
      return 'STP LMT';
  }
}

export function orderRoleBadgeText(role: PaperOrderRole): string {
  switch (role) {
    case 'entry':
      return 'ENTRY';
    case 'take_profit':
      return 'TP';
    case 'stop_loss':
      return 'SL';
  }
}

export function orderEventKindLabel(kind: PaperOrderEventKind): string {
  switch (kind) {
    case 'placed':
      return 'Placed';
    case 'accepted':
      return 'Accepted';
    case 'partially_filled':
      return 'Partial fill';
    case 'filled':
      return 'Filled';
    case 'modified':
      return 'Modified';
    case 'canceled':
      return 'Canceled';
    case 'rejected':
      return 'Rejected';
    case 'expired':
      return 'Expired';
  }
}

export function orderEventKindTone(kind: PaperOrderEventKind): BadgeTone {
  switch (kind) {
    case 'filled':
      return 'good';
    case 'partially_filled':
    case 'modified':
      return 'warning';
    case 'rejected':
      return 'bad';
    case 'placed':
    case 'accepted':
    case 'canceled':
    case 'expired':
      return 'neutral';
  }
}

export function currencyCode(currency: PaperCurrency): string {
  switch (currency) {
    case 'usd':
      return 'USD';
    case 'eur':
      return 'EUR';
    case 'gbp':
      return 'GBP';
    case 'jpy':
      return 'JPY';
    case 'usdt':
      return 'USDT';
    case 'usdc':
      return 'USDC';
  }
}

function currencyPrefix(currency: PaperCurrency): string {
  switch (currency) {
    case 'usd':
      return '$';
    case 'eur':
      return '€';
    case 'gbp':
      return '£';
    case 'jpy':
      return '¥';
    case 'usdt':
      return 'USDT ';
    case 'usdc':
      return 'USDC ';
  }
}

function currencyFractionDigits(currency: PaperCurrency): number {
  return currency === 'jpy' ? 0 : 2;
}

// MARK: Number formats

/** `magnitude` to between 0 and `max` fraction digits, grouped, trailing zeros dropped. */
function grouped(magnitude: number, max: number): string {
  let text = roundedText(magnitude, max, 'nearest_even');
  const dot = text.indexOf('.');
  if (dot !== -1) {
    let end = text.length;
    while (end > dot && text.charAt(end - 1) === '0') {
      end -= 1;
    }
    if (end > 0 && text.charAt(end - 1) === '.') {
      end -= 1;
    }
    text = text.slice(0, end);
  }
  return groupThousands(text);
}

/**
 * `$1,234.50`, to the currency's cents. A tie goes to the even cent, judged on the decimal value:
 * 1.015 is `$1.02`, where DegenView rounds the double (a hair under) to `$1.01`.
 */
export function money(value: number, currency: PaperCurrency): string {
  const digits = currencyFractionDigits(currency);
  const text = groupThousands(roundedText(Math.abs(value), digits, 'nearest_even'));
  const roundsToZero = !printsNonZero(text);
  const sign = value < 0 && !roundsToZero ? '-' : '';
  return `${sign}${currencyPrefix(currency)}${text}`;
}

/** `+$12.00` for a gain; a loss keeps its minus; zero has no sign. */
export function signedMoney(value: number, currency: PaperCurrency): string {
  const text = money(value, currency);
  if (value > 0 && printsNonZero(text)) {
    return `+${text}`;
  }
  return text;
}

/**
 * A ratio as a percentage with two decimals: `0.23349` → `"23.35%"`. One that prints as zero has
 * no sign (`0.00%`, never `-0.00%`).
 */
export function percent(ratio: number): string {
  return `${unsignedZero(fixed(ratio * 100, 2))}%`;
}

/** Like `percent`, with a leading `+` for gains. */
export function signedPercent(ratio: number): string {
  const text = percent(ratio);
  if (ratio > 0 && printsNonZero(text)) {
    return `+${text}`;
  }
  return text;
}

function decimal(value: number, increment: number): string {
  const digits = Math.min(decimalPlaces(increment), 16);
  const text = grouped(Math.abs(value), digits);
  const roundsToZero = !printsNonZero(text);
  const sign = value < 0 && !roundsToZero ? '-' : '';
  return `${sign}${text}`;
}

/** A price at the instrument's tick size. */
export function price(value: number, instrument: PaperInstrument): string {
  return decimal(value, instrument.tickSize);
}

/** A quantity at the instrument's quantity step. */
export function quantity(value: number, instrument: PaperInstrument): string {
  return decimal(value, instrument.quantityIncrement);
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** `"Oct 9, 14:03:07"` in the viewer's time zone. */
export function timestamp(epochMs: EpochMs, utcOffsetSecs: number): string {
  const seconds = divEuclid(epochMs, 1_000) + utcOffsetSecs;
  const [, month, day] = civilFromDays(divEuclid(seconds, 86_400));
  const rest = remEuclid(seconds, 86_400);
  const hours = String(Math.floor(rest / 3_600)).padStart(2, '0');
  const minutes = String(Math.floor((rest % 3_600) / 60)).padStart(2, '0');
  const secs = String(rest % 60).padStart(2, '0');
  return `${MONTHS[month - 1] ?? 'Jan'} ${day}, ${hours}:${minutes}:${secs}`;
}

// MARK: Colour rules

/** Green above zero, red below, quiet at zero. */
export function pnlTone(value: number): PnlTone {
  if (value > 0) {
    return 'profit';
  }
  if (value < 0) {
    return 'loss';
  }
  return 'flat';
}

/**
 * Margin buffer is available funds over equity: plenty is quiet, thin is orange, nearly out
 * is red.
 */
export function marginBufferLevel(ratio: number): BufferLevel {
  if (ratio < 0.1) {
    return 'critical';
  }
  if (ratio < 0.25) {
    return 'thin';
  }
  return 'normal';
}
