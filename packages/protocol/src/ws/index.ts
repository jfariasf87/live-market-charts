// The browser WebSocket: one connection per tab multiplexes live bars, quotes and alert notices.
// The upgrade is authenticated by the session cookie, so no message signs in. Every message is one
// JSON text frame. The server coalesces each subscription's updates to at most 4 per second.
import { z } from 'zod';
import { AlertEvent } from '../alert/index.ts';
import { Candle, EpochMs, MarketRef, Timeframe, UNCONFIRMED_CLOSE_TIME } from '../base/index.ts';
import type { ErrorCode } from '../errors/index.ts';
import { MAX_QUOTE_MARKETS, MarketList, Quote } from '../market/index.ts';

/**
 * The version of these messages. The client connects to `${WS_PATH}?v=${WS_PROTOCOL_VERSION}`; a
 * server that speaks another version closes with `WS_CLOSE.versionMismatch`, and the page reloads
 * to get the matching app.
 */
export const WS_PROTOCOL_VERSION = 1;

/** Where the socket is, under the app's origin. */
export const WS_PATH = '/api/ws';

/** The application close codes the server ends a connection with (RFC 6455 range 4000–4999). */
export const WS_CLOSE = {
  /** No session, or it ended (signed out, revoked, expired): sign in again, then reconnect. */
  unauthenticated: 4401,
  /** The client speaks another `WS_PROTOCOL_VERSION`: reload the page. */
  versionMismatch: 4426,
} as const;

/** The most subscriptions one connection holds at once. */
export const MAX_SUBSCRIPTIONS = 256;

/**
 * A subscription's id, chosen by the client and unique on its connection. Subscribing again with an
 * id in use replaces that subscription (a watchlist changing which rows it shows, say).
 */
export const SubscriptionId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'letters, digits, - and _ only, at most 64');
export type SubscriptionId = z.infer<typeof SubscriptionId>;

// MARK: Client to server

/**
 * What the client sends.
 *
 * - `subscribe_bars`: the forming and closing bars of one market and timeframe. History comes from
 *   `GET /market/candles`; the subscription only carries what changes from now on.
 * - `subscribe_quotes`: the quotes of a set of markets.
 * - `unsubscribe`: ends a subscription; an unknown id is ignored.
 * - `ping`: the server answers `pong` with the same nonce.
 */
export const ClientMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe_bars'),
    id: SubscriptionId,
    market: MarketRef,
    timeframe: Timeframe,
  }),
  z.object({ type: z.literal('subscribe_quotes'), id: SubscriptionId, markets: MarketList }),
  z.object({ type: z.literal('unsubscribe'), id: SubscriptionId }),
  z.object({ type: z.literal('ping'), nonce: z.string().min(1).max(64) }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

// MARK: Server to client

/** The error codes a subscription can end with. */
export const SUBSCRIPTION_ERROR_CODES = [
  /** The message did not match `ClientMessage`; `id` is absent when it could not be read at all. */
  'invalid_request',
  'too_many_subscriptions',
  'unknown_market',
  'unsupported_timeframe',
  'provider_missing_key',
  'provider_region_blocked',
  'internal_error',
] as const satisfies readonly ErrorCode[];
export const SubscriptionErrorCode = z.enum(SUBSCRIPTION_ERROR_CODES);
export type SubscriptionErrorCode = z.infer<typeof SubscriptionErrorCode>;

/**
 * Why a bar series must be fetched again. A provider outage alone is not an error: the server keeps
 * reconnecting, and a reset follows once it is back.
 *
 * - `upstream_gap`: the provider's socket was down, so bars may be missing or stale;
 * - `revised`: the provider changed bars the client already holds (a fold rebuilt its bucket from
 *   REST, say).
 */
export const SeriesResetReason = z.enum(['upstream_gap', 'revised']);
export type SeriesResetReason = z.infer<typeof SeriesResetReason>;

/**
 * What the server sends.
 *
 * - `bar`: a bar of a bar subscription: the forming bar each time it changes (its running state,
 *   which replaces the held bar of the same open time), and the bar once more with `final: true`
 *   when it closes. A bar older than the newest held one does not come.
 * - `series_reset`: fetch the series again from `since` (the open time from which held bars may be
 *   wrong; absent: all of it) and replace what is held from there.
 * - `quotes`: the quotes of a quote subscription that changed since its last message.
 * - `subscription_error`: the subscription is not, or no longer, running.
 * - `pong`: the answer to `ping`, with the server's clock.
 * - `alert`: an alert fired; the app shows it as a banner when the `alertBanners` setting is on.
 */
export const ServerMessage = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('bar'),
      id: SubscriptionId,
      candle: Candle,
      final: z.boolean(),
    })
    .refine((message) => !message.final || message.candle.closeTime !== UNCONFIRMED_CLOSE_TIME, {
      path: ['candle', 'closeTime'],
      message: 'a final bar has its real close time',
    }),
  z.object({
    type: z.literal('series_reset'),
    id: SubscriptionId,
    reason: SeriesResetReason,
    since: EpochMs.optional(),
  }),
  z.object({
    type: z.literal('quotes'),
    id: SubscriptionId,
    quotes: z.array(Quote).min(1).max(MAX_QUOTE_MARKETS),
  }),
  z
    .object({
      type: z.literal('subscription_error'),
      id: SubscriptionId.optional(),
      code: SubscriptionErrorCode,
      /** Written for the user: "Polymarket has no 1m history". */
      message: z.string().min(1).max(500),
    })
    .refine((message) => message.id !== undefined || message.code === 'invalid_request', {
      path: ['id'],
      message: 'only an unreadable message has no subscription id',
    }),
  z.object({ type: z.literal('pong'), nonce: z.string().min(1).max(64), serverTime: EpochMs }),
  z.object({ type: z.literal('alert'), event: AlertEvent }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;
