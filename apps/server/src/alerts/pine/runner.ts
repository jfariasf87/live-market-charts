// Ported from DegenView src/host/pine/subscription.rs (`PineSubscriptionHost`) and the Pine part of
// src/host/alert/mod.rs (`dispatch_pine`) (GPL-3.0-only).
// The 24/7 Pine alert runner: every active Pine alert's script runs in the server's Pine engine
// over its market's bars, whether or not a browser is open, and the realtime `alert()` and
// `alertcondition()` events it raises go to the alert sink.
//
// - Feeds are shared: alerts on the same market, timeframe and construction run over one engine
//   feed, one history from the candle service and one bar lease on the market bus. A price-based
//   construction is built from the candles by `@md/core/chart/synthetic`.
// - A run follows every live bar, and one more at each bar's close plus 250 ms, so
//   once-per-close logic fires in a quiet market too.
// - A run that replayed the history (`rebuilt`: a first run, a changed script, a refetched
//   history) notifies nothing.
// - Each alert fails on its own: a compile or runtime error, an engine trap, or a market that
//   cannot be served marks that alert `failed` and leaves the others running.
// - Every engine call goes through one queue, so no two runs of one instance overlap (the worker
//   would otherwise supersede the first, alerts and all).
import { applyLive, isLastBarClosed } from '@md/core/market/live';
import { WorkerEngineError } from '@md/pine-bridge/client';
import { candlesToBarBlock } from '@md/pine-bridge/data';
import type { PineAlert } from '@md/protocol/alert';
import { type Candle, type EntityId, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import type { ProviderErrorKind } from '@md/protocol/market';
import {
  CHART_THEME_DARK,
  type CompileResult,
  type FeedId,
  type InstanceId,
  type InstanceSpec,
  type PineAlertEvent,
  type PineEngine,
} from '@md/protocol/pine';
import type { AlertSink } from '../../contracts/alerts.ts';
import type { Clock, Timer } from '../../contracts/clock.ts';
import type { Logger } from '../../contracts/logger.ts';
import type {
  BarEvent,
  CandleService,
  Lease,
  MarketBus,
  SeriesResetEvent,
} from '../../contracts/market.ts';
import type { AlertRepository } from '../../contracts/repositories/alerts.ts';
import { admission, firingOf } from './firing.ts';
import {
  barSecondsOf,
  barsOf,
  clip,
  diagnosticMessage,
  type FeedSpec,
  feedSpecOf,
  firstDifference,
  isActive,
  RUN_FAILURE_MESSAGES,
  runKeyOf,
  symbolInfoFor,
} from './subscription.ts';

/** How long after a bar's close the runner runs its scripts again, when no newer bar came. */
export const CLOSE_RUN_DELAY_MS = 250;

/** Candles of history a feed starts with; it grows with live bars up to twice this, then drops the oldest. */
export const PINE_ALERT_HISTORY = 1_000;

/** The first wait before a history that could not be fetched is asked for again; it doubles. */
export const HISTORY_RETRY_MS = 15_000;

/** The longest wait between two tries of a history. */
export const HISTORY_RETRY_MAX_MS = 300_000;

/** How long the runner waits before building the engine's feeds again after the engine failed. */
export const ENGINE_RESYNC_MS = 1_000;

/** A history refusal that asking again will not change: the alert fails with the provider's message. */
const PERMANENT_HISTORY_ERRORS: ReadonlySet<ProviderErrorKind> = new Set([
  'unsupported_timeframe',
  'unknown_market',
  'missing_key',
]);

/** The longest `error.message` a failed alert keeps (`PineAlert.error`). */
const MAX_ERROR_MESSAGE = 2_000;

/** The Pine engine the runner drives: the bridge's, plus the shutdown of its worker thread. */
export interface PineAlertEngine extends PineEngine {
  close(): Promise<void>;
}

export interface PineAlertRunnerOptions {
  readonly alerts: Pick<AlertRepository, 'pine'>;
  readonly sink: AlertSink;
  readonly candles: CandleService;
  readonly marketBus: MarketBus;
  readonly clock: Clock;
  readonly logger: Logger;
  /**
   * Starts the engine (`createServerPineEngine`: a worker thread) the first time an alert or a
   * compile needs it; `stop` closes it.
   */
  readonly createEngine: () => PineAlertEngine;
  /** Candles of history each feed starts with (default `PINE_ALERT_HISTORY`). */
  readonly historyLimit?: number;
}

/** The server's Pine alert runtime. */
export interface PineAlertRunner {
  /** Arms every saved active Pine alert. */
  start(): void;
  /**
   * Disarms everything, releases every lease and timer, and resolves once the engine's worker
   * thread has ended and no engine call is left.
   */
  stop(): Promise<void>;
  /** Follows a created, edited, paused or resumed alert: a new script, input or feed starts it over. */
  onAlertSaved(alert: PineAlert): void;
  /** Disarms a deleted alert. */
  onAlertRemoved(id: EntityId): void;
  /** Reads every saved Pine alert again and follows them. */
  reload(): void;
  /** Compiles `source` in the runner's engine, as the create and update routes check a script. */
  compile(source: string): Promise<CompileResult>;
  /** Resolves once no history fetch and no engine call is pending. */
  idle(): Promise<void>;
}

interface Feed {
  readonly spec: FeedSpec;
  readonly id: FeedId;
  readonly subscriptions: Set<Subscription>;
  readonly lease: Lease;
  /** The market's candles, oldest first; what a construction is built from. */
  candles: Candle[];
  /** Until the history has arrived, live bars wait in `buffered`. */
  loading: boolean;
  buffered: Candle[];
  /** Moves with every history fetch, so a stale answer is dropped. */
  loadToken: number;
  /** The bars the engine's feed holds; `null` while the engine has no such feed. */
  engineBars: Candle[] | null;
  engineBarSeconds: number | null;
  /**
   * Whether the engine may hold the feed: set before its creation is sent, so a feed closed while
   * that is in flight is still dropped (after it, by the queue's order).
   */
  inEngine: boolean;
  syncQueued: boolean;
  closeTimer: Timer | null;
  closeAt: number | null;
  retryTimer: Timer | null;
  retryMs: number;
}

interface Subscription {
  /** The alert as last read or written, at its revision. */
  alert: PineAlert;
  readonly runKey: string;
  readonly instance: InstanceId;
  readonly feed: Feed;
  /** Whether the engine holds the instance. */
  created: boolean;
  disarmed: boolean;
}

/** Creates the Pine alert runner. Call `start()` to arm the saved alerts. */
export function createPineAlertRunner(options: PineAlertRunnerOptions): PineAlertRunner {
  const { alerts, sink, candles, marketBus, clock } = options;
  const historyLimit = Math.max(1, options.historyLimit ?? PINE_ALERT_HISTORY);
  const log = options.logger.child({ module: 'pine-alert-runner' });

  const subscriptions = new Map<EntityId, Subscription>();
  const feeds = new Map<string, Feed>();
  const pending = new Set<Promise<void>>();
  let tail: Promise<void> = Promise.resolve();
  let engine: PineAlertEngine | null = null;
  let running = false;
  let stopped = false;
  let abort = new AbortController();
  let resyncTimer: Timer | null = null;
  let nextId = 0;

  function track(task: Promise<void>): void {
    const settled = task.catch((error: unknown) => {
      if (running) log.error({ err: errorText(error) }, 'Pine alert runner task failed');
    });
    pending.add(settled);
    void settled.finally(() => pending.delete(settled));
  }

  /** Runs `task` after every engine call queued before it. */
  function enqueue(task: () => Promise<void>): void {
    const next = tail.then(task);
    tail = next.catch(() => {});
    track(next);
  }

  async function idle(): Promise<void> {
    while (pending.size > 0) await Promise.allSettled([...pending]);
  }

  function ensureEngine(): PineAlertEngine {
    engine ??= options.createEngine();
    return engine;
  }

  // MARK: Subscriptions

  function arm(alert: PineAlert): void {
    const spec = feedSpecOf(alert);
    const feed = feeds.get(spec.key) ?? openFeed(spec);
    nextId += 1;
    const subscription: Subscription = {
      alert,
      runKey: runKeyOf(alert),
      instance: `alert-${nextId}`,
      feed,
      created: false,
      disarmed: false,
    };
    subscriptions.set(alert.id, subscription);
    feed.subscriptions.add(subscription);
    if (!feed.loading) requestSync(feed);
  }

  function disarm(subscription: Subscription): void {
    if (subscription.disarmed) return;
    subscription.disarmed = true;
    if (subscriptions.get(subscription.alert.id) === subscription) {
      subscriptions.delete(subscription.alert.id);
    }
    const { feed } = subscription;
    feed.subscriptions.delete(subscription);
    if (subscription.created) {
      subscription.created = false;
      enqueue(async () => {
        if (engine !== null) await engine.dropInstance(subscription.instance);
      });
    }
    if (feed.subscriptions.size === 0) closeFeed(feed);
  }

  /** Brings the subscription of `id` in line with `alert` (absent: deleted). */
  function follow(alert: PineAlert | undefined, id: EntityId): void {
    const current = subscriptions.get(id);
    if (alert === undefined || !isActive(alert)) {
      if (current !== undefined) disarm(current);
      return;
    }
    if (current !== undefined && current.runKey === runKeyOf(alert)) {
      current.alert = alert;
      return;
    }
    // Armed first, so a feed the old instance shares with the new one stays open.
    arm(alert);
    if (current !== undefined) disarm(current);
  }

  function reloadAll(): void {
    const stored = alerts.pine.list();
    const ids = new Set(stored.map((alert) => alert.id));
    for (const [id, subscription] of [...subscriptions]) {
      if (!ids.has(id)) disarm(subscription);
    }
    for (const alert of stored) follow(alert, alert.id);
  }

  // MARK: Feeds

  function openFeed(spec: FeedSpec): Feed {
    nextId += 1;
    const id = `feed-${nextId}`;
    let opened: Feed | undefined;
    const lease = marketBus.bars({ market: spec.market, timeframe: spec.timeframe }, (event) => {
      if (opened !== undefined) onBarEvent(opened, event);
    });
    const feed: Feed = {
      spec,
      id,
      subscriptions: new Set(),
      lease,
      candles: [],
      loading: true,
      buffered: [],
      loadToken: 0,
      engineBars: null,
      engineBarSeconds: null,
      inEngine: false,
      syncQueued: false,
      closeTimer: null,
      closeAt: null,
      retryTimer: null,
      retryMs: HISTORY_RETRY_MS,
    };
    opened = feed;
    feeds.set(spec.key, feed);
    loadHistory(feed);
    return feed;
  }

  function stopFeedWork(feed: Feed): void {
    if (feeds.get(feed.spec.key) === feed) feeds.delete(feed.spec.key);
    feed.lease.release();
    feed.loadToken += 1;
    feed.closeTimer?.cancel();
    feed.closeTimer = null;
    feed.closeAt = null;
    feed.retryTimer?.cancel();
    feed.retryTimer = null;
  }

  function closeFeed(feed: Feed): void {
    stopFeedWork(feed);
    if (feed.inEngine) {
      feed.inEngine = false;
      feed.engineBars = null;
      enqueue(async () => {
        if (engine !== null) await engine.dropFeed(feed.id);
      });
    }
  }

  function isOpen(feed: Feed): boolean {
    return running && feeds.get(feed.spec.key) === feed;
  }

  function onBarEvent(feed: Feed, event: BarEvent | SeriesResetEvent): void {
    if (!isOpen(feed)) return;
    if (event.type === 'reset') {
      // The bars may be wrong: fetch the history again. The runs over it replay it silently.
      loadHistory(feed);
      return;
    }
    if (feed.loading) {
      feed.buffered.push(event.candle);
      return;
    }
    if (applyLive(feed.candles, event.candle) || event.final) requestSync(feed);
  }

  function loadHistory(feed: Feed): void {
    feed.loadToken += 1;
    const token = feed.loadToken;
    feed.loading = true;
    feed.buffered = [];
    feed.retryTimer?.cancel();
    feed.retryTimer = null;
    const { market, timeframe } = feed.spec;
    const stale = () => !isOpen(feed) || feed.loadToken !== token;
    track(
      (async () => {
        let result: Awaited<ReturnType<CandleService['candles']>>;
        try {
          result = await candles.candles(
            { source: market.source, symbol: market.symbol, timeframe, limit: historyLimit },
            { lane: 'alerts', signal: abort.signal },
          );
        } catch (error) {
          if (stale()) return;
          log.warn({ feed: feed.spec.key, err: errorText(error) }, 'Pine alert history failed');
          retryHistory(feed);
          return;
        }
        if (stale()) return;
        if (!result.ok) {
          if (PERMANENT_HISTORY_ERRORS.has(result.error.kind)) {
            for (const subscription of [...feed.subscriptions]) {
              fail(subscription, result.error.message);
            }
            return;
          }
          log.warn(
            { feed: feed.spec.key, kind: result.error.kind, message: result.error.message },
            'Pine alert history unavailable; trying again',
          );
          retryHistory(feed);
          return;
        }
        const history = [...result.value.candles];
        for (const candle of feed.buffered) applyLive(history, candle);
        feed.candles = history;
        feed.buffered = [];
        feed.loading = false;
        feed.retryMs = HISTORY_RETRY_MS;
        requestSync(feed);
      })(),
    );
  }

  function retryHistory(feed: Feed): void {
    const delay = feed.retryMs;
    feed.retryMs = Math.min(feed.retryMs * 2, HISTORY_RETRY_MAX_MS);
    feed.retryTimer = clock.after(delay, () => {
      feed.retryTimer = null;
      if (isOpen(feed)) loadHistory(feed);
    });
  }

  /** Schedules the run that confirms the newest candle once it has closed, in a quiet market. */
  function scheduleClose(feed: Feed): void {
    const last = feed.candles.at(-1);
    const now = clock.now();
    const due =
      last === undefined || last.closeTime === UNCONFIRMED_CLOSE_TIME || last.closeTime <= now
        ? null
        : last.closeTime + CLOSE_RUN_DELAY_MS;
    if (due === feed.closeAt) return;
    feed.closeTimer?.cancel();
    feed.closeTimer = null;
    feed.closeAt = due;
    if (due === null) return;
    feed.closeTimer = clock.after(due - now, () => {
      feed.closeTimer = null;
      feed.closeAt = null;
      requestSync(feed);
    });
  }

  // MARK: Runs

  function requestSync(feed: Feed): void {
    if (feed.syncQueued || !isOpen(feed)) return;
    feed.syncQueued = true;
    enqueue(async () => {
      feed.syncQueued = false;
      await syncFeed(feed);
    });
  }

  /** Brings the engine's feed up to the candles and runs every alert on it. */
  async function syncFeed(feed: Feed): Promise<void> {
    if (!isOpen(feed) || feed.loading) return;
    const target = ensureEngine();
    let current: Subscription | null = null;
    try {
      await pushBars(feed, target);
      for (const subscription of [...feed.subscriptions]) {
        current = subscription;
        await runSubscription(subscription, target);
      }
      current = null;
      // Dropping the oldest candles replays the scripts, so it waits for a closed newest bar: the
      // replay then has no forming bar whose events it would swallow.
      if (
        isOpen(feed) &&
        feed.candles.length > historyLimit * 2 &&
        isLastBarClosed(feed.candles, clock.now())
      ) {
        feed.candles = feed.candles.slice(-historyLimit);
        await pushBars(feed, target);
        for (const subscription of [...feed.subscriptions]) {
          current = subscription;
          await runSubscription(subscription, target);
        }
        current = null;
      }
    } catch (error) {
      if (!running || target !== engine) return;
      engineFailed(error, current);
    }
    if (isOpen(feed)) scheduleClose(feed);
  }

  async function pushBars(feed: Feed, target: PineAlertEngine): Promise<void> {
    const bars = barsOf(feed.spec, feed.candles, clock.now());
    const barSeconds = barSecondsOf(feed.spec, feed.candles);
    if (feed.engineBars === null || feed.engineBarSeconds !== barSeconds) {
      feed.inEngine = true;
      await target.createFeed(
        feed.id,
        symbolInfoFor(feed.spec),
        candlesToBarBlock(bars),
        barSeconds === null ? undefined : { barSeconds },
      );
      if (!isOpen(feed)) return;
      feed.engineBars = bars;
      feed.engineBarSeconds = barSeconds;
      return;
    }
    const from = firstDifference(feed.engineBars, bars);
    if (from === bars.length && from === feed.engineBars.length) return;
    await target.spliceFeed(feed.id, from, candlesToBarBlock(bars.slice(from)));
    if (isOpen(feed)) feed.engineBars = bars;
  }

  function instanceSpec(subscription: Subscription): InstanceSpec {
    return {
      feed: subscription.feed.id,
      source: subscription.alert.source,
      inputs: subscription.alert.inputs,
      theme: CHART_THEME_DARK,
      alertMode: true,
      logs: false,
      styleOverrides: {},
      visibleRange: null,
    };
  }

  async function runSubscription(
    subscription: Subscription,
    target: PineAlertEngine,
  ): Promise<void> {
    if (subscription.disarmed) return;
    if (!subscription.created) {
      const created = await target.createInstance(
        subscription.instance,
        instanceSpec(subscription),
      );
      if (subscription.disarmed) {
        if (created.kind === 'created') await target.dropInstance(subscription.instance);
        return;
      }
      if (created.kind === 'invalid') {
        fail(subscription, diagnosticMessage(created.diagnostic));
        return;
      }
      subscription.created = true;
    }
    const result = await target.run(subscription.instance, { nowMs: clock.now() });
    if (subscription.disarmed) return;
    if (result.kind === 'failed') {
      log.warn(
        {
          alertId: subscription.alert.id,
          code: result.failure.code,
          detail: result.failure.message,
        },
        'Pine alert script could not run',
      );
      fail(subscription, RUN_FAILURE_MESSAGES[result.failure.code]);
      return;
    }
    // DegenView's host skips a run that replayed the history: its alerts are the past's.
    if (!result.rebuilt) deliver(subscription, result.alerts);
    if (result.error !== null) fail(subscription, diagnosticMessage(result.error));
  }

  /**
   * The engine threw rather than answering: its worker died or stopped answering, and it may have
   * lost every feed and instance. The script that was running fails if the worker gave up on it;
   * every feed and instance is built again shortly, replaying silently.
   */
  function engineFailed(error: unknown, current: Subscription | null): void {
    log.error(
      { alertId: current?.alert.id, err: errorText(error) },
      'Pine engine failed; building its feeds again',
    );
    if (current !== null && error instanceof WorkerEngineError && error.kind === 'deadline') {
      fail(current, RUN_FAILURE_MESSAGES.deadline);
    }
    for (const feed of feeds.values()) feed.engineBars = null;
    for (const subscription of subscriptions.values()) subscription.created = false;
    if (resyncTimer !== null) return;
    resyncTimer = clock.after(ENGINE_RESYNC_MS, () => {
      resyncTimer = null;
      for (const feed of feeds.values()) if (!feed.loading) requestSync(feed);
    });
  }

  // MARK: Firing and failing

  function deliver(subscription: Subscription, events: readonly PineAlertEvent[]): void {
    for (const event of events) {
      if (subscription.disarmed) return;
      const admitted = admission(subscription.alert, event);
      if (admitted.admitted) fire(subscription, event, admitted.dedupeKey, true);
    }
  }

  function fire(
    subscription: Subscription,
    event: PineAlertEvent,
    dedupeKey: string | undefined,
    retry: boolean,
  ): void {
    const firing = firingOf(subscription.alert, event, clock.now(), dedupeKey);
    const written = sink.fire(firing);
    const id = subscription.alert.id;
    if (written.ok) {
      if (!written.value.recorded) return;
      subscription.alert = { ...firing.alert, revision: written.value.revision };
      if (!isActive(subscription.alert)) disarm(subscription);
      return;
    }
    switch (written.error.code) {
      case 'not_found':
        disarm(subscription);
        return;
      case 'revision_conflict':
        // The user changed the alert meanwhile: follow the change, then fire as it now stands.
        follow(alerts.pine.get(id), id);
        if (retry && subscriptions.get(id) === subscription) {
          fire(subscription, event, dedupeKey, false);
        }
        return;
      case 'storage_unavailable':
        log.warn(
          { alertId: id, reason: written.error.reason },
          'Could not record a Pine alert event',
        );
        return;
    }
  }

  /** Stops running the alert and marks it `failed` with `message`; the others go on. */
  function fail(subscription: Subscription, message: string): void {
    if (subscription.disarmed) return;
    disarm(subscription);
    log.warn({ alertId: subscription.alert.id, message }, 'Pine alert failed');
    writeFailure(subscription.alert, subscription.runKey, message, true);
  }

  function writeFailure(alert: PineAlert, runKey: string, message: string, retry: boolean): void {
    const { revision, ...rest } = alert;
    const written = alerts.pine.update(
      {
        ...rest,
        state: 'failed',
        error: { message: clip(message, MAX_ERROR_MESSAGE), at: clock.now() },
      },
      revision,
    );
    if (written.ok) return;
    if (written.error.code === 'revision_conflict' && retry) {
      // Changed meanwhile: the same script fails again; a new one is armed instead.
      const fresh = alerts.pine.get(alert.id);
      if (fresh !== undefined && isActive(fresh) && runKeyOf(fresh) === runKey) {
        writeFailure(fresh, runKey, message, false);
      } else {
        follow(fresh, alert.id);
      }
    } else if (written.error.code === 'storage_unavailable') {
      log.warn({ alertId: alert.id }, 'Could not record that a Pine alert failed');
    }
  }

  async function stop(): Promise<void> {
    if (running) {
      running = false;
      abort.abort();
      resyncTimer?.cancel();
      resyncTimer = null;
      for (const subscription of subscriptions.values()) subscription.disarmed = true;
      subscriptions.clear();
      for (const feed of [...feeds.values()]) stopFeedWork(feed);
    }
    stopped = true;
    // Closing first ends the worker at once: a run in flight rejects instead of being waited for.
    const closing = engine?.close();
    engine = null;
    await idle();
    await closing;
  }

  return {
    start(): void {
      if (running) return;
      running = true;
      stopped = false;
      abort = new AbortController();
      reloadAll();
    },
    stop,
    onAlertSaved(alert: PineAlert): void {
      if (running) follow(alert, alert.id);
    },
    onAlertRemoved(id: EntityId): void {
      if (running) follow(undefined, id);
    },
    reload(): void {
      if (running) reloadAll();
    },
    compile(source: string): Promise<CompileResult> {
      if (stopped) return Promise.reject(new Error('The Pine alert runner has stopped.'));
      return ensureEngine().compile(source);
    },
    idle,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
