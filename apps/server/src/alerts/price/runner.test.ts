// Ported from DegenView src/model/alert/engine.rs and src/host/alert/runtime.rs (GPL-3.0-only).
// Tests for the 24/7 server-side price alert runner: literal ports of DegenView's engine and
// runtime tests plus server lease lifecycle, restart re-arming, bar evaluation, and record-before-
// deliver guarantees.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fallsBy, risesBy } from '@md/core/alert';
import { marketKey } from '@md/core/market/instrument';
import { unavailableQuote } from '@md/core/watchlist';
import type {
  AlertCurrency,
  AlertEvent,
  PriceAlert,
  PriceAlertCondition,
  PriceAlertFrequency,
  PushOutcome,
} from '@md/protocol/alert';
import { type EpochMs, type MarketRef, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import type { Quote } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import type { AlertChannel } from '../../contracts/alerts.ts';
import type { BarEvent, Lease, QuotesService } from '../../contracts/market.ts';
import type { Draft } from '../../contracts/store.ts';
import { MemoryAlertEventRepository } from '../../contracts/testing/alert-events.ts';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { MemoryAlertRepository } from '../../contracts/testing/documents.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { MemoryMarketBus } from '../../contracts/testing/market-bus.ts';
import { MemorySettingsRepository } from '../../contracts/testing/settings.ts';
import { openDataStore } from '../../db/index.ts';
import { createAlertSink } from '../events/sink.ts';
import { createPriceAlertRunner, type FxRateLookup, type PriceAlertRunner } from './runner.ts';

const T0: EpochMs = 1_700_000_000_000;
const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const ETH: MarketRef = { source: 'binance', symbol: 'ETHUSDT' };

/** Deterministic fake `QuotesService` that tracks active leases and serves configured quotes. */
class FakeQuotesService implements QuotesService {
  readonly #leases = new Map<number, readonly MarketRef[]>();
  readonly #quotes = new Map<string, Quote>();
  #nextLease = 0;

  lease(markets: readonly MarketRef[]): Lease {
    this.#nextLease += 1;
    const id = this.#nextLease;
    this.#leases.set(id, [...markets]);
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.#leases.delete(id);
      },
    };
  }

  setCurrent(quote: Quote): void {
    this.#quotes.set(marketKey(quote.market), quote);
  }

  clearCurrent(market: MarketRef): void {
    this.#quotes.delete(marketKey(market));
  }

  current(markets: readonly MarketRef[]): Quote[] {
    return markets.map((market) => this.#quotes.get(marketKey(market)) ?? unavailableQuote(market));
  }

  async request(markets: readonly MarketRef[]): Promise<Quote[]> {
    return this.current(markets);
  }

  /** All canonical market keys currently leased across active holders. */
  leasedKeys(): string[] {
    const keys = new Set<string>();
    for (const markets of this.#leases.values()) {
      for (const market of markets) keys.add(marketKey(market));
    }
    return [...keys].sort();
  }

  get activeLeaseCount(): number {
    return this.#leases.size;
  }
}

interface TestRig {
  readonly clock: ManualClock;
  readonly alerts: MemoryAlertRepository;
  readonly alertEvents: MemoryAlertEventRepository;
  readonly settings: MemorySettingsRepository;
  readonly quotes: FakeQuotesService;
  readonly bus: MemoryMarketBus;
  readonly logger: RecordingLogger;
  readonly delivered: AlertEvent[];
  readonly sink: ReturnType<typeof createAlertSink>;
  readonly runner: PriceAlertRunner;
  readonly addAlert: (
    condition: PriceAlertCondition,
    frequency?: PriceAlertFrequency,
    overrides?: Partial<Draft<PriceAlert>>,
    baseline?: number,
  ) => PriceAlert;
  readonly publishQuote: (
    symbol: string,
    price: number,
    atMs?: EpochMs,
    sourceTimeMs?: EpochMs,
  ) => void;
  readonly feedPrices: (prices: readonly number[], symbol?: string) => number[];
}

