// Ported from DegenView src/model/alert/mod.rs (GPL-3.0-only).
// Pure helpers over @md/protocol/alert shapes: conditions, currency formatting, quotes and domain events.

import {
  type AlertCandle,
  type AlertCurrency,
  type AlertDelivery,
  type PriceAlert,
  type PriceAlertCondition,
  type PriceAlertFrequency,
  PriceAlert as PriceAlertSchema,
  type PriceAlertState,
} from '@md/protocol/alert';
import type { EntityId, EpochMs, MarketRef, Revision } from '@md/protocol/base';

import { fixed, groupThousands } from '../format/index.ts';

// MARK: Conditions

export function risesBy(
  percent: number,
  reference: number,
): Extract<PriceAlertCondition, { kind: 'rises_by' }> {
  return {
    kind: 'rises_by',
    percent,
    reference,
    level: reference * (1 + percent / 100),
  };
}

export function fallsBy(
  percent: number,
  reference: number,
): Extract<PriceAlertCondition, { kind: 'falls_by' }> {
  return {
    kind: 'falls_by',
    percent,
    reference,
    level: reference * (1 - percent / 100),
  };
}

export function conditionLevel(condition: PriceAlertCondition): number {
  return condition.level;
}

/** Whether the price has to climb to the level (rather than fall to it). */
export function conditionCrossesAbove(condition: PriceAlertCondition): boolean {
  return condition.kind === 'crossing_up' || condition.kind === 'rises_by';
}

/** Whether the price has to fall to the level. */
export function conditionCrossesBelow(condition: PriceAlertCondition): boolean {
  return condition.kind === 'crossing_down' || condition.kind === 'falls_by';
}

/**
 * Whether a price standing at `price` is on the side of `level` the alert has yet to cross from
 * — i.e. the alert is armed. For bidirectional `crossing`, any price not sitting right on `level`
 * is armed.
 */
export function isArmedAt(condition: PriceAlertCondition, price: number): boolean {
  if (condition.kind === 'crossing') {
    return price !== condition.level;
  }
  return conditionCrossesAbove(condition) ? price < condition.level : price > condition.level;
}

/**
 * Whether moving from `previous` to `current` crosses `condition.level` in the watched direction.
 * Touching `level` exactly counts as crossed.
 */
export function hasCrossed(
  condition: PriceAlertCondition,
  previous: number,
  current: number,
): boolean {
  const { level } = condition;
  if (condition.kind === 'crossing') {
    return (previous < level && current >= level) || (previous > level && current <= level);
  }
  return conditionCrossesAbove(condition)
    ? previous < level && current >= level
    : previous > level && current <= level;
}

export function sameCondition(a: PriceAlertCondition, b: PriceAlertCondition): boolean {
  if (a.kind !== b.kind || a.level !== b.level) return false;
  if (a.kind === 'rises_by' && b.kind === 'rises_by') {
    return a.percent === b.percent && a.reference === b.reference;
  }
  if (a.kind === 'falls_by' && b.kind === 'falls_by') {
    return a.percent === b.percent && a.reference === b.reference;
  }
  return true;
}

// MARK: Currency formatting

export const ALERT_CURRENCIES: readonly AlertCurrency[] = ['usd', 'eur', 'gbp', 'jpy', 'chf'];

const CURRENCY_CODES: Readonly<Record<AlertCurrency, string>> = {
  usd: 'USD',
  eur: 'EUR',
  gbp: 'GBP',
  jpy: 'JPY',
  chf: 'CHF',
};

const CURRENCY_DISPLAY_NAMES: Readonly<Record<AlertCurrency, string>> = {
  usd: 'US Dollar',
  eur: 'Euro',
  gbp: 'British Pound',
  jpy: 'Japanese Yen',
  chf: 'Swiss Franc',
};

const CURRENCY_SYMBOLS: Readonly<Record<AlertCurrency, string>> = {
  usd: '$',
  eur: '€',
  gbp: '£',
  jpy: '¥',
  chf: 'CHF ',
};

export function currencyCode(currency: AlertCurrency): string {
  return CURRENCY_CODES[currency];
}

/** The sign written before a typed price: "$", "€", "CHF". */
export function currencyGlyph(currency: AlertCurrency): string {
  return CURRENCY_SYMBOLS[currency].trimEnd();
}

export function currencyDisplayName(currency: AlertCurrency): string {
  return CURRENCY_DISPLAY_NAMES[currency];
}

const MAX_PRICE_DECIMALS = 12;

/** The `[minimum, maximum]` fraction digits for a price of this size. */
function fractionDigits(magnitude: number, wholeUnits: boolean): readonly [number, number] {
  if (wholeUnits && magnitude >= 1) {
    return [0, 0];
  }
  const floor = wholeUnits ? 0 : 2;
  if (magnitude >= 1_000) {
    return [Math.max(floor, 2), Math.max(floor, 2)];
  }
  if (magnitude >= 1) {
    return [floor, Math.max(floor, 4)];
  }
  if (magnitude === 0) {
    return [floor, floor];
  }
  let leadingZeros = 0;
  let scaled = magnitude;
  while (scaled < 0.1 && leadingZeros < MAX_PRICE_DECIMALS) {
    scaled *= 10;
    leadingZeros += 1;
  }
  return [floor, Math.max(floor, Math.min(MAX_PRICE_DECIMALS, leadingZeros + 4))];
}

