// The live socket: one WebSocket per tab carries every live bar, quote and alert notice
// (`@md/protocol/ws`). It is signed in by the session cookie, so a closed session closes it with
// `WS_CLOSE.unauthenticated`. It reconnects on its own after any other loss, a little later each
// time, and sends every subscription again; a bar subscription is told its series may have missed
// bars meanwhile, so the chart fetches them. A ping goes out every 25 s and a silent server is
// dropped and reconnected. Each pong carries the server's clock: the socket keeps how far the
// device's is from it, so a chart counts down and closes its candles on the server's time (the
// second charts review's R13).
import type { AlertEvent } from '@md/protocol/alert';
import type { Candle, MarketRef, Timeframe } from '@md/protocol/base';
import type { Quote } from '@md/protocol/market';
import {
  type ClientMessage,
  type SeriesResetReason,
  ServerMessage,
  type SubscriptionErrorCode,
  type SubscriptionId,
  WS_CLOSE,
  WS_PATH,
  WS_PROTOCOL_VERSION,
} from '@md/protocol/ws';

/**
 * Where the socket is:
 *
 * - `idle`: not started;
 * - `connecting`: the first connection is being made;
 * - `open`: connected, subscriptions running;
 * - `reconnecting`: lost, and trying again;
 * - `signed_out`: the server ended it because the session ended (sign in, then it is started
 *   again);
 * - `outdated`: the server speaks another version of the messages: the page reloads;
 * - `closed`: the app closed it.
 */
export const SOCKET_STATES = [
  'idle',
  'connecting',
  'open',
  'reconnecting',
  'signed_out',
  'outdated',
  'closed',
] as const;
export type SocketState = (typeof SOCKET_STATES)[number];

/** How soon a lost socket tries again: from 1 s, doubling, at most 30 s, less up to half at random. */
export const RECONNECT_DELAY = { firstMs: 1_000, maxMs: 30_000 } as const;
/** A ping every 25 s; no pong within 10 s and the socket is dropped and made again. */
export const KEEPALIVE = { everyMs: 25_000, timeoutMs: 10_000 } as const;

/** Calls `callback` after `ms`; the function returned cancels it. */
export type Timer = (ms: number, callback: () => void) => () => void;

const browserTimer: Timer = (ms, callback) => {
  const id = setTimeout(callback, ms);
  return () => clearTimeout(id);
};

/** What a bar subscription hears. */
export interface BarHandlers {
  /** The forming bar each time it changes, and the bar once more with `final` when it closes. */
  bar(candle: Candle, final: boolean): void;
  /**
   * Fetch the series again from `since` (all of it when absent) and replace what is held from
   * there: the provider's feed had a gap or revised bars, or this socket was down a while.
   */
  reset(reason: SeriesResetReason, since: number | undefined): void;
  /** The subscription is not, or no longer, running; `message` is written for the person. */
  error(code: SubscriptionErrorCode, message: string): void;
}

/** What a quote subscription hears. */
export interface QuoteHandlers {
  /** The quotes that changed since the last message. */
  quotes(quotes: readonly Quote[]): void;
  error(code: SubscriptionErrorCode, message: string): void;
}

/** A quote subscription, whose markets can change without a new id. */
export interface QuoteSubscription {
  /** Follows `markets` instead (a watchlist showing other rows). */
  update(markets: readonly MarketRef[]): void;
  close(): void;
}

/** What a socket is made with. */
export interface SocketOptions {
  /** Default: `/api/ws` on the page's own host, `wss:` over HTTPS. */
  readonly url?: string;
  /** Default: the browser's. */
  readonly WebSocket?: typeof WebSocket;
  readonly timer?: Timer;
  /** A number in [0, 1), for the spread of reconnect delays. Default `Math.random`. */
  readonly random?: () => number;
  /** The device's clock in epoch milliseconds, which pings are timed by. Default `Date.now`. */
  readonly now?: () => number;
  /** The session ended: the app sends the person to sign in. */
  readonly onSignedOut?: () => void;
  /** The server is a newer version: default reloads the page to get the matching app. */
  readonly onOutdated?: () => void;
}

type Subscription =
  | { readonly kind: 'bars'; message: ClientMessage; readonly handlers: BarHandlers }
  | { readonly kind: 'quotes'; message: ClientMessage; readonly handlers: QuoteHandlers };

