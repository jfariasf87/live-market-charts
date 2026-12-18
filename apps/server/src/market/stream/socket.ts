// Ported from DegenView src/service/net/ws.rs (`Session`, `Health`, `Keepalive`, `run_linked`)
// (GPL-3.0-only).
// Managed upstream WebSocket session with ordered subscribe frames, protocol/text keepalives,
// data-silence timeouts, and jittered exponential backoff reconnects.
import {
  type Keepalive,
  type MarketProvider,
  PING_AFTER_QUIET_MS,
  PONG_TIMEOUT_MS,
  type StreamFrame,
} from '@md/providers/provider';
import { type RawData, WebSocket } from 'ws';
import type { Clock, Timer } from '../../contracts/clock.ts';
import type { Logger } from '../../contracts/logger.ts';
import { Backoff, type RandomIntSource } from './backoff.ts';

/** Minimal transport interface for one upstream WebSocket connection. */
export interface UpstreamSocket {
  send(frame: StreamFrame): void;
  ping(): void;
  close(): void;
  onOpen(listener: () => void): void;
  onMessage(listener: (frame: StreamFrame) => void): void;
  onPong(listener: () => void): void;
  onClose(listener: () => void): void;
  onError(listener: (error: unknown) => void): void;
}

/** Opens a new upstream socket for `url`, with optional HTTP upgrade headers. */
export type UpstreamSocketFactory = (
  url: string,
  headers?: Readonly<Record<string, string>>,
) => UpstreamSocket;

/** Structural view of `FixtureStream` so fixture providers work without test-only imports. */
export interface FixtureStreamLike {
  subscribe(
    listener: (event: {
      readonly kind: 'kline' | 'quote' | 'drop' | 'error';
      readonly frame?: StreamFrame;
      readonly error?: unknown;
    }) => void,
  ): () => void;
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (Array.isArray(data)) {
    const buf = Buffer.concat(data);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new Uint8Array(data);
}

/** Production `UpstreamSocketFactory` backed by the `ws` library. */
export function createNodeWebSocketFactory(): UpstreamSocketFactory {
  return (url: string, headers?: Readonly<Record<string, string>>): UpstreamSocket => {
    const ws =
      headers !== undefined && Object.keys(headers).length > 0
        ? new WebSocket(url, { headers: { ...headers } })
        : new WebSocket(url);
    return {
      send(frame: StreamFrame): void {
        ws.send(frame);
      },
      ping(): void {
        ws.ping();
      },
      close(): void {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.terminate();
        }
      },
      onOpen(listener: () => void): void {
        ws.on('open', listener);
      },
      onMessage(listener: (frame: StreamFrame) => void): void {
        ws.on('message', (data: RawData, isBinary: boolean) => {
          if (isBinary) {
            listener(rawDataToUint8Array(data));
          } else {
            const text =
              typeof data === 'string'
                ? data
                : Buffer.isBuffer(data)
                  ? data.toString('utf8')
                  : Array.isArray(data)
                    ? Buffer.concat(data).toString('utf8')
                    : Buffer.from(data).toString('utf8');
            listener(text);
          }
        });
      },
      onPong(listener: () => void): void {
        ws.on('pong', () => listener());
      },
      onClose(listener: () => void): void {
        ws.on('close', () => listener());
      },
      onError(listener: (error: unknown) => void): void {
        ws.on('error', (error: unknown) => listener(error));
      },
    };
  };
}

/** The fixture provider's controllable stream, when `provider` is one (it carries a `stream`). */
function fixtureStreamOf(provider: MarketProvider): FixtureStreamLike | undefined {
  const candidate = (provider as { readonly stream?: unknown }).stream;
  if (
    typeof candidate === 'object' &&
    candidate !== null &&
    'subscribe' in candidate &&
    typeof (candidate as { subscribe?: unknown }).subscribe === 'function'
  ) {
    return candidate as FixtureStreamLike;
  }
  return undefined;
}

/**
 * The sockets `provider`'s `kind` stream connects through: the fixture provider's own stream when
 * it is one, else `otherwise` (real WebSockets, or a test's factory). The stream manager and the
 * quotes service choose the same way.
 */
