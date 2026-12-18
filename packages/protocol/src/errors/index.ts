// The error format of every route: RFC 9457 problem details with our closed `code`. Code decides on
// `code`, never on `title` or `detail`, which are written for the person using the app.
import { z } from 'zod';
import { Revision } from '../base/index.ts';

/**
 * Every failure a route can answer with, by domain. DegenView's own error enums are cited where a
 * code stands for one of their variants.
 */
export const ERROR_CODES = [
  // Any route.
  /** A path parameter, the query or the body does not match its schema; `issues` says where. */
  'invalid_request',
  /** No signed-in session: the cookie is missing, expired or revoked. Sign in again. */
  'unauthenticated',
  /** The entity a path names does not exist (or no longer does). */
  'not_found',
  /** The write was based on an older revision; `revision` is the one the server holds now. */
  'revision_conflict',
  /** The body is larger than the server accepts. */
  'payload_too_large',
  /** Too many requests from this client (sign-in attempts above all); `retryAfterMs` says when to retry. */
  'rate_limited',
  /** A fault of the server's own; the request may be retried. */
  'internal_error',
  /**
   * The saved data could not be read or written, so changes are refused to protect it
   * (DegenView's `WatchlistError::PersistenceUnavailable` and `SaveFailed`).
   */
  'storage_unavailable',

  // auth/
  /** The first-run password has not been set yet: run setup before signing in. */
  'setup_required',
  /** Setup has already been done; the password can only be changed by a signed-in session. */
  'setup_already_done',
  /** First-run setup from another device without the code in the server's log, or with a wrong one. */
  'invalid_setup_code',
  /** The password is wrong (signing in, or the current password of a change). */
  'invalid_credentials',

  // market/ (DegenView's `ProviderError` and `provider::classify_status`)
  /** The provider does not list this market (Binance or Alpaca HTTP 400, Coinbase 404, …). */
  'unknown_market',
  /** No candle of the provider reaches this timeframe (`ProviderError::UnsupportedInterval`). */
  'unsupported_timeframe',
  /** The provider needs an API key and none is saved (`ProviderError::MissingKey`). */
  'provider_missing_key',
  /** The provider said too many requests (HTTP 429, or its own rate-limit code); `retryAfterMs` says when. */
  'provider_rate_limited',
  /** The provider refuses the server's country or region (Bybit and Gate.io answer HTTP 403). */
  'provider_region_blocked',
  /** The request to the provider failed or got an error status (`ProviderError::Network`). */
  'provider_unavailable',
  /** The provider answered with something other than what it documents (`ProviderError::Data`). */
  'provider_data_error',

  // ws/
  /** The connection holds `MAX_SUBSCRIPTIONS` subscriptions already. */
  'too_many_subscriptions',

  // watchlist/ (DegenView's `WatchlistError`)
  /** The market is already in this watchlist (`Duplicate`). */
  'watchlist_duplicate_market',
  /** The list holds `MAX_WATCHLIST_ENTRIES` rows already (`ListFull`). */
  'watchlist_full',
  /** There are `MAX_WATCHLISTS` lists already (`TooManyLists`). */
  'too_many_watchlists',
  /** The Favorites list can be renamed but not deleted. */
  'favorites_not_deletable',

  // alert/ (DegenView's `AlertRejectReason`)
  /** An alert with the same market, condition, currency and frequency exists (`Duplicate`). */
  'alert_duplicate',
  /** There are `MAX_ALERTS` alerts already (`LimitReached`). */
  'alert_limit_reached',
  /** A delivery target names a webhook endpoint that does not exist. */
  'unknown_webhook_endpoint',
  /** A Pine alert's script does not compile; `detail` carries the first diagnostic. */
  'pine_compile_error',
  /** A Pine alert's script has no `alert()` or `alertcondition()` call (DegenView's "No alerts in this script"). */
  'pine_no_alert_calls',

  // webhook/ (DegenView's `WebhookDeliveryError`, for the faults a saved endpoint can have)
  /** The URL template is not a full address with a host (`InvalidUrl`). */
  'webhook_invalid_url',
  /** The URL is not `http://` or `https://` (`UnsupportedScheme`). */
  'webhook_unsupported_scheme',
  /** The URL's port is outside 1–65535 (`UnsupportedPort`). */
  'webhook_unsupported_port',
  /** `{{secret}}` sits in the scheme, user info, host or port of the URL (`SecretInHost`). */
  'webhook_secret_in_host',
  /** A header name or value is not allowed, is reserved or is repeated (`InvalidHeader`). */
  'webhook_invalid_header',

  // paper/ (DegenView's `PaperTradingError`)
  /** The quantity is under the market's minimum or off its increment (`InvalidQuantity`). */
  'paper_invalid_quantity',
  /** A price is missing, not positive or off the market's tick (`InvalidPrice`). */
  'paper_invalid_price',
  /** The order needs more margin than the account has free (`InsufficientFunds`). */
  'paper_insufficient_funds',
  /** No executable price for the market is known yet (`NoMarketData`). */
  'paper_no_market_data',
  /** The market's price is too old to simulate an order on (`StaleMarketData`). */
  'paper_stale_market_data',
  /** The market's quote currency cannot be converted to the account's (`UnsupportedCurrencyConversion`). */
  'paper_unsupported_currency',
  /** Paper trading does not support this market (`UnsupportedSymbol`). */
  'paper_unsupported_market',
  /** The order is filled, canceled or otherwise past changing (`InvalidTransition`). */
  'paper_order_not_modifiable',

  // portfolio/ (DegenView's `PortfolioError`)
  /** Another portfolio already has this name (ignoring case and surrounding spaces). */
  'portfolio_duplicate_name',
  /** The ledger would sell, send or pay more of an asset than it holds at that date (`InsufficientHoldings`). */
  'portfolio_insufficient_holdings',
  /** An imported transaction with this source and external id already exists (`DuplicateExternalTransaction`). */
  'portfolio_duplicate_external_transaction',
  /** The CSV import has errors; its preview lists them. */
  'portfolio_import_invalid',
  /** The stored ledger cannot be replayed (a sale of more than was held), so it is not valued. */
  'portfolio_ledger_invalid',
] as const;
export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** The HTTP status each code is answered with; a problem's `status` always matches its code. */
export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  invalid_request: 400,
  unauthenticated: 401,
  not_found: 404,
  revision_conflict: 409,
  payload_too_large: 413,
  rate_limited: 429,
  internal_error: 500,
  storage_unavailable: 503,
  setup_required: 409,
  setup_already_done: 409,
  invalid_setup_code: 403,
  invalid_credentials: 401,
  unknown_market: 404,
  unsupported_timeframe: 422,
  provider_missing_key: 409,
  provider_rate_limited: 503,
  provider_region_blocked: 451,
  provider_unavailable: 502,
  provider_data_error: 502,
  too_many_subscriptions: 429,
  watchlist_duplicate_market: 409,
  watchlist_full: 409,
  too_many_watchlists: 409,
  favorites_not_deletable: 409,
  alert_duplicate: 409,
  alert_limit_reached: 409,
  unknown_webhook_endpoint: 422,
  pine_compile_error: 422,
  pine_no_alert_calls: 422,
  webhook_invalid_url: 422,
  webhook_unsupported_scheme: 422,
  webhook_unsupported_port: 422,
  webhook_secret_in_host: 422,
  webhook_invalid_header: 422,
  paper_invalid_quantity: 422,
  paper_invalid_price: 422,
  paper_insufficient_funds: 422,
  paper_no_market_data: 409,
  paper_stale_market_data: 409,
  paper_unsupported_currency: 422,
  paper_unsupported_market: 422,
  paper_order_not_modifiable: 409,
  portfolio_duplicate_name: 409,
  portfolio_insufficient_holdings: 422,
  portfolio_duplicate_external_transaction: 409,
  portfolio_import_invalid: 422,
  portfolio_ledger_invalid: 409,
};

