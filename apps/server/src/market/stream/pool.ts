// Ref-counted upstream topic pool for one provider `StreamSpec`: shares one upstream WebSocket per
// topic set, enforces `spec.maxTopicsPerConnection`, uses incremental subscribe/unsubscribe when
// supported, and closes upstream connections as soon as the last lease releases.
import type { StreamFrame, StreamSpec } from '@md/providers/provider';
import type { Clock } from '../../contracts/clock.ts';
import type { Logger } from '../../contracts/logger.ts';
import type { Lease } from '../../contracts/market.ts';
import type { RandomIntSource } from './backoff.ts';
import { UpstreamSession, type UpstreamSocketFactory } from './socket.ts';

export interface TopicPoolOptions<Sub, Msg> {
  readonly spec: StreamSpec<Sub, Msg>;
  readonly keyOf: (sub: Sub) => string;
  readonly clock: Clock;
  readonly socketFactory: UpstreamSocketFactory;
  readonly logger?: Logger;
  readonly randomInt?: RandomIntSource;
  readonly onMessage: (message: Msg) => void;
  /**
   * Fired when a connection's link state transitions: `up === true` after connecting/subscribing
   * (`reconnected === true` if this connection had previously gone down), or `up === false` when
   * dropped.
   */
  readonly onLinkChange?: (subs: readonly Sub[], up: boolean, reconnected: boolean) => void;
  readonly onError?: (error: unknown, subs: readonly Sub[]) => void;
}

export interface TopicPoolStats {
  readonly topicCount: number;
  readonly connectionCount: number;
  readonly totalLeases: number;
}

interface ActiveTopic<Sub> {
  readonly key: string;
  readonly sub: Sub;
  refCount: number;
  slot: ConnectionSlot<Sub>;
}

interface ConnectionSlot<Sub> {
  readonly id: number;
  readonly topics: Map<string, ActiveTopic<Sub>>;
  session: UpstreamSession;
  hasBeenUp: boolean;
  wasDropped: boolean;
}

/**
 * Manages ref-counted topic leases for a single `StreamSpec`, sharding topics across as few
 * upstream `UpstreamSession` connections as `spec.maxTopicsPerConnection` allows.
 */
export class TopicPool<Sub, Msg> {
  readonly #spec: StreamSpec<Sub, Msg>;
  readonly #keyOf: (sub: Sub) => string;
  readonly #clock: Clock;
  readonly #socketFactory: UpstreamSocketFactory;
  readonly #logger: Logger | undefined;
  readonly #randomInt: RandomIntSource | undefined;
  readonly #onMessage: (message: Msg) => void;
  readonly #onLinkChange:
    | ((subs: readonly Sub[], up: boolean, reconnected: boolean) => void)
    | undefined;
  readonly #onError: ((error: unknown, subs: readonly Sub[]) => void) | undefined;
  readonly #maxPerConn: number;

  readonly #topics = new Map<string, ActiveTopic<Sub>>();
  readonly #slots = new Set<ConnectionSlot<Sub>>();
  #nextSlotId = 1;
  #closed = false;

  constructor(options: TopicPoolOptions<Sub, Msg>) {
    this.#spec = options.spec;
    this.#keyOf = options.keyOf;
    this.#clock = options.clock;
    this.#socketFactory = options.socketFactory;
    this.#logger = options.logger;
    this.#randomInt = options.randomInt;
    this.#onMessage = options.onMessage;
    this.#onLinkChange = options.onLinkChange;
    this.#onError = options.onError;
    this.#maxPerConn = Math.max(1, Math.floor(options.spec.maxTopicsPerConnection));
  }

  /** Current counts of active topics, upstream connections, and live leases. */
  stats(): TopicPoolStats {
    let totalLeases = 0;
    for (const topic of this.#topics.values()) {
      totalLeases += topic.refCount;
    }
    return {
      topicCount: this.#topics.size,
      connectionCount: this.#slots.size,
      totalLeases,
    };
  }