export function providerSocketFactory(
  provider: MarketProvider,
  kind: 'kline' | 'quote',
  otherwise: UpstreamSocketFactory,
): UpstreamSocketFactory {
  const fixture = fixtureStreamOf(provider);
  return fixture === undefined ? otherwise : createFixtureSocketFactory(fixture, kind);
}

/**
 * Adapts an in-process `FixtureStream` (`kline` or `quote` events) into an `UpstreamSocketFactory`.
 * Connecting subscribes to `stream`; `drop()` emits `close`; `fail(...)` emits `error` + `close`;
 * `close()` unsubscribes immediately so `stream.subscribers` reflects active leases.
 */
export function createFixtureSocketFactory(
  stream: FixtureStreamLike,
  kind: 'kline' | 'quote',
): UpstreamSocketFactory {
  return (_url: string): UpstreamSocket => {
    let closed = false;
    let unsubscribe: (() => void) | undefined;
    const openListeners: Array<() => void> = [];
    const messageListeners: Array<(frame: StreamFrame) => void> = [];
    const pongListeners: Array<() => void> = [];
    const closeListeners: Array<() => void> = [];
    const errorListeners: Array<(error: unknown) => void> = [];

    const detachAndClose = (): void => {
      if (closed) return;
      closed = true;
      unsubscribe?.();
      unsubscribe = undefined;
      for (const listener of [...closeListeners]) {
        listener();
      }
    };

    unsubscribe = stream.subscribe((event) => {
      if (closed) return;
      if (event.kind === kind && event.frame !== undefined) {
        for (const listener of [...messageListeners]) {
          listener(event.frame);
        }
      } else if (event.kind === 'drop') {
        detachAndClose();
      } else if (event.kind === 'error') {
        for (const listener of [...errorListeners]) {
          listener(event.error);
        }
        detachAndClose();
      }
    });

    queueMicrotask(() => {
      if (closed) return;
      for (const listener of [...openListeners]) {
        listener();
      }
    });

    return {
      send(_frame: StreamFrame): void {
        // Fixture streams carry every pushed kline/quote frame; subscribe frames are accepted.
      },
      ping(): void {
        if (closed) return;
        queueMicrotask(() => {
          if (closed) return;
          for (const listener of [...pongListeners]) {
            listener();
          }
        });
      },
      close(): void {
        detachAndClose();
      },
      onOpen(listener: () => void): void {
        openListeners.push(listener);
      },
      onMessage(listener: (frame: StreamFrame) => void): void {
        messageListeners.push(listener);
      },
      onPong(listener: () => void): void {
        pongListeners.push(listener);
      },
      onClose(listener: () => void): void {
        closeListeners.push(listener);
      },
      onError(listener: (error: unknown) => void): void {
        errorListeners.push(listener);
      },
    };
  };
}

type SubscribeFrames = readonly StreamFrame[] | (() => readonly StreamFrame[]);

export interface UpstreamSessionOptions {
  readonly url: string;
  readonly headers?: () => Readonly<Record<string, string>>;
  readonly subscribeFrames: SubscribeFrames;
  readonly minFrameIntervalMs?: number;
  readonly keepalive: Keepalive;
  readonly maxSilenceMs: number;
  readonly clock: Clock;
  readonly socketFactory: UpstreamSocketFactory;
  readonly logger?: Logger;
  readonly randomInt?: RandomIntSource;
  readonly pingAfterQuietMs?: number;
  readonly pongTimeoutMs?: number;
  /** Called with `true` after connecting and subscribing, and `false` whenever the link drops. */
  readonly onLink?: (up: boolean) => void;
  /** Return `false` to stop, or `'control'` for replies that do not count as data. */
  readonly onFrame: (frame: StreamFrame) => boolean | 'control' | undefined;
  /** Optional observer for transport/provider errors emitted by the socket. */
  readonly onError?: (error: unknown) => void;
}

/**
 * One reconnecting upstream WebSocket session (`ws::Session::run_linked`).
 *
 * - Sends `subscribeFrames` in order after every connect/reconnect.
 * - Filters protocol pongs and `text` keepalive answers so heartbeats never reach `onFrame` and
 *   never reset the data-silence deadline.
 * - Probes quiet sockets after `pingAfterQuietMs` (15 s) and drops them if unanswered after
 *   `pongTimeoutMs` (10 s) or if no data arrives within `maxSilenceMs`.
 * - Reconnects with jittered exponential backoff (`Backoff`), resetting the delay on data.
 */
