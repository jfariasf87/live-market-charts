// Ported from DegenView src/model/alert/draft/mod.rs (GPL-3.0-only).
// Price alert draft state, validation, hints, summary, and conversion to protocol shapes.

import {
  type AlertCurrency,
  MAX_ALERT_MESSAGE_CHARS,
  MAX_ALERT_WEBHOOKS,
  type PriceAlert,
  type PriceAlertCondition,
  type PriceAlertCreate,
  type PriceAlertFrequency,
  type PriceAlertUpdate,
} from '@md/protocol/alert';
import {
  type EntityId,
  type EpochMs,
  type MarketRef,
  SOURCE_DISPLAY_NAMES,
} from '@md/protocol/base';
import type { Quote } from '@md/protocol/market';
import { fixed, parseDecimalText, plainNumber } from '../../format/index.ts';
import { apiSymbol } from '../../market/instrument/index.ts';
import { fallsBy, formatAlertPrice, isArmedAt, plainAlertPrice, risesBy } from '../index.ts';
import type { AlertMessageContext } from '../message/index.ts';

export const DIRECTIONS = ['above', 'below', 'crossing', 'rises', 'falls'] as const;
export type Direction = (typeof DIRECTIONS)[number];

export function directionTitle(direction: Direction): string {
  switch (direction) {
    case 'above':
      return 'Above';
    case 'below':
      return 'Below';
    case 'crossing':
      return 'Crossing';
    case 'rises':
      return 'Rises';
    case 'falls':
      return 'Falls';
  }
}

export function isPercentDirection(direction: Direction): boolean {
  return direction === 'rises' || direction === 'falls';
}

export function directionBlurb(direction: Direction): string {
  switch (direction) {
    case 'above':
      return 'Notify me when the price crosses above a level.';
    case 'below':
      return 'Notify me when the price crosses below a level.';
    case 'crossing':
      return 'Notify me when the price crosses a level in either direction.';
    case 'rises':
      return 'Notify me when the price climbs by a percentage from now.';
    case 'falls':
      return 'Notify me when the price drops by a percentage from now.';
  }
}

/** A quick target a few percent from the current price. */
export interface TargetOffset {
  readonly percent: number;
  readonly targetText: string;
}

/** "+5%" / "−5%". */
export function targetOffsetLabel(offset: TargetOffset): string {
  return `${offset.percent > 0 ? '+' : '−'}${Math.abs(offset.percent)}%`;
}

export type HintTone = 'warning' | 'neutral';

export interface TargetHint {
  readonly text: string;
  readonly tone: HintTone;
}

/** What the draft reads from the market's quote (DegenView's `WatchlistQuote`). */
export type DraftQuote = Pick<Quote, 'last' | 'freshness'>;

/** Market identity and display labels for a draft alert. */
export interface DraftMarketInfo {
  readonly market: MarketRef;
  readonly symbol: string;
  readonly name?: string;
}

export type DraftValidationIssueKind =
  | 'invalid_target'
  | 'invalid_percent'
  | 'percent_out_of_range'
  | 'missing_reference'
  | 'note_too_long'
  | 'message_too_long'
  | 'too_many_webhooks'
  | 'duplicate_webhook';

export interface DraftValidationIssue {
  readonly kind: DraftValidationIssueKind;
  readonly field: 'target' | 'percent' | 'reference' | 'note' | 'message' | 'webhookIds';
  readonly message: string;
}

export type DraftValidationResult =
  | { readonly ok: true; readonly value: PriceAlertCreate }
  | { readonly ok: false; readonly issues: readonly DraftValidationIssue[] };

function parsePositive(text: string): number | undefined {
  const value = parseDecimalText(text);
  return value !== undefined && value > 0 ? value : undefined;
}

/**
 * The live USD quote in `currency` (`rates` are USD → currency), or `undefined` while it is
 * stale, missing, or the rate is unknown.
 */
export function convertedPrice(
  quote: DraftQuote | undefined,
  currency: AlertCurrency,
  rates: Readonly<Partial<Record<AlertCurrency, number>>>,
): number | undefined {
  if (quote === undefined || quote.freshness !== 'live') {
    return undefined;
  }
  const usd = quote.last;
  if (usd === undefined || !Number.isFinite(usd) || usd <= 0) {
    return undefined;
  }
  if (currency === 'usd') {
    return usd;
  }
  const rate = rates[currency];
  if (rate === undefined || !Number.isFinite(rate) || rate <= 0) {
    return undefined;
  }
  return usd * rate;
}