/**
 * The problem's `title`: a short summary of the code for the person using the app, the same on
 * every occurrence (RFC 9457 §3.1.3). What happened this time goes in `detail`.
 */
export const ERROR_TITLES: Readonly<Record<ErrorCode, string>> = {
  invalid_request: 'Something in the request isn’t valid',
  unauthenticated: 'Please sign in',
  not_found: 'Not found',
  revision_conflict: 'Changed somewhere else',
  payload_too_large: 'Too much to send at once',
  rate_limited: 'Too many attempts',
  internal_error: 'Something went wrong',
  storage_unavailable: 'Your data can’t be saved right now',
  setup_required: 'Set a password first',
  setup_already_done: 'The password is already set',
  invalid_setup_code: 'Wrong setup code',
  invalid_credentials: 'Wrong password',
  unknown_market: 'Market not found',
  unsupported_timeframe: 'Timeframe not available',
  provider_missing_key: 'API key needed',
  provider_rate_limited: 'The data provider is busy',
  provider_region_blocked: 'Not available in this region',
  provider_unavailable: 'The data provider isn’t answering',
  provider_data_error: 'The data provider sent something unexpected',
  too_many_subscriptions: 'Too many live feeds',
  watchlist_duplicate_market: 'Already in this watchlist',
  watchlist_full: 'Watchlist full',
  too_many_watchlists: 'Too many watchlists',
  favorites_not_deletable: 'Favorites can’t be deleted',
  alert_duplicate: 'This alert already exists',
  alert_limit_reached: 'Too many alerts',
  unknown_webhook_endpoint: 'Webhook not found',
  pine_compile_error: 'The script has errors',
  pine_no_alert_calls: 'No alerts in this script',
  webhook_invalid_url: 'Enter a full address',
  webhook_unsupported_scheme: 'Use an http:// or https:// address',
  webhook_unsupported_port: 'The port must be between 1 and 65535',
  webhook_secret_in_host: 'The secret can’t go in the host',
  webhook_invalid_header: 'A header isn’t allowed',
  paper_invalid_quantity: 'Check the quantity',
  paper_invalid_price: 'Check the price',
  paper_insufficient_funds: 'Not enough available funds',
  paper_no_market_data: 'No price for this market yet',
  paper_stale_market_data: 'The price is out of date',
  paper_unsupported_currency: 'Currency not supported for this account',
  paper_unsupported_market: 'Paper trading doesn’t support this market',
  paper_order_not_modifiable: 'The order can no longer be changed',
  portfolio_duplicate_name: 'A portfolio already has this name',
  portfolio_insufficient_holdings: 'Not enough holdings at that date',
  portfolio_duplicate_external_transaction: 'This transaction is already imported',
  portfolio_import_invalid: 'The file has errors',
  portfolio_ledger_invalid: 'The portfolio can’t be valued',
};

