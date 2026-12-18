// Controllable fixture stream and StreamSpecs for D-11 (stream manager) and e2e tests.
import { Candle, type SourceId, Timeframe } from '@md/protocol/base';
import type { ProviderErrorKind } from '@md/protocol/market';
import {
  ALPACA_MISSING_KEY,
  type CandleSubscription,
  dataError,
  disabledError,
  networkError,
  otherError,
  type ProviderError,
  type QuoteSubscription,
  regionBlockedError,
  type SourceQuote,
  type StreamFrame,
  type StreamKline,
  type StreamQuote,
  type StreamSpec,
  statusError,
  unknownMarketError,
  unsupportedTimeframe,
} from '../provider/index.ts';

/** An event emitted by `FixtureStream` in delivery order. */
export type FixtureStreamEvent =
  | { readonly kind: 'kline'; readonly kline: StreamKline; readonly frame: StreamFrame }
  | { readonly kind: 'quote'; readonly quote: StreamQuote; readonly frame: StreamFrame }
  | { readonly kind: 'drop' }
  | { readonly kind: 'error'; readonly error: ProviderError };

export type FixtureStreamListener = (event: FixtureStreamEvent) => void;

/** Encodes a `StreamKline` into the JSON wire frame parsed by `createFixtureCandleStreamSpec`. */
export function encodeFixtureKlineFrame(kline: StreamKline): string {
  return JSON.stringify({
    type: 'kline',
    symbol: kline.symbol,
    base: kline.base,
    candle: kline.candle,
  });
}

/** Encodes a `StreamQuote` into the JSON wire frame parsed by `createFixtureQuoteStreamSpec`. */
export function encodeFixtureQuoteFrame(quote: StreamQuote): string {
  return JSON.stringify({
    type: 'quote',
    symbol: quote.symbol,
    quote: quote.quote,
  });
}

/** Builds a valid `ProviderError` of `kind` for `source` (used by `FixtureStream.fail` and tests). */
export function fixtureErrorForKind(
  source: SourceId,
  kind: ProviderErrorKind,
  message?: string,
): ProviderError {
  switch (kind) {
    case 'network':
      return networkError(source, message ?? 'fixture network failure');
    case 'data':
      return dataError(source, message ?? 'fixture malformed payload');
    case 'missing_key':
      return { kind: 'missing_key', source, message: message ?? ALPACA_MISSING_KEY };
    case 'unsupported_timeframe':
      return unsupportedTimeframe(source, '1m');
    case 'rate_limited':
      return message === undefined
        ? statusError(source, 429)
        : { kind: 'rate_limited', source, message };
    case 'region_blocked':
      return regionBlockedError(source, message ?? 'fixture region blocked');
    case 'unknown_market':
      return unknownMarketError(source, message ?? 'fixture unknown market');
    case 'disabled':
      return disabledError(source);
    case 'other':
      return otherError(source, message ?? 'fixture error');
  }
}

/**
 * In-process controllable stream paired with `FixtureProvider`: callers push klines or quotes,
 * drop the link, or inject typed provider failures, and every subscriber receives events in order.
 */
export class FixtureStream {
  readonly #source: SourceId;
  readonly #listeners = new Set<FixtureStreamListener>();

  constructor(source: SourceId) {
    this.#source = source;
  }

  /** Number of active listeners subscribed to this stream. */
  get subscribers(): number {
    return this.#listeners.size;
  }

