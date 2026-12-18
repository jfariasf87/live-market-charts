// Ported from DegenView src/model/alert/message.rs (GPL-3.0-only).
// Expands TradingView-style `{{placeholder}}` tokens in price-alert messages.

import {
  ALERT_MESSAGE_PLACEHOLDERS,
  type AlertCandle,
  DEFAULT_PRICE_ALERT_MESSAGE,
} from '@md/protocol/alert';
import { type EpochMs, type MarketRef, SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import { civilFromDays, divEuclid, fixed, remEuclid } from '../../format/index.ts';
import { apiSymbol } from '../../market/instrument/index.ts';

export { ALERT_MESSAGE_PLACEHOLDERS, DEFAULT_PRICE_ALERT_MESSAGE };

/**
 * Values known when an alert triggers. Anything the trigger did not carry stays `undefined`,
 * and its placeholder is left in the text instead of being invented.
 */
export interface AlertMessageContext {
  readonly ticker?: string;
  readonly exchange?: string;
  /** TradingView-style: `1`, `60`, `D`. See `tradingViewInterval`. */
  readonly interval?: string;
  readonly open?: number;
  readonly high?: number;
  readonly low?: number;
  readonly close?: number;
  readonly volume?: number;
  /** Bar open time, epoch ms. */
  readonly timeMs?: EpochMs;
  /** When the message is rendered, epoch ms. */
  readonly nowMs: EpochMs;
}

/**
 * The one `{{name}}` renderer (`message.rs`'s `render`), which alert messages and webhook bodies
 * share: one left-to-right pass over exact tokens, `lookup` naming each token's value. Substituted
 * values are never scanned again, a name `lookup` does not know (`undefined`) or an unclosed `{{`
 * stays as written, and the text around a token is untouched. `escapeValue`, when given, is applied to
 * each substituted value and never to the template's own text: a JSON body escapes its values.
 */
export function renderPlaceholders(
  template: string,
  lookup: (name: string) => string | undefined,
  escapeValue?: (value: string) => string,
): string {
  let output = '';
  let rest = template;
  while (true) {
    const start = rest.indexOf('{{');
    if (start === -1) break;
    output += rest.slice(0, start);
    const after = rest.slice(start + 2);
    const end = after.indexOf('}}');
    if (end !== -1) {
      const value = lookup(after.slice(0, end));
      if (value !== undefined) {
        output += escapeValue === undefined ? value : escapeValue(value);
        rest = after.slice(end + 2);
        continue;
      }
    }
    // Not a token we know: keep one brace and look again from the next, so `{{{{close}}`
    // still finds the real token.
    output += '{';
    rest = rest.slice(start + 1);
  }
  output += rest;
  return output;
}

/** An alert's message with its trigger's values in place of `ALERT_MESSAGE_PLACEHOLDERS`. */
export function renderAlertMessage(template: string, context: AlertMessageContext): string {
  return renderPlaceholders(template, (name) => placeholderValue(name, context));
}

function placeholderValue(name: string, context: AlertMessageContext): string | undefined {
  switch (name) {
    case 'ticker':
      return context.ticker;
    case 'exchange':
      return context.exchange;
    case 'interval':
      return context.interval;
    case 'open':
      return context.open !== undefined ? formatMessageNumber(context.open) : undefined;
    case 'high':
      return context.high !== undefined ? formatMessageNumber(context.high) : undefined;
    case 'low':
      return context.low !== undefined ? formatMessageNumber(context.low) : undefined;
    case 'close':
      return context.close !== undefined ? formatMessageNumber(context.close) : undefined;
    case 'volume':
      return context.volume !== undefined ? formatMessageNumber(context.volume) : undefined;
    case 'time':
      return context.timeMs !== undefined ? formatMessageTimestamp(context.timeMs) : undefined;
    case 'timenow':
      return formatMessageTimestamp(context.nowMs);
    default:
      return undefined;
  }
}

function trimDecimalZeros(text: string): string {
  if (!text.includes('.')) return text;
  let end = text.length;
  while (end > 0 && text[end - 1] === '0') {
    end -= 1;
  }
  if (end > 0 && text[end - 1] === '.') {
    end -= 1;
  }
  return text.slice(0, end);
}

function expandPositiveExponent(shortest: string): string {
  const eIndex = shortest.search(/[eE]/);
  const mantissa = shortest.slice(0, eIndex);
  const exp = Number.parseInt(shortest.slice(eIndex + 1), 10);
  const negative = mantissa.startsWith('-');
  const unsigned = negative ? mantissa.slice(1) : mantissa;
  const dot = unsigned.indexOf('.');
  const digits = dot === -1 ? unsigned : unsigned.slice(0, dot) + unsigned.slice(dot + 1);
  const fracLen = dot === -1 ? 0 : unsigned.length - dot - 1;
  const sign = negative ? '-' : '';
  if (exp >= fracLen) {
    return `${sign}${digits}${'0'.repeat(exp - fracLen)}`;
  }
  const split = digits.length - (fracLen - exp);
  return `${sign}${digits.slice(0, split)}.${digits.slice(split)}`;
}

/**
 * Plain decimal digits, no grouping, no exponent: `100000.5`, `0.00000278`. Up to twelve
 * fraction digits, trailing zeros trimmed; a non-finite value renders as nothing.
 */
export function formatMessageNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return '';
  }
  if (value === 0) {
    return '0';
  }
  const shortest = String(value);
  let text: string;
  if (/[eE]/.test(shortest)) {
    const eIndex = shortest.search(/[eE]/);
    const exp = Number.parseInt(shortest.slice(eIndex + 1), 10);
    text = exp >= 0 ? expandPositiveExponent(shortest) : fixed(value, 12);
  } else {
    const dot = shortest.indexOf('.');
    const fracDigits = dot === -1 ? 0 : shortest.length - dot - 1;
    text = fracDigits <= 12 ? shortest : fixed(value, 12);
  }
  text = trimDecimalZeros(text);
  return text === '-0' ? '0' : text;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return n < 0 ? `-${String(-n).padStart(4, '0')}` : String(n).padStart(4, '0');
}

