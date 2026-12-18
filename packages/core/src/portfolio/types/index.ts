// Ported from DegenView src/model/portfolio/mod.rs (GPL-3.0-only).
// The portfolio model. Portfolios, assets, transactions and holdings are the protocol's own
// shapes; this module adds what only the ledger keeps (its stored state, quotes, errors) and the
// helpers mod.rs defines on them.

import type { EntityId, EpochMs } from '@md/protocol/base';
import {
  MAX_PORTFOLIO_NAME_CHARS,
  type Portfolio,
  type PortfolioAsset,
  type PortfolioCurrency,
  type PortfolioHolding,
  type PortfolioTransaction,
  type PortfolioTransactionType,
  type ValuationSnapshot,
} from '@md/protocol/portfolio';

/** Rules for the name typed into the create-portfolio sheet (`portfolio::MAX_NAME_LENGTH`). */
export const MAX_NAME_LENGTH = MAX_PORTFOLIO_NAME_CHARS;

/** Separates an equity ticker from its company name in a search label ("AAPL — Apple Inc."). */
const NAME_SEPARATOR = ' — ';

/** Result discriminated union used across portfolio validation, accounting and ledger mutations. */
export type PortfolioResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: PortfolioError };

export function ok<T>(value: T): PortfolioResult<T> {
  return { ok: true, value };
}

export function err<T = never>(error: PortfolioError): PortfolioResult<T> {
  return { ok: false, error };
}

/**
 * The currency a pair's quote asset is priced in. Dollar stablecoins count as USD;
 * a quote this app can't convert falls back to USD.
 */
export function currencyFromQuoteSymbol(quote: string | null | undefined): PortfolioCurrency {
  switch (quote?.toUpperCase()) {
    case 'USDT':
    case 'USDC':
      return 'usd';
    case 'EUR':
      return 'eur';
    case 'GBP':
      return 'gbp';
    case 'JPY':
      return 'jpy';
    case 'CHF':
      return 'chf';
    case 'BTC':
      return 'btc';
    default:
      return 'usd';
  }
}

/** The currency's sign, for badges: `$`, `€`, `£`, `¥`, `Fr`, `₿`. */
export function currencyGlyph(currency: PortfolioCurrency): string {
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
      return 'Fr';
    case 'btc':
      return '₿';
  }
}

export function currencyDisplayName(currency: PortfolioCurrency): string {
  switch (currency) {
    case 'usd':
      return 'US Dollar';
    case 'eur':
      return 'Euro';
    case 'gbp':
      return 'British Pound';
    case 'jpy':
      return 'Japanese Yen';
    case 'chf':
      return 'Swiss Franc';
    case 'btc':
      return 'Bitcoin';
  }
}

export function transactionAddsQuantity(kind: PortfolioTransactionType): boolean {
  switch (kind) {
    case 'buy':
    case 'transfer_in':
    case 'reward':
    case 'staking_reward':
    case 'airdrop':
    case 'mining':
    case 'interest':
      return true;
    case 'sell':
    case 'transfer_out':
    case 'fee':
    case 'adjustment':
      return false;
  }
}

export function transactionRemovesQuantity(kind: PortfolioTransactionType): boolean {
  switch (kind) {
    case 'sell':
    case 'transfer_out':
    case 'fee':
      return true;
    case 'buy':
    case 'transfer_in':
    case 'reward':
    case 'staking_reward':
    case 'airdrop':
    case 'mining':
    case 'interest':
    case 'adjustment':
      return false;
  }
}

/** The ticker alone, without trading pair or company name: `BTC/USDT` → `BTC`. */
export function assetDisplayTicker(asset: Pick<PortfolioAsset, 'symbol'>): string {
  const label = asset.symbol.split(NAME_SEPARATOR)[0] ?? asset.symbol;
  const base = label.split('/')[0] ?? label;
  return base.trim().toUpperCase();
}

/** A name the symbol itself carries (Alpaca labels equities "AAPL — Apple Inc."), if any. */
export function embeddedAssetName(asset: Pick<PortfolioAsset, 'symbol'>): string | undefined {
  const parts = asset.symbol.split(NAME_SEPARATOR);
  if (parts.length < 2) return undefined;
  const name = parts[1]?.trim() ?? '';
  return name.length === 0 ? undefined : name;
}

export function holdingTotalPnl(
  holding: Pick<PortfolioHolding, 'unrealizedPnl' | 'realizedPnl'>,
): number | undefined {
  return holding.unrealizedPnl !== undefined
    ? holding.unrealizedPnl + holding.realizedPnl
    : undefined;
}

export function holdingPnlPercent(
  holding: Pick<PortfolioHolding, 'costBasis' | 'unrealizedPnl'>,
): number | undefined {
  if (holding.costBasis === 0 || holding.unrealizedPnl === undefined) {
    return undefined;
  }
  return holding.unrealizedPnl / holding.costBasis;
}

export function holdingDayChangePercent(
  holding: Pick<PortfolioHolding, 'price' | 'previousDayPrice'>,
): number | undefined {
  if (
    holding.price === undefined ||
    holding.previousDayPrice === undefined ||
    holding.previousDayPrice === 0
  ) {
    return undefined;
  }
  return (holding.price - holding.previousDayPrice) / holding.previousDayPrice;
}

/**
 * A point-in-time valuation of one portfolio (DegenView's `PortfolioSnapshot`): the protocol's
 * `ValuationSnapshot`, which covers a selection, plus the portfolio it belongs to.
 */
export interface PortfolioSnapshot extends ValuationSnapshot {
  readonly portfolioId: EntityId;
}

