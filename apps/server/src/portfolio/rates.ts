// Ported from DegenView src/service/market/fx_rates.rs (GPL-3.0-only).
// Currency conversion for portfolios and alerts: fiat rates from Frankfurter v2 (current and
// historical, cached on disk with a 7-day weekend/holiday lookback), BTC/USD from a spot source
// and Bitstamp daily closes for historical BTC conversion.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExchangeRates } from '@md/core/portfolio/valuation';
import type { EpochMs } from '@md/protocol/base';
import type { PortfolioCurrency } from '@md/protocol/portfolio';

export type { ExchangeRates };

export const DAY_MS = 86_400_000;
export const HISTORICAL_TOLERANCE_MS = 7 * DAY_MS;
export const CURRENT_REFRESH_MS = DAY_MS;
export const CURRENT_MAX_AGE_MS = 5 * DAY_MS;
export const BTC_SPOT_FRESH_MS = 60_000;
export const BTC_HISTORY_LIFETIME_MS = 12 * 60 * 60 * 1_000;
export const MAXIMUM_ATTEMPTS = 4;
export const FRANKFURTER_FX_URL = 'https://api.frankfurter.dev/v2/rates';
export const FRANKFURTER_FX_QUOTES = 'EUR,GBP,JPY,CHF';
export const BITSTAMP_OHLC_URL = 'https://www.bitstamp.net/api/v2/ohlc/btcusd/';
export const BITSTAMP_BATCH = 1_000;

const CURRENT_FILE = 'alert_fx_rates.json';
const HISTORICAL_FILE = 'portfolio_fx_history.json';
const BITCOIN_FILE = 'bitcoin_power_law_history.json';

/** Rates the server can tell without a source: a currency is worth itself. */
export const SAME_CURRENCY_ONLY: ExchangeRates = {
  rate: (from, to) => (from === to ? 1 : undefined),
};

// MARK: Transport & results

export interface HttpReply {
  readonly status: number;
  readonly body: string;
  readonly retryAfter?: number;
}

export type TransportError =
  | { readonly kind: 'retryable'; readonly message: string }
  | { readonly kind: 'fatal'; readonly message: string };

export type TransportResult =
  | { readonly ok: true; readonly reply: HttpReply }
  | { readonly ok: false; readonly error: TransportError };

export interface FxTransport {
  get(url: string): Promise<TransportResult>;
}

export interface Conversion {
  readonly rate: number;
  /** The day (or fetch time) the rate was observed on; older than asked on weekends/holidays. */
  readonly observationMs: EpochMs;
  readonly isCached: boolean;
}

export type FxError =
  | {
      readonly kind: 'rate_unavailable';
      readonly from: PortfolioCurrency;
      readonly to: PortfolioCurrency;
      readonly dateMs?: EpochMs;
    }
  | { readonly kind: 'http'; readonly status: number }
  | { readonly kind: 'network'; readonly message: string }
  | { readonly kind: 'invalid_response'; readonly provider: string }
  | { readonly kind: 'empty_bitcoin_history' };

export type FxResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: FxError };

export function fxErrorMessage(error: FxError): string {
  switch (error.kind) {
    case 'rate_unavailable': {
      const suffix = error.dateMs !== undefined ? ` for ${dayKey(error.dateMs)}` : '';
      return `Exchange rate from ${error.from.toUpperCase()} to ${error.to.toUpperCase()} is unavailable${suffix}.`;
    }
    case 'http':
      return `The exchange-rate service answered HTTP ${error.status}.`;
    case 'network':
      return `Network error: ${error.message}`;
    case 'invalid_response':
      return `${error.provider} returned an invalid response.`;
    case 'empty_bitcoin_history':
      return 'Bitstamp returned no BTC/USD history.';
  }
}

export interface DailyClose {
  readonly dateMs: EpochMs;
  readonly close: number;
}

// MARK: Pure rules

function floorDiv(a: number, b: number): number {
  return Math.floor(a / b);
}

