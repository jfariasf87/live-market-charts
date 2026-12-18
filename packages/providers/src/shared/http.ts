// Ported from DegenView src/service/net/http.rs (GPL-3.0-only).
// Shared transport for idempotent market-data GETs over Node's global `fetch`: enforces a 12 s
// timeout, an 8 MiB response body cap, one transient retry with jitter or Retry-After, HTTP status
// classification to `ProviderError` kinds, and a hook for provider errors inside HTTP 200 bodies.
import { SOURCE_DISPLAY_NAMES, type SourceId } from '@md/protocol/base';
import {
  dataError,
  type Lane,
  networkError,
  type ProviderError,
  type ProviderResult,
  regionBlockedError,
  statusError,
} from '../provider/index.ts';
import { type ProviderClock, systemClock } from './clock.ts';
import type { RateLimiter } from './rate-limit.ts';

/** Default per-attempt deadline (`http::TIMEOUT`). */
export const DEFAULT_TIMEOUT_MS = 12_000;
/** Default maximum response size (`http::MAX_BODY_BYTES`, 8 MiB). */
export const DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024;
/** Upper bound for the single in-call retry's `Retry-After` sleep (`http::retry_delay`). */
const MAX_IN_CALL_RETRY_AFTER_S = 5;

/**
 * Whether a GET retries once on transient failures (`http::Retry`):
 * - `never`: the caller owns backoff, or another request would exceed a provider's limit;
 * - `transient`: one extra attempt for transport failures and 408/425/429/5xx responses.
 */
export type HttpRetry = 'never' | 'transient';

/** Minimal fetch signature so tests can inject a deterministic transport without a socket. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Options shared by `getBytes`, `getText` and `getJson`. */
export interface HttpRequestOptions {
  readonly source: SourceId;
  readonly headers?: Readonly<Record<string, string>> | readonly (readonly [string, string])[];
  /** Default `'never'`. */
  readonly retry?: HttpRetry;
  /** Per-attempt deadline in milliseconds. Default `DEFAULT_TIMEOUT_MS` (12 s). */
  readonly timeoutMs?: number;
  /** Maximum bytes read from a successful body. Default `DEFAULT_MAX_BODY_BYTES` (8 MiB). */
  readonly maxBodyBytes?: number;
  /** Caller cancellation: rejects with `signal.reason`, never wrapped in `ProviderError`. */
  readonly signal?: AbortSignal;
  /** Optional provider rate limiter to wait on before each attempt. */
  readonly limiter?: RateLimiter;
  /** Priority lane used when `limiter` is provided. Default `'interactive'`. */
  readonly lane?: Lane;
  /** Injected clock for deadlines and retry sleeps. Default `systemClock`. */
  readonly clock?: ProviderClock;
  /** Injected fetch implementation. Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
  /** Non-negative integer jitter seed (e.g. `0..50`), matching `http::jitter_seed`. */
  readonly random?: () => number;
  /**
   * Optional provider-specific status override (e.g. Gate.io / MEXC / Binance 400 or Coinbase 404
   * as `unknown_market`). Returning `undefined` falls through to `mapHttpStatus`.
   */
  readonly mapStatus?: (status: number, headers: Headers) => ProviderError | undefined;
}

export interface HttpTextOptions extends HttpRequestOptions {
  /** Optional hook to reject a 200 text body as a `ProviderError`. */
  readonly checkBody?: (text: string) => ProviderError | undefined;
}

export interface HttpJsonOptions extends HttpRequestOptions {
  /**
   * Hook for provider errors delivered inside an HTTP 200 JSON body (e.g. Kraken's `error` array,
   * Bybit's `retCode`). Returning a `ProviderError` fails the request with it.
   */
  readonly checkBody?: (body: unknown) => ProviderError | undefined;
}