export class UpstreamSession {
  #url: string;
  readonly #headers: (() => Readonly<Record<string, string>>) | undefined;
  #subscribeFrames: SubscribeFrames;
  readonly #minFrameIntervalMs: number;
  readonly #keepalive: Keepalive;
  readonly #maxSilenceMs: number;
  readonly #clock: Clock;
  readonly #socketFactory: UpstreamSocketFactory;
  readonly #logger: Logger | undefined;
  readonly #backoff: Backoff;
  readonly #pingAfterQuietMs: number;
  readonly #pongTimeoutMs: number;
  readonly #onLink: ((up: boolean) => void) | undefined;
  readonly #onFrame: UpstreamSessionOptions['onFrame'];
  readonly #onError: ((error: unknown) => void) | undefined;

  #socket: UpstreamSocket | null = null;
  #socketGeneration = 0;
  #connected = false;
  #stopped = false;
  #pingSent = false;
  #reconnectTimer: Timer | null = null;
  #pingTimer: Timer | null = null;
  #pongTimer: Timer | null = null;
  #silenceTimer: Timer | null = null;
  #frameTimer: Timer | null = null;
  readonly #pendingFrames: StreamFrame[] = [];
  #nextFrameAt = 0;

  constructor(options: UpstreamSessionOptions) {
    this.#url = options.url;
    this.#headers = options.headers;
    this.#subscribeFrames = options.subscribeFrames;
    this.#minFrameIntervalMs = options.minFrameIntervalMs ?? 0;
    this.#keepalive = options.keepalive;
    this.#maxSilenceMs = Math.max(0, options.maxSilenceMs);
    this.#clock = options.clock;
    this.#socketFactory = options.socketFactory;
    this.#logger = options.logger;
    this.#backoff = new Backoff(
      options.randomInt === undefined ? undefined : { randomInt: options.randomInt },
    );
    this.#pingAfterQuietMs = options.pingAfterQuietMs ?? PING_AFTER_QUIET_MS;
    this.#pongTimeoutMs = options.pongTimeoutMs ?? PONG_TIMEOUT_MS;
    this.#onLink = options.onLink;
    this.#onFrame = options.onFrame;
    this.#onError = options.onError;
  }

  /** Current upstream URL. */
  get url(): string {
    return this.#url;
  }

  /** Whether the socket is currently connected and subscribed. */
  get isConnected(): boolean {
    return this.#connected;
  }

  /** Starts connecting immediately. Calling twice is a no-op. */
  start(): void {
    if (this.#stopped || this.#socket !== null || this.#reconnectTimer !== null) return;
    this.#connect();
  }

  /**
   * Sends incremental frames (such as `subscribeFrames` / `unsubscribeFrames`) on an already open
   * socket without reconnecting, updating the stored `subscribeFrames` for future reconnects.
   * Returns `false` if the socket is not open (caller should `reconfigure` instead).
   */
  sendIncremental(frames: readonly StreamFrame[], nextSubscribeFrames: SubscribeFrames): boolean {
    if (this.#stopped || !this.#connected || this.#socket === null) {
      return false;
    }
    this.updateSubscriptions(nextSubscribeFrames);
    if (this.#minFrameIntervalMs > 0) {
      this.#pendingFrames.push(...frames);
      this.#flushFrames(this.#socket);
      return true;
    }
    try {
      for (const frame of frames) {
        this.#socket.send(frame);
      }
      return true;
    } catch (error) {
      this.#logger?.warn({ url: this.#url, err: String(error) }, 'Failed incremental WS send');
      this.#handleDisconnect(this.#socketGeneration);
      return false;
    }
  }

  /** Updates the full topic set used at the next open without interrupting the current attempt. */
  updateSubscriptions(subscribeFrames: SubscribeFrames): void {
    this.#subscribeFrames = subscribeFrames;
  }

  /**
   * Replaces the URL and subscribe frames and reconnects immediately (intentional topic change,
   * not a network failure, so backoff is reset).
   */
  reconfigure(url: string, subscribeFrames: SubscribeFrames): void {
    this.#url = url;
    this.updateSubscriptions(subscribeFrames);
    if (this.#stopped) return;
    this.#backoff.reset();
    this.#teardownSocket(true);
    this.#cancelReconnect();
    this.#connect();
  }

  /** Permanently stops this session, cancelling all timers and closing any active socket. */
  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#cancelReconnect();
    this.#teardownSocket(true);
  }

  #connect(): void {
    if (this.#stopped) return;
    this.#cancelReconnect();
    this.#socketGeneration += 1;
    const generation = this.#socketGeneration;

    let socket: UpstreamSocket;
    try {
      socket = this.#socketFactory(this.#url, this.#headers?.());
    } catch (error) {
      this.#onError?.(error);
      this.#scheduleReconnect();
      return;
    }
    this.#socket = socket;

    socket.onOpen(() => {
      if (this.#stopped || generation !== this.#socketGeneration) return;
      try {
        const frames =
          typeof this.#subscribeFrames === 'function'
            ? this.#subscribeFrames()
            : this.#subscribeFrames;
        if (this.#minFrameIntervalMs > 0) {
          this.#pendingFrames.push(...frames);
          this.#flushFrames(socket);
          if (generation !== this.#socketGeneration) return;
        } else {
          for (const frame of frames) socket.send(frame);
        }
      } catch (error) {
        this.#onError?.(error);
        this.#handleDisconnect(generation);
        return;
      }
      this.#connected = true;
      this.#pingSent = false;
      this.#armSilenceTimer(generation);
      this.#armPingTimer(generation);
      this.#onLink?.(true);
    });

    socket.onPong(() => {
      if (this.#stopped || generation !== this.#socketGeneration || !this.#connected) return;
      this.#pingSent = false;
      this.#cancelPongTimer();
      this.#armPingTimer(generation);
    });

    socket.onMessage((frame: StreamFrame) => {
      if (this.#stopped || generation !== this.#socketGeneration || !this.#connected) return;
      if (this.#isTextPong(frame)) {
        // Text heartbeat answer: resets keepalive quiet clock, NOT data silence or backoff.
        this.#pingSent = false;
        this.#cancelPongTimer();
        this.#armPingTimer(generation);
        return;
      }

      this.#pingSent = false;
      this.#cancelPongTimer();
      this.#armPingTimer(generation);

      // A frame the parsers fail on is dropped, never the process (F6): the next one is read.
      let keepListening: ReturnType<UpstreamSessionOptions['onFrame']>;
      try {
        keepListening = this.#onFrame(frame);
      } catch (error) {
        if (this.#onError === undefined) {
          this.#logger?.error({ url: this.#url, err: String(error) }, 'Dropped an upstream frame');
        } else {
          this.#onError(error);
        }
        return;
      }
      if (keepListening === false) {
        this.stop();
      } else if (keepListening !== 'control' && generation === this.#socketGeneration) {
        this.#armSilenceTimer(generation);
        this.#backoff.reset();
      }
    });

    socket.onError((error: unknown) => {
      if (this.#stopped || generation !== this.#socketGeneration) return;
      this.#onError?.(error);
    });

    socket.onClose(() => {
      if (generation !== this.#socketGeneration) return;
      this.#handleDisconnect(generation);
    });
  }

  #flushFrames(socket: UpstreamSocket): void {
    if (socket !== this.#socket || this.#frameTimer !== null || this.#pendingFrames.length === 0) {
      return;
    }
    const waitMs = this.#nextFrameAt - this.#clock.now();
    if (waitMs > 0) {
      this.#frameTimer = this.#clock.after(waitMs, () => {
        this.#frameTimer = null;
        this.#flushFrames(socket);
      });
      return;
    }

    const frame = this.#pendingFrames.shift();
    if (frame === undefined) return;
    const generation = this.#socketGeneration;
    try {
      this.#nextFrameAt = this.#clock.now() + this.#minFrameIntervalMs;
      socket.send(frame);
    } catch (error) {
      this.#onError?.(error);
      this.#handleDisconnect(generation);
      return;
    }
    this.#flushFrames(socket);
  }

  #isTextPong(frame: StreamFrame): boolean {
    return (
      this.#keepalive.kind === 'text' &&
      typeof frame === 'string' &&
      frame.startsWith(this.#keepalive.pongPrefix)
    );
  }

  #armPingTimer(generation: number): void {
    this.#cancelPingTimer();
    if (this.#keepalive.kind === 'none') return;
    this.#pingTimer = this.#clock.after(this.#pingAfterQuietMs, () => this.#sendPing(generation));
  }

  #sendPing(generation: number): void {
    this.#pingTimer = null;
    if (this.#stopped || generation !== this.#socketGeneration || !this.#connected) return;
    if (this.#pingSent || this.#socket === null) return;
    const waitMs = this.#nextFrameAt - this.#clock.now();
    if (this.#minFrameIntervalMs > 0 && waitMs > 0) {
      this.#pingTimer = this.#clock.after(waitMs, () => this.#sendPing(generation));
      return;
    }
    try {
      this.#nextFrameAt = this.#clock.now() + this.#minFrameIntervalMs;
      if (this.#keepalive.kind === 'protocol-ping') {
        this.#socket.ping();
      } else if (this.#keepalive.kind === 'text') {
        this.#socket.send(this.#keepalive.frame);
      }
    } catch (error) {
      this.#onError?.(error);
      this.#handleDisconnect(generation);
      return;
    }
    this.#pingSent = true;
    this.#armPongTimer(generation);
  }

  #armPongTimer(generation: number): void {
    this.#cancelPongTimer();
    this.#pongTimer = this.#clock.after(this.#pongTimeoutMs, () => {
      this.#pongTimer = null;
      if (this.#stopped || generation !== this.#socketGeneration || !this.#connected) return;
      this.#logger?.warn({ url: this.#url }, 'Upstream WebSocket keepalive pong timed out');
      this.#handleDisconnect(generation);
    });
  }

  #armSilenceTimer(generation: number): void {
    this.#cancelSilenceTimer();
    this.#silenceTimer = this.#clock.after(this.#maxSilenceMs, () => {
      this.#silenceTimer = null;
      if (this.#stopped || generation !== this.#socketGeneration || !this.#connected) return;
      this.#logger?.warn(
        { url: this.#url, maxSilenceMs: this.#maxSilenceMs },
        'Upstream WebSocket data silence timeout reached',
      );
      this.#handleDisconnect(generation);
    });
  }

  #handleDisconnect(generation: number): void {
    if (generation !== this.#socketGeneration) return;
    this.#teardownSocket(true);
    if (!this.#stopped) {
      this.#scheduleReconnect();
    }
  }

  #teardownSocket(notifyLinkDown: boolean): void {
    this.#cancelHealthTimers();
    this.#frameTimer?.cancel();
    this.#frameTimer = null;
    this.#pendingFrames.length = 0;
    this.#nextFrameAt = 0;
    this.#socketGeneration += 1;
    const prevSocket = this.#socket;
    this.#socket = null;
    const wasConnected = this.#connected;
    this.#connected = false;
    this.#pingSent = false;
    if (prevSocket !== null) {
      try {
        prevSocket.close();
      } catch {
        // Ignore close errors on already dead sockets.
      }
    }
    if (notifyLinkDown && wasConnected) {
      this.#onLink?.(false);
    }
  }

  #scheduleReconnect(): void {
    if (this.#stopped) return;
    this.#cancelReconnect();
    const delayMs = this.#backoff.nextDelayMs();
    this.#reconnectTimer = this.#clock.after(delayMs, () => {
      this.#reconnectTimer = null;
      if (!this.#stopped) {
        this.#connect();
      }
    });
  }

  #cancelReconnect(): void {
    this.#reconnectTimer?.cancel();
    this.#reconnectTimer = null;
  }

  #cancelPingTimer(): void {
    this.#pingTimer?.cancel();
    this.#pingTimer = null;
  }

  #cancelPongTimer(): void {
    this.#pongTimer?.cancel();
    this.#pongTimer = null;
  }

  #cancelSilenceTimer(): void {
    this.#silenceTimer?.cancel();
    this.#silenceTimer = null;
  }

  #cancelHealthTimers(): void {
    this.#cancelPingTimer();
    this.#cancelPongTimer();
    this.#cancelSilenceTimer();
  }
}
