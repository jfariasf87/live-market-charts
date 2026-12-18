// Ported from DegenView src/service/market/error.rs and the failures of src/service/net/http.rs
// (GPL-3.0-only).
// Why a provider gave nothing. The kinds are @md/protocol's `ProviderErrorKind`; the messages are
// DegenView's, written for the person using the app. Code decides on `kind`, never on `message`.
import { SOURCE_DISPLAY_NAMES, type SourceId, type Timeframe } from '@md/protocol/base';
import type { ProviderErrorKind, ProviderFailure } from '@md/protocol/market';

/**
 * Why a provider call failed: DegenView's `ProviderError`, with the cases its callers told apart
 * by status or text (`is_rate_limited`, `classify_status`, Bybit's and Gate.io's 403 refusals)
 * given kinds of their own.
 *
 * - `network`: the request failed or the provider answered an error status (`Network`, and
 *   `Alpaca` and `CoinMarketCap`, whose failures name them). `status` is the HTTP status when the
 *   provider answered one.
 * - `data`: the provider answered with something other than what it documents (`Data`).
 * - `missing_key`: no API key is saved for a provider that needs one (`MissingKey`).
 * - `unsupported_timeframe`: no candle of the provider reaches `timeframe`; it is never answered
 *   with a nearby one (`UnsupportedInterval`).
 * - `rate_limited`: HTTP 429, or the provider's own rate-limit code in a 200 body (Bybit's
 *   `retCode` 10006 and 10018, Kraken's `EGeneral:Too many requests`). `retryAfterMs` is the wait
 *   the provider asked for (a `Retry-After`), when it said; otherwise the caller's backoff decides.
 * - `region_blocked`: the provider refuses the server's country (Bybit, Gate.io and MEXC 403).
 * - `unknown_market`: a documented symbol-level refusal (Binance and Alpaca 400, Coinbase 404,
 *   Gate.io 400).
 * - `other`: the provider has nothing for this market, interval or range, in its own words
 *   (`Other`).
 */
export type ProviderError =
  | {
      readonly kind: 'network';
      readonly source: SourceId;
      readonly message: string;
      readonly status?: number;
    }
  | { readonly kind: 'data'; readonly source: SourceId; readonly message: string }
  | { readonly kind: 'missing_key'; readonly source: SourceId; readonly message: string }
  | {
      readonly kind: 'unsupported_timeframe';
      readonly source: SourceId;
      readonly timeframe: Timeframe;
      readonly message: string;
    }
  | {
      readonly kind: 'rate_limited';
      readonly source: SourceId;
      readonly message: string;
      readonly retryAfterMs?: number;
    }
  | { readonly kind: 'region_blocked'; readonly source: SourceId; readonly message: string }
  | { readonly kind: 'unknown_market'; readonly source: SourceId; readonly message: string }
  | { readonly kind: 'disabled'; readonly source: SourceId; readonly message: string }
  | { readonly kind: 'other'; readonly source: SourceId; readonly message: string };

/** The variant of `ProviderError` of kind `K`. */
export type ProviderErrorOf<K extends ProviderErrorKind> = Extract<ProviderError, { kind: K }>;

/** What DegenView says when no Alpaca keys are saved (`alpaca::MISSING_KEY`). */
export const ALPACA_MISSING_KEY = 'Set up your Alpaca API key before using stock charts.';

/**
 * How a failed request names who failed: Alpaca's and CoinMarketCap's failures name them, since
 * they are usually their keys or plan (`ProviderError::Alpaca`, `ProviderError::CoinMarketCap`);
 * every other provider's is a network error.
 */
function failurePrefix(source: SourceId): string {
  switch (source) {
    case 'alpaca':
      return 'Alpaca error';
    case 'coin_market_cap':
      return 'CoinMarketCap error';
    default:
      return 'Network error';
  }
}

/**
 * The provider answered an error status (`http::Error::Status`, shown "HTTP 503"). A 429 is a rate
 * limit (`is_rate_limited`), and so is a provider's own rate-limit code, which DegenView reads as a
 * 429 too. A documented symbol-level or regional refusal is not a status error: use
 * `unknownMarketError` or `regionBlockedError` with the provider's own words.
 */