/** The codes a problem may carry `retryAfterMs` with. */
export const RETRYABLE_CODES = [
  'rate_limited',
  'provider_rate_limited',
] as const satisfies readonly ErrorCode[];

/**
 * The problem type URI of a code: a relative reference (RFC 9457 §3.1.1) that names the code.
 * It is an identifier, not a page the server serves.
 */
export function problemType(code: ErrorCode): `/problems/${ErrorCode}` {
  return `/problems/${code}`;
}

/** Where an `invalid_request` problem found something wrong. */
export const ProblemIssue = z.object({
  /** The part of the request: the path parameters, the query string or the JSON body. */
  in: z.enum(['params', 'query', 'body']),
  /** Keys and indexes from that part's root to the faulty value; empty for the part as a whole. */
  path: z.array(z.union([z.string(), z.number().int().min(0)])).max(32),
  /** What is wrong, written for the person using the app. */
  message: z.string().min(1).max(500),
});
export type ProblemIssue = z.infer<typeof ProblemIssue>;

/**
 * An error response (`Content-Type: application/problem+json`): RFC 9457 problem details plus our
 * closed `code` and three extension members, each allowed only with the codes that use it.
 */
export const Problem = z
  .object({
    /** `problemType(code)`. */
    type: z.string().min(1).max(256),
    /** `ERROR_TITLES[code]`, or another summary of the code that does not change per occurrence. */
    title: z.string().min(1).max(200),
    /** The HTTP status, `ERROR_STATUS[code]`. */
    status: z.number().int().min(400).max(599),
    /** What happened this time, for the person using the app. Absent when the title says it all. */
    detail: z.string().min(1).max(2000).optional(),
    /** The request path the problem is about, when it helps to name it. */
    instance: z.string().min(1).max(2048).optional(),
    code: ErrorCode,
    /** `invalid_request` only: every value that failed its schema. */
    issues: z.array(ProblemIssue).min(1).max(100).optional(),
    /** `RETRYABLE_CODES` only: how long to wait before trying again (also sent as `Retry-After`). */
    retryAfterMs: z.number().int().min(0).optional(),
    /** `revision_conflict` only, and always there: the revision the server holds now. */
    revision: Revision.optional(),
  })
  .superRefine((problem, ctx) => {
    if (problem.type !== problemType(problem.code)) {
      ctx.addIssue({ code: 'custom', path: ['type'], message: 'type must name the code' });
    }
    if (problem.status !== ERROR_STATUS[problem.code]) {
      ctx.addIssue({ code: 'custom', path: ['status'], message: 'status must match the code' });
    }
    if (problem.issues !== undefined && problem.code !== 'invalid_request') {
      ctx.addIssue({ code: 'custom', path: ['issues'], message: 'issues need invalid_request' });
    }
    const retryable: readonly ErrorCode[] = RETRYABLE_CODES;
    if (problem.retryAfterMs !== undefined && !retryable.includes(problem.code)) {
      ctx.addIssue({ code: 'custom', path: ['retryAfterMs'], message: 'not a retryable code' });
    }
    if ((problem.revision !== undefined) !== (problem.code === 'revision_conflict')) {
      ctx.addIssue({
        code: 'custom',
        path: ['revision'],
        message: 'revision goes with revision_conflict, and only with it',
      });
    }
  });
export type Problem = z.infer<typeof Problem>;
