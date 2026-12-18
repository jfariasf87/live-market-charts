// Server-side 24/7 price alert runner: keeps every active alert's market leased via
// `QuotesService.lease`, listens to quotes (and optional bar feeds) from `MarketBus`, evaluates
// crossings with `@md/core/alert`, and hands each firing to `AlertSink` (record before deliver).
import {
  currencyCode,
  isArmedAt,
  isQuoteFresh,
  type MarketQuote,
  sameCondition,
} from '@md/core/alert';
import { type AlertRuntimeTrack, evaluate } from '@md/core/alert/engine';
import { requiredAlertMarkets } from '@md/core/alert/feed';
import { renderForPriceEvent } from '@md/core/alert/message';
import { priceAlertTitle } from '@md/core/alert/notification';
import { marketKey } from '@md/core/market/instrument';
import { isFreshnessCurrent, maximumAgeSecs } from '@md/core/watchlist';
import type { AlertCandle, AlertCurrency, AlertEvent, PriceAlert } from '@md/protocol/alert';
import {
  type EntityId,
  type EpochMs,
  type MarketRef,
  type Timeframe,
  UNCONFIRMED_CLOSE_TIME,
} from '@md/protocol/base';
import type { Quote } from '@md/protocol/market';
import type { AlertFiring, AlertSink } from '../../contracts/alerts.ts';
import type { Clock } from '../../contracts/clock.ts';
import type { Logger } from '../../contracts/logger.ts';
import type { BarEvent, Lease, MarketBus, QuotesService } from '../../contracts/market.ts';
import type { AlertRepository } from '../../contracts/repositories/alerts.ts';

/** FX rate lookup converting USD into `currency` (USD → currency). */
export type FxRateLookup = (currency: AlertCurrency) => number | undefined;

export interface PriceAlertRunnerOptions {
  readonly alerts: Pick<AlertRepository, 'price'>;
  readonly sink: AlertSink;
  readonly quotes: QuotesService;
  readonly marketBus: MarketBus;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Optional FX conversion lookup (USD → currency) for non-USD alerts. */
  readonly rate?: FxRateLookup;
  /**
   * Optional bar timeframes to subscribe to on `MarketBus` for each watched market in addition to
   * quotes. Empty by default so providers without kline streams are never polled unnecessarily.
   */
  readonly barTimeframes?: readonly Timeframe[];
}

/** Live server-side price alert runtime. */
export interface PriceAlertRunner {
  /** Loads saved price alerts from storage and leases every active alert's market. */
  start(): void;
  /** Stops evaluation and releases every active quote and bar lease. */
  stop(): void;
  /** Syncs a created or edited alert and reconciles market leases. */
  onAlertSaved(alert: PriceAlert, baseline?: number): void;
  /** Syncs a paused or resumed alert (judging afresh on resume) and reconciles market leases. */
  onAlertStateChanged(alert: PriceAlert, baseline?: number): void;
  /** Drops a deleted alert and releases its market lease if no active alert remains on it. */
  onAlertRemoved(id: EntityId): void;
  /** Reloads all saved price alerts from storage and reconciles leases. */
  reload(): void;
  /** Current fresh price for `market` in `currency`, or `undefined` when unavailable or stale. */
  currentBaseline(market: MarketRef, currency: AlertCurrency): number | undefined;
  /** Evaluates one protocol `Quote` against matching active alerts. */
  handleQuote(quote: Quote): AlertEvent[];
  /** Evaluates one `BarEvent` against matching active alerts, carrying its `AlertCandle`. */
  handleBar(event: BarEvent): AlertEvent[];
  /** Deduplicated markets currently watched by active alerts. */
  activeMarkets(): MarketRef[];
}

interface MarketWatch {
  readonly market: MarketRef;
  readonly leases: Lease[];
}

interface PriceSample {
  readonly market: MarketRef;
  readonly usdPrice: number;
  readonly sourceTimestampMs: EpochMs;
  readonly receivedAtMs: EpochMs;
  readonly maximumAgeSecs: number;
  readonly fingerprint: string;
  readonly candle?: AlertCandle;
}

function sameTriggerTarget(a: PriceAlert, b: PriceAlert): boolean {
  return (
    marketKey(a.market) === marketKey(b.market) &&
    sameCondition(a.condition, b.condition) &&
    a.currency === b.currency
  );
}

/**
 * Converts a USD price to `currency` using `rate`, returning `undefined` when a non-USD rate is
 * missing or invalid so alerts never evaluate against a zero-filled price.
 */