/** Parses an integer-seconds `Retry-After` header (`http::retry_delay`). */
function parseRetryAfterSeconds(header: string | null | undefined): number | undefined {
  if (header == null) return undefined;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const seconds = Number(trimmed);
  return Number.isSafeInteger(seconds) ? seconds : undefined;
}

/**
 * Parses a `Retry-After` header into milliseconds for `ProviderError.retryAfterMs`: accepts both
 * delta-seconds and HTTP-date values, returning `undefined` when absent or unreadable.
 */
export function parseRetryAfterMs(
  header: string | null | undefined,
  nowMs: number,
): number | undefined {
  const seconds = parseRetryAfterSeconds(header);
  if (seconds !== undefined) return seconds * 1_000;
  if (header == null) return undefined;
  const trimmed = header.trim();
  if (trimmed === '') return undefined;
  const dateMs = Date.parse(trimmed);
  if (!Number.isFinite(dateMs)) return undefined;
  return Math.max(0, dateMs - nowMs);
}

/**
 * Retry sleep duration in milliseconds (`http::retry_delay`): honours integer `Retry-After` up to
 * 5 s, otherwise exponential backoff from 250 ms with 75–125% jitter.
 */
export function retryDelayMs(
  retryAfter: string | null | undefined,
  attempt: number,
  random: number,
): number {
  const seconds = parseRetryAfterSeconds(retryAfter);
  if (seconds !== undefined) {
    return Math.min(seconds, MAX_IN_CALL_RETRY_AFTER_S) * 1_000;
  }
  const baseMs = 250 * 2 ** Math.min(Math.max(0, Math.trunc(attempt)), 4);
  const jitter = 75 + (Math.abs(Math.trunc(random)) % 51);
  return Math.trunc((baseMs * jitter) / 100);
}

/** Providers whose HTTP 403 DegenView classifies as a regional refusal (`bybit`, `gate`, `mexc`). */
function regionBlocked403Message(source: SourceId): string | undefined {
  switch (source) {
    case 'bybit':
    case 'bybit_perp':
      return `${SOURCE_DISPLAY_NAMES[source]} refused the request (HTTP 403): it is not available in every country, and refuses a client that asks too often`;
    case 'gate':
      return 'Gate.io refused the request (HTTP 403): it is not available in every country, and refuses a client that asks too often';
    case 'mexc':
      return 'MEXC refused the request (HTTP 403): it is not available in every country';
    default:
      return undefined;
  }
}

/**
 * Default mapping from an HTTP error status (>= 400) to a typed `ProviderError`:
 * - 429 and 418 → `rate_limited` with `retryAfterMs` when `Retry-After` is present;
 * - 451, and 403 for providers where DegenView treats 403 as geo-blocking → `region_blocked`;
 * - everything else → `network` with `status`.
 */
export function mapHttpStatus(
  source: SourceId,
  status: number,
  retryAfterMs?: number,
): ProviderError {
  if (status === 429) {
    return statusError(source, 429, retryAfterMs);
  }
  if (status === 418) {
    const base = statusError(source, 418);
    return retryAfterMs === undefined
      ? { kind: 'rate_limited', source, message: base.message }
      : { kind: 'rate_limited', source, message: base.message, retryAfterMs };
  }
  if (status === 451) {
    return regionBlockedError(
      source,
      `${SOURCE_DISPLAY_NAMES[source]} refused the request (HTTP 451): it is not available in every country`,
    );
  }
  if (status === 403) {
    const message = regionBlocked403Message(source);
    if (message !== undefined) {
      return regionBlockedError(source, message);
    }
  }
  return statusError(source, status);
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message;
  return String(error);
}

function normalizeHeaders(
  headers: HttpRequestOptions['headers'],
): Record<string, string> | undefined {
  if (headers === undefined) return undefined;
  if (Array.isArray(headers)) {
    const out: Record<string, string> = {};
    for (const [name, value] of headers) {
      out[name] = value;
    }
    return out;
  }
  return { ...(headers as Readonly<Record<string, string>>) };
}