  /** Acquires a ref-counted lease on `sub`. Releasing twice is a no-op. */
  acquire(sub: Sub): Lease {
    if (this.#closed) {
      return { release: () => {} };
    }
    const key = this.#keyOf(sub);
    let active = this.#topics.get(key);
    if (active !== undefined) {
      active.refCount += 1;
    } else {
      const slot = this.#findSlotWithRoom();
      if (slot !== undefined) {
        active = { key, sub, refCount: 1, slot };
        this.#topics.set(key, active);
        slot.topics.set(key, active);
        this.#syncSlot(slot, [sub], []);
      } else {
        const created = this.#createSlot(key, sub);
        active = created.topic;
      }
    }

    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.#releaseTopic(key);
      },
    };
  }

  /** Shuts down every upstream connection and clears all tracked topics. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const slot of this.#slots) {
      slot.session.stop();
    }
    this.#slots.clear();
    this.#topics.clear();
  }

  #findSlotWithRoom(): ConnectionSlot<Sub> | undefined {
    for (const slot of this.#slots) {
      if (slot.topics.size < this.#maxPerConn) {
        return slot;
      }
    }
    return undefined;
  }

  #createSlot(key: string, sub: Sub): { slot: ConnectionSlot<Sub>; topic: ActiveTopic<Sub> } {
    const id = this.#nextSlotId;
    this.#nextSlotId += 1;

    const topics = new Map<string, ActiveTopic<Sub>>();
    const initialSubs = [sub];
    const url = this.#spec.url(initialSubs);
    let slot!: ConnectionSlot<Sub>;
    const session = new UpstreamSession({
      url,
      ...(this.#spec.headers !== undefined ? { headers: () => this.#spec.headers?.() ?? {} } : {}),
      subscribeFrames: () => this.#spec.subscribeFrames(initialSubs),
      minFrameIntervalMs: this.#spec.minFrameIntervalMs ?? 0,
      keepalive: this.#spec.keepalive,
      maxSilenceMs: this.#spec.maxSilenceMs,
      clock: this.#clock,
      socketFactory: this.#socketFactory,
      logger: this.#logger,
      randomInt: this.#randomInt,
      onLink: (up) => {
        if (this.#closed || !this.#slots.has(slot)) return;
        const currentSubs = this.#subsOf(slot);
        if (up) {
          const reconnected = slot.wasDropped;
          slot.hasBeenUp = true;
          slot.wasDropped = false;
          this.#onLinkChange?.(currentSubs, true, reconnected);
        } else {
          if (slot.hasBeenUp) {
            slot.wasDropped = true;
          }
          this.#onLinkChange?.(currentSubs, false, false);
        }
      },
      onFrame: (frame: StreamFrame) => {
        if (this.#closed || !this.#slots.has(slot)) return false;
        let isControl = false;
        const parsed = this.#spec.parse(frame, (control) => {
          isControl = true;
          if (control.kind === 'error') {
            const error = Object.assign(new Error(control.message), control);
            this.#onError?.(error, this.#subsOf(slot));
          }
        });
        if (isControl) return 'control';
        for (const msg of parsed) {
          const topic = this.#spec.topicOf?.(msg);
          if (topic !== undefined && !slot.topics.has(this.#keyOf(topic))) continue;
          this.#onMessage(msg);
        }
        return true;
      },
      onError: (error) => {
        if (this.#closed || !this.#slots.has(slot)) return;
        this.#onError?.(error, this.#subsOf(slot));
      },
    });

    slot = {
      id,
      topics,
      session,
      hasBeenUp: false,
      wasDropped: false,
    };
    const topic: ActiveTopic<Sub> = { key, sub, refCount: 1, slot };
    topics.set(key, topic);
    this.#topics.set(key, topic);
    this.#slots.add(slot);
    session.start();

    return { slot, topic };
  }

  #releaseTopic(key: string): void {
    const active = this.#topics.get(key);
    if (active === undefined) return;
    active.refCount -= 1;
    if (active.refCount > 0) return;

    this.#topics.delete(key);
    const { slot, sub } = active;
    slot.topics.delete(key);

    if (slot.topics.size === 0) {
      this.#slots.delete(slot);
      slot.session.stop();
      return;
    }

    this.#syncSlot(slot, [], [sub]);
  }

  #syncSlot(slot: ConnectionSlot<Sub>, added: readonly Sub[], removed: readonly Sub[]): void {
    const allSubs = this.#subsOf(slot);
    const nextUrl = this.#spec.url(allSubs);
    const nextSubscribe = () => this.#spec.subscribeFrames(allSubs);

    // Use incremental subscribe/unsubscribe frames when the socket is open, the URL did not change,
    // and (if removing) the spec defines `unsubscribeFrames`.
    const canRemoveIncrementally =
      removed.length === 0 || this.#spec.unsubscribeFrames !== undefined;
    if (nextUrl === slot.session.url && canRemoveIncrementally) {
      if (slot.session.isConnected) {
        const deltaFrames = [
          ...(removed.length === 0 ? [] : (this.#spec.unsubscribeFrames?.(removed) ?? [])),
          ...(added.length === 0 ? [] : this.#spec.subscribeFrames(added)),
        ];
        if (slot.session.sendIncremental(deltaFrames, nextSubscribe)) return;
      } else if (this.#spec.minFrameIntervalMs !== undefined) {
        // The pending connection or backoff can carry the latest topic set without restarting.
        slot.session.updateSubscriptions(nextSubscribe);
        return;
      }
    }

    // Intentional topic-set change requires reopening the socket (e.g., URL encodes topics).
    slot.wasDropped = false;
    slot.hasBeenUp = false;
    slot.session.reconfigure(nextUrl, nextSubscribe);
  }

  #subsOf(slot: ConnectionSlot<Sub>): Sub[] {
    const subs: Sub[] = [];
    for (const topic of slot.topics.values()) {
      subs.push(topic.sub);
    }
    return subs;
  }
}