/** The socket's address on the page's own host. */
export function socketUrl(location: Pick<Location, 'protocol' | 'host'>): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}${WS_PATH}?v=${WS_PROTOCOL_VERSION}`;
}

/** One tab's live socket. */
export class LiveSocket {
  readonly #url: string;
  readonly #WebSocket: typeof WebSocket;
  readonly #timer: Timer;
  readonly #random: () => number;
  readonly #now: () => number;
  readonly #onSignedOut: (() => void) | undefined;
  readonly #onOutdated: () => void;
  readonly #subscriptions = new Map<SubscriptionId, Subscription>();
  readonly #stateListeners = new Set<(state: SocketState) => void>();
  readonly #alertListeners = new Set<(event: AlertEvent) => void>();

  #state: SocketState = 'idle';
  #socket: WebSocket | null = null;
  #attempt = 0;
  /** It has been open before: an open after this is a reconnect. */
  #wasOpen = false;
  #nextId = 0;
  #nonce = 0;
  #cancelRetry: (() => void) | null = null;
  #cancelPing: (() => void) | null = null;
  #cancelPongWait: (() => void) | null = null;
  /** When the ping waiting for its pong went, on the device's clock. */
  #pingSentAt = 0;
  #clockOffset = 0;
  /** Messages the socket could not read, for tests and diagnostics. */
  ignored = 0;

  constructor(options: SocketOptions = {}) {
    this.#url = options.url ?? socketUrl(globalThis.location);
    this.#WebSocket = options.WebSocket ?? globalThis.WebSocket;
    this.#timer = options.timer ?? browserTimer;
    this.#random = options.random ?? Math.random;
    this.#now = options.now ?? (() => Date.now());
    this.#onSignedOut = options.onSignedOut;
    this.#onOutdated = options.onOutdated ?? (() => globalThis.location.reload());
  }

  get state(): SocketState {
    return this.#state;
  }

  /**
   * How far the server's clock is ahead of the device's, in milliseconds, from the last pong (the
   * server's time against the middle of the ping's round trip); 0 until one came. A clock the
   * device set wrong reads right as `Date.now() + clockOffset`.
   */
  get clockOffset(): number {
    return this.#clockOffset;
  }

  /** Listens to the state; the function returned stops listening. */
  onState(listener: (state: SocketState) => void): () => void {
    this.#stateListeners.add(listener);
    return () => {
      this.#stateListeners.delete(listener);
    };
  }

  /** Listens to fired alerts; the function returned stops listening. */
  onAlert(listener: (event: AlertEvent) => void): () => void {
    this.#alertListeners.add(listener);
    return () => {
      this.#alertListeners.delete(listener);
    };
  }

  /** Starts it (again, after a sign-in). */
  connect(): void {
    if (this.#state === 'connecting' || this.#state === 'open') return;
    this.#attempt = 0;
    this.#open(this.#wasOpen ? 'reconnecting' : 'connecting');
  }

  /** Tries again now rather than after the wait: the network came back, the page is seen again. */
  retryNow(): void {
    if (this.#state !== 'reconnecting' || this.#cancelRetry === null) return;
    this.#cancelRetry();
    this.#cancelRetry = null;
    this.#open('reconnecting');
  }

  /** Closes it for good: signing out, the app going. Subscriptions are kept for a later `connect`. */
  close(): void {
    this.#stop();
    this.#setState('closed');
  }

  /** Follows the bars of `market` on `timeframe`; the function returned ends it. */
  subscribeBars(market: MarketRef, timeframe: Timeframe, handlers: BarHandlers): () => void {
    const id = this.#id('b');
    const message: ClientMessage = { type: 'subscribe_bars', id, market, timeframe };
    this.#subscriptions.set(id, { kind: 'bars', message, handlers });
    this.#send(message);
    return () => this.#unsubscribe(id);
  }

  /** Follows the quotes of `markets`. */
  subscribeQuotes(markets: readonly MarketRef[], handlers: QuoteHandlers): QuoteSubscription {
    const id = this.#id('q');
    const message: ClientMessage = { type: 'subscribe_quotes', id, markets: [...markets] };
    this.#subscriptions.set(id, { kind: 'quotes', message, handlers });
    this.#send(message);
    return {
      update: (next) => {
        const held = this.#subscriptions.get(id);
        if (held === undefined) return;
        // Subscribing again with the same id replaces the subscription.
        held.message = { type: 'subscribe_quotes', id, markets: [...next] };
        this.#send(held.message);
      },
      close: () => this.#unsubscribe(id),
    };
  }

  /** How many subscriptions run (or wait for the socket). */
  get subscriptionCount(): number {
    return this.#subscriptions.size;
  }

  // MARK: The connection

  #open(state: 'connecting' | 'reconnecting'): void {
    this.#setState(state);
    let socket: WebSocket;
    try {
      socket = new this.#WebSocket(this.#url);
    } catch {
      this.#retry();
      return;
    }
    this.#socket = socket;
    socket.addEventListener('open', () => {
      if (this.#socket !== socket) return;
      const reconnected = this.#wasOpen;
      this.#wasOpen = true;
      this.#attempt = 0;
      this.#setState('open');
      for (const subscription of this.#subscriptions.values()) this.#send(subscription.message);
      if (reconnected) {
        // Down a while: whatever bars came meanwhile were never sent.
        for (const subscription of [...this.#subscriptions.values()]) {
          if (subscription.kind === 'bars') subscription.handlers.reset('upstream_gap', undefined);
        }
      }
      this.#schedulePing();
    });
    socket.addEventListener('message', (event: MessageEvent) => {
      if (this.#socket === socket) this.#receive(event.data);
    });
    socket.addEventListener('close', (event: CloseEvent) => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.#stopTimers();
      if (event.code === WS_CLOSE.unauthenticated) {
        this.#setState('signed_out');
        this.#onSignedOut?.();
        return;
      }
      if (event.code === WS_CLOSE.versionMismatch) {
        this.#setState('outdated');
        this.#onOutdated();
        return;
      }
      this.#retry();
    });
  }

  /** Waits, a little longer each time, and connects again. */
  #retry(): void {
    this.#setState('reconnecting');
    const base = Math.min(RECONNECT_DELAY.firstMs * 2 ** this.#attempt, RECONNECT_DELAY.maxMs);
    this.#attempt += 1;
    const delay = base * (0.5 + this.#random() * 0.5);
    this.#cancelRetry = this.#timer(delay, () => {
      this.#cancelRetry = null;
      this.#open('reconnecting');
    });
  }

  #schedulePing(): void {
    this.#cancelPing = this.#timer(KEEPALIVE.everyMs, () => {
      this.#cancelPing = null;
      this.#nonce += 1;
      this.#pingSentAt = this.#now();
      this.#send({ type: 'ping', nonce: `n${this.#nonce}` });
      this.#cancelPongWait = this.#timer(KEEPALIVE.timeoutMs, () => {
        // Silent: the connection is gone without a close. Drop it and make a new one.
        this.#cancelPongWait = null;
        const socket = this.#socket;
        this.#socket = null;
        socket?.close();
        this.#stopTimers();
        this.#retry();
      });
    });
  }

  #receive(data: unknown): void {
    let parsed: unknown;
    try {
      parsed = typeof data === 'string' ? JSON.parse(data) : null;
    } catch {
      parsed = null;
    }
    const message = ServerMessage.safeParse(parsed);
    if (!message.success) {
      this.ignored += 1;
      return;
    }
    const value = message.data;
    switch (value.type) {
      case 'bar': {
        const held = this.#subscriptions.get(value.id);
        if (held?.kind === 'bars') held.handlers.bar(value.candle, value.final);
        return;
      }
      case 'series_reset': {
        const held = this.#subscriptions.get(value.id);
        if (held?.kind === 'bars') held.handlers.reset(value.reason, value.since);
        return;
      }
      case 'quotes': {
        const held = this.#subscriptions.get(value.id);
        if (held?.kind === 'quotes') held.handlers.quotes(value.quotes);
        return;
      }
      case 'subscription_error': {
        if (value.id === undefined) return;
        const held = this.#subscriptions.get(value.id);
        if (held === undefined) return;
        // It is not running: it is not sent again on a reconnect either.
        this.#subscriptions.delete(value.id);
        held.handlers.error(value.code, value.message);
        return;
      }
      case 'pong':
        if (value.nonce === `n${this.#nonce}`) {
          this.#clockOffset = value.serverTime - (this.#pingSentAt + this.#now()) / 2;
        }
        this.#cancelPongWait?.();
        this.#cancelPongWait = null;
        this.#schedulePing();
        return;
      case 'alert':
        for (const listener of [...this.#alertListeners]) listener(value.event);
        return;
    }
  }

  #send(message: ClientMessage): void {
    const socket = this.#socket;
    if (socket !== null && this.#state === 'open') socket.send(JSON.stringify(message));
  }

  #unsubscribe(id: SubscriptionId): void {
    if (!this.#subscriptions.delete(id)) return;
    this.#send({ type: 'unsubscribe', id });
  }

  #id(prefix: 'b' | 'q'): SubscriptionId {
    this.#nextId += 1;
    return `${prefix}${this.#nextId}`;
  }

  #stop(): void {
    this.#cancelRetry?.();
    this.#cancelRetry = null;
    this.#stopTimers();
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
  }

  #stopTimers(): void {
    this.#cancelPing?.();
    this.#cancelPing = null;
    this.#cancelPongWait?.();
    this.#cancelPongWait = null;
  }

  #setState(state: SocketState): void {
    if (this.#state === state) return;
    this.#state = state;
    for (const listener of [...this.#stateListeners]) listener(state);
  }
}