/** `YYYY-MM-DD` of the UTC day containing `epochMs` (`fx_rates.rs::day_key`). */
export function dayKey(epochMs: EpochMs): string {
  const dayStart = startOfDay(epochMs);
  const date = new Date(dayStart);
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** First millisecond of the UTC day containing `epochMs` (`fx_rates.rs::start_of_day`). */
export function startOfDay(epochMs: EpochMs): EpochMs {
  return floorDiv(epochMs, DAY_MS) * DAY_MS;
}

/** The day `key` (`YYYY-MM-DD`) names, as its first UTC millisecond (`fx_rates.rs::parse_day`). */
export function parseDay(key: string): EpochMs | undefined {
  const parts = key.split('-');
  if (parts.length !== 3) return undefined;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return undefined;
  }
  const ms = Date.UTC(year, month - 1, day);
  return Number.isFinite(ms) ? ms : undefined;
}

function currencyCode(currency: PortfolioCurrency): string {
  return currency.toUpperCase();
}

function isBtcOrUsd(currency: PortfolioCurrency): boolean {
  return currency === 'btc' || currency === 'usd';
}

/**
 * Units of `to` per unit of `from`, going through dollars (`fx_rates.rs::cross_rate`).
 * `fiatUsd` holds units per USD for fiat currencies, `btcUsd` the dollar price of one bitcoin.
 */
export function crossRate(
  from: PortfolioCurrency,
  to: PortfolioCurrency,
  fiatUsd: Readonly<Record<string, number>>,
  btcUsd?: number,
): number | undefined {
  const unitsPerUsd = (currency: PortfolioCurrency): number | undefined => {
    if (currency === 'usd') return 1;
    if (currency === 'btc') {
      return btcUsd !== undefined && btcUsd > 0 ? 1 / btcUsd : undefined;
    }
    const rate = fiatUsd[currencyCode(currency)];
    return rate !== undefined && Number.isFinite(rate) ? rate : undefined;
  };

  const usdPerUnit = (currency: PortfolioCurrency): number | undefined => {
    if (currency === 'usd') return 1;
    if (currency === 'btc') {
      return btcUsd !== undefined && btcUsd > 0 ? btcUsd : undefined;
    }
    const units = fiatUsd[currencyCode(currency)];
    return units !== undefined && Number.isFinite(units) && units !== 0 ? 1 / units : undefined;
  };

  if (to === 'usd') return usdPerUnit(from);
  if (from === 'usd') return unitsPerUsd(to);
  if (from === 'btc') {
    const a = usdPerUnit(from);
    const b = unitsPerUsd(to);
    return a !== undefined && b !== undefined ? a * b : undefined;
  }
  const source = unitsPerUsd(from);
  const destination = unitsPerUsd(to);
  if (source === undefined || destination === undefined || source === 0) return undefined;
  return destination / source;
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status < 600);
}

/** Seconds to wait before attempt `attempt + 1`: `Retry-After` (0…10), else `0.5 * 2^attempt` capped at 4. */
export function retryDelay(attempt: number, retryAfter?: number): number {
  if (retryAfter !== undefined && Number.isFinite(retryAfter)) {
    return Math.min(Math.max(retryAfter, 0), 10);
  }
  return Math.min(0.5 * 2 ** attempt, 4);
}

/** Newest wins on a date clash; oldest first (`fx_rates.rs::merge_closes`). */
export function mergeCloses(
  oldCloses: readonly DailyClose[],
  newCloses: readonly DailyClose[],
): DailyClose[] {
  const byDate = new Map<EpochMs, DailyClose>();
  for (const close of oldCloses) byDate.set(close.dateMs, close);
  for (const close of newCloses) byDate.set(close.dateMs, close);
  return [...byDate.values()].sort((a, b) => a.dateMs - b.dateMs);
}

