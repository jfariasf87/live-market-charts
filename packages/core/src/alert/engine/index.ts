// Ported from DegenView src/model/alert/engine.rs (GPL-3.0-only).
// Price-alert evaluation (`evaluate`) and stateful snapshot engine (`AlertEngine`), free of
// storage, threads and clocks (callers pass `now` and IDs).

import type {
  AlertCandle,
  AlertCurrency,
  AlertEvent,
  AlertEventOrigin,
  PriceAlert,
  PriceAlertCondition,
  PriceAlertState,
  PushOutcome,
} from '@md/protocol/alert';
import type { EntityId, EpochMs, MarketRef } from '@md/protocol/base';
import { marketKey } from '../../market/instrument/index.ts';
import { requiredAlertMarkets } from '../feed/index.ts';
import {
  currencyCode,
  hasCrossed,
  isArmedAt,
  isQuoteFresh,
  type MarketQuote,
  sameCondition,
} from '../index.ts';
import { renderForPriceEvent } from '../message/index.ts';
import {
  type AlertNotificationSettings,
  DEFAULT_ALERT_NOTIFICATION_SETTINGS,
  initialPushOutcome,
  priceAlertTitle,
} from '../notification/index.ts';

// MARK: Pure evaluation contract

/** One alert firing produced by `evaluate`. */
export interface AlertFiring {
  readonly alertId: EntityId;
  readonly market: MarketRef;
  readonly symbol: string;
  readonly condition: PriceAlertCondition;
  readonly observedPrice: number;
  readonly level: number;
  readonly currency: AlertCurrency;
  readonly at: EpochMs;
  readonly origin: AlertEventOrigin;
  readonly candle?: AlertCandle;
  readonly quoteFingerprint?: string;
}

/** Optional scope and metadata attached to an `evaluate` pass. */
export interface EvaluateOptions {
  /** Only evaluate alerts on this market (compared by canonical `marketKey`). */
  readonly market?: MarketRef;
  /** Only evaluate alerts stated in this currency. */
  readonly currency?: AlertCurrency;
  /** Defaults to `'live'`. */
  readonly origin?: AlertEventOrigin;
  readonly candle?: AlertCandle;
  readonly quoteFingerprint?: string;
}

export interface EvaluateResult {
  readonly fired: AlertFiring[];
  readonly next: PriceAlert[];
}

/**
 * Evaluates a batch of price alerts against a price step (`previousPrice` → `price`) at `now`.
 *
 * - Non-active (`paused`, `triggered`) alerts are returned unchanged.
 * - When `previousPrice` is `null`/`undefined`, the observation only establishes which side of
 *   the level the price starts on (`armed`), and never fires.
 * - A `once` alert transitions to `state: 'triggered'` and `armed: false` when it fires.
 * - An `every_time` directional alert (`crossing_up`, `crossing_down`, `rises_by`, `falls_by`)
 *   disarms on firing and re-arms only once the price returns to the far side of `level`.
 * - An `every_time` bidirectional `crossing` alert stays armed if the price overshoots strictly
 *   past `level` (`price !== level`), ready to fire on the next cross back, and disarms if the
 *   price lands exactly on `level` until it moves off `level`.
 */
