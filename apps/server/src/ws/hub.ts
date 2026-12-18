// Browser WebSocket fan-out hub: multiplexed bar and quote subscriptions, 4 Hz latest-wins
// coalescing, alert broadcasts, session-revocation and session-expiry disconnects, 1 MB slow-client
// backpressure protection, and the socket limits of S7 (sockets per address and in all, an inbound
// message rate, live feeds and quoted markets per socket). The caller says who a socket belongs to
// (`SocketIdentity`); an extension (the online site's rooms) may add messages of its own.
import type { AlertEvent } from '@md/protocol/alert';
import type { EntityId, EpochMs } from '@md/protocol/base';
import { MAX_QUOTE_MARKETS } from '@md/protocol/market';
import {
  ClientMessage,
  MAX_SUBSCRIPTIONS,
  type ServerMessage,
  type SubscriptionErrorCode,
  SubscriptionId,
  WS_CLOSE,
} from '@md/protocol/ws';
import { type RawData, WebSocket } from 'ws';
import type { Clock, Timer } from '../contracts/clock.ts';
import type { Logger } from '../contracts/logger.ts';
import type { Lease, MarketBus, QuotesService } from '../contracts/market.ts';
import type { StreamManager } from '../market/stream/manager.ts';
import { BarCoalescer, COALESCE_INTERVAL_MS, QuoteCoalescer } from './coalesce.ts';

/** Clients with more than 1 MiB buffered are dropped immediately to protect server memory. */
export const MAX_BUFFERED_BYTES = 1_048_576;

/** The close code of a socket that sent messages faster than its limit (RFC 6455 policy). */
export const CLOSE_POLICY_VIOLATION = 1008;
/** The close code of a socket over the socket limits: try again later (RFC 6455). */
export const CLOSE_TRY_AGAIN_LATER = 1013;
/** The close code of a socket whose message the server failed on (RFC 6455 internal error). */
export const CLOSE_INTERNAL_ERROR = 1011;

const WS_READY_STATE_OPEN = WebSocket.OPEN;

/** Minimal transport abstraction over a connected browser WebSocket. */
export interface ClientSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  onMessage(listener: (raw: string) => void): void;
  onClose(listener: () => void): void;
  onError(listener: (error: unknown) => void): void;
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

/** Adapts a `ws` `WebSocket` into `ClientSocket`. */
export function adaptWebSocket(ws: WebSocket): ClientSocket {
  return {
    get readyState(): number {
      return ws.readyState;
    },
    get bufferedAmount(): number {
      return ws.bufferedAmount;
    },
    send(data: string): void {
      ws.send(data);
    },
    close(code?: number, reason?: string): void {
      ws.close(code, reason);
    },
    terminate(): void {
      ws.terminate();
    },
    onMessage(listener: (raw: string) => void): void {
      ws.on('message', (data: RawData) => listener(rawDataToString(data)));
    },
    onClose(listener: () => void): void {
      ws.on('close', () => listener());
    },
    onError(listener: (error: unknown) => void): void {
      ws.on('error', (error: unknown) => listener(error));
    },
  };
}

/**
 * Who a socket belongs to, as the caller of `connect` says.
 *
 * - `key`: what groups a client's sockets (the session id on the personal server, so revoking a
 *   session closes them; the address online);
 * - `address`: the client's address, read through the trusted proxy hops only (S4), which the
 *   per-address socket limit counts;
 * - `expiresAt`: when the socket's session ends; then `renew` says when it ends now (a session
 *   slides forward while it is used), and the socket closes with `WS_CLOSE.unauthenticated` once
 *   it answers nothing or a time already past.
 */
export interface SocketIdentity {
  readonly key: string;
  readonly address: string;
  readonly expiresAt?: EpochMs;
  readonly renew?: () => EpochMs | undefined;
}