type BodyReadOutcome =
  | { readonly kind: 'ok'; readonly bytes: Uint8Array }
  | { readonly kind: 'too_large' };

async function readBoundedBytes(
  response: Response,
  maxBodyBytes: number,
  signal: AbortSignal,
): Promise<BodyReadOutcome> {
  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (signal.aborted) throw signal.reason;
    return bytes.byteLength > maxBodyBytes ? { kind: 'too_large' } : { kind: 'ok', bytes };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  const onAbort = () => {
    void reader.cancel(signal.reason).catch(() => {});
  };
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    for (;;) {
      if (signal.aborted) throw signal.reason;
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBodyBytes) {
        await reader.cancel().catch(() => {});
        return { kind: 'too_large' };
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }

  if (chunks.length === 0) return { kind: 'ok', bytes: new Uint8Array(0) };
  if (chunks.length === 1) {
    const first = chunks[0];
    return { kind: 'ok', bytes: first ?? new Uint8Array(0) };
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: 'ok', bytes: out };
}

function defaultRandom(clock: ProviderClock): number {
  return Math.trunc(clock.now() % 1_000_000);
}

/**
 * Fetches `url` as bounded bytes (`http::get_bytes`), applying timeout, body cap, optional rate
 * limiter, status classification and at most one retry when `retry === 'transient'`.
 */
export async function getBytes(
  url: string,
  options: HttpRequestOptions,
): Promise<ProviderResult<Uint8Array>> {
  return requestBytes('GET', url, undefined, options);
}

/** Sends a JSON POST body to `url` and reads bounded bytes (for Hyperliquid's `/info` API). */
export async function postBytes(
  url: string,
  body: string,
  options: HttpRequestOptions,
): Promise<ProviderResult<Uint8Array>> {
  const headers = normalizeHeaders(options.headers) ?? {};
  if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
    headers['content-type'] = 'application/json';
  }
  return requestBytes('POST', url, body, { ...options, headers });
}

async function requestBytes(
  method: 'GET' | 'POST',
  url: string,
  requestBody: string | undefined,
  options: HttpRequestOptions,
): Promise<ProviderResult<Uint8Array>> {
  const clock = options.clock ?? systemClock;
  const fetchImpl: FetchLike = options.fetch ?? globalThis.fetch;
  const retry: HttpRetry = options.retry ?? 'never';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const lane: Lane = options.lane ?? 'interactive';
  const headers = normalizeHeaders(options.headers);
  const attempts = retry === 'transient' ? 2 : 1;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (options.signal?.aborted) {
      throw options.signal.reason;
    }
    if (options.limiter !== undefined) {
      await options.limiter.acquire(lane, options.signal);
    }
    if (options.signal?.aborted) {
      throw options.signal.reason;
    }

    const attemptController = new AbortController();
    let timedOut = false;
    const onCallerAbort = () => {
      attemptController.abort(options.signal?.reason);
    };
    options.signal?.addEventListener('abort', onCallerAbort, { once: true });
    const timer = clock.after(timeoutMs, () => {
      timedOut = true;
      attemptController.abort(new Error('request timed out'));
    });

    let result: ProviderResult<Uint8Array>;
    let shouldRetry = false;
    let retryAfterHeader: string | null = null;

    try {
      const response = await fetchImpl(url, {
        method,
        headers,
        ...(requestBody === undefined ? {} : { body: requestBody }),
        signal: attemptController.signal,
      });

      if (response.status >= 400) {
        retryAfterHeader = response.headers.get('retry-after');
        const retryAfterMs = parseRetryAfterMs(retryAfterHeader, clock.now());
        // Drain/cancel body to avoid leaking underlying connections.
        await response.body?.cancel().catch(() => {});
        const mapped =
          options.mapStatus?.(response.status, response.headers) ??
          mapHttpStatus(options.source, response.status, retryAfterMs);
        result = { ok: false, error: mapped };
        shouldRetry = isRetryableStatus(response.status);
      } else {
        const body = await readBoundedBytes(response, maxBodyBytes, attemptController.signal);
        if (body.kind === 'too_large') {
          result = {
            ok: false,
            error: networkError(options.source, `response exceeds ${maxBodyBytes} bytes`),
          };
          shouldRetry = false;
        } else {
          result = { ok: true, value: body.bytes };
        }
      }
    } catch (error) {
      if (options.signal?.aborted) {
        throw options.signal.reason;
      }
      const cause = timedOut ? 'request timed out' : errorMessage(error);
      result = { ok: false, error: networkError(options.source, cause) };
      shouldRetry = true;
    } finally {
      timer.cancel();
      options.signal?.removeEventListener('abort', onCallerAbort);
    }

    if (result.ok || attempt + 1 === attempts || !shouldRetry) {
      return result;
    }

    const seed = options.random ? options.random() : defaultRandom(clock);
    const delayMs = retryDelayMs(retryAfterHeader, attempt, seed);
    await clock.sleep(delayMs, options.signal);
  }

  return { ok: false, error: networkError(options.source, 'request failed') };
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