export function evaluate(
  alerts: readonly PriceAlert[],
  previousPrice: number | null | undefined,
  price: number,
  now: EpochMs,
  options?: EvaluateOptions,
): EvaluateResult {
  if (!Number.isFinite(price)) {
    return { fired: [], next: [...alerts] };
  }

  const filterMarketKey = options?.market !== undefined ? marketKey(options.market) : undefined;
  const filterCurrency = options?.currency;
  const origin: AlertEventOrigin = options?.origin ?? 'live';
  const hasPrevious =
    previousPrice !== null && previousPrice !== undefined && Number.isFinite(previousPrice);

  const fired: AlertFiring[] = [];
  const next: PriceAlert[] = [];

  for (const alert of alerts) {
    if (alert.state !== 'active') {
      next.push(alert);
      continue;
    }
    if (filterMarketKey !== undefined && marketKey(alert.market) !== filterMarketKey) {
      next.push(alert);
      continue;
    }
    if (filterCurrency !== undefined && alert.currency !== filterCurrency) {
      next.push(alert);
      continue;
    }

    if (!hasPrevious) {
      const armed = isArmedAt(alert.condition, price);
      next.push(armed === alert.armed ? alert : { ...alert, armed });
      continue;
    }

    const crossed = hasCrossed(alert.condition, previousPrice, price);
    const opposite = isArmedAt(alert.condition, price);

    if (alert.armed && crossed) {
      fired.push({
        alertId: alert.id,
        market: alert.market,
        symbol: alert.symbol,
        condition: alert.condition,
        observedPrice: price,
        level: alert.condition.level,
        currency: alert.currency,
        at: now,
        origin,
        ...(options?.candle !== undefined ? { candle: options.candle } : {}),
        ...(options?.quoteFingerprint !== undefined
          ? { quoteFingerprint: options.quoteFingerprint }
          : {}),
      });

      const nextState: PriceAlertState = alert.frequency === 'once' ? 'triggered' : alert.state;
      const nextArmed =
        alert.frequency === 'once'
          ? false
          : alert.condition.kind === 'crossing'
            ? price !== alert.condition.level
            : false;

      next.push({
        ...alert,
        state: nextState,
        armed: nextArmed,
        lastTriggeredAt: now,
        updatedAt: now,
      });
    } else if (!alert.armed && opposite) {
      next.push({ ...alert, armed: true });
    } else {
      next.push(alert);
    }
  }

  return { fired, next };
}

// MARK: Pure alert comparison and state helpers

/**
 * Finds another alert with the same market, condition, currency and frequency as `candidate`,
 * ignoring `candidate` itself by `id`.
 */
export function findIdenticalAlert(
  alerts: readonly PriceAlert[],
  candidate: PriceAlert,
): PriceAlert | undefined {
  const candidateKey = marketKey(candidate.market);
  return alerts.find(
    (alert) =>
      alert.id !== candidate.id &&
      marketKey(alert.market) === candidateKey &&
      sameCondition(alert.condition, candidate.condition) &&
      alert.currency === candidate.currency &&
      alert.frequency === candidate.frequency,
  );
}

/** Updates an alert's `armed` flag from an optional baseline price and stamps `updatedAt`. */
export function armAlertWithBaseline(
  alert: PriceAlert,
  baseline: number | undefined,
  now: EpochMs,
): PriceAlert {
  const armed =
    baseline !== undefined && Number.isFinite(baseline)
      ? isArmedAt(alert.condition, baseline)
      : alert.armed;
  return {
    ...alert,
    armed,
    updatedAt: now,
  };
}

/** Transitions an alert's state, re-arming from `baseline` when transitioning to `'active'`. */
export function setAlertState(
  alert: PriceAlert,
  state: PriceAlertState,
  baseline: number | undefined,
  now: EpochMs,
): PriceAlert {
  const armed =
    state === 'active' && baseline !== undefined && Number.isFinite(baseline)
      ? isArmedAt(alert.condition, baseline)
      : alert.armed;
  return {
    ...alert,
    state,
    armed,
    updatedAt: now,
  };
}

// MARK: Stateful AlertEngine (snapshot, muting)

/** Per-alert runtime tracking kept alongside `@md/protocol/alert`'s `PriceAlert`. */
export interface AlertRuntimeTrack {
  previousValue?: number;
  lastFingerprint?: string;
}

/** A protocol price-alert event recorded in engine history, carrying the quote fingerprint. */
export type AlertEngineEvent = Extract<AlertEvent, { kind: 'price' }> & {
  readonly quoteFingerprint: string;
};

export interface AlertPersistenceSnapshot {
  revision: number;
  alerts: PriceAlert[];
  runtime: Record<EntityId, AlertRuntimeTrack>;
  history: AlertEngineEvent[];
  settings: AlertNotificationSettings;
}

export function defaultAlertPersistenceSnapshot(): AlertPersistenceSnapshot {
  return {
    revision: 0,
    alerts: [],
    runtime: {},
    history: [],
    settings: { ...DEFAULT_ALERT_NOTIFICATION_SETTINGS },
  };
}

/**
 * Hydrates a partial JSON object into a complete `AlertPersistenceSnapshot`, filling missing
 * sections with defaults (matching DegenView's `#[serde(default)]`).
 */