function digitsText(currency: AlertCurrency, magnitude: number): string {
  const [min, max] = fractionDigits(magnitude, currency === 'jpy');
  let text = fixed(magnitude, max);
  const dot = text.indexOf('.');
  if (dot !== -1) {
    const keep = dot + 1 + min;
    let end = text.length;
    while (end > keep && text[end - 1] === '0') {
      end -= 1;
    }
    if (text[end - 1] === '.') {
      end -= 1;
    }
    text = text.slice(0, end);
  }
  return text;
}

/**
 * A price as an alert states it: `$67,432.19`, `$1.2346`, `$0.00000278`.
 * Precision follows magnitude; Yen has no fractional unit from one up.
 */
export function formatAlertPrice(currency: AlertCurrency, value: number): string {
  const text = digitsText(currency, Math.abs(value));
  const dot = text.indexOf('.');
  const whole = dot === -1 ? text : text.slice(0, dot);
  const fraction = dot === -1 ? '' : text.slice(dot);
  const sign = value < 0 ? '-' : '';
  return `${sign}${CURRENCY_SYMBOLS[currency]}${groupThousands(whole)}${fraction}`;
}

/**
 * The same digits as `formatAlertPrice`, with no symbol and no grouping: a plain number
 * a text field can hold and parse back (`70000.50`, `0.00000278`).
 */
export function plainAlertPrice(currency: AlertCurrency, value: number): string {
  const sign = value < 0 ? '-' : '';
  return `${sign}${digitsText(currency, Math.abs(value))}`;
}

// MARK: Row hydration (storage edge)

/**
 * A partial persisted row before missing fields from older schema versions take their defaults.
 * Protocol defaults: `armed: true`, `state: 'active'`, `frequency: 'once'`, `currency: 'usd'`,
 * `delivery: { push: false, webhookIds: [] }`, `revision: 0`, timestamps `0`.
 */
export interface RawPriceAlertRow {
  readonly id: EntityId;
  readonly revision?: Revision;
  readonly market: MarketRef;
  readonly symbol: string;
  readonly name?: string;
  readonly condition: PriceAlertCondition;
  readonly currency?: AlertCurrency;
  readonly frequency?: PriceAlertFrequency;
  readonly note?: string;
  readonly message?: string;
  readonly delivery?: AlertDelivery;
  readonly state?: PriceAlertState;
  readonly armed?: boolean;
  readonly lastTriggeredAt?: EpochMs;
  readonly createdAt?: EpochMs;
  readonly updatedAt?: EpochMs;
}

/** Fills absent optional/legacy fields on a stored price-alert row and validates against `@md/protocol/alert`. */
export function hydratePriceAlert(row: RawPriceAlertRow): PriceAlert {
  const candidate: PriceAlert = {
    id: row.id,
    revision: row.revision ?? 0,
    market: row.market,
    symbol: row.symbol,
    ...(row.name !== undefined ? { name: row.name } : {}),
    condition: row.condition,
    currency: row.currency ?? 'usd',
    frequency: row.frequency ?? 'once',
    ...(row.note !== undefined ? { note: row.note } : {}),
    ...(row.message !== undefined ? { message: row.message } : {}),
    delivery: row.delivery ?? { push: false, webhookIds: [] },
    state: row.state ?? 'active',
    armed: row.armed ?? true,
    ...(row.lastTriggeredAt !== undefined ? { lastTriggeredAt: row.lastTriggeredAt } : {}),
    createdAt: row.createdAt ?? 0,
    updatedAt: row.updatedAt ?? 0,
  };
  return PriceAlertSchema.parse(candidate);
}

// MARK: Quotes and domain events

/** A fresh price for one market, as the quote layer hands it to the engine. */
export interface MarketQuote {
  readonly market: MarketRef;
  readonly symbol: string;
  readonly name?: string;
  readonly price: number;
  readonly currency: AlertCurrency;
  readonly sourceTimestampMs: EpochMs;
  readonly receivedAtMs: EpochMs;
  readonly maximumAgeSecs: number;
  readonly fingerprint: string;
  readonly candle?: AlertCandle;
}

/** A quote older than its window must not trigger an alert. */
export function isQuoteFresh(quote: MarketQuote): boolean {
  return (quote.receivedAtMs - quote.sourceTimestampMs) / 1_000 <= quote.maximumAgeSecs;
}

/** Something that happened to an alert, published the moment the runtime learns of it. */
export type AlertDomainEvent = {
  readonly kind: 'price_alert_triggered';
  readonly eventId: EntityId;
  readonly atMs: EpochMs;
};

export function domainEventId(event: AlertDomainEvent): EntityId {
  return event.eventId;
}

export function domainEventOccurredAtMs(event: AlertDomainEvent): EpochMs {
  return event.atMs;
}