/**
 * A price alert being made or edited, before it is saved: the fields as typed, the market it
 * is priced against, and the rules that turn them into a protocol `PriceAlert`.
 */
export class PriceAlertDraft {
  private readonly marketInfo: DraftMarketInfo;
  private readonly existingAlert: PriceAlert | undefined;
  direction: Direction;
  target: string;
  percent: string;
  private chosenCurrency: AlertCurrency;
  frequency: PriceAlertFrequency;
  note: string;
  push: boolean;
  sendsToWebhooks: boolean;
  webhookIds: EntityId[];
  webhookMessage: string;
  /** The price a percentage alert counts from; fixed when first observed (or kept from saved alert). */
  private referencePrice: number | undefined;
  /** The market price now, in the chosen currency. */
  private livePrice: number | undefined;

  constructor(marketInfo: DraftMarketInfo, existing?: PriceAlert, defaultCurrency?: AlertCurrency) {
    this.marketInfo = marketInfo;
    this.existingAlert = existing;
    this.direction = 'above';
    this.target = '';
    this.percent = '';
    this.chosenCurrency = defaultCurrency ?? 'usd';
    this.frequency = 'once';
    this.note = '';
    this.push = true;
    this.sendsToWebhooks = false;
    this.webhookIds = [];
    this.webhookMessage = '';
    this.referencePrice = undefined;
    this.livePrice = undefined;

    if (existing !== undefined) {
      this.chosenCurrency = existing.currency;
      this.frequency = existing.frequency;
      this.note = existing.note ?? '';
      this.push = existing.delivery.push;
      this.sendsToWebhooks = existing.delivery.webhookIds.length > 0;
      this.webhookIds = [...existing.delivery.webhookIds];
      this.webhookMessage = existing.message ?? '';
      switch (existing.condition.kind) {
        case 'crossing_up':
          this.direction = 'above';
          this.target = plainNumber(existing.condition.level);
          break;
        case 'crossing_down':
          this.direction = 'below';
          this.target = plainNumber(existing.condition.level);
          break;
        case 'crossing':
          this.direction = 'crossing';
          this.target = plainNumber(existing.condition.level);
          break;
        case 'rises_by':
          this.direction = 'rises';
          this.percent = plainNumber(existing.condition.percent);
          this.referencePrice = existing.condition.reference;
          break;
        case 'falls_by':
          this.direction = 'falls';
          this.percent = plainNumber(existing.condition.percent);
          this.referencePrice = existing.condition.reference;
          break;
      }
    }
  }

  isNew(): boolean {
    return this.existingAlert === undefined;
  }

  marketInfoRef(): Readonly<DraftMarketInfo> {
    return this.marketInfo;
  }

  currency(): AlertCurrency {
    return this.chosenCurrency;
  }

  currentPrice(): number | undefined {
    return this.livePrice;
  }

  reference(): number | undefined {
    return this.referencePrice;
  }

  /**
   * Picks the currency. The price and percentage reference were in the old one, so both are
   * dropped until the host feeds a price in the new currency.
   */
  setCurrency(currency: AlertCurrency): void {
    if (currency !== this.chosenCurrency) {
      this.chosenCurrency = currency;
      this.livePrice = undefined;
      this.referencePrice = undefined;
    }
  }

  /**
   * Feeds the market price. A percentage alert counts from the first price it sees, and again
   * after a currency change. Passing `undefined` leaves an already-observed price intact, matching
   * DegenView's `set_current_price(None)`; use `clearCurrentPrice()` to explicitly clear it.
   */
  setCurrentPrice(price: number | undefined): void {
    if (price !== undefined) {
      this.livePrice = price;
      if (this.referencePrice === undefined) {
        this.referencePrice = price;
      }
    }
  }

  clearCurrentPrice(): void {
    this.livePrice = undefined;
  }

  /**
   * Feeds the market's USD quote (`rates` are USD → currency). A non-live quote or missing rate
   * leaves the draft without a price rather than a wrong number.
   */
  feedQuote(
    quote: DraftQuote | undefined,
    rates: Readonly<Partial<Record<AlertCurrency, number>>>,
  ): void {
    this.setCurrentPrice(convertedPrice(quote, this.chosenCurrency, rates));
  }

  /** The chosen currency is not USD, so the host needs FX rates. */
  needsFxRates(): boolean {
    return this.chosenCurrency !== 'usd';
  }

  // MARK: Parsing and hints

  parsedTarget(): number | undefined {
    return parsePositive(this.target);
  }

  parsedPercent(): number | undefined {
    return parsePositive(this.percent);
  }