function createRig(options?: {
  readonly rate?: FxRateLookup;
  readonly channel?: AlertChannel;
  readonly barTimeframes?: readonly ('1m' | '1h')[];
}): TestRig {
  const clock = new ManualClock(T0);
  const alerts = new MemoryAlertRepository();
  const alertEvents = new MemoryAlertEventRepository(alerts);
  const settings = new MemorySettingsRepository();
  const quotes = new FakeQuotesService();
  const bus = new MemoryMarketBus();
  const logger = new RecordingLogger();
  const delivered: AlertEvent[] = [];

  const channels: AlertChannel[] = [
    {
      async deliver(event) {
        delivered.push(event);
      },
    },
    ...(options?.channel === undefined ? [] : [options.channel]),
  ];

  const sink = createAlertSink({ alertEvents, settings, channels, logger });
  const runner = createPriceAlertRunner({
    alerts,
    sink,
    quotes,
    marketBus: bus,
    clock,
    logger,
    ...(options?.rate === undefined ? {} : { rate: options.rate }),
    ...(options?.barTimeframes === undefined ? {} : { barTimeframes: options.barTimeframes }),
  });
  runner.start();

  const addAlert = (
    condition: PriceAlertCondition,
    frequency: PriceAlertFrequency = 'once',
    overrides?: Partial<Draft<PriceAlert>>,
    baseline?: number,
  ): PriceAlert => {
    const draft: Draft<PriceAlert> = {
      market: BTC,
      symbol: 'BTCUSDT',
      name: 'BTCUSDT',
      condition,
      currency: 'usd',
      frequency,
      delivery: { push: true, webhookIds: [] },
      state: 'active',
      armed: true,
      createdAt: clock.now(),
      updatedAt: clock.now(),
      ...overrides,
    };
    const inserted = alerts.price.insert(draft);
    if (!inserted.ok) throw new Error('insert failed');
    runner.onAlertSaved(inserted.value, baseline);
    return inserted.value;
  };

  const publishQuote = (
    symbol: string,
    price: number,
    atMs?: EpochMs,
    sourceTimeMs?: EpochMs,
  ): void => {
    if (atMs !== undefined && atMs > clock.now()) {
      void clock.advance(atMs - clock.now());
    }
    const time = sourceTimeMs ?? atMs ?? clock.now();
    bus.publish({
      type: 'quote',
      quote: {
        market: { source: 'binance', symbol },
        freshness: 'live',
        last: price,
        time,
      },
    });
  };

  const feedPrices = (prices: readonly number[], symbol = 'BTCUSDT'): number[] => {
    const firedIndexes: number[] = [];
    for (let index = 0; index < prices.length; index++) {
      const price = prices[index];
      if (price === undefined) continue;
      const before = alertEvents.page({}, { limit: 100 }).items.length;
      const at = T0 + index * 1_000;
      bus.publish({
        type: 'quote',
        quote: {
          market: { source: 'binance', symbol },
          freshness: 'live',
          last: price,
          time: at,
        },
      });
      const after = alertEvents.page({}, { limit: 100 }).items.length;
      if (after > before) {
        firedIndexes.push(index);
      }
    }
    return firedIndexes;
  };

  return {
    clock,
    alerts,
    alertEvents,
    settings,
    quotes,
    bus,
    logger,
    delivered,
    sink,
    runner,
    addAlert,
    publishQuote,
    feedPrices,
  };
}