export function parseAlertSnapshot(
  raw: Partial<AlertPersistenceSnapshot>,
): AlertPersistenceSnapshot {
  const defaults = defaultAlertPersistenceSnapshot();
  return {
    revision: raw.revision ?? defaults.revision,
    alerts: raw.alerts ? raw.alerts.map((alert) => ({ ...alert })) : defaults.alerts,
    runtime: raw.runtime
      ? Object.fromEntries(Object.entries(raw.runtime).map(([k, v]) => [k, { ...v }]))
      : defaults.runtime,
    history: raw.history ? raw.history.map((event) => ({ ...event })) : defaults.history,
    settings: raw.settings ? { ...defaults.settings, ...raw.settings } : defaults.settings,
  };
}

export interface AlertEngineOptions {
  readonly snapshot?: Partial<AlertPersistenceSnapshot>;
  readonly nextId?: () => EntityId;
}

function createCounterIdGenerator(): () => EntityId {
  let seq = 0;
  return () => {
    seq += 1;
    return `ev_${seq}`;
  };
}

/**
 * Stateful price-alert evaluation engine over `AlertPersistenceSnapshot`.
 * All crossing transitions delegate to `evaluate`.
 */
export class AlertEngine {
  private data: AlertPersistenceSnapshot;
  private index: Map<string, Set<EntityId>>;
  private muted: Set<EntityId>;
  private readonly nextId: () => EntityId;

  constructor(options?: AlertEngineOptions) {
    this.data = options?.snapshot
      ? parseAlertSnapshot(options.snapshot)
      : defaultAlertPersistenceSnapshot();
    this.index = new Map();
    this.muted = new Set();
    this.nextId = options?.nextId ?? createCounterIdGenerator();
    this.rebuildIndex();
  }

  snapshot(): Readonly<AlertPersistenceSnapshot> {
    return this.data;
  }

  /** Runtime tracking (`previousValue`, `lastFingerprint`) for one alert. */
  runtimeFor(id: EntityId): Readonly<AlertRuntimeTrack> | undefined {
    return this.data.runtime[id];
  }

  private touch(): void {
    this.data.revision += 1;
  }

  /** Whether this engine evaluates the alert against incoming quotes. */
  evaluates(alert: PriceAlert): boolean {
    return alert.state === 'active' && !this.muted.has(alert.id);
  }

  /**
   * Sets the alerts this instance must not evaluate. An alert that was muted and is no longer
   * muted starts afresh (`previousValue` and `lastFingerprint` cleared) so switching it on can
   * never fire from a stale comparison. Returns whether anything changed.
   */
  setMuted(mutedIds: ReadonlySet<EntityId>): boolean {
    if (mutedIds.size === this.muted.size) {
      let identical = true;
      for (const id of mutedIds) {
        if (!this.muted.has(id)) {
          identical = false;
          break;
        }
      }
      if (identical) return false;
    }

    for (const alert of this.data.alerts) {
      if (this.muted.has(alert.id) && !mutedIds.has(alert.id)) {
        delete this.data.runtime[alert.id];
      }
    }
    this.muted = new Set(mutedIds);
    this.rebuildIndex();
    this.touch();
    return true;
  }

  private rebuildIndex(): void {
    this.index.clear();
    for (const alert of this.data.alerts) {
      if (this.evaluates(alert)) {
        const key = marketKey(alert.market);
        let bucket = this.index.get(key);
        if (bucket === undefined) {
          bucket = new Set();
          this.index.set(key, bucket);
        }
        bucket.add(alert.id);
      }
    }
  }

  markDelivery(eventId: EntityId, outcome: PushOutcome): void {
    const idx = this.data.history.findIndex((event) => event.id === eventId);
    if (idx !== -1) {
      const existing = this.data.history[idx];
      if (existing !== undefined) {
        this.data.history[idx] = { ...existing, push: outcome };
        this.touch();
      }
    }
  }

  /** Markets with at least one active, non-muted alert, once each. */
  activeMarkets(): MarketRef[] {
    return requiredAlertMarkets(this.data.alerts, this.muted);
  }

  saveAlert(alert: PriceAlert, baseline: number | undefined, nowMs: EpochMs): void {
    const nextAlert = armAlertWithBaseline(alert, baseline, nowMs);
    this.data.runtime[nextAlert.id] = baseline !== undefined ? { previousValue: baseline } : {};

    const idx = this.data.alerts.findIndex((existing) => existing.id === nextAlert.id);
    if (idx !== -1) {
      this.data.alerts[idx] = nextAlert;
    } else {
      this.data.alerts.push(nextAlert);
    }
    this.rebuildIndex();
    this.touch();
  }