  /** Targets a few percent away from the current price, on the side the alert watches. */
  offsetOptions(): TargetOffset[] {
    if (this.livePrice === undefined) {
      return [];
    }
    const sign = this.direction === 'below' ? -1 : 1;
    const price = this.livePrice;
    return [1, 2, 5, 10].map((step) => {
      const percent = step * sign;
      const level = price * (1 + percent / 100);
      return {
        percent,
        targetText: plainAlertPrice(this.chosenCurrency, level),
      };
    });
  }

  /**
   * How the typed level sits against the market, and a warning when the price is already
   * past the level.
   */
  targetHint(): TargetHint | undefined {
    const level = this.parsedTarget();
    if (level === undefined) return undefined;
    const price = this.livePrice;
    if (price === undefined || price <= 0) return undefined;
    const change = ((level - price) / price) * 100;
    const signed = `${change >= 0 ? '+' : '−'}${fixed(Math.abs(change), 1)}%`;

    if (this.direction === 'above' && level <= price) {
      return {
        text: `${signed} from now. The price is already above this level; it fires after dropping below and crossing back up.`,
        tone: 'warning',
      };
    }
    if (this.direction === 'below' && level >= price) {
      return {
        text: `${signed} from now. The price is already below this level; it fires after rising above and crossing back down.`,
        tone: 'warning',
      };
    }
    return {
      text: `${signed} from the current price`,
      tone: 'neutral',
    };
  }

  /** The protocol condition being built, or `undefined` while incomplete or out of bounds. */
  condition(): PriceAlertCondition | undefined {
    switch (this.direction) {
      case 'above': {
        const level = this.parsedTarget();
        return level !== undefined ? { kind: 'crossing_up', level } : undefined;
      }
      case 'below': {
        const level = this.parsedTarget();
        return level !== undefined ? { kind: 'crossing_down', level } : undefined;
      }
      case 'crossing': {
        const level = this.parsedTarget();
        return level !== undefined ? { kind: 'crossing', level } : undefined;
      }
      case 'rises': {
        const percent = this.parsedPercent();
        const reference = this.referencePrice;
        if (percent === undefined || reference === undefined || reference <= 0) {
          return undefined;
        }
        const cond = risesBy(percent, reference);
        return Number.isFinite(cond.level) && cond.level > cond.reference ? cond : undefined;
      }
      case 'falls': {
        const percent = this.parsedPercent();
        const reference = this.referencePrice;
        if (percent === undefined || percent >= 100 || reference === undefined || reference <= 0) {
          return undefined;
        }
        const cond = fallsBy(percent, reference);
        return Number.isFinite(cond.level) && cond.level > 0 && cond.level < cond.reference
          ? cond
          : undefined;
      }
    }
  }

  /** Validates every field against `@md/protocol/alert` rules and builds a `PriceAlertCreate`. */
  validate(): DraftValidationResult {
    const issues: DraftValidationIssue[] = [];

    if (isPercentDirection(this.direction)) {
      const percent = this.parsedPercent();
      if (percent === undefined) {
        issues.push({
          kind: 'invalid_percent',
          field: 'percent',
          message: 'Enter a positive percentage.',
        });
      } else if (this.direction === 'falls' && percent >= 100) {
        issues.push({
          kind: 'percent_out_of_range',
          field: 'percent',
          message: 'A fall percentage must be less than 100%.',
        });
      }
      if (
        this.referencePrice === undefined ||
        !Number.isFinite(this.referencePrice) ||
        this.referencePrice <= 0
      ) {
        issues.push({
          kind: 'missing_reference',
          field: 'reference',
          message: 'Waiting for a current price to calculate the target from.',
        });
      }
    } else if (this.parsedTarget() === undefined) {
      issues.push({
        kind: 'invalid_target',
        field: 'target',
        message: 'Enter a positive target price.',
      });
    }

    const trimmedNote = this.note.trim();
    if (trimmedNote.length > MAX_ALERT_MESSAGE_CHARS) {
      issues.push({
        kind: 'note_too_long',
        field: 'note',
        message: `A note can be at most ${MAX_ALERT_MESSAGE_CHARS} characters.`,
      });
    }

    const trimmedMessage = this.webhookMessage.trim();
    if (trimmedMessage.length > 0 && this.webhookMessage.length > MAX_ALERT_MESSAGE_CHARS) {
      issues.push({
        kind: 'message_too_long',
        field: 'message',
        message: `A message can be at most ${MAX_ALERT_MESSAGE_CHARS} characters.`,
      });
    }

    const activeWebhooks = this.sendsToWebhooks ? this.webhookIds : [];
    if (activeWebhooks.length > MAX_ALERT_WEBHOOKS) {
      issues.push({
        kind: 'too_many_webhooks',
        field: 'webhookIds',
        message: `An alert can send to at most ${MAX_ALERT_WEBHOOKS} webhooks.`,
      });
    }
    if (new Set(activeWebhooks).size !== activeWebhooks.length) {
      issues.push({
        kind: 'duplicate_webhook',
        field: 'webhookIds',
        message: 'A webhook endpoint is selected more than once.',
      });
    }

    const cond = this.condition();
    if (issues.length > 0 || cond === undefined) {
      return { ok: false, issues };
    }

    const payload: PriceAlertCreate = {
      market: this.marketInfo.market,
      symbol: this.marketInfo.symbol,
      ...(this.marketInfo.name !== undefined ? { name: this.marketInfo.name } : {}),
      condition: cond,
      currency: this.chosenCurrency,
      frequency: this.frequency,
      ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
      ...(trimmedMessage.length > 0 ? { message: this.webhookMessage } : {}),
      delivery: {
        push: this.push,
        webhookIds: [...activeWebhooks],
      },
    };
    return { ok: true, value: payload };
  }