/** Bitstamp OHLC JSON → daily closes; rows with bad timestamps or non-positive closes are dropped. */
export function parseBitstamp(body: string): FxResult<DailyClose[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { ok: false, error: { kind: 'invalid_response', provider: 'Bitstamp' } };
  }
  if (typeof value !== 'object' || value === null) {
    return { ok: false, error: { kind: 'invalid_response', provider: 'Bitstamp' } };
  }
  const data = (value as { data?: unknown }).data;
  if (
    typeof data !== 'object' ||
    data === null ||
    !Array.isArray((data as { ohlc?: unknown }).ohlc)
  ) {
    return { ok: false, error: { kind: 'invalid_response', provider: 'Bitstamp' } };
  }
  const ohlc = (data as { ohlc: unknown[] }).ohlc;
  const closes: DailyClose[] = [];
  for (const item of ohlc) {
    if (typeof item !== 'object' || item === null) continue;
    const rawTs = (item as { timestamp?: unknown }).timestamp;
    const rawClose = (item as { close?: unknown }).close;
    if (typeof rawTs !== 'string' || typeof rawClose !== 'string') continue;
    const seconds = Number(rawTs);
    const close = Number(rawClose);
    if (!Number.isFinite(seconds) || !Number.isFinite(close) || close <= 0) continue;
    closes.push({ dateMs: Math.trunc(seconds * 1_000), close });
  }
  return { ok: true, value: mergeCloses([], closes) };
}

/** The last close on or before `dayMs`, no more than a week old (`fx_rates.rs::close_on`). */
export function closeOn(closes: readonly DailyClose[], dayMs: EpochMs): number | undefined {
  for (let i = closes.length - 1; i >= 0; i -= 1) {
    const close = closes[i];
    if (
      close !== undefined &&
      close.dateMs <= dayMs &&
      dayMs - close.dateMs <= HISTORICAL_TOLERANCE_MS
    ) {
      return close.close;
    }
  }
  return undefined;
}

export interface FrankfurterFxItem {
  readonly date?: string;
  readonly quote: string;
  readonly rate: number;
}

/** Parses Frankfurter v2 `/v2/rates` array into `(date?, quote, rate)` items. */
export function parseFrankfurterFx(body: string): FxResult<FrankfurterFxItem[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { ok: false, error: { kind: 'invalid_response', provider: 'Frankfurter' } };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: { kind: 'invalid_response', provider: 'Frankfurter' } };
  }
  const items: FrankfurterFxItem[] = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) {
      return { ok: false, error: { kind: 'invalid_response', provider: 'Frankfurter' } };
    }
    const obj = raw as { date?: unknown; quote?: unknown; rate?: unknown };
    if (
      typeof obj.quote !== 'string' ||
      typeof obj.rate !== 'number' ||
      !Number.isFinite(obj.rate)
    ) {
      return { ok: false, error: { kind: 'invalid_response', provider: 'Frankfurter' } };
    }
    const date = typeof obj.date === 'string' ? obj.date : undefined;
    items.push(
      date !== undefined
        ? { date, quote: obj.quote, rate: obj.rate }
        : { quote: obj.quote, rate: obj.rate },
    );
  }
  return { ok: true, value: items };
}

// MARK: Default fetch transport

export function createFetchFxTransport(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = globalThis.fetch,
): FxTransport {
  return {
    async get(url: string): Promise<TransportResult> {
      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          signal: AbortSignal.timeout(20_000),
        });
        const rawRetryAfter = response.headers.get('retry-after');
        const parsedRetry =
          rawRetryAfter !== null && rawRetryAfter.trim() !== '' ? Number(rawRetryAfter) : undefined;
        const retryAfter =
          parsedRetry !== undefined && Number.isFinite(parsedRetry) ? parsedRetry : undefined;
        const body = await response.text();
        return {
          ok: true,
          reply: {
            status: response.status,
            body,
            ...(retryAfter !== undefined ? { retryAfter } : {}),
          },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: { kind: 'retryable', message } };
      }
    },
  };
}

// MARK: Disk caches

interface CurrentCache {
  fetchedAt: EpochMs;
  rates: Record<string, number>;
}

interface HistoricalCache {
  ratesByDay: Record<string, Record<string, number>>;
}

interface BitcoinCache {
  fetchedAt: EpochMs;
  closes: DailyClose[];
}