  setState(
    id: EntityId,
    state: PriceAlertState,
    baseline: number | undefined,
    nowMs: EpochMs,
  ): void {
    const idx = this.data.alerts.findIndex((alert) => alert.id === id);
    if (idx === -1) return;
    const current = this.data.alerts[idx];
    if (current === undefined) return;
    this.data.alerts[idx] = setAlertState(current, state, baseline, nowMs);
    if (state === 'active') {
      const existingTrack = this.data.runtime[id];
      this.data.runtime[id] = {
        ...(existingTrack?.lastFingerprint !== undefined
          ? { lastFingerprint: existingTrack.lastFingerprint }
          : {}),
        ...(baseline !== undefined ? { previousValue: baseline } : {}),
      };
    }
    this.rebuildIndex();
    this.touch();
  }

  delete(id: EntityId): void {
    this.data.alerts = this.data.alerts.filter((alert) => alert.id !== id);
    delete this.data.runtime[id];
    this.rebuildIndex();
    this.touch();
  }

  clearHistory(): void {
    this.data.history = [];
    this.touch();
  }

  updateSettings(settings: AlertNotificationSettings): void {
    this.data.settings = { ...settings };
    this.touch();
  }

  findIdentical(candidate: PriceAlert): PriceAlert | undefined {
    return findIdenticalAlert(this.data.alerts, candidate);
  }

  // MARK: Evaluation

  /**
   * Judges one quote against every active, non-muted alert on its market.
   * `convertedPrice` and `currency` carry a quote already converted into an alert currency;
   * alerts in a different currency are skipped.
   */
  process(
    quote: MarketQuote,
    convertedPrice?: number,
    currency?: AlertCurrency,
  ): AlertEngineEvent[] {
    if (!isQuoteFresh(quote)) {
      return [];
    }
    const ids = this.index.get(marketKey(quote.market));
    if (ids === undefined || ids.size === 0) {
      return [];
    }

    const events: AlertEngineEvent[] = [];
    const orderedIds = [...ids].sort();

    for (const id of orderedIds) {
      const position = this.data.alerts.findIndex(
        (alert) => alert.id === id && this.evaluates(alert),
      );
      if (position === -1) continue;
      const alert = this.data.alerts[position];
      if (alert === undefined) continue;

      if (currency !== undefined && alert.currency !== currency) {
        continue;
      }

      const fingerprint = `${quote.fingerprint}:${currencyCode(alert.currency)}`;
      const track = this.data.runtime[alert.id];
      if (track?.lastFingerprint === fingerprint) {
        continue;
      }

      const currentPrice = convertedPrice ?? quote.price;
      const result = evaluate([alert], track?.previousValue, currentPrice, quote.receivedAtMs, {
        origin: 'live',
        ...(quote.candle !== undefined ? { candle: quote.candle } : {}),
        quoteFingerprint: quote.fingerprint,
      });

      const updatedAlert = result.next[0] ?? alert;
      this.data.alerts[position] = updatedAlert;
      this.data.runtime[alert.id] = {
        previousValue: currentPrice,
        lastFingerprint: fingerprint,
      };

      for (const firing of result.fired) {
        const event: AlertEngineEvent = {
          kind: 'price',
          id: this.nextId(),
          at: firing.at,
          origin: firing.origin,
          title: priceAlertTitle({ symbol: firing.symbol, origin: firing.origin }),
          message: renderForPriceEvent(alert.message, firing, firing.at),
          push: initialPushOutcome(),
          webhooks: [],
          alertId: firing.alertId,
          market: firing.market,
          symbol: firing.symbol,
          condition: firing.condition,
          observedPrice: firing.observedPrice,
          currency: firing.currency,
          ...(firing.candle !== undefined ? { candle: firing.candle } : {}),
          quoteFingerprint: quote.fingerprint,
        };
        this.data.history.push(event);
        events.push(event);
      }
    }

    if (events.length > 0) {
      this.rebuildIndex();
    }
    this.touch();
    return events;
  }
}