/** Fetches `url` as UTF-8 text (`http::get_text`). */
export async function getText(
  url: string,
  options: HttpTextOptions,
): Promise<ProviderResult<string>> {
  const bytes = await getBytes(url, options);
  if (!bytes.ok) return bytes;
  let text: string;
  try {
    text = utf8Decoder.decode(bytes.value);
  } catch (error) {
    return { ok: false, error: networkError(options.source, errorMessage(error)) };
  }
  const bodyError = options.checkBody?.(text);
  if (bodyError !== undefined) {
    return { ok: false, error: bodyError };
  }
  return { ok: true, value: text };
}

/**
 * Fetches `url`, parses its body as JSON (`data` error on invalid JSON), and runs `checkBody` to
 * catch provider-level errors returned inside HTTP 200 responses (Kraken `error`, Bybit `retCode`).
 */
export async function getJson<T = unknown>(
  url: string,
  options: HttpJsonOptions,
): Promise<ProviderResult<T>> {
  const { checkBody, ...requestOptions } = options;
  const text = await getText(url, requestOptions);
  if (!text.ok) return text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.value);
  } catch (error) {
    return { ok: false, error: dataError(options.source, errorMessage(error)) };
  }
  const bodyError = checkBody?.(parsed);
  if (bodyError !== undefined) {
    return { ok: false, error: bodyError };
  }
  return { ok: true, value: parsed as T };
}

/** Sends a JSON POST body to `url` and returns UTF-8 text. */
export async function postText(
  url: string,
  payload: unknown,
  options: HttpTextOptions,
): Promise<ProviderResult<string>> {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const bytes = await postBytes(url, body, options);
  if (!bytes.ok) return bytes;
  let text: string;
  try {
    text = utf8Decoder.decode(bytes.value);
  } catch (error) {
    return { ok: false, error: networkError(options.source, errorMessage(error)) };
  }
  const bodyError = options.checkBody?.(text);
  if (bodyError !== undefined) {
    return { ok: false, error: bodyError };
  }
  return { ok: true, value: text };
}

/** Sends a JSON POST body to `url`, parses the JSON reply, and runs `checkBody`. */
export async function postJson<T = unknown>(
  url: string,
  payload: unknown,
  options: HttpJsonOptions,
): Promise<ProviderResult<T>> {
  const { checkBody, ...requestOptions } = options;
  const text = await postText(url, payload, requestOptions);
  if (!text.ok) return text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.value);
  } catch (error) {
    return { ok: false, error: dataError(options.source, errorMessage(error)) };
  }
  const bodyError = checkBody?.(parsed);
  if (bodyError !== undefined) {
    return { ok: false, error: bodyError };
  }
  return { ok: true, value: parsed as T };
}