/** What one socket, one address and the whole hub may hold and send (S7). */
export interface WsLimits {
  /** Open sockets in all. */
  readonly maxSockets: number;
  /** Open sockets from one address. */
  readonly maxSocketsPerAddress: number;
  /** Messages a socket may send at once before the rate applies. */
  readonly messageBurst: number;
  /** Messages a socket may send a second, on average. Over it, the socket is closed. */
  readonly messagesPerSecond: number;
  /** Bar subscriptions one socket holds. */
  readonly maxBarSubscriptions: number;
  /** Markets one socket's quote subscriptions name together. */
  readonly maxQuoteMarkets: number;
}

/**
 * The personal server's limits: room for every tab and device of one person, and a burst that
 * takes a whole layout's and watchlist's subscriptions at once (`MAX_SUBSCRIPTIONS` and more).
 */
export const DEFAULT_WS_LIMITS: Readonly<WsLimits> = Object.freeze({
  maxSockets: 1_024,
  maxSocketsPerAddress: 64,
  messageBurst: 2 * MAX_SUBSCRIPTIONS,
  messagesPerSecond: 64,
  maxBarSubscriptions: MAX_SUBSCRIPTIONS,
  maxQuoteMarkets: MAX_SUBSCRIPTIONS * MAX_QUOTE_MARKETS,
});

/** One socket as an extension sees it. */
export interface HubClient {
  readonly identity: SocketIdentity;
  /** The bar and quote subscriptions it holds now. */
  readonly subscriptionCount: number;
  /**
   * The bytes queued on it and not yet sent: an extension skips what can wait (the online rooms'
   * chat) for a socket that is behind, before the slow-client guard would drop it.
   */
  readonly bufferedAmount: number;
  /** Sends a message, with the slow-client guard. False when the socket is gone or was dropped. */
  send(message: object): boolean;
  /** Sends a frame serialized once for many sockets, with the same guard. */
  sendRaw(payload: string): boolean;
  /** Ends the socket and everything it holds. */
  close(code: number, reason: string): void;
}

/**
 * Messages beyond `ClientMessage`, handled by their owner (the online site's rooms):
 *
 * - `handle`: a message that parsed as JSON, before the hub reads it; true when it was the
 *   extension's (handled or refused by it), false to let the hub read it;
 * - `allows`: whether this socket may send this `ClientMessage` at all (a room viewer may only
 *   ping); a refused one is answered `invalid_request`;
 * - `closed`: the socket is gone.
 */
export interface WsExtension {
  handle(client: HubClient, message: unknown): boolean;
  allows(client: HubClient, type: ClientMessage['type']): boolean;
  closed(client: HubClient): void;
}

export interface WsHubOptions {
  readonly marketBus: MarketBus;
  /** Optional `StreamManager` used to validate bar subscriptions before leasing. */
  readonly streams?: Pick<StreamManager, 'validateBars'>;
  /** The quotes already held, sent to a quote subscription as it opens. */
  readonly quotes?: Pick<QuotesService, 'current'>;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Drop clients once buffered bytes exceed this threshold. Default `MAX_BUFFERED_BYTES` (1 MiB). */
  readonly maxBufferedBytes?: number;
  /** Coalescing window per subscription. Default `COALESCE_INTERVAL_MS` (250 ms = 4 Hz). */
  readonly coalesceIntervalMs?: number;
  /** Overrides of `DEFAULT_WS_LIMITS`. */
  readonly limits?: Partial<WsLimits>;
  readonly extension?: WsExtension;
}

interface ActiveSubscription {
  readonly id: string;
  /** The markets of a quote subscription; 0 for bars. */
  readonly quoteMarkets: number;
  readonly bars: boolean;
  readonly release: () => void;
}

interface ClientConnection extends HubClient {
  readonly subscriptions: Map<string, ActiveSubscription>;
  closed: boolean;
  drop(reason: string): void;
  closeWith(code: number, reason: string): void;
}

function extractSubscriptionId(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const candidate = (raw as { readonly id?: unknown }).id;
  const parsed = SubscriptionId.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

function addTo<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  let set = map.get(key);
  if (set === undefined) {
    set = new Set();
    map.set(key, set);
  }
  set.add(value);
}