export function fromProtocolValuationSnapshot(
  portfolioId: EntityId,
  snapshot: ValuationSnapshot,
): PortfolioSnapshot {
  return { ...snapshot, portfolioId };
}

export function toProtocolValuationSnapshot(snapshot: PortfolioSnapshot): ValuationSnapshot {
  return {
    time: snapshot.time,
    value: snapshot.value,
    netContributions: snapshot.netContributions,
    realizedPnl: snapshot.realizedPnl,
    unrealizedPnl: snapshot.unrealizedPnl,
    complete: snapshot.complete,
  };
}

/** The persisted portfolio store contents (DegenView's `PortfolioLedgerSnapshot`). */
export interface PortfolioLedgerSnapshot {
  readonly portfolios: readonly Portfolio[];
  readonly transactions: readonly PortfolioTransaction[];
  readonly historicalSnapshots: readonly PortfolioSnapshot[];
  readonly selectedPortfolioId: EntityId | null;
  readonly invalidatedAfter: Readonly<Record<EntityId, EpochMs>>;
}

export function emptyLedgerSnapshot(): PortfolioLedgerSnapshot {
  return {
    portfolios: [],
    transactions: [],
    historicalSnapshots: [],
    selectedPortfolioId: null,
    invalidatedAfter: {},
  };
}

/** A market price for one asset, fetched live (DegenView's `PortfolioQuote`). */
export interface PortfolioQuote {
  readonly price: number;
  readonly previousDayPrice?: number | undefined;
  /** Epoch milliseconds. */
  readonly timestamp: EpochMs;
}

/** Portfolio validation and accounting failures (DegenView's `PortfolioError`). */
export type PortfolioError =
  | { readonly kind: 'portfolio_not_found' }
  | { readonly kind: 'transaction_not_found' }
  | { readonly kind: 'invalid_quantity' }
  | { readonly kind: 'missing_price' }
  | { readonly kind: 'insufficient_holdings'; readonly available: number }
  | {
      readonly kind: 'unsupported_currency';
      readonly from: PortfolioCurrency;
      readonly to: PortfolioCurrency;
    }
  | { readonly kind: 'duplicate_external_transaction' }
  | { readonly kind: 'invalid_price' }
  | { readonly kind: 'invalid_asset' };

/**
 * A number as Rust's `{}` writes an `f64`: the shortest digits that read back, like `String`,
 * but never in exponent form, so the dust a sale fell short by reads `0.00000005`, not `5e-8`.
 */
function displayNumber(value: number): string {
  if (Number.isNaN(value)) {
    return 'NaN';
  }
  const sign = value < 0 || Object.is(value, -0) ? '-' : '';
  const magnitude = Math.abs(value);
  if (magnitude === Number.POSITIVE_INFINITY) {
    return `${sign}inf`;
  }
  const text = String(magnitude);
  const exponential = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (exponential === null) {
    return `${sign}${text}`;
  }
  const [, lead = '', rest = '', power = '0'] = exponential;
  const exponent = Number(power);
  return exponent < 0
    ? `${sign}0.${'0'.repeat(-exponent - 1)}${lead}${rest}`
    : `${sign}${lead}${rest}${'0'.repeat(exponent - rest.length)}`;
}

export function portfolioErrorMessage(error: PortfolioError): string {
  switch (error.kind) {
    case 'portfolio_not_found':
      return 'Portfolio not found.';
    case 'transaction_not_found':
      return 'Transaction not found.';
    case 'invalid_quantity':
      return 'Quantity must be greater than zero.';
    case 'missing_price':
      return 'A price is required for this transaction type.';
    case 'insufficient_holdings':
      return `Insufficient holdings at that date (available: ${displayNumber(error.available)}).`;
    case 'unsupported_currency':
      return `Historical conversion from ${currencyDisplayName(error.from)} to ${currencyDisplayName(error.to)} is unavailable.`;
    case 'duplicate_external_transaction':
      return 'This imported transaction already exists.';
    case 'invalid_price':
      return 'The price cannot be negative.';
    case 'invalid_asset':
      return 'The transaction has no asset.';
  }
}

function toAsciiLowerCase(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : text.charAt(i);
  }
  return out;
}

export function normalizeName(name: string): string {
  return Array.from(name.trim()).slice(0, MAX_NAME_LENGTH).join('');
}

export function isValidName(name: string): boolean {
  return normalizeName(name).length > 0;
}

/** Whether another portfolio already has this name (ignoring case and surrounding spaces). */
export function isDuplicateName(name: string, existing: readonly string[]): boolean {
  const wanted = normalizeName(name);
  if (wanted.length === 0) {
    return false;
  }
  const wantedLower = toAsciiLowerCase(wanted);
  return existing.some((other) => toAsciiLowerCase(normalizeName(other)) === wantedLower);
}

/**
 * "Main Copy", then "Main Copy 2", and so on: a name no portfolio in `existing` has, and
 * short enough to be kept whole (a long name gives up its end, not the suffix).
 */
export function uniqueCopyName(base: string, existing: readonly string[]): string {
  const normalized = normalizeName(base);
  const baseChars = Array.from(normalized);
  for (let number = 1; ; number += 1) {
    const suffix = number === 1 ? ' Copy' : ` Copy ${number}`;
    const suffixLength = Array.from(suffix).length;
    const room = Math.max(0, MAX_NAME_LENGTH - suffixLength);
    const stem = baseChars.slice(0, room).join('').trimEnd();
    const candidate = `${stem}${suffix}`;
    if (!isDuplicateName(candidate, existing)) {
      return candidate;
    }
  }
}
