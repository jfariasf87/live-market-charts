// Ported from DegenView src/model/paper/ticket.rs (GPL-3.0-only).
// Everything the order ticket needs to know about what is typed into it: parsed values, the
// figures in the summary and which fields are wrong. Kept out of the view so it can be tested.
//
// The margin and tick rules mirror `paper/engine` (`fundsNeeded`, `validateStep`): margin is
// charged only for the part of an order that adds exposure, and quantities and prices must sit on
// the instrument's increments. The engine stays the authority; this only warns before submitting.

import type { EntityId } from '@md/protocol/base';
import type {
  PaperCommission,
  PaperInstrument,
  PaperOrderSide,
  PaperOrderType,
  PaperTimeInForce,
} from '@md/protocol/paper';
import { roundToIncrement } from '../../format/index.ts';
import { baseAsset } from '../../market/instrument/index.ts';
import { isAligned } from '../engine/index.ts';
import { price as formatPaperPrice, quantity as formatPaperQuantity } from '../format/index.ts';
import { type EngineOrderRequest, type ProtocolOrderRequest, plainNumber } from '../types/index.ts';

export { isAligned };

export const TICKET_FIELDS = [
  'quantity',
  'limitPrice',
  'stopPrice',
  'takeProfit',
  'stopLoss',
] as const;

export type TicketField = (typeof TICKET_FIELDS)[number];

export type TicketIssues = Partial<Record<TicketField, string>>;

// MARK: Typed numbers

const STRIP_CHARS = /[\s'\u2019]/gu;
const ASCII_DIGITS = /^[0-9]+$/;
const PLAIN_NUMBER_BODY = /^[0-9.]+$/;

function countOccurrences(text: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charAt(i) === ch) {
      count += 1;
    }
  }
  return count;
}

function digitsAfterLast(text: string, separator: string): number {
  const index = text.lastIndexOf(separator);
  if (index === -1) {
    return 0;
  }
  return [...text.slice(index + separator.length)].length;
}

/** `"1,234"` groups; `"0,500"` and `",500"` do not. */
function hasLeadingGroupDigits(text: string, separator: string): boolean {
  const index = text.indexOf(separator);
  if (index === -1) {
    return false;
  }
  const head = text.slice(0, index);
  return head.length >= 1 && head.length <= 3 && !head.startsWith('0') && ASCII_DIGITS.test(head);
}

function normalize(text: string, commaLocale: boolean): string {
  const commas = countOccurrences(text, ',');
  const dots = countOccurrences(text, '.');
  if (commas === 0 && dots === 0) {
    return text;
  }
  if (commas === 0 && dots === 1) {
    if (commaLocale && digitsAfterLast(text, '.') === 3 && hasLeadingGroupDigits(text, '.')) {
      return text.replaceAll('.', '');
    }
    return text;
  }
  if (commas === 1 && dots === 0) {
    if (!commaLocale && digitsAfterLast(text, ',') === 3 && hasLeadingGroupDigits(text, ',')) {
      return text.replaceAll(',', '');
    }
    return text.replaceAll(',', '.');
  }
  if (dots === 0) {
    return text.replaceAll(',', '');
  }
  if (commas === 0) {
    return text.replaceAll('.', '');
  }
  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  if (lastComma > lastDot) {
    return text.replaceAll('.', '').replaceAll(',', '.');
  }
  return text.replaceAll(',', '');
}

function isPlainNumber(text: string): boolean {
  const body = text.startsWith('-') ? text.slice(1) : text;
  return (
    body.length > 0 &&
    countOccurrences(body, '.') <= 1 &&
    /[0-9]/.test(body) &&
    PLAIN_NUMBER_BODY.test(body)
  );
}

/**
 * Reads a number the way a person types it, in either separator convention (`parse_decimal`).
 *
 * Spaces and apostrophes are dropped. A lone `,` or `.` is a decimal point, unless the other
 * separator is this locale's decimal and exactly three digits follow it (`"1.234"` in a comma
 * locale, `"1,234"` otherwise, is a thousands group). With both present the last one is the
 * decimal point. `"0,500"` and `",500"` are fractions: a leading zero is never a group.
 */