function removeFrom<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  const set = map.get(key);
  if (set === undefined) return;
  set.delete(value);
  if (set.size === 0) map.delete(key);
}

/**
 * Manages every browser `/api/ws` connection:
 * - multiplexes up to `MAX_SUBSCRIPTIONS` (256) bar and quote subscriptions per socket, within
 *   the limits' live feeds and quoted markets,
 * - coalesces updates to at most 4 Hz per subscription (latest wins),
 * - drops slow clients above `MAX_BUFFERED_BYTES` (1 MiB),
 * - refuses sockets over the socket limits and closes one that sends faster than its rate,
 * - closes sockets when their session is revoked or expires (`WS_CLOSE.unauthenticated`),
 * - broadcasts alert events to every open tab.
 */
export class WsHub {
  readonly #marketBus: MarketBus;
  readonly #quotes: Pick<QuotesService, 'current'> | undefined;
  readonly #streams: Pick<StreamManager, 'validateBars'> | undefined;
  readonly #clock: Clock;
  readonly #log: Logger;
  readonly #maxBufferedBytes: number;
  readonly #coalesceIntervalMs: number;
  readonly #limits: WsLimits;
  readonly #extension: WsExtension | undefined;

  readonly #clients = new Set<ClientConnection>();
  readonly #clientsByKey = new Map<string, Set<ClientConnection>>();
  readonly #clientsByAddress = new Map<string, Set<ClientConnection>>();

  constructor(options: WsHubOptions) {
    this.#marketBus = options.marketBus;
    this.#quotes = options.quotes;
    this.#streams = options.streams;
    this.#clock = options.clock;
    this.#log = options.logger.child({ module: 'ws-hub' });
    this.#maxBufferedBytes = Math.max(1, options.maxBufferedBytes ?? MAX_BUFFERED_BYTES);
    this.#coalesceIntervalMs = Math.max(1, options.coalesceIntervalMs ?? COALESCE_INTERVAL_MS);
    this.#limits = { ...DEFAULT_WS_LIMITS, ...options.limits };
    this.#extension = options.extension;
  }

  /** Number of currently connected browser sockets. */
  get clientCount(): number {
    return this.#clients.size;
  }

  /** Total active subscriptions across all connected clients. */
  get subscriptionCount(): number {
    let total = 0;
    for (const client of this.#clients) {
      total += client.subscriptions.size;
    }
    return total;
  }

  /** The limits in force. */
  get limits(): Readonly<WsLimits> {
    return this.#limits;
  }