function convertUsdPrice(
  usdPrice: number,
  currency: AlertCurrency,
  rate?: FxRateLookup,
): number | undefined {
  if (!Number.isFinite(usdPrice)) return undefined;
  if (currency === 'usd') return usdPrice;
  const fx = rate?.(currency);
  if (fx === undefined || !Number.isFinite(fx) || fx <= 0) return undefined;
  return usdPrice * fx;
}

function quoteIsFreshAt(quote: Quote, nowMs: EpochMs): boolean {
  if (quote.last === undefined || !Number.isFinite(quote.last)) return false;
  if (!isFreshnessCurrent(quote.freshness)) return false;
  const sourceTimestampMs = quote.time ?? nowMs;
  const maxAge = maximumAgeSecs(quote.market.source);
  const marketQuote: MarketQuote = {
    market: quote.market,
    symbol: quote.market.symbol,
    price: quote.last,
    currency: 'usd',
    sourceTimestampMs,
    receivedAtMs: nowMs,
    maximumAgeSecs: maxAge,
    fingerprint: String(sourceTimestampMs),
  };
  return isQuoteFresh(marketQuote);
}

/** Creates the 24/7 price alert runner. Call `start()` to load saved alerts and begin leasing. */
export function createPriceAlertRunner(options: PriceAlertRunnerOptions): PriceAlertRunner {
  const { alerts: alertRepo, sink, quotes, marketBus, clock, rate } = options;
  const barTimeframes = [...(options.barTimeframes ?? [])];
  const log = options.logger.child({ module: 'price-alert-runner' });

  const heldAlerts = new Map<EntityId, PriceAlert>();
  const runtime = new Map<EntityId, AlertRuntimeTrack>();
  const indexByMarket = new Map<string, Set<EntityId>>();
  const watches = new Map<string, MarketWatch>();
  let running = false;

  function currentBaseline(market: MarketRef, currency: AlertCurrency): number | undefined {
    const [quote] = quotes.current([market]);
    if (quote === undefined) return undefined;
    const nowMs = clock.now();
    if (!quoteIsFreshAt(quote, nowMs) || quote.last === undefined) return undefined;
    return convertUsdPrice(quote.last, currency, rate);
  }

  function rebuildIndex(): void {
    indexByMarket.clear();
    for (const alert of heldAlerts.values()) {
      if (alert.state !== 'active') continue;
      const key = marketKey(alert.market);
      let bucket = indexByMarket.get(key);
      if (bucket === undefined) {
        bucket = new Set();
        indexByMarket.set(key, bucket);
      }
      bucket.add(alert.id);
    }
  }

  function releaseWatch(key: string): void {
    const watch = watches.get(key);
    if (watch === undefined) return;
    watches.delete(key);
    for (const lease of watch.leases) {
      lease.release();
    }
  }

  function releaseAllWatches(): void {
    for (const key of [...watches.keys()]) {
      releaseWatch(key);
    }
  }

  function syncWatches(): void {
    if (!running) return;
    const neededMarkets = requiredAlertMarkets([...heldAlerts.values()]);
    const neededByKey = new Map<string, MarketRef>();
    for (const market of neededMarkets) {
      neededByKey.set(marketKey(market), market);
    }

    for (const key of [...watches.keys()]) {
      if (!neededByKey.has(key)) {
        releaseWatch(key);
      }
    }

    for (const [key, market] of neededByKey) {
      if (watches.has(key)) continue;
      const leases: Lease[] = [
        quotes.lease([market]),
        marketBus.quotes([market], (event) => {
          handleQuote(event.quote);
        }),
      ];
      for (const timeframe of barTimeframes) {
        leases.push(
          marketBus.bars({ market, timeframe }, (event) => {
            if (event.type === 'bar') {
              handleBar(event);
            }
          }),
        );
      }
      watches.set(key, { market, leases });
    }
  }

  function seedFromRepository(): void {
    heldAlerts.clear();
    runtime.clear();
    for (const stored of alertRepo.price.list()) {
      if (stored.state === 'active') {
        const baseline = currentBaseline(stored.market, stored.currency);
        const armed = baseline !== undefined ? isArmedAt(stored.condition, baseline) : stored.armed;
        heldAlerts.set(stored.id, armed === stored.armed ? stored : { ...stored, armed });
        if (baseline !== undefined) {
          runtime.set(stored.id, { previousValue: baseline });
        }
      } else {
        heldAlerts.set(stored.id, stored);
      }
    }
    rebuildIndex();
    syncWatches();
  }

  function reloadAlert(id: EntityId): void {
    const fresh = alertRepo.price.get(id);
    if (fresh === undefined) {
      heldAlerts.delete(id);
      runtime.delete(id);
    } else {
      const prior = heldAlerts.get(id);
      heldAlerts.set(id, fresh);
      if (fresh.state !== 'active') {
        runtime.delete(id);
      } else if (prior === undefined || !sameTriggerTarget(prior, fresh)) {
        const baseline = currentBaseline(fresh.market, fresh.currency);
        if (baseline !== undefined) {
          const armed = isArmedAt(fresh.condition, baseline);
          heldAlerts.set(id, armed === fresh.armed ? fresh : { ...fresh, armed });
          runtime.set(id, { previousValue: baseline });
        } else {
          runtime.delete(id);
        }
      }
    }
    rebuildIndex();
    syncWatches();
  }

  function evaluateSample(sample: PriceSample): AlertEvent[] {
    if (!Number.isFinite(sample.usdPrice)) return [];
    const key = marketKey(sample.market);
    const ids = indexByMarket.get(key);
    if (ids === undefined || ids.size === 0) return [];

    // Freshness check mirrors `@md/core/alert`'s `isQuoteFresh`.
    const freshnessCheck: MarketQuote = {
      market: sample.market,
      symbol: sample.market.symbol,
      price: sample.usdPrice,
      currency: 'usd',
      sourceTimestampMs: sample.sourceTimestampMs,
      receivedAtMs: sample.receivedAtMs,
      maximumAgeSecs: sample.maximumAgeSecs,
      fingerprint: sample.fingerprint,
      ...(sample.candle === undefined ? {} : { candle: sample.candle }),
    };
    if (!isQuoteFresh(freshnessCheck)) return [];

    const orderedIds = [...ids].sort();
    const recordedEvents: AlertEvent[] = [];
    let membershipChanged = false;

    for (const id of orderedIds) {
      const alert = heldAlerts.get(id);
      if (alert === undefined || alert.state !== 'active') continue;

      const currentPrice = convertUsdPrice(sample.usdPrice, alert.currency, rate);
      if (currentPrice === undefined) continue;

      const fp = `${sample.fingerprint}:${currencyCode(alert.currency)}`;
      const track = runtime.get(id);
      if (track?.lastFingerprint === fp) continue;

      const result = evaluate([alert], track?.previousValue, currentPrice, sample.receivedAtMs, {
        origin: 'live',
        ...(sample.candle === undefined ? {} : { candle: sample.candle }),
        quoteFingerprint: sample.fingerprint,
      });

      const nextAlert = result.next[0] ?? alert;
      const firing = result.fired[0];

      if (firing === undefined) {
        // Runtime movement (armed flag / previous price) stays in memory so it never bumps the
        // persisted revision and never rejects a user's concurrent edit.
        heldAlerts.set(id, nextAlert);
        runtime.set(id, { previousValue: currentPrice, lastFingerprint: fp });
        continue;
      }

      const { revision: _revision, ...unrevisionedAlert } = nextAlert;
      const sinkFiring: AlertFiring = {
        kind: 'price',
        alert: unrevisionedAlert,
        basedOn: alert.revision,
        event: {
          kind: 'price',
          at: firing.at,
          origin: firing.origin,
          title: priceAlertTitle({ symbol: firing.symbol, origin: firing.origin }),
          message: renderForPriceEvent(alert.message, firing, firing.at),
          alertId: firing.alertId,
          market: firing.market,
          symbol: firing.symbol,
          condition: firing.condition,
          observedPrice: firing.observedPrice,
          currency: firing.currency,
          ...(firing.candle === undefined ? {} : { candle: firing.candle }),
        },
      };

      const written = sink.fire(sinkFiring);
      if (!written.ok) {
        if (written.error.code === 'not_found') {
          heldAlerts.delete(id);
          runtime.delete(id);
          membershipChanged = true;
        } else if (written.error.code === 'revision_conflict') {
          log.info(
            { alertId: id, heldRevision: alert.revision, currentRevision: written.error.revision },
            'Price alert changed before firing could be recorded; reloading',
          );
          reloadAlert(id);
        } else {
          log.warn(
            { alertId: id, reason: written.error.reason },
            'Could not persist price alert firing; keeping alert state',
          );
        }
        continue;
      }

      if (written.value.recorded) {
        heldAlerts.set(id, { ...nextAlert, revision: written.value.revision });
        runtime.set(id, { previousValue: currentPrice, lastFingerprint: fp });
        recordedEvents.push(written.value.event);
        if (nextAlert.state !== 'active') {
          membershipChanged = true;
        }
      } else {
        runtime.set(id, { previousValue: currentPrice, lastFingerprint: fp });
      }
    }

    if (membershipChanged) {
      rebuildIndex();
      syncWatches();
    }
    return recordedEvents;
  }

  function handleQuote(quote: Quote): AlertEvent[] {
    if (quote.last === undefined || !Number.isFinite(quote.last)) return [];
    if (!isFreshnessCurrent(quote.freshness)) return [];
    const receivedAtMs = clock.now();
    const sourceTimestampMs = quote.time ?? receivedAtMs;
    return evaluateSample({
      market: quote.market,
      usdPrice: quote.last,
      sourceTimestampMs,
      receivedAtMs,
      maximumAgeSecs: maximumAgeSecs(quote.market.source),
      fingerprint: `quote:${sourceTimestampMs}:${quote.last}`,
    });
  }

  function handleBar(event: BarEvent): AlertEvent[] {
    const { candle } = event;
    if (!Number.isFinite(candle.close)) return [];
    const receivedAtMs = clock.now();
    const sourceTimestampMs =
      event.final && candle.closeTime !== UNCONFIRMED_CLOSE_TIME ? candle.closeTime : receivedAtMs;
    const alertCandle: AlertCandle = {
      openTime: candle.openTime,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
      timeframe: event.timeframe,
    };
    return evaluateSample({
      market: event.market,
      usdPrice: candle.close,
      sourceTimestampMs,
      receivedAtMs,
      maximumAgeSecs: maximumAgeSecs(event.market.source),
      fingerprint: `bar:${event.timeframe}:${candle.openTime}:${candle.close}:${event.final ? '1' : '0'}`,
      candle: alertCandle,
    });
  }

  return {
    start(): void {
      if (running) return;
      running = true;
      seedFromRepository();
    },

    stop(): void {
      if (!running) return;
      running = false;
      releaseAllWatches();
    },

    onAlertSaved(alert: PriceAlert, baseline?: number): void {
      const prior = heldAlerts.get(alert.id);
      const hasBaseline = baseline !== undefined && Number.isFinite(baseline);
      const armed = hasBaseline ? isArmedAt(alert.condition, baseline) : alert.armed;
      const next = armed === alert.armed ? alert : { ...alert, armed };
      heldAlerts.set(alert.id, next);

      if (next.state !== 'active') {
        runtime.delete(alert.id);
      } else if (hasBaseline) {
        runtime.set(alert.id, { previousValue: baseline });
      } else if (prior === undefined || !sameTriggerTarget(prior, next)) {
        runtime.delete(alert.id);
      } else {
        // Same target edited (e.g. note/message): keep previousValue, clear lastFingerprint so the
        // next tick is judged cleanly.
        const existing = runtime.get(alert.id);
        runtime.set(
          alert.id,
          existing?.previousValue !== undefined ? { previousValue: existing.previousValue } : {},
        );
      }

      rebuildIndex();
      syncWatches();
    },

    onAlertStateChanged(alert: PriceAlert, baseline?: number): void {
      const hasBaseline = baseline !== undefined && Number.isFinite(baseline);
      if (alert.state === 'active') {
        // Resuming judges the price afresh: clear stale comparison history and re-arm from the
        // current baseline if known (else the next quote establishes which side the price is on).
        const armed = hasBaseline ? isArmedAt(alert.condition, baseline) : alert.armed;
        heldAlerts.set(alert.id, armed === alert.armed ? alert : { ...alert, armed });
        runtime.set(alert.id, hasBaseline ? { previousValue: baseline } : {});
      } else {
        heldAlerts.set(alert.id, alert);
        runtime.delete(alert.id);
      }
      rebuildIndex();
      syncWatches();
    },

    onAlertRemoved(id: EntityId): void {
      heldAlerts.delete(id);
      runtime.delete(id);
      rebuildIndex();
      syncWatches();
    },

    reload(): void {
      seedFromRepository();
    },

    currentBaseline,
    handleQuote,
    handleBar,

    activeMarkets(): MarketRef[] {
      return requiredAlertMarkets([...heldAlerts.values()]);
    },
  };
}