  /** Subscribes to stream events; returns an unsubscribe callback. */
  subscribe(listener: FixtureStreamListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Pushes a kline update to every subscriber in order. */
  push(kline: StreamKline): void {
    const frame = encodeFixtureKlineFrame(kline);
    this.#emit({ kind: 'kline', kline, frame });
  }

  /** Pushes a quote update to every subscriber in order. */
  pushQuote(quote: StreamQuote): void {
    const frame = encodeFixtureQuoteFrame(quote);
    this.#emit({ kind: 'quote', quote, frame });
  }

  /** Simulates a sudden stream disconnect. */
  drop(): void {
    this.#emit({ kind: 'drop' });
  }

  /** Emits a typed `ProviderError` of `kind` to every subscriber. */
  fail(kind: ProviderErrorKind, message?: string): void {
    this.#emit({ kind: 'error', error: fixtureErrorForKind(this.#source, kind, message) });
  }

  #emit(event: FixtureStreamEvent): void {
    for (const listener of [...this.#listeners]) {
      listener(event);
    }
  }
}

function parseJsonFrame(frame: StreamFrame): unknown {
  if (typeof frame !== 'string') return undefined;
  try {
    return JSON.parse(frame);
  } catch {
    return undefined;
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStreamKline(entry: unknown): StreamKline | undefined {
  if (!isObjectRecord(entry)) return undefined;
  if (entry.type !== 'kline' || typeof entry.symbol !== 'string' || entry.symbol === '') {
    return undefined;
  }
  const base = Timeframe.safeParse(entry.base);
  const candle = Candle.safeParse(entry.candle);
  if (!base.success || !candle.success) return undefined;
  return { symbol: entry.symbol, base: base.data, candle: candle.data };
}

function parseSourceQuote(raw: unknown): SourceQuote | undefined {
  if (!isObjectRecord(raw)) return undefined;
  if (typeof raw.price !== 'number' || !Number.isFinite(raw.price) || raw.price <= 0) {
    return undefined;
  }
  const out: {
    price: number;
    referencePrice?: number;
    volume24h?: number;
    volumeUnit?: SourceQuote['volumeUnit'];
    time?: number;
  } = { price: raw.price };
  if (typeof raw.referencePrice === 'number' && Number.isFinite(raw.referencePrice)) {
    out.referencePrice = raw.referencePrice;
  }
  if (typeof raw.volume24h === 'number' && Number.isFinite(raw.volume24h)) {
    out.volume24h = raw.volume24h;
  }
  if (raw.volumeUnit === 'quote' || raw.volumeUnit === 'shares' || raw.volumeUnit === 'base') {
    out.volumeUnit = raw.volumeUnit;
  }
  if (typeof raw.time === 'number' && Number.isSafeInteger(raw.time) && raw.time >= 0) {
    out.time = raw.time;
  }
  return out;
}

function parseStreamQuote(entry: unknown): StreamQuote | undefined {
  if (!isObjectRecord(entry)) return undefined;
  if (entry.type !== 'quote' || typeof entry.symbol !== 'string' || entry.symbol === '') {
    return undefined;
  }
  const quote = parseSourceQuote(entry.quote);
  if (quote === undefined) return undefined;
  return { symbol: entry.symbol, quote };
}

export interface FixtureStreamSpecOptions {
  readonly baseUrl?: string;
  readonly maxTopicsPerConnection?: number;
  readonly maxSilenceMs?: number;
}

/** `StreamSpec` for fixture kline frames (`{ type: 'kline', symbol, base, candle }`). */
export function createFixtureCandleStreamSpec(
  options: FixtureStreamSpecOptions = {},
): StreamSpec<CandleSubscription, StreamKline> {
  const baseUrl = options.baseUrl ?? 'ws://fixture.local/kline';
  const maxTopicsPerConnection = options.maxTopicsPerConnection ?? 100;
  const maxSilenceMs = options.maxSilenceMs ?? 60_000;

  return {
    url(subs) {
      const topics = subs.map((sub) => `${sub.symbol}@${sub.base}`).join(',');
      return topics === '' ? baseUrl : `${baseUrl}?topics=${encodeURIComponent(topics)}`;
    },
    maxTopicsPerConnection,
    subscribeFrames(subs) {
      return subs.length === 0 ? [] : [JSON.stringify({ op: 'subscribe', subs })];
    },
    unsubscribeFrames(subs) {
      return subs.length === 0 ? [] : [JSON.stringify({ op: 'unsubscribe', subs })];
    },
    keepalive: { kind: 'none' },
    maxSilenceMs,
    parse(frame) {
      const parsed = parseJsonFrame(frame);
      if (parsed === undefined) return [];
      const items = Array.isArray(parsed) ? parsed : [parsed];
      const out: StreamKline[] = [];
      for (const item of items) {
        const kline = parseStreamKline(item);
        if (kline !== undefined) out.push(kline);
      }
      return out;
    },
  };
}

/** `StreamSpec` for fixture quote frames (`{ type: 'quote', symbol, quote }`). */
export function createFixtureQuoteStreamSpec(
  options: FixtureStreamSpecOptions = {},
): StreamSpec<QuoteSubscription, StreamQuote> {
  const baseUrl = options.baseUrl ?? 'ws://fixture.local/quote';
  const maxTopicsPerConnection = options.maxTopicsPerConnection ?? 100;
  const maxSilenceMs = options.maxSilenceMs ?? 60_000;

  return {
    url(subs) {
      const topics = subs.map((sub) => sub.symbol).join(',');
      return topics === '' ? baseUrl : `${baseUrl}?topics=${encodeURIComponent(topics)}`;
    },
    maxTopicsPerConnection,
    subscribeFrames(subs) {
      return subs.length === 0 ? [] : [JSON.stringify({ op: 'subscribe', subs })];
    },
    unsubscribeFrames(subs) {
      return subs.length === 0 ? [] : [JSON.stringify({ op: 'unsubscribe', subs })];
    },
    keepalive: { kind: 'none' },
    maxSilenceMs,
    parse(frame) {
      const parsed = parseJsonFrame(frame);
      if (parsed === undefined) return [];
      const items = Array.isArray(parsed) ? parsed : [parsed];
      const out: StreamQuote[] = [];
      for (const item of items) {
        const quote = parseStreamQuote(item);
        if (quote !== undefined) out.push(quote);
      }
      return out;
    },
  };
}