  /** Whether one more socket from `address` fits the socket limits. */
  admits(address: string): boolean {
    return (
      this.#clients.size < this.#limits.maxSockets &&
      (this.#clientsByAddress.get(address)?.size ?? 0) < this.#limits.maxSocketsPerAddress
    );
  }

  /** Attaches an authenticated browser socket of `sessionId` and begins handling its messages. */
  attach(socket: ClientSocket, sessionId: EntityId): void {
    this.connect(socket, { key: sessionId, address: sessionId });
  }

  /**
   * Attaches a browser socket that belongs to `identity`, unless it is over the socket limits:
   * then it is closed with `CLOSE_TRY_AGAIN_LATER` and false comes back.
   */
  connect(socket: ClientSocket, identity: SocketIdentity): boolean {
    if (!this.admits(identity.address)) {
      this.#log.warn({ clients: this.#clients.size }, 'Refused a WebSocket over the socket limits');
      try {
        socket.close(CLOSE_TRY_AGAIN_LATER, 'Too many connections');
      } catch {
        socket.terminate();
      }
      return false;
    }

    const subscriptions = new Map<string, ActiveSubscription>();
    const logFields = { key: identity.key };
    let expiry: Timer | undefined;
    let tokens = this.#limits.messageBurst;
    let refilledAt = this.#clock.now();

    const cleanup = (): void => {
      if (conn.closed) return;
      conn.closed = true;
      expiry?.cancel();
      for (const sub of subscriptions.values()) {
        sub.release();
      }
      subscriptions.clear();
      this.#clients.delete(conn);
      removeFrom(this.#clientsByKey, identity.key, conn);
      removeFrom(this.#clientsByAddress, identity.address, conn);
      this.#extension?.closed(conn);
    };

    const sendRaw = (payload: string): boolean => {
      if (conn.closed) return false;
      if (socket.readyState !== WS_READY_STATE_OPEN) {
        cleanup();
        return false;
      }
      const byteLength = Buffer.byteLength(payload, 'utf8');
      if (
        socket.bufferedAmount > this.#maxBufferedBytes ||
        socket.bufferedAmount + byteLength > this.#maxBufferedBytes
      ) {
        conn.drop('buffered bytes exceeded limit');
        return false;
      }
      try {
        socket.send(payload);
      } catch (error) {
        this.#log.warn(
          { ...logFields, err: error instanceof Error ? error.message : String(error) },
          'Failed sending WebSocket frame; dropping client',
        );
        conn.drop('send failed');
        return false;
      }
      if (socket.bufferedAmount > this.#maxBufferedBytes) {
        conn.drop('buffered bytes exceeded limit');
        return false;
      }
      return true;
    };

    const conn: ClientConnection = {
      identity,
      subscriptions,
      closed: false,
      get subscriptionCount(): number {
        return subscriptions.size;
      },
      get bufferedAmount(): number {
        return socket.bufferedAmount;
      },
      send: (message: object) => sendRaw(JSON.stringify(message)),
      sendRaw,
      close: (code: number, reason: string) => conn.closeWith(code, reason),
      drop: (reason: string) => {
        if (conn.closed) return;
        this.#log.warn(
          { ...logFields, reason, bufferedAmount: socket.bufferedAmount },
          'Dropping slow or broken WebSocket client',
        );
        cleanup();
        try {
          socket.terminate();
        } catch {
          // Socket already destroyed.
        }
      },
      closeWith: (code: number, reason: string) => {
        if (conn.closed) return;
        cleanup();
        try {
          socket.close(code, reason);
        } catch {
          try {
            socket.terminate();
          } catch {
            // Socket already closed.
          }
        }
      },
    };

    /** Takes one message from the socket's bucket; false when it is empty. */
    const takeToken = (): boolean => {
      const now = this.#clock.now();
      const refill = (Math.max(0, now - refilledAt) * this.#limits.messagesPerSecond) / 1_000;
      tokens = Math.min(this.#limits.messageBurst, tokens + refill);
      refilledAt = now;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    };

    const armExpiry = (at: EpochMs): void => {
      expiry = this.#clock.after(Math.max(0, at - this.#clock.now()), () => {
        const next = identity.renew?.();
        if (next !== undefined && next > this.#clock.now()) {
          armExpiry(next);
        } else {
          conn.closeWith(WS_CLOSE.unauthenticated, 'Session expired');
        }
      });
    };

    this.#clients.add(conn);
    addTo(this.#clientsByKey, identity.key, conn);
    addTo(this.#clientsByAddress, identity.address, conn);
    if (identity.expiresAt !== undefined) armExpiry(identity.expiresAt);

    socket.onMessage((raw) => {
      if (conn.closed) return;
      if (!takeToken()) {
        this.#log.warn(logFields, 'Closing a WebSocket over its message rate');
        conn.closeWith(CLOSE_POLICY_VIOLATION, 'Too many messages');
        return;
      }
      // A message the server fails on costs its own socket, never the process (F6).
      try {
        this.#handleMessage(conn, raw);
      } catch (error) {
        this.#log.error(
          { ...logFields, err: error instanceof Error ? error.message : String(error) },
          'A WebSocket message failed; closing its socket',
        );
        conn.closeWith(CLOSE_INTERNAL_ERROR, 'Internal error');
      }
    });

    socket.onClose(() => {
      cleanup();
    });

    socket.onError((error) => {
      this.#log.warn(
        { ...logFields, err: error instanceof Error ? error.message : String(error) },
        'Browser WebSocket error',
      );
      cleanup();
    });
    return true;
  }

  /** Closes every open socket belonging to `sessionId` with `WS_CLOSE.unauthenticated` (4401). */
  closeSession(sessionId: EntityId): void {
    const sessionSet = this.#clientsByKey.get(sessionId);
    if (sessionSet === undefined) return;
    for (const conn of [...sessionSet]) {
      conn.closeWith(WS_CLOSE.unauthenticated, 'Session ended');
    }
  }

  /** Broadcasts a fired alert event to every connected browser tab. */
  broadcastAlert(event: AlertEvent): void {
    const message: ServerMessage = { type: 'alert', event };
    for (const conn of [...this.#clients]) {
      conn.send(message);
    }
  }

  /** Closes every connected browser socket and releases all MarketBus leases. */
  closeAll(): void {
    for (const conn of [...this.#clients]) {
      conn.closeWith(1001, 'Server shutting down');
    }
  }

  #sendError(
    conn: ClientConnection,
    code: SubscriptionErrorCode,
    message: string,
    id?: string,
  ): void {
    conn.send({
      type: 'subscription_error',
      ...(id === undefined ? {} : { id }),
      code,
      message,
    } satisfies ServerMessage);
  }

  /** Ends the subscription `id` holds, if any. */
  #release(conn: ClientConnection, id: string): void {
    const prev = conn.subscriptions.get(id);
    if (prev !== undefined) {
      conn.subscriptions.delete(id);
      prev.release();
    }
  }

  /** The subscriptions of `conn` but `id`, counted as the limits count them. */
  #heldBesides(conn: ClientConnection, id: string): { bars: number; quoteMarkets: number } {
    let bars = 0;
    let quoteMarkets = 0;
    for (const sub of conn.subscriptions.values()) {
      if (sub.id === id) continue;
      if (sub.bars) bars += 1;
      quoteMarkets += sub.quoteMarkets;
    }
    return { bars, quoteMarkets };
  }