export function parseDecimal(text: string, commaLocale: boolean): number | undefined {
  const cleaned = text.replace(STRIP_CHARS, '');
  if (cleaned.length === 0) {
    return undefined;
  }
  const normalized = normalize(cleaned, commaLocale);
  if (!isPlainNumber(normalized)) {
    return undefined;
  }
  const padded = normalized.startsWith('.')
    ? `0${normalized}`
    : normalized.startsWith('-.')
      ? `-0${normalized.slice(1)}`
      : normalized;
  const value = Number(padded);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * A value as it should sit in an input field: the locale's decimal separator, no grouping, so
 * `parseDecimal` reads it back unchanged (`decimal_text`).
 */
export function decimalText(value: number, commaLocale: boolean): string {
  const text = plainNumber(value);
  return commaLocale ? text.replace('.', ',') : text;
}

// MARK: Increments

/**
 * `value` rounded down to a multiple of `increment`, worked in exact decimals: 0.3 on a step of
 * 0.1 stays 0.3, where `0.3 / 0.1` is 2.9999999999999996 and DegenView nudges it over.
 */
export function roundedDown(value: number, increment: number): number {
  return roundToIncrement(value, increment, 'toward_zero');
}

/** A price rounded to the nearest tick (`rounded_to_tick`). */
export function roundedToTick(value: number, instrument: PaperInstrument): number {
  return roundedToIncrement(value, instrument.tickSize);
}

/**
 * `value` rounded to the nearest multiple of `tick`, a tie going away from zero, worked in exact
 * decimals; a tick that is not positive leaves it alone (`rounded_to_increment`).
 */
export function roundedToIncrement(value: number, tick: number): number {
  return roundToIncrement(value, tick, 'nearest_away');
}

/**
 * The asset being traded: `BTC` for `BTCUSDT`, `BTC-USD` or a DEX pair named `BTC/USDT`. A
 * symbol that names no pair is the asset itself (`base_symbol`).
 */
export function baseSymbol(instrument: PaperInstrument): string {
  const slash = instrument.name.indexOf('/');
  if (slash > 0) {
    return instrument.name.slice(0, slash).toUpperCase();
  }
  return baseAsset(instrument.market.source, instrument.symbol);
}

/**
 * Whole-unit instruments (stocks) start at one share; fractional ones start empty, where a
 * default of `"1"` would be a full coin (`initial_quantity_text`).
 */
export function initialQuantityText(instrument: PaperInstrument): string {
  return instrument.quantityIncrement >= 1 ? '1' : '';
}

// MARK: Draft

export type TicketDraft = {
  // Market context
  readonly instrument: PaperInstrument;
  readonly bid?: number | undefined;
  readonly ask?: number | undefined;
  readonly last?: number | undefined;
  readonly availableFunds?: number | undefined;
  readonly leverage: number;
  readonly commission: PaperCommission;
  /** The open position in this instrument: positive long, negative short, zero none. */
  readonly existingSignedQuantity: number;
  /** Whether the viewer writes decimals with a comma. */
  readonly commaLocale: boolean;

  // What is typed
  readonly side: PaperOrderSide;
  readonly type: PaperOrderType;
  readonly timeInForce: PaperTimeInForce;
  readonly quantityText: string;
  readonly limitPriceText: string;
  readonly stopPriceText: string;
  readonly takeProfitText: string;
  readonly stopLossText: string;
};

/** Creates a blank ticket draft for `instrument` (`TicketDraft::new`). */
export function createTicketDraft(instrument: PaperInstrument): TicketDraft {
  return {
    instrument,
    bid: undefined,
    ask: undefined,
    last: undefined,
    availableFunds: undefined,
    leverage: 1,
    commission: { kind: 'none' },
    existingSignedQuantity: 0,
    commaLocale: false,
    side: 'buy',
    type: 'market',
    timeInForce: 'good_til_canceled',
    quantityText: '',
    limitPriceText: '',
    stopPriceText: '',
    takeProfitText: '',
    stopLossText: '',
  };
}

/**
 * A fresh ticket for `side`: the quantity default, and the reference price in both price
 * fields (rounded to a tick) so a limit or stop starts at the market (`TicketDraft::opening`).
 */
export function openTicketDraft(
  instrument: PaperInstrument,
  referencePrice: number | undefined,
  side: PaperOrderSide,
  commaLocale = false,
): TicketDraft {
  const base = createTicketDraft(instrument);
  const priceText =
    referencePrice !== undefined
      ? decimalText(roundedToTick(referencePrice, instrument), commaLocale)
      : '';
  return {
    ...base,
    commaLocale,
    side,
    quantityText: initialQuantityText(instrument),
    limitPriceText: priceText,
    stopPriceText: priceText,
  };
}

// MARK: Parsed values

export function ticketQuantity(draft: TicketDraft): number | undefined {
  return parseDecimal(draft.quantityText, draft.commaLocale);
}

export function ticketLimitPrice(draft: TicketDraft): number | undefined {
  return parseDecimal(draft.limitPriceText, draft.commaLocale);
}

export function ticketStopPrice(draft: TicketDraft): number | undefined {
  return parseDecimal(draft.stopPriceText, draft.commaLocale);
}

export function ticketTakeProfit(draft: TicketDraft): number | undefined {
  return parseDecimal(draft.takeProfitText, draft.commaLocale);
}

export function ticketStopLoss(draft: TicketDraft): number | undefined {
  return parseDecimal(draft.stopLossText, draft.commaLocale);
}

export function usesLimitPrice(type: PaperOrderType): boolean {
  return type === 'limit' || type === 'stop_limit';
}

export function usesStopPrice(type: PaperOrderType): boolean {
  return type === 'stop' || type === 'stop_limit';
}

// MARK: Pricing

/** What a market order would fill at: the ask to buy, the bid to sell, else the last trade. */
export function ticketMarketPrice(draft: TicketDraft): number | undefined {
  const book = draft.side === 'buy' ? draft.ask : draft.bid;
  return book ?? draft.last;
}

/** The price the order is valued at: its own limit or stop, else the market. */
export function ticketValuationPrice(draft: TicketDraft): number | undefined {
  switch (draft.type) {
    case 'market':
      return ticketMarketPrice(draft);
    case 'limit':
    case 'stop_limit':
      return ticketLimitPrice(draft);
    case 'stop':
      return ticketStopPrice(draft);
  }
}

export function ticketNotional(draft: TicketDraft): number | undefined {
  const qty = ticketQuantity(draft);
  const price = ticketValuationPrice(draft);
  if (qty === undefined || price === undefined) {
    return undefined;
  }
  return qty * price * draft.instrument.contractMultiplier;
}

/** The part of this order that closes the opposite open position. */
export function ticketReducibleQuantity(draft: TicketDraft): number {
  const existing = draft.existingSignedQuantity;
  const reduces = (existing > 0 && draft.side === 'sell') || (existing < 0 && draft.side === 'buy');
  return reduces ? Math.abs(existing) : 0;
}

export function ticketRequiredMargin(draft: TicketDraft): number | undefined {
  const qty = ticketQuantity(draft);
  const price = ticketValuationPrice(draft);
  if (qty === undefined || price === undefined) {
    return undefined;
  }
  const exposure = Math.max(0, qty - ticketReducibleQuantity(draft));
  return (exposure * price * draft.instrument.contractMultiplier) / Math.max(draft.leverage, 1);
}

export function ticketEstimatedFee(draft: TicketDraft): number | undefined {
  const qty = ticketQuantity(draft);
  const price = ticketValuationPrice(draft);
  if (qty === undefined || price === undefined) {
    return undefined;
  }
  switch (draft.commission.kind) {
    case 'none':
      return undefined;
    case 'fixed_per_order':
      return draft.commission.value;
    case 'percentage':
      return (qty * price * draft.instrument.contractMultiplier * draft.commission.value) / 100;
    case 'per_contract':
      return qty * draft.commission.value;
  }
}

export function ticketExceedsFunds(draft: TicketDraft): boolean {
  const required = ticketRequiredMargin(draft);
  if (required === undefined || draft.availableFunds === undefined) {
    return false;
  }
  return required > draft.availableFunds;
}

/** How much margin is missing, when the order needs more than the account has free. */
export function ticketShortfall(draft: TicketDraft): number | undefined {
  if (!ticketExceedsFunds(draft)) {
    return undefined;
  }
  const required = ticketRequiredMargin(draft);
  if (required === undefined || draft.availableFunds === undefined) {
    return undefined;
  }
  return required - draft.availableFunds;
}

// MARK: Validation

function priceIssue(
  draft: TicketDraft,
  text: string,
  value: number | undefined,
): string | undefined {
  if (text.trim().length === 0) {
    return undefined;
  }
  if (value === undefined) {
    return 'Enter a number.';
  }
  if (value <= 0) {
    return 'Must be greater than zero.';
  }
  if (!isAligned(value, draft.instrument.tickSize)) {
    return `Must be a multiple of ${formatPaperPrice(draft.instrument.tickSize, draft.instrument)}.`;
  }
  return undefined;
}

/** A take profit sits beyond the entry in the trade's favour; a stop loss sits behind it. */
function protectionIssue(
  draft: TicketDraft,
  text: string,
  value: number | undefined,
  isTakeProfit: boolean,
): string | undefined {
  const baseIssue = priceIssue(draft, text, value);
  if (baseIssue !== undefined) {
    return baseIssue;
  }
  const entry = ticketValuationPrice(draft);
  if (value === undefined || entry === undefined) {
    return undefined;
  }
  const above = (draft.side === 'buy') === isTakeProfit;
  const shown = formatPaperPrice(entry, draft.instrument);
  if (above && value <= entry) {
    return `Must be above ${shown}.`;
  }
  if (!above && value >= entry) {
    return `Must be below ${shown}.`;
  }
  return undefined;
}

/**
 * Fields that hold something wrong. A field left empty is not an issue, so a fresh ticket
 * does not open covered in red (`TicketDraft::issues`).
 */
export function ticketIssues(draft: TicketDraft): TicketIssues {
  const result: { [K in TicketField]?: string } = {};
  if (draft.quantityText.trim().length > 0) {
    const { instrument } = draft;
    const qty = ticketQuantity(draft);
    let issue: string | undefined;
    if (qty === undefined) {
      issue = 'Enter a number.';
    } else if (qty <= 0) {
      issue = 'Must be greater than zero.';
    } else if (qty < instrument.minimumQuantity) {
      issue = `Minimum is ${formatPaperQuantity(instrument.minimumQuantity, instrument)}.`;
    } else if (!isAligned(qty, instrument.quantityIncrement)) {
      issue = `Must be a multiple of ${formatPaperQuantity(instrument.quantityIncrement, instrument)}.`;
    }
    if (issue !== undefined) {
      result.quantity = issue;
    }
  }
  if (usesLimitPrice(draft.type)) {
    const issue = priceIssue(draft, draft.limitPriceText, ticketLimitPrice(draft));
    if (issue !== undefined) {
      result.limitPrice = issue;
    }
  }
  if (usesStopPrice(draft.type)) {
    const issue = priceIssue(draft, draft.stopPriceText, ticketStopPrice(draft));
    if (issue !== undefined) {
      result.stopPrice = issue;
    }
  }
  const tpIssue = protectionIssue(draft, draft.takeProfitText, ticketTakeProfit(draft), true);
  if (tpIssue !== undefined) {
    result.takeProfit = tpIssue;
  }
  const slIssue = protectionIssue(draft, draft.stopLossText, ticketStopLoss(draft), false);
  if (slIssue !== undefined) {
    result.stopLoss = slIssue;
  }
  return result;
}

// MARK: Actions

/**
 * The quantity that would use `fraction` (`0..1`) of the available funds at the valuation
 * price, rounded down to the instrument's increment. `undefined` when funds, price or minimum
 * size rule it out (`quantity_for_funds_fraction`).
 */
export function quantityForFundsFraction(draft: TicketDraft, fraction: number): number | undefined {
  const funds = draft.availableFunds;
  if (funds === undefined || !Number.isFinite(funds) || funds <= 0) {
    return undefined;
  }
  if (Number.isNaN(fraction) || fraction <= 0) {
    return undefined;
  }
  const price = ticketValuationPrice(draft) ?? ticketMarketPrice(draft);
  if (price === undefined || !Number.isFinite(price) || price <= 0) {
    return undefined;
  }
  const raw =
    (funds * Math.min(fraction, 1) * Math.max(draft.leverage, 1)) /
    (price * draft.instrument.contractMultiplier);
  const rounded = roundedDown(raw, draft.instrument.quantityIncrement);
  return rounded >= draft.instrument.minimumQuantity && rounded > 0 ? rounded : undefined;
}

/** Builds an `EngineOrderRequest` from the draft, carrying only prices the order type uses. */
export function toEngineRequest(
  draft: TicketDraft,
  accountId: EntityId,
): EngineOrderRequest | undefined {
  const qty = ticketQuantity(draft);
  if (qty === undefined) {
    return undefined;
  }
  return {
    accountId,
    instrument: draft.instrument,
    side: draft.side,
    type: draft.type,
    quantity: qty,
    limitPrice: usesLimitPrice(draft.type) ? ticketLimitPrice(draft) : undefined,
    stopPrice: usesStopPrice(draft.type) ? ticketStopPrice(draft) : undefined,
    timeInForce: draft.timeInForce,
    takeProfit: ticketTakeProfit(draft),
    stopLoss: ticketStopLoss(draft),
  };
}

/** Builds the `@md/protocol/paper` wire body for `POST /paper/accounts/:id/orders`. */
export function toProtocolRequest(draft: TicketDraft): ProtocolOrderRequest | undefined {
  const qty = ticketQuantity(draft);
  if (qty === undefined) {
    return undefined;
  }
  const limitPrice = usesLimitPrice(draft.type) ? ticketLimitPrice(draft) : undefined;
  const stopPrice = usesStopPrice(draft.type) ? ticketStopPrice(draft) : undefined;
  const takeProfit = ticketTakeProfit(draft);
  const stopLoss = ticketStopLoss(draft);
  return {
    market: draft.instrument.market,
    side: draft.side,
    type: draft.type,
    quantity: qty,
    ...(limitPrice !== undefined ? { limitPrice } : {}),
    ...(stopPrice !== undefined ? { stopPrice } : {}),
    timeInForce: draft.timeInForce,
    ...(takeProfit !== undefined ? { takeProfit } : {}),
    ...(stopLoss !== undefined ? { stopLoss } : {}),
  };
}