/** ISO 8601 in UTC, like TradingView's `{{time}}`: `2024-05-01T13:45:30Z`. */
export function formatMessageTimestamp(epochMs: number): string {
  const seconds = divEuclid(epochMs, 1_000);
  const [year, month, day] = civilFromDays(divEuclid(seconds, 86_400));
  const rest = remEuclid(seconds, 86_400);
  const hours = Math.trunc(rest / 3_600);
  const minutes = Math.trunc((rest % 3_600) / 60);
  const secs = rest % 60;
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}T${pad2(hours)}:${pad2(minutes)}:${pad2(secs)}Z`;
}

/**
 * Maps DegenView and protocol interval names (`1m`, `1h`, `1d`/`1D`, `1w`/`1W`, `1M`)
 * to TradingView's (`1`, `60`, `D`, `W`, `M`). Unknown names pass through unchanged.
 */
export function tradingViewInterval(interval: string): string {
  switch (interval) {
    case '1d':
    case '1D':
      return 'D';
    case '1w':
    case '1W':
      return 'W';
    case '1M':
      return 'M';
    case '3M':
      return '3M';
    case '1Y':
      return '12M';
    default:
      break;
  }
  if (interval.length < 2) {
    return interval;
  }
  const digits = interval.slice(0, -1);
  const unit = interval.slice(-1);
  if (!/^\d+$/.test(digits)) {
    return interval;
  }
  const count = Number.parseInt(digits, 10);
  switch (unit) {
    case 'm':
      return String(count);
    case 'h':
      return String(count * 60);
    case 'd':
    case 'D':
      return `${count}D`;
    case 'w':
    case 'W':
      return `${count}W`;
    default:
      return interval;
  }
}

// MARK: Price-alert webhooks

/** What an alert with a webhook but no message of its own posts: an empty message counts as none. */
export function webhookTemplate(message: string | undefined | null): string {
  return message !== undefined && message !== null && message.length > 0
    ? message
    : DEFAULT_PRICE_ALERT_MESSAGE;
}

/** Minimum shape needed to build a message context for a price alert event or firing. */
export interface PriceAlertMessageEvent {
  readonly market: MarketRef;
  readonly candle?: AlertCandle;
}

/**
 * The placeholder values for a trigger. The candle supplies open/high/low/close/volume/time/
 * interval, so `{{close}}` is the bar's close and not the (possibly intrabar) value that
 * crossed the target; a catch-up event has no candle and leaves those placeholders in place.
 */
export function contextForPriceEvent(
  event: PriceAlertMessageEvent,
  nowMs: EpochMs,
): AlertMessageContext {
  const { candle } = event;
  return {
    ticker: apiSymbol(event.market),
    exchange: SOURCE_DISPLAY_NAMES[event.market.source],
    ...(candle !== undefined
      ? {
          interval: tradingViewInterval(candle.timeframe),
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
          volume: candle.volume,
          timeMs: candle.openTime,
        }
      : {}),
    nowMs,
  };
}

/** The rendered message body for a price alert trigger. */
export function renderForPriceEvent(
  message: string | undefined | null,
  event: PriceAlertMessageEvent,
  nowMs: EpochMs,
): string {
  return renderAlertMessage(webhookTemplate(message), contextForPriceEvent(event, nowMs));
}