  #handleMessage(conn: ClientConnection, raw: string): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      this.#sendError(conn, 'invalid_request', 'Message must be valid JSON.');
      return;
    }

    if (this.#extension?.handle(conn, parsedJson) === true) return;

    const result = ClientMessage.safeParse(parsedJson);
    if (!result.success) {
      const id = extractSubscriptionId(parsedJson);
      this.#sendError(conn, 'invalid_request', 'Message did not match the WebSocket protocol.', id);
      return;
    }

    const msg = result.data;
    if (this.#extension !== undefined && !this.#extension.allows(conn, msg.type)) {
      this.#sendError(
        conn,
        'invalid_request',
        'This connection follows a room and may only ping.',
        'id' in msg ? msg.id : undefined,
      );
      return;
    }

    switch (msg.type) {
      case 'ping': {
        conn.send({
          type: 'pong',
          nonce: msg.nonce,
          serverTime: this.#clock.now(),
        } satisfies ServerMessage);
        return;
      }

      case 'unsubscribe': {
        this.#release(conn, msg.id);
        return;
      }

      case 'subscribe_bars': {
        const replacing = conn.subscriptions.has(msg.id);
        if (!replacing && conn.subscriptions.size >= MAX_SUBSCRIPTIONS) {
          this.#sendError(
            conn,
            'too_many_subscriptions',
            `At most ${MAX_SUBSCRIPTIONS} active subscriptions are allowed per connection.`,
            msg.id,
          );
          return;
        }
        if (this.#heldBesides(conn, msg.id).bars >= this.#limits.maxBarSubscriptions) {
          this.#release(conn, msg.id);
          this.#sendError(
            conn,
            'too_many_subscriptions',
            `At most ${this.#limits.maxBarSubscriptions} live charts are allowed per connection.`,
            msg.id,
          );
          return;
        }

        if (this.#streams !== undefined) {
          const check = this.#streams.validateBars({
            market: msg.market,
            timeframe: msg.timeframe,
          });
          if (!check.ok) {
            // Release any prior subscription with the same id if replacement failed.
            this.#release(conn, msg.id);
            this.#sendError(conn, check.code, check.message, msg.id);
            return;
          }
        }

        this.#release(conn, msg.id);

        const coalescer = new BarCoalescer(
          this.#clock,
          (event) => {
            if (conn.closed) return;
            if (event.type === 'bar') {
              conn.send({
                type: 'bar',
                id: msg.id,
                candle: event.candle,
                final: event.final,
              } satisfies ServerMessage);
            } else {
              conn.send({
                type: 'series_reset',
                id: msg.id,
                reason: event.reason,
                ...(event.since === undefined ? {} : { since: event.since }),
              } satisfies ServerMessage);
            }
          },
          this.#coalesceIntervalMs,
        );

        let lease: Lease;
        try {
          lease = this.#marketBus.bars({ market: msg.market, timeframe: msg.timeframe }, (event) =>
            coalescer.push(event),
          );
        } catch (error) {
          coalescer.cancel();
          this.#log.error(
            { err: error instanceof Error ? error.message : String(error) },
            'Failed to acquire bar subscription lease',
          );
          this.#sendError(conn, 'internal_error', 'Unable to start bar subscription.', msg.id);
          return;
        }

        conn.subscriptions.set(msg.id, {
          id: msg.id,
          quoteMarkets: 0,
          bars: true,
          release: () => {
            coalescer.cancel();
            lease.release();
          },
        });
        return;
      }

      case 'subscribe_quotes': {
        const replacing = conn.subscriptions.has(msg.id);
        if (!replacing && conn.subscriptions.size >= MAX_SUBSCRIPTIONS) {
          this.#sendError(
            conn,
            'too_many_subscriptions',
            `At most ${MAX_SUBSCRIPTIONS} active subscriptions are allowed per connection.`,
            msg.id,
          );
          return;
        }
        const quoted = this.#heldBesides(conn, msg.id).quoteMarkets + msg.markets.length;
        if (quoted > this.#limits.maxQuoteMarkets) {
          this.#release(conn, msg.id);
          this.#sendError(
            conn,
            'too_many_subscriptions',
            `At most ${this.#limits.maxQuoteMarkets} quoted markets are allowed per connection.`,
            msg.id,
          );
          return;
        }

        this.#release(conn, msg.id);

        const coalescer = new QuoteCoalescer(
          this.#clock,
          (quotes) => {
            if (conn.closed || quotes.length === 0) return;
            conn.send({
              type: 'quotes',
              id: msg.id,
              quotes,
            } satisfies ServerMessage);
          },
          this.#coalesceIntervalMs,
        );

        let lease: Lease;
        try {
          lease = this.#marketBus.quotes(msg.markets, (event) => coalescer.push(event.quote));
        } catch (error) {
          coalescer.cancel();
          this.#log.error(
            { err: error instanceof Error ? error.message : String(error) },
            'Failed to acquire quote subscription lease',
          );
          this.#sendError(conn, 'internal_error', 'Unable to start quote subscription.', msg.id);
          return;
        }

        conn.subscriptions.set(msg.id, {
          id: msg.id,
          quoteMarkets: msg.markets.length,
          bars: false,
          release: () => {
            coalescer.cancel();
            lease.release();
          },
        });
        // What the server already holds goes out now: the bus sends a quote only when it changes,
        // and a rate that changes once a day (Frankfurter) would reach a new subscriber tomorrow.
        // A market with nothing yet (`unavailable` and no note) gets its first quote as a change.
        for (const quote of this.#quotes?.current(msg.markets) ?? []) {
          if (quote.freshness !== 'unavailable' || quote.note !== undefined) coalescer.push(quote);
        }
      }
    }
  }
}

/** Factory creating a browser WebSocket fan-out `WsHub`. */
export function createWsHub(options: WsHubOptions): WsHub {
  return new WsHub(options);
}