function loadJson<T>(directory: string | undefined, name: string): T | undefined {
  if (directory === undefined) return undefined;
  try {
    const text = readFileSync(join(directory, name), 'utf8');
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

function saveJson(directory: string | undefined, name: string, value: unknown): void {
  if (directory === undefined) return;
  try {
    mkdirSync(directory, { recursive: true });
    const target = join(directory, name);
    const temporary = join(directory, `${name}.tmp`);
    writeFileSync(temporary, JSON.stringify(value), 'utf8');
    renameSync(temporary, target);
  } catch {
    // Disk cache persistence is best-effort.
  }
}

// MARK: Service

export interface FxRateServiceOptions {
  readonly transport?: FxTransport;
  readonly btcSpot?: () => Promise<number | undefined> | number | undefined;
  readonly now?: () => EpochMs;
  readonly sleep?: (seconds: number) => Promise<void>;
  readonly directory?: string;
  readonly frankfurterUrl?: string;
  readonly bitstampUrl?: string;
}

/**
 * Frankfurter + Bitstamp currency conversion service ported from DegenView's `FxRateService`.
 *
 * Implements `ExchangeRates` so portfolios and alerts can read cached rates synchronously via
 * `rate(from, to, at?)`, while async callers (`ensureCurrent`, `ensureRange`, `conversion`,
 * `conversions`) populate and persist the cache.
 */
export class FxRateService implements ExchangeRates {
  readonly #transport: FxTransport;
  readonly #btcSpot: () => Promise<number | undefined> | number | undefined;
  readonly #now: () => EpochMs;
  readonly #sleep: (seconds: number) => Promise<void>;
  readonly #directory: string | undefined;
  readonly #frankfurterUrl: string;
  readonly #bitstampUrl: string;

  #current: CurrentCache | undefined;
  #historical: HistoricalCache;
  #bitcoin: BitcoinCache | undefined;
  #spot: { readonly fetchedAt: EpochMs; readonly price: number } | undefined;
  #queue: Promise<void> = Promise.resolve();

  constructor(options: FxRateServiceOptions = {}) {
    this.#transport = options.transport ?? createFetchFxTransport();
    this.#btcSpot = options.btcSpot ?? (() => undefined);
    this.#now = options.now ?? (() => Date.now());
    this.#sleep =
      options.sleep ??
      ((seconds) => new Promise((resolve) => setTimeout(resolve, Math.round(seconds * 1_000))));
    this.#directory = options.directory;
    this.#frankfurterUrl = options.frankfurterUrl ?? FRANKFURTER_FX_URL;
    this.#bitstampUrl = options.bitstampUrl ?? BITSTAMP_OHLC_URL;

    this.#current = loadJson<CurrentCache>(this.#directory, CURRENT_FILE);
    this.#historical = loadJson<HistoricalCache>(this.#directory, HISTORICAL_FILE) ?? {
      ratesByDay: {},
    };
    this.#bitcoin = loadJson<BitcoinCache>(this.#directory, BITCOIN_FILE);
  }

  /** Serializes network fetches so two concurrent callers never fetch the same range twice. */
  #serialized<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work, work);
    this.#queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Synchronous `ExchangeRates.rate`: reads from current or historical cache (including 7-day
   * weekend/holiday lookback). Triggers a background refresh if current rates are missing/stale.
   */
  rate(from: PortfolioCurrency, to: PortfolioCurrency, at?: EpochMs): number | undefined {
    if (from === to) return 1;
    const now = this.#now();

    if (at !== undefined) {
      const requested = startOfDay(at);
      const involvesBtc = from === 'btc' || to === 'btc';
      const btc =
        involvesBtc && this.#bitcoin !== undefined
          ? closeOn(this.#bitcoin.closes, requested)
          : undefined;
      if (involvesBtc && isBtcOrUsd(from) && isBtcOrUsd(to)) {
        return crossRate(from, to, {}, btc);
      }
      const found = this.#cachedHistorical(from, to, requested, btc);
      if (found !== undefined) return found.rate;
      // When valuing "today" before today's historical row has been fetched, fall back to current.
      if (requested >= startOfDay(now) - DAY_MS) {
        const current =
          this.#current !== undefined && now - this.#current.fetchedAt <= CURRENT_MAX_AGE_MS
            ? this.#current
            : undefined;
        if (current !== undefined) {
          return crossRate(from, to, current.rates, btc);
        }
      }
      return undefined;
    }

    if (isBtcOrUsd(from) && isBtcOrUsd(to)) {
      const spot =
        this.#spot !== undefined && now - this.#spot.fetchedAt < BTC_SPOT_FRESH_MS
          ? this.#spot.price
          : undefined;
      if (spot !== undefined) {
        return crossRate(from, to, {}, spot);
      }
    }

    const current =
      this.#current !== undefined && now - this.#current.fetchedAt <= CURRENT_MAX_AGE_MS
        ? this.#current
        : undefined;
    if (current === undefined) return undefined;

    const btc =
      from === 'btc' || to === 'btc'
        ? this.#spot !== undefined && now - this.#spot.fetchedAt < BTC_SPOT_FRESH_MS
          ? this.#spot.price
          : undefined
        : undefined;
    return crossRate(from, to, current.rates, btc);
  }

  /** Warms current fiat rates (and BTC spot if available). Best-effort: never throws. */
  async ensureCurrent(): Promise<void> {
    await this.#serialized(async () => {
      const now = this.#now();
      const stale =
        this.#current === undefined || now - this.#current.fetchedAt > CURRENT_REFRESH_MS;
      if (stale) {
        await this.#refreshCurrentFiat();
      }
      await this.#currentBitcoinUsd();
    });
  }

  /** Warms historical fiat (and optionally BTC) rates covering `[fromMs, toMs]`. */
  async ensureRange(fromMs: EpochMs, toMs: EpochMs, involvesBtc = false): Promise<void> {
    if (toMs < fromMs) return;
    await this.#serialized(async () => {
      if (involvesBtc) {
        await this.#refreshBitcoin(false);
      }
      const firstDay = startOfDay(fromMs);
      const lastDay = startOfDay(toMs);
      let hasMissing = false;
      for (let day = firstDay; day <= lastDay; day += DAY_MS) {
        if (this.#cachedHistorical('usd', 'eur', day, undefined) === undefined) {
          hasMissing = true;
          break;
        }
      }
      if (!hasMissing) return;

      let start = firstDay - 7 * DAY_MS;
      while (start <= lastDay) {
        const rangeEnd = Math.min(start + 364 * DAY_MS, lastDay);
        const res = await this.#fetchHistoricalFiat(start, rangeEnd);
        if (!res.ok) break;
        start = rangeEnd + DAY_MS;
      }
    });
  }

  /** Compatibility entry point: current rate, or `undefined` on error. */
  async currentRate(from: PortfolioCurrency, to: PortfolioCurrency): Promise<number | undefined> {
    const res = await this.conversion(from, to);
    return res.ok ? res.value.rate : undefined;
  }

  /** Units of `to` per unit of `from`, now (`on === undefined`) or on a UTC day. */
  async conversion(
    from: PortfolioCurrency,
    to: PortfolioCurrency,
    on?: EpochMs,
  ): Promise<FxResult<Conversion>> {
    if (from === to) {
      return {
        ok: true,
        value: {
          rate: 1,
          observationMs: on ?? this.#now(),
          isCached: false,
        },
      };
    }
    return this.#serialized(async () =>
      on !== undefined
        ? this.#historicalConversion(from, to, on)
        : this.#currentConversion(from, to),
    );
  }

  /**
   * Rates for many dates at once (`fx_rates.rs::conversions`): one history fetch per missing range
   * rather than one per date.
   */
  async conversions(
    from: PortfolioCurrency,
    to: PortfolioCurrency,
    dates: readonly EpochMs[],
  ): Promise<Map<EpochMs, FxResult<Conversion>>> {
    return this.#serialized(async () => {
      const uniqueDays = [...new Set(dates.map((d) => startOfDay(d)))].sort((a, b) => a - b);

      const bitcoinByDay = new Map<EpochMs, number>();
      if (from === 'btc' || to === 'btc') {
        const history = await this.#refreshBitcoin(false);
        if (!history.ok) {
          const failed = new Map<EpochMs, FxResult<Conversion>>();
          for (const date of dates) failed.set(date, history);
          return failed;
        }
        for (const day of uniqueDays) {
          const close = closeOn(history.value, day);
          if (close !== undefined) bitcoinByDay.set(day, close);
        }
      }

      const needsFiat = !(isBtcOrUsd(from) && isBtcOrUsd(to));
      const fresh = new Set<EpochMs>();
      if (needsFiat) {
        const missing = uniqueDays.filter(
          (day) => this.#cachedHistorical(from, to, day, bitcoinByDay.get(day)) === undefined,
        );
        const first = missing[0];
        const last = missing.at(-1);
        if (first !== undefined && last !== undefined) {
          let start = first - 7 * DAY_MS;
          let failed = false;
          while (start <= last) {
            const rangeEnd = Math.min(start + 364 * DAY_MS, last);
            const fetched = await this.#fetchHistoricalFiat(start, rangeEnd);
            if (!fetched.ok) {
              failed = true;
              break;
            }
            start = rangeEnd + DAY_MS;
          }
          if (!failed) {
            for (const day of missing) fresh.add(day);
          }
        }
      }

      const out = new Map<EpochMs, FxResult<Conversion>>();
      for (const date of dates) {
        const day = startOfDay(date);
        const btc = bitcoinByDay.get(day);
        if (from === to) {
          out.set(date, { ok: true, value: { rate: 1, observationMs: day, isCached: false } });
          continue;
        }
        if (!needsFiat) {
          const rate = crossRate(from, to, {}, btc);
          if (rate !== undefined) {
            out.set(date, { ok: true, value: { rate, observationMs: day, isCached: false } });
            continue;
          }
        }
        const found = this.#cachedHistorical(from, to, day, btc);
        if (found !== undefined) {
          out.set(date, {
            ok: true,
            value: { ...found, isCached: !fresh.has(day) },
          });
        } else {
          out.set(date, {
            ok: false,
            error: { kind: 'rate_unavailable', from, to, dateMs: date },
          });
        }
      }
      return out;
    });
  }

  /** Exposed for tests verifying Bitstamp multi-batch pagination (`refresh_bitcoin`). */
  async refreshBitcoin(force = false): Promise<FxResult<DailyClose[]>> {
    return this.#serialized(() => this.#refreshBitcoin(force));
  }

  // MARK: Current

  async #currentConversion(
    from: PortfolioCurrency,
    to: PortfolioCurrency,
  ): Promise<FxResult<Conversion>> {
    const now = this.#now();
    if (isBtcOrUsd(from) && isBtcOrUsd(to)) {
      const btc = await this.#currentBitcoinUsd();
      const rate = btc !== undefined ? crossRate(from, to, {}, btc) : undefined;
      if (rate !== undefined) {
        return { ok: true, value: { rate, observationMs: now, isCached: false } };
      }
    }

    let isCached = true;
    const stale = this.#current === undefined || now - this.#current.fetchedAt > CURRENT_REFRESH_MS;
    if (stale) {
      const refreshed = await this.#refreshCurrentFiat();
      if (!refreshed.ok) return refreshed;
      isCached = !refreshed.value;
    }

    const unavailable: FxError = { kind: 'rate_unavailable', from, to };
    const current =
      this.#current !== undefined && now - this.#current.fetchedAt <= CURRENT_MAX_AGE_MS
        ? this.#current
        : undefined;
    if (current === undefined) {
      return { ok: false, error: unavailable };
    }

    const btc = from === 'btc' || to === 'btc' ? await this.#currentBitcoinUsd() : undefined;
    const rate = crossRate(from, to, current.rates, btc);
    if (rate === undefined) {
      return { ok: false, error: unavailable };
    }
    return {
      ok: true,
      value: { rate, observationMs: current.fetchedAt, isCached },
    };
  }

  async #refreshCurrentFiat(): Promise<FxResult<boolean>> {
    const url = `${this.#frankfurterUrl}?base=USD&quotes=${FRANKFURTER_FX_QUOTES}`;
    const body = await this.#request(url);
    const parsed = body.ok ? parseFrankfurterFx(body.value) : body;
    if (parsed.ok) {
      const rates: Record<string, number> = {};
      for (const item of parsed.value) {
        rates[item.quote] = item.rate;
      }
      const next: CurrentCache = { fetchedAt: this.#now(), rates };
      saveJson(this.#directory, CURRENT_FILE, next);
      this.#current = next;
      return { ok: true, value: true };
    }
    if (this.#current !== undefined) {
      return { ok: true, value: false };
    }
    return parsed;
  }

  async #currentBitcoinUsd(): Promise<number | undefined> {
    const now = this.#now();
    if (this.#spot !== undefined && now - this.#spot.fetchedAt < BTC_SPOT_FRESH_MS) {
      return this.#spot.price;
    }
    const price = await this.#btcSpot();
    if (price === undefined || !Number.isFinite(price) || price <= 0) return undefined;
    this.#spot = { fetchedAt: now, price };
    return price;
  }

  // MARK: Historical

  async #historicalConversion(
    from: PortfolioCurrency,
    to: PortfolioCurrency,
    date: EpochMs,
  ): Promise<FxResult<Conversion>> {
    const requested = startOfDay(date);
    const involvesBtc = from === 'btc' || to === 'btc';
    let btc: number | undefined;
    if (involvesBtc) {
      const history = await this.#refreshBitcoin(false);
      if (!history.ok) return history;
      btc = closeOn(history.value, requested);
    }
    if (involvesBtc && isBtcOrUsd(from) && isBtcOrUsd(to)) {
      const rate = crossRate(from, to, {}, btc);
      if (rate !== undefined) {
        return { ok: true, value: { rate, observationMs: requested, isCached: false } };
      }
    }
    const cached = this.#cachedHistorical(from, to, requested, btc);
    if (cached !== undefined) {
      return { ok: true, value: cached };
    }
    const fetched = await this.#fetchHistoricalFiat(requested - 7 * DAY_MS, requested);
    if (!fetched.ok) return fetched;
    const after = this.#cachedHistorical(from, to, requested, btc);
    if (after !== undefined) {
      return { ok: true, value: { ...after, isCached: false } };
    }
    return {
      ok: false,
      error: { kind: 'rate_unavailable', from, to, dateMs: date },
    };
  }

  #cachedHistorical(
    from: PortfolioCurrency,
    to: PortfolioCurrency,
    requested: EpochMs,
    btcUsd: number | undefined,
  ): Conversion | undefined {
    for (let offset = 0; offset <= 7; offset += 1) {
      const candidate = requested - offset * DAY_MS;
      const rates = this.#historical.ratesByDay[dayKey(candidate)];
      if (rates === undefined) continue;
      const rate = crossRate(from, to, rates, btcUsd);
      if (rate !== undefined) {
        return { rate, observationMs: candidate, isCached: true };
      }
    }
    return undefined;
  }

  async #fetchHistoricalFiat(start: EpochMs, end: EpochMs): Promise<FxResult<void>> {
    const url = `${this.#frankfurterUrl}?base=USD&quotes=${FRANKFURTER_FX_QUOTES}&from=${dayKey(start)}&to=${dayKey(end)}`;
    const body = await this.#request(url);
    if (!body.ok) return body;
    const parsed = parseFrankfurterFx(body.value);
    if (!parsed.ok) return parsed;
    for (const item of parsed.value) {
      if (item.date === undefined) continue;
      const dayRates = this.#historical.ratesByDay[item.date] ?? {};
      dayRates[item.quote] = item.rate;
      this.#historical.ratesByDay[item.date] = dayRates;
    }
    saveJson(this.#directory, HISTORICAL_FILE, this.#historical);
    return { ok: true, value: undefined };
  }

  // MARK: Bitcoin history

  async #refreshBitcoin(force: boolean): Promise<FxResult<DailyClose[]>> {
    const now = this.#now();
    const cached = this.#bitcoin;
    if (!force && cached !== undefined && now - cached.fetchedAt < BTC_HISTORY_LIFETIME_MS) {
      return { ok: true, value: [...cached.closes] };
    }

    let fetched: FxResult<DailyClose[]>;
    if (cached !== undefined && cached.closes.length > 0) {
      const batch = await this.#bitcoinBatch(now);
      fetched = batch.ok ? { ok: true, value: mergeCloses(cached.closes, batch.value) } : batch;
    } else {
      fetched = await this.#bitcoinFullHistory(now);
    }

    if (fetched.ok && fetched.value.length === 0) {
      fetched = { ok: false, error: { kind: 'empty_bitcoin_history' } };
    }

    if (fetched.ok) {
      const next: BitcoinCache = { fetchedAt: now, closes: fetched.value };
      saveJson(this.#directory, BITCOIN_FILE, next);
      this.#bitcoin = next;
      return { ok: true, value: [...fetched.value] };
    }
    if (cached !== undefined && cached.closes.length > 0) {
      return { ok: true, value: [...cached.closes] };
    }
    return fetched;
  }

  async #bitcoinFullHistory(endMs: EpochMs): Promise<FxResult<DailyClose[]>> {
    let result: DailyClose[] = [];
    let cursor = endMs;
    while (true) {
      const batch = await this.#bitcoinBatch(cursor);
      if (!batch.ok) return batch;
      if (batch.value.length === 0) break;
      result = mergeCloses(result, batch.value);
      const earliest = batch.value[0]?.dateMs;
      if (earliest === undefined) break;
      const next = earliest - 1_000;
      if (batch.value.length !== BITSTAMP_BATCH || next >= cursor) break;
      cursor = next;
    }
    return { ok: true, value: result };
  }

  async #bitcoinBatch(endMs: EpochMs): Promise<FxResult<DailyClose[]>> {
    const endSec = floorDiv(endMs, 1_000);
    const url = `${this.#bitstampUrl}?step=86400&limit=${BITSTAMP_BATCH}&end=${endSec}&exclude_current_candle=true`;
    const reply = await this.#transport.get(url);
    if (!reply.ok) {
      return { ok: false, error: { kind: 'network', message: reply.error.message } };
    }
    if (reply.reply.status < 200 || reply.reply.status >= 300) {
      return { ok: false, error: { kind: 'invalid_response', provider: 'Bitstamp' } };
    }
    return parseBitstamp(reply.reply.body);
  }

  // MARK: HTTP with retry

  async #request(url: string): Promise<FxResult<string>> {
    for (let attempt = 0; attempt < MAXIMUM_ATTEMPTS; attempt += 1) {
      const last = attempt + 1 >= MAXIMUM_ATTEMPTS;
      const outcome = await this.#transport.get(url);
      if (outcome.ok) {
        if (outcome.reply.status >= 200 && outcome.reply.status < 300) {
          return { ok: true, value: outcome.reply.body };
        }
        if (last || !isRetryableStatus(outcome.reply.status)) {
          return { ok: false, error: { kind: 'http', status: outcome.reply.status } };
        }
        await this.#sleep(retryDelay(attempt, outcome.reply.retryAfter));
        continue;
      }
      if (outcome.error.kind === 'retryable') {
        if (last) {
          return { ok: false, error: { kind: 'network', message: outcome.error.message } };
        }
        await this.#sleep(retryDelay(attempt, undefined));
        continue;
      }
      return { ok: false, error: { kind: 'network', message: outcome.error.message } };
    }
    return { ok: false, error: { kind: 'network', message: 'exhausted retries' } };
  }
}

export function createFxRateService(options: FxRateServiceOptions = {}): FxRateService {
  return new FxRateService(options);
}