export function statusError(
  source: SourceId,
  status: number,
  retryAfterMs?: number,
): ProviderErrorOf<'network' | 'rate_limited'> {
  const message = `${failurePrefix(source)}: HTTP ${status}`;
  if (status === 429) {
    return retryAfterMs === undefined
      ? { kind: 'rate_limited', source, message }
      : { kind: 'rate_limited', source, message, retryAfterMs };
  }
  return { kind: 'network', source, message, status };
}

/**
 * The request got no answer, or one too large to read (`http::Error::Network`, `BodyTooLarge`):
 * `cause` says what happened ("connection refused", "response exceeds 8388608 bytes").
 */
export function networkError(source: SourceId, cause: string): ProviderErrorOf<'network'> {
  return { kind: 'network', source, message: `${failurePrefix(source)}: ${cause}` };
}

/** The answer could not be read as documented (`ProviderError::data`). */
export function dataError(source: SourceId, detail: string): ProviderErrorOf<'data'> {
  return { kind: 'data', source, message: `Data error: ${detail}` };
}

/** No keys are saved for Alpaca, so stocks can be neither searched nor charted (`MissingKey`). */
export function missingKeyError(source: 'alpaca'): ProviderErrorOf<'missing_key'> {
  return { kind: 'missing_key', source, message: ALPACA_MISSING_KEY };
}

/**
 * No candle of `source` reaches `timeframe` (`ProviderError::unsupported`): "Polymarket has no 1m
 * history". Asking again at the same timeframe is no use.
 */
export function unsupportedTimeframe(
  source: SourceId,
  timeframe: Timeframe,
): ProviderErrorOf<'unsupported_timeframe'> {
  return {
    kind: 'unsupported_timeframe',
    source,
    timeframe,
    message: `${SOURCE_DISPLAY_NAMES[source]} has no ${timeframe} history`,
  };
}

/**
 * The provider refused the server's country, in its words ("Bybit refused the request (HTTP 403):
 * it is not available in every country").
 */
export function regionBlockedError(
  source: SourceId,
  message: string,
): ProviderErrorOf<'region_blocked'> {
  return { kind: 'region_blocked', source, message };
}

/** The provider does not list the market, in its words ("Gate.io … does not list this market"). */
export function unknownMarketError(
  source: SourceId,
  message: string,
): ProviderErrorOf<'unknown_market'> {
  return { kind: 'unknown_market', source, message };
}

/** The connector is turned off in Settings ▸ Connectors. */
export function disabledError(source: SourceId): ProviderErrorOf<'disabled'> {
  return {
    kind: 'disabled',
    source,
    message: `${SOURCE_DISPLAY_NAMES[source]} is turned off in Settings.`,
  };
}

/** The provider has nothing for this market, interval or range (`ProviderError::other`). */
export function otherError(source: SourceId, message: string): ProviderErrorOf<'other'> {
  return { kind: 'other', source, message };
}

/** The longest message `ProviderFailure` carries. */
const MAX_FAILURE_MESSAGE = 500;

/**
 * The error as the wire reports it (search failures, provider status), with the message cut to
 * what `ProviderFailure` holds: a provider's own words can run long. Never splits a character. A
 * blank message, which no constructor here makes, reads as the provider giving no reason.
 */
export function providerFailure(error: ProviderError): ProviderFailure {
  const kind: ProviderErrorKind = error.kind;
  const message = error.message.trim();
  return {
    source: error.source,
    kind,
    message:
      message === '' ? `${SOURCE_DISPLAY_NAMES[error.source]} gave no reason` : fitMessage(message),
  };
}

function fitMessage(message: string): string {
  if (message.length <= MAX_FAILURE_MESSAGE) return message;
  let cut = '';
  for (const character of message) {
    if (cut.length + character.length > MAX_FAILURE_MESSAGE - 1) break;
    cut += character;
  }
  return `${cut}…`;
}