describe('price alert runner — ported from DegenView model/alert/engine.rs', () => {
  it('crossing_above_fires_once_and_spends_a_once_alert', async () => {
    const rig = createRig();
    const alert = rig.addAlert({ kind: 'crossing_up', level: 100.0 }, 'once');

    expect(rig.feedPrices([90.0, 95.0, 101.0, 102.0, 90.0, 105.0])).toEqual([2]);

    const stored = rig.alerts.price.get(alert.id);
    expect(stored?.id).toBe(alert.id);
    expect(stored?.state).toBe('triggered');
    expect(stored?.armed).toBe(false);

    const history = rig.alertEvents.page({}, { limit: 10 }).items;
    expect(history).toHaveLength(1);
    const event = history[0];
    expect(event?.kind).toBe('price');
    if (event?.kind === 'price') {
      expect([event.observedPrice, event.condition.level]).toEqual([101.0, 100.0]);
      expect(event.origin).toBe('live');
    }
    // A spent alert releases its market lease and is no longer polled.
    expect(rig.runner.activeMarkets()).toEqual([]);
    expect(rig.quotes.leasedKeys()).toEqual([]);
    expect(rig.bus.quoteDemand()).toEqual([]);

    await rig.sink.flush();
    expect(rig.delivered).toHaveLength(1);
  });

  it('the_first_quote_only_establishes_the_side', () => {
    // Already above the target on the first quote: not a crossing.
    const rig = createRig();
    rig.addAlert({ kind: 'crossing_up', level: 100.0 }, 'once');
    expect(rig.feedPrices([150.0, 160.0])).toEqual([]);
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toEqual([]);

    // Re-arms once the price drops back below, then fires on the next cross.
    expect(rig.feedPrices([90.0])).toEqual([]);
    expect(rig.feedPrices([101.0])).toEqual([0]);
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(1);
  });

  it('crossing_below_mirrors_crossing_above', () => {
    const rig1 = createRig();
    rig1.addAlert({ kind: 'crossing_down', level: 100.0 }, 'once');
    expect(rig1.feedPrices([110.0, 105.0, 99.0])).toEqual([2]);

    // Touching the target exactly counts as crossed.
    const rig2 = createRig();
    rig2.addAlert({ kind: 'crossing_down', level: 100.0 }, 'once');
    expect(rig2.feedPrices([110.0, 100.0])).toEqual([1]);
  });

  it('every_time_rearms_only_after_going_back_across', () => {
    const rig = createRig();
    const alert = rig.addAlert({ kind: 'crossing_up', level: 100.0 }, 'every_time');

    const fired = rig.feedPrices([90.0, 101.0, 105.0, 110.0, 95.0, 101.0, 102.0, 99.0, 100.0]);
    expect(fired).toEqual([1, 5, 8]);
    expect(rig.alerts.price.get(alert.id)?.state).toBe('active');
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(3);
  });

  it('percent_conditions_fire_at_their_derived_target', () => {
    const rigUp = createRig();
    rigUp.addAlert(risesBy(50.0, 100.0), 'once');
    expect(rigUp.feedPrices([100.0, 140.0, 150.0])).toEqual([2]);

    const rigDown = createRig();
    rigDown.addAlert(fallsBy(50.0, 100.0), 'once');
    expect(rigDown.feedPrices([100.0, 60.0, 50.0])).toEqual([2]);
  });

  it('stale_quotes_wrong_assets_and_repeated_fingerprints_are_ignored', async () => {
    const rig = createRig();
    rig.addAlert({ kind: 'crossing_up', level: 100.0 }, 'every_time');

    // Initial quote at T0 establishes the side (90 < 100).
    rig.publishQuote('BTCUSDT', 90.0, T0, T0);

    // Stale quote: source timestamp is 119 s behind clock (Binance max age is 45 s).
    await rig.clock.advance(120_000);
    rig.bus.publish({
      type: 'quote',
      quote: {
        market: BTC,
        freshness: 'live',
        last: 101.0,
        time: T0 + 1_000,
      },
    });
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(0);

    // Wrong market (ETHUSDT) is ignored.
    rig.bus.publish({
      type: 'quote',
      quote: {
        market: ETH,
        freshness: 'live',
        last: 101.0,
        time: rig.clock.now(),
      },
    });
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(0);

    // Fresh crossing quote fires once.
    const fireTime = rig.clock.now();
    rig.bus.publish({
      type: 'quote',
      quote: { market: BTC, freshness: 'live', last: 101.0, time: fireTime },
    });
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(1);

    // Repeated quote with same source timestamp and price is ignored.
    await rig.clock.advance(500);
    rig.bus.publish({
      type: 'quote',
      quote: { market: BTC, freshness: 'live', last: 101.0, time: fireTime },
    });
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(1);

    // Dip and fresh crossing fires again.
    await rig.clock.advance(500);
    rig.bus.publish({
      type: 'quote',
      quote: { market: BTC, freshness: 'live', last: 90.0, time: rig.clock.now() },
    });
    await rig.clock.advance(1_000);
    rig.bus.publish({
      type: 'quote',
      quote: { market: BTC, freshness: 'live', last: 101.0, time: rig.clock.now() },
    });
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(2);
  });

  it('alerts_in_another_currency_wait_for_a_matching_conversion', () => {
    let eurRate: number | undefined;
    const rig = createRig({
      rate: (currency: AlertCurrency) => (currency === 'eur' ? eurRate : undefined),
    });
    rig.addAlert({ kind: 'crossing_up', level: 100.0 }, 'once', { currency: 'eur' }, 90.0);

    // No EUR conversion rate yet: USD quote does not trigger or zero-fill the EUR alert.
    rig.publishQuote('BTCUSDT', 105.0, T0, T0);
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(0);

    // EUR rate available (500 USD * 0.202 = 101.0 EUR): converted figure is compared and recorded.
    eurRate = 101.0 / 500.0;
    rig.publishQuote('BTCUSDT', 500.0, T0 + 1_000, T0 + 1_000);
    const events = rig.alertEvents.page({}, { limit: 10 }).items;
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event?.kind).toBe('price');
    if (event?.kind === 'price') {
      expect(event.observedPrice).toBeCloseTo(101.0, 12);
      expect(event.currency).toBe('eur');
    }
  });

  it('saving_with_a_baseline_arms_by_side_and_resets_history_of_quotes', () => {
    const rig = createRig();
    // Already above 100 at baseline 120: disarmed, must dip first.
    const alert = rig.addAlert({ kind: 'crossing_up', level: 100.0 }, 'once', {}, 120.0);
    rig.publishQuote('BTCUSDT', 125.0, T0 + 1_000, T0 + 1_000);
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(0);

    // Re-saving same alert id with baseline 80 replaces and arms it cleanly.
    const updated = rig.alerts.price.update(
      { ...alert, armed: true, updatedAt: T0 + 2_000 },
      alert.revision,
    );
    if (!updated.ok) throw new Error('update failed');
    rig.runner.onAlertSaved(updated.value, 80.0);

    expect(rig.alerts.price.list()).toHaveLength(1);
    rig.publishQuote('BTCUSDT', 101.0, T0 + 3_000, T0 + 3_000);
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(1);
  });

  it('pausing_stops_evaluation_and_resuming_rebaselines', () => {
    const rig = createRig();
    const alert = rig.addAlert({ kind: 'crossing_up', level: 100.0 }, 'once');
    rig.publishQuote('BTCUSDT', 90.0, T0, T0);
    expect(rig.quotes.leasedKeys()).toEqual([marketKey(BTC)]);

    // Pause: stops evaluation and releases lease.
    const paused = rig.alerts.price.update(
      { ...alert, state: 'paused', updatedAt: T0 + 1 },
      alert.revision,
    );
    if (!paused.ok) throw new Error('pause failed');
    rig.runner.onAlertStateChanged(paused.value);

    expect(rig.runner.activeMarkets()).toEqual([]);
    expect(rig.quotes.leasedKeys()).toEqual([]);
    expect(rig.bus.quoteDemand()).toEqual([]);
    rig.publishQuote('BTCUSDT', 120.0, T0 + 2_000, T0 + 2_000);
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(0);

    // Resumed while price is already above (120.0): no instant trigger, waits for a dip.
    const resumed = rig.alerts.price.update(
      { ...paused.value, state: 'active', armed: false, updatedAt: T0 + 3 },
      paused.value.revision,
    );
    if (!resumed.ok) throw new Error('resume failed');
    rig.runner.onAlertStateChanged(resumed.value, 120.0);

    expect(rig.runner.activeMarkets()).toHaveLength(1);
    expect(rig.quotes.leasedKeys()).toEqual([marketKey(BTC)]);
    rig.publishQuote('BTCUSDT', 121.0, T0 + 4_000, T0 + 4_000);
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(0);
  });

  it('delivery_and_health_updates_land_on_the_right_rows', () => {
    const rig = createRig();
    rig.addAlert({ kind: 'crossing_up', level: 100.0 }, 'once');
    rig.feedPrices([90.0, 101.0]);

    const event = rig.alertEvents.page({}, { limit: 10 }).items[0];
    if (event === undefined) throw new Error('expected event');
    const deliveredOutcome: PushOutcome = { state: 'delivered', attempts: 1, devices: 1 };
    const updated = rig.alertEvents.setPushOutcome(event.id, deliveredOutcome);
    expect(updated.ok).toBe(true);
    expect(
      rig.alertEvents.setPushOutcome('missing_424242', {
        state: 'pending',
        attempts: 0,
        devices: 0,
      }),
    ).toEqual({ ok: false, error: { code: 'not_found' } });
    expect(rig.alertEvents.get(event.id)?.push).toEqual(deliveredOutcome);
  });

  it('an_engine_resumes_from_a_loaded_snapshot', () => {
    // Persist an active alert, stop the first runner, start a fresh runner (simulating restart).
    const dir = mkdtempSync(join(tmpdir(), 'md-s05-restart-'));
    try {
      const clock = new ManualClock(T0);
      const logger = new RecordingLogger();
      const dbPath = join(dir, 'data.sqlite');

      const firstOpen = openDataStore(dbPath, logger);
      if (!firstOpen.ok) throw new Error('open failed');
      const inserted = firstOpen.store.alerts.price.insert({
        market: BTC,
        symbol: 'BTC',
        condition: { kind: 'crossing_up', level: 100.0 },
        currency: 'usd',
        frequency: 'once',
        delivery: { push: true, webhookIds: [] },
        state: 'active',
        armed: true,
        createdAt: T0,
        updatedAt: T0,
      });
      if (!inserted.ok) throw new Error('insert failed');
      firstOpen.store.close();

      // Re-open SQLite on a fresh runner.
      const reopened = openDataStore(dbPath, logger);
      if (!reopened.ok) throw new Error('reopen failed');
      try {
        const quotes = new FakeQuotesService();
        const bus = new MemoryMarketBus();
        const sink = createAlertSink({
          alertEvents: reopened.store.alertEvents,
          settings: reopened.store.settings,
          logger,
        });
        const resumed = createPriceAlertRunner({
          alerts: reopened.store.alerts,
          sink,
          quotes,
          marketBus: bus,
          clock,
          logger,
        });
        resumed.start();

        expect(resumed.activeMarkets()).toHaveLength(1);
        expect(quotes.leasedKeys()).toEqual([marketKey(BTC)]);
        expect(bus.quoteDemand()).toEqual([BTC]);

        // First quote after restart arms on the below side, second crosses and fires.
        bus.publish({
          type: 'quote',
          quote: { market: BTC, freshness: 'live', last: 90.0, time: T0 + 1_000 },
        });
        expect(reopened.store.alertEvents.page({}, { limit: 10 }).items).toHaveLength(0);

        bus.publish({
          type: 'quote',
          quote: { market: BTC, freshness: 'live', last: 101.0, time: T0 + 2_000 },
        });
        expect(reopened.store.alertEvents.page({}, { limit: 10 }).items).toHaveLength(1);
        expect(reopened.store.alerts.price.get(inserted.value.id)?.state).toBe('triggered');
        expect(quotes.leasedKeys()).toEqual([]);

        resumed.stop();
      } finally {
        reopened.store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('price alert runner — ported from DegenView host/alert/runtime.rs', () => {
  it('agent_only_crossing_persists_and_delivers_once', async () => {
    const order: string[] = [];
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const settings = new MemorySettingsRepository();
    const quotes = new FakeQuotesService();
    const bus = new MemoryMarketBus();
    const logger = new RecordingLogger();

    const deliveryChannel: AlertChannel = {
      async deliver(event) {
        // Must already be persisted in the store before delivery runs.
        expect(alertEvents.get(event.id)).toEqual(event);
        order.push(`deliver:${event.id}`);
      },
    };
    const sink = createAlertSink({
      alertEvents,
      settings,
      channels: [deliveryChannel],
      logger,
    });
    const runner = createPriceAlertRunner({
      alerts,
      sink,
      quotes,
      marketBus: bus,
      clock,
      logger,
    });
    runner.start();

    // Save BTCUSDT crossing_up 100.0 with baseline 90.0 (as in runtime.rs).
    const inserted = alerts.price.insert({
      market: BTC,
      symbol: 'BTC',
      name: 'Bitcoin',
      condition: { kind: 'crossing_up', level: 100.0 },
      currency: 'usd',
      frequency: 'once',
      delivery: { push: true, webhookIds: [] },
      state: 'active',
      armed: true,
      createdAt: T0,
      updatedAt: T0,
    });
    if (!inserted.ok) throw new Error('insert failed');
    runner.onAlertSaved(inserted.value, 90.0);

    // Live quote at 110.0 at T0 crosses and persists before delivery.
    bus.publish({
      type: 'quote',
      quote: { market: BTC, freshness: 'live', last: 110.0, time: T0 },
    });
    const recorded = alertEvents.page({}, { limit: 10 }).items;
    expect(recorded).toHaveLength(1);
    order.push(`recorded:${recorded[0]?.id}`);

    // Second tick at T0 + 1_000 with the same quote does not fire or deliver again.
    await clock.advance(1_000);
    bus.publish({
      type: 'quote',
      quote: { market: BTC, freshness: 'live', last: 110.0, time: T0 },
    });

    await sink.flush();
    expect(alertEvents.page({}, { limit: 10 }).items).toHaveLength(1);
    expect(order).toEqual([`recorded:${recorded[0]?.id}`, `deliver:${recorded[0]?.id}`]);
    expect(alerts.price.get(inserted.value.id)?.state).toBe('triggered');
  });
});

describe('price alert runner — leases, bars, resume afresh, and conflict recovery', () => {
  it('shares one market lease across multiple alerts and releases it only when the last active alert stops', () => {
    const rig = createRig();
    const a1 = rig.addAlert({ kind: 'crossing_up', level: 100 }, 'once');
    const a2 = rig.addAlert({ kind: 'crossing_down', level: 80 }, 'once', {
      market: { source: 'binance', symbol: 'BTC/USDT' },
      symbol: 'BTC',
    });

    expect(rig.quotes.leasedKeys()).toEqual([marketKey(BTC)]);
    expect(rig.quotes.activeLeaseCount).toBe(1);

    // Deleting a1 keeps the lease because a2 still watches Binance BTCUSDT.
    rig.alerts.price.remove(a1.id, a1.revision);
    rig.runner.onAlertRemoved(a1.id);
    expect(rig.quotes.leasedKeys()).toEqual([marketKey(BTC)]);
    expect(rig.quotes.activeLeaseCount).toBe(1);

    // Deleting a2 releases the lease completely.
    rig.alerts.price.remove(a2.id, a2.revision);
    rig.runner.onAlertRemoved(a2.id);
    expect(rig.quotes.leasedKeys()).toEqual([]);
    expect(rig.quotes.activeLeaseCount).toBe(0);
    expect(rig.bus.quoteDemand()).toEqual([]);
  });

  it('resumes a spent once alert afresh without firing on the first quote', () => {
    const rig = createRig();
    const alert = rig.addAlert({ kind: 'crossing_up', level: 100 }, 'once');
    expect(rig.feedPrices([90, 105])).toEqual([1]);

    const spent = rig.alerts.price.get(alert.id);
    expect(spent?.state).toBe('triggered');
    expect(rig.quotes.leasedKeys()).toEqual([]);
    if (spent === undefined) throw new Error('missing alert');

    // Resume without a current quote: next quote at 120 only establishes the side, does not fire.
    const resumed = rig.alerts.price.update(
      { ...spent, state: 'active', updatedAt: T0 + 5_000 },
      spent.revision,
    );
    if (!resumed.ok) throw new Error('resume failed');
    rig.runner.onAlertStateChanged(resumed.value, undefined);

    expect(rig.quotes.leasedKeys()).toEqual([marketKey(BTC)]);
    rig.publishQuote('BTCUSDT', 120, T0 + 6_000, T0 + 6_000);
    rig.publishQuote('BTCUSDT', 125, T0 + 7_000, T0 + 7_000);
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(1);

    // Dip below 100 re-arms; crossing back up fires a second event.
    rig.publishQuote('BTCUSDT', 95, T0 + 8_000, T0 + 8_000);
    rig.publishQuote('BTCUSDT', 102, T0 + 9_000, T0 + 9_000);
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(2);
    expect(rig.alerts.price.get(alert.id)?.state).toBe('triggered');
  });

  it('judges BarEvents from MarketBus, attaches AlertCandle, renders candle placeholders, and releases bar leases', () => {
    const rig = createRig({ barTimeframes: ['1m'] });
    const alert = rig.addAlert({ kind: 'crossing_up', level: 100 }, 'once', {
      message: '{{ticker}} {{exchange}} {{interval}} O={{open}} C={{close}} V={{volume}}',
    });

    expect(rig.bus.barDemand()).toEqual([{ market: BTC, timeframe: '1m' }]);

    const bar1: BarEvent = {
      type: 'bar',
      market: BTC,
      timeframe: '1m',
      candle: {
        openTime: T0,
        closeTime: UNCONFIRMED_CLOSE_TIME,
        open: 92,
        high: 96,
        low: 90,
        close: 95,
        volume: 10,
      },
      final: false,
    };
    rig.bus.publish(bar1);
    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(0);

    const bar2: BarEvent = {
      type: 'bar',
      market: BTC,
      timeframe: '1m',
      candle: {
        openTime: T0,
        closeTime: T0 + 59_999,
        open: 92,
        high: 104,
        low: 90,
        close: 102.5,
        volume: 25,
      },
      final: true,
    };
    rig.bus.publish(bar2);

    const events = rig.alertEvents.page({}, { limit: 10 }).items;
    expect(events).toHaveLength(1);
    const ev = events[0];
    expect(ev?.kind).toBe('price');
    if (ev?.kind === 'price') {
      expect(ev.message).toBe('BTCUSDT Binance 1 O=92 C=102.5 V=25');
      expect(ev.candle).toEqual({
        openTime: T0,
        open: 92,
        high: 104,
        low: 90,
        close: 102.5,
        volume: 25,
        timeframe: '1m',
      });
    }
    // Spent once alert releases both quote and bar leases.
    expect(rig.alerts.price.get(alert.id)?.state).toBe('triggered');
    expect(rig.bus.barDemand()).toEqual([]);
    expect(rig.quotes.leasedKeys()).toEqual([]);
  });

  it('reloads cleanly on revision_conflict and delivers nothing when the alert changed concurrently', async () => {
    const rig = createRig();
    const alert = rig.addAlert({ kind: 'crossing_up', level: 100 }, 'once', {}, 90.0);

    // Concurrent external edit pauses the alert directly in the repository without notifying runner.
    const paused = rig.alerts.price.update(
      { ...alert, state: 'paused', updatedAt: T0 + 100 },
      alert.revision,
    );
    if (!paused.ok) throw new Error('pause failed');

    // Quote crosses 100 -> sink sees revision_conflict -> records nothing, delivers nothing, reloads.
    rig.publishQuote('BTCUSDT', 105, T0 + 1_000, T0 + 1_000);
    await rig.sink.flush();

    expect(rig.alertEvents.page({}, { limit: 10 }).items).toHaveLength(0);
    expect(rig.delivered).toHaveLength(0);
    expect(rig.quotes.leasedKeys()).toEqual([]);
  });

  it('does not deliver or corrupt runner state when storage is temporarily unavailable', async () => {
    const rig = createRig();
    const alert = rig.addAlert({ kind: 'crossing_up', level: 100 }, 'once', {}, 90.0);

    rig.alertEvents.fault = 'failed';
    rig.publishQuote('BTCUSDT', 105, T0 + 1_000, T0 + 1_000);
    await rig.sink.flush();

    expect(rig.delivered).toHaveLength(0);
    expect(rig.alerts.price.get(alert.id)?.state).toBe('active');
    expect(rig.quotes.leasedKeys()).toEqual([marketKey(BTC)]);
  });
});