  canSave(): boolean {
    return this.validate().ok;
  }

  /** "BTC crosses above $70,000.00 · once", shown beside the Save button. */
  summary(): string | undefined {
    const cond = this.condition();
    if (cond === undefined) return undefined;
    const ticker = this.marketInfo.symbol;
    const fmt = (value: number): string => formatAlertPrice(this.chosenCurrency, value);
    let what: string;
    switch (cond.kind) {
      case 'crossing_up':
        what = `${ticker} crosses above ${fmt(cond.level)}`;
        break;
      case 'crossing_down':
        what = `${ticker} crosses below ${fmt(cond.level)}`;
        break;
      case 'crossing':
        what = `${ticker} crosses ${fmt(cond.level)}`;
        break;
      case 'rises_by':
        what = `${ticker} rises ${plainNumber(cond.percent)}% to ${fmt(cond.level)}`;
        break;
      case 'falls_by':
        what = `${ticker} falls ${plainNumber(cond.percent)}% to ${fmt(cond.level)}`;
        break;
    }
    return `${what} · ${this.frequency === 'once' ? 'once' : 'every time'}`;
  }

  toCreatePayload(): PriceAlertCreate | undefined {
    const res = this.validate();
    return res.ok ? res.value : undefined;
  }

  toUpdatePayload(): PriceAlertUpdate | undefined {
    if (this.existingAlert === undefined) return undefined;
    const create = this.toCreatePayload();
    if (create === undefined) return undefined;
    return {
      revision: this.existingAlert.revision,
      ...create,
    };
  }

  /**
   * The saved `PriceAlert`: the existing alert updated in place (`id` and `createdAt` kept),
   * or a new one using the injected `nextId`; always `'active'`. Webhooks off means none,
   * whatever was picked before.
   */
  result(nowMs: EpochMs, nextId?: () => EntityId): PriceAlert | undefined {
    const validated = this.validate();
    if (!validated.ok) return undefined;
    const fields = validated.value;
    const armed = this.livePrice !== undefined ? isArmedAt(fields.condition, this.livePrice) : true;

    if (this.existingAlert !== undefined) {
      return {
        id: this.existingAlert.id,
        revision: this.existingAlert.revision,
        ...fields,
        state: 'active',
        armed,
        ...(this.existingAlert.lastTriggeredAt !== undefined
          ? { lastTriggeredAt: this.existingAlert.lastTriggeredAt }
          : {}),
        createdAt: this.existingAlert.createdAt,
        updatedAt: nowMs,
      };
    }

    if (nextId === undefined) {
      return undefined;
    }
    return {
      id: nextId(),
      revision: 0,
      ...fields,
      state: 'active',
      armed,
      createdAt: nowMs,
      updatedAt: nowMs,
    };
  }

  /** Example values for the webhook message preview: what this alert would send for its market. */
  exampleContext(nowMs: EpochMs): AlertMessageContext {
    const close =
      this.livePrice !== undefined
        ? Number(plainAlertPrice(this.chosenCurrency, this.livePrice))
        : undefined;
    return {
      ticker: apiSymbol(this.marketInfo.market),
      exchange: SOURCE_DISPLAY_NAMES[this.marketInfo.market.source],
      interval: '1',
      ...(close !== undefined && Number.isFinite(close) ? { close } : {}),
      timeMs: nowMs,
      nowMs,
    };
  }
}
