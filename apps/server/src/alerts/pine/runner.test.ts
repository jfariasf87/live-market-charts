// Ported from DegenView src/host/pine/subscription.rs and src/pine/builtins/alert/mod.rs
// (GPL-3.0-only).
// The Pine alert runner over the real PineTS adapter in the engine's child process, a manual
// clock, a candle service that serves set candles, and a test bus: what fires, when, and what does
// not.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerEngineError } from '@md/pine-bridge/client';
import { createChildPineEngine } from '@md/pine-bridge/node';
import type { AlertEvent, PineAlert } from '@md/protocol/alert';
import type { Candle, EpochMs, MarketRef, Timeframe } from '@md/protocol/base';
import type { CandlesPage, CandlesQuery } from '@md/protocol/market';
import type { FetchOptions, ProviderError, ProviderResult } from '@md/providers/provider';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AlertFiring, AlertSink } from '../../contracts/alerts.ts';
import type { CandleService } from '../../contracts/market.ts';
import type { AlertEventRepository } from '../../contracts/repositories/alert-events.ts';
import type { AlertRepository } from '../../contracts/repositories/alerts.ts';
import type { Draft } from '../../contracts/store.ts';
import { MemoryAlertEventRepository } from '../../contracts/testing/alert-events.ts';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { MemoryAlertRepository } from '../../contracts/testing/documents.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { MemoryMarketBus } from '../../contracts/testing/market-bus.ts';
import { type DataStore, openDataStore } from '../../db/index.ts';
import { createAlertSink } from '../events/sink.ts';
import {
  CLOSE_RUN_DELAY_MS,
  createPineAlertRunner,
  ENGINE_RESYNC_MS,
  HISTORY_RETRY_MS,
  type PineAlertEngine,
  type PineAlertRunner,
} from './runner.ts';

const HOUR = 3_600_000;
const LIVE_NOW: EpochMs = 17_000_000;
const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const ETH: MarketRef = { source: 'binance', symbol: 'ETHUSDT' };
/** Engine runs cross into a child process, so these tests wait on real time as well as the clock. */
const ENGINE_TEST_MS = 60_000;

/** `subscription.rs`'s `bars()`: five hourly candles, the last still forming at `LIVE_NOW`. */
function bars(): Candle[] {
  return Array.from({ length: 5 }, (_, i) => ({
    openTime: i * HOUR,
    closeTime: (i + 1) * HOUR,
    open: 100,
    high: 105,
    low: 95,
    close: 102,
    volume: 1_000,
  }));
}

/** The bar after `bars()`, opening as the forming one closes. */
function nextBar(close: number): Candle {
  return {
    openTime: 5 * HOUR,
    closeTime: 6 * HOUR,
    open: 102,
    high: 105,
    low: 95,
    close,
    volume: 1,
  };
}

function script(body: string): string {
  return `//@version=6\nindicator("S")\n${body}`;
}

function seriesKey(market: MarketRef, timeframe: Timeframe): string {
  return `${market.source}:${market.symbol}:${timeframe}`;
}

/** A candle service that serves the candles a test set, newest `limit`, or refuses as told. */
class SetCandles implements CandleService {
  readonly queries: CandlesQuery[] = [];
  readonly #series = new Map<string, Candle[]>();
  readonly #refusals = new Map<string, ProviderError[]>();

  set(market: MarketRef, timeframe: Timeframe, candles: readonly Candle[]): void {
    this.#series.set(
      seriesKey(market, timeframe),
      candles.map((candle) => ({ ...candle })),
    );
  }

  /** The candle replaces the held one of its open time, or follows the newest. */
  upsert(market: MarketRef, timeframe: Timeframe, candle: Candle): void {
    const held = this.#series.get(seriesKey(market, timeframe)) ?? [];
    const index = held.findIndex((bar) => bar.openTime === candle.openTime);
    if (index === -1) held.push({ ...candle });
    else held[index] = { ...candle };
    this.#series.set(seriesKey(market, timeframe), held);
  }

  /** The next requests for the series fail with `errors`, one each. */
  refuse(market: MarketRef, timeframe: Timeframe, ...errors: ProviderError[]): void {
    this.#refusals.set(seriesKey(market, timeframe), errors);
  }

  async candles(query: CandlesQuery, options: FetchOptions): Promise<ProviderResult<CandlesPage>> {
    this.queries.push(query);
    if (options.signal?.aborted) throw options.signal.reason;
    const key = seriesKey({ source: query.source, symbol: query.symbol }, query.timeframe);
    const refusal = this.#refusals.get(key)?.shift();
    if (refusal !== undefined) return { ok: false, error: refusal };
    const held = this.#series.get(key) ?? [];
    return {
      ok: true,
      value: {
        candles: held.slice(-(query.limit ?? 500)).map((candle) => ({ ...candle })),
        historyExhausted: true,
      },
    };
  }
}

interface Rig {
  readonly clock: ManualClock;
  readonly alerts: AlertRepository;
  readonly events: AlertEventRepository;
  readonly candles: SetCandles;
  readonly bus: MemoryMarketBus;
  readonly runner: PineAlertRunner;
  readonly firings: AlertFiring[];
  readonly engines: { closed: boolean }[];
  /** Saves an active alert on BTCUSDT 1h running `source`, and tells the runner. */
  add(source: string, overrides?: Partial<Draft<PineAlert>>): PineAlert;
  /** Saves a change to the alert, as the update route does, and tells the runner. */
  edit(alert: PineAlert, changes: Partial<Draft<PineAlert>>): PineAlert;
  /** A live bar of the series: the candle service holds it too, as the stream manager's would. */
  tick(
    candle: Candle,
    options?: { market?: MarketRef; timeframe?: Timeframe; final?: boolean },
  ): void;
  /** Moves the clock on and waits for every run it caused. */
  advance(ms: number): Promise<void>;
  settle(): Promise<void>;
  /** The recorded Pine events, oldest first. */
  recorded(): Extract<AlertEvent, { kind: 'pine' }>[];
}

const rigs: Rig[] = [];

afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.runner.stop();
});

interface RigOptions {
  readonly store?: DataStore;
  readonly start?: boolean;
  readonly historyLimit?: number;
  /** Stands between the runner and the engine, to make it fail. */
  readonly wrap?: (engine: PineAlertEngine) => PineAlertEngine;
}

function createRig(options: RigOptions = {}): Rig {
  const clock = new ManualClock(LIVE_NOW);
  const logger = new RecordingLogger();
  const alerts: AlertRepository = options.store?.alerts ?? new MemoryAlertRepository();
  const events: AlertEventRepository =
    options.store?.alertEvents ?? new MemoryAlertEventRepository(alerts);
  const sink = createAlertSink({ alertEvents: events, logger });
  const firings: AlertFiring[] = [];
  const recordingSink: AlertSink = {
    fire(firing) {
      firings.push(firing);
      return sink.fire(firing);
    },
  };
  const candles = new SetCandles();
  candles.set(BTC, '1h', bars());
  candles.set(ETH, '1h', bars());
  const bus = new MemoryMarketBus();
  const engines: { closed: boolean }[] = [];
  const runner = createPineAlertRunner({
    alerts,
    sink: recordingSink,
    candles,
    marketBus: bus,
    clock,
    logger,
    ...(options.historyLimit === undefined ? {} : { historyLimit: options.historyLimit }),
    createEngine: (): PineAlertEngine => {
      const engine = createChildPineEngine({ coalesceMs: 0 });
      const record = { closed: false };
      engines.push(record);
      const recorded: PineAlertEngine = {
        ...engine,
        close: async () => {
          await engine.close();
          record.closed = true;
        },
      };
      return options.wrap === undefined ? recorded : options.wrap(recorded);
    },
  });
  const rig: Rig = {
    clock,
    alerts,
    events,
    candles,
    bus,
    runner,
    firings,
    engines,
    add(source, overrides = {}) {
      const now = clock.now();
      const inserted = alerts.pine.insert({
        scriptName: 'S',
        source,
        inputs: {},
        market: BTC,
        timeframe: '1h',
        delivery: { push: false, webhookIds: [] },
        state: 'active',
        createdAt: now,
        updatedAt: now,
        ...overrides,
      });
      if (!inserted.ok) throw new Error(`insert: ${inserted.error.code}`);
      runner.onAlertSaved(inserted.value);
      return inserted.value;
    },
    edit(alert, changes) {
      const current = alerts.pine.get(alert.id) ?? alert;
      const { revision, ...rest } = current;
      const saved = alerts.pine.update({ ...rest, ...changes }, revision);
      if (!saved.ok) throw new Error(`update: ${saved.error.code}`);
      runner.onAlertSaved(saved.value);
      return saved.value;
    },
    tick(candle, { market = BTC, timeframe = '1h', final = false } = {}) {
      candles.upsert(market, timeframe, candle);
      bus.publish({ type: 'bar', market, timeframe, candle: { ...candle }, final });
    },
    async advance(ms) {
      await clock.advance(ms);
      await runner.idle();
    },
    settle: () => runner.idle(),
    recorded() {
      return events
        .page({ kind: 'pine' }, { limit: 100 })
        .items.filter((event) => event.kind === 'pine')
        .reverse();
    },
  };
  if (options.start !== false) runner.start();
  rigs.push(rig);
  return rig;
}

describe('the Pine alert runner (host/pine/subscription.rs)', () => {
  it(
    'active_alert_fires_on_realtime_updates_not_the_initial_snapshot',
    async () => {
      const rig = createRig();
      const alert = rig.add(script('alert("hi", alert.freq_all)'));
      // DegenView's second subscription has no stored source; a stored Pine alert always has one.
      await rig.settle();
      expect(rig.recorded()).toEqual([]);

      const data = bars();
      data[4] = { ...data[4], close: (data[4]?.close ?? 0) + 1 } as Candle;
      await rig.advance(1);
      rig.tick(data[4] as Candle);
      await rig.settle();
      const fired = rig.recorded();
      expect(fired).toHaveLength(1);
      expect(fired[0]?.alertId).toBe(alert.id);
      expect(fired[0]?.message).toBe('hi');

      // Another market's, or another timeframe's, bars run nothing of it.
      rig.tick(data[4] as Candle, { market: ETH });
      rig.tick(data[4] as Candle, { timeframe: '1D' });
      await rig.settle();
      expect(rig.recorded()).toHaveLength(1);
      expect(rig.bus.barDemand()).toEqual([{ market: BTC, timeframe: '1h' }]);
    },
    ENGINE_TEST_MS,
  );

  it(
    'close_frequency_waits_for_the_real_bar_close',
    async () => {
      const rig = createRig();
      rig.add(script('alert("done", alert.freq_once_per_bar_close)'));
      await rig.settle();
      const data = bars();
      const live = { ...data[4], close: (data[4]?.close ?? 0) + 1 } as Candle;
      await rig.advance(1);
      rig.tick(live);
      await rig.settle();
      expect(rig.recorded()).toEqual([]);

      await rig.advance(18_000_000 - rig.clock.now());
      rig.tick(live, { final: true });
      await rig.settle();
      const fired = rig.recorded();
      expect(fired).toHaveLength(1);
      expect(fired[0]?.message).toBe('done');
      // The run at the close plus 250 ms finds the bar already closed: nothing again.
      await rig.advance(CLOSE_RUN_DELAY_MS);
      expect(rig.recorded()).toHaveLength(1);
    },
    ENGINE_TEST_MS,
  );

  it('a_paused_or_other_symbol_subscription_does_not_fire', async () => {
    const rig = createRig();
    rig.add(script('alert("x", alert.freq_all)'), { state: 'paused' });
    await rig.settle();
    const data = bars();
    rig.tick(data[4] as Candle);
    rig.tick(data[4] as Candle, { market: ETH });
    await rig.settle();
    expect(rig.recorded()).toEqual([]);
    // Nothing is leased for it, and no engine thread starts.
    expect(rig.bus.barDemand()).toEqual([]);
    expect(rig.engines).toEqual([]);
  });

  it(
    'reload_picks_up_a_subscription_added_after_load',
    async () => {
      const rig = createRig();
      expect(rig.bus.barDemand()).toEqual([]);
      const now = rig.clock.now();
      const inserted = rig.alerts.pine.insert({
        scriptName: 'S',
        source: script('plot(close)'),
        inputs: {},
        market: BTC,
        timeframe: '1h',
        delivery: { push: false, webhookIds: [] },
        state: 'active',
        createdAt: now,
        updatedAt: now,
      });
      expect(inserted.ok).toBe(true);
      rig.runner.reload();
      expect(rig.bus.barDemand()).toEqual([{ market: BTC, timeframe: '1h' }]);
      await rig.settle();
    },
    ENGINE_TEST_MS,
  );

  it(
    'script_alerts_follow_the_constructed_bars_and_a_chart_type_change_starts_over_silently',
    async () => {
      const rig = createRig();
      // Candles two points wide, the last one still forming.
      const candles: Candle[] = Array.from({ length: 5 }, (_, i) => {
        const close = 100 + 3 * i;
        return {
          openTime: i * HOUR,
          closeTime: (i + 1) * HOUR,
          open: close - 1,
          high: close + 1,
          low: close - 1,
          close,
          volume: 1,
        };
      });
      rig.candles.set(BTC, '1h', candles);
      const live = (): Candle => candles[4] as Candle;
      const bump = (by: number) => {
        candles[4] = { ...live(), close: live().close + by };
      };

      let alert = rig.add(script('if high - low > 1.5\n    alert("wide", alert.freq_all)'));
      await rig.settle();
      bump(0.5);
      await rig.advance(1);
      rig.tick(live());
      await rig.settle();
      expect(rig.recorded(), 'a wide candle raises the alert').toHaveLength(1);

      // The same chart switched to Renko: bricks are one point tall, so the script's condition
      // never holds. The switch itself replays history without alerting.
      await rig.advance(1);
      alert = rig.edit(alert, {
        construction: {
          chartType: 'renko',
          settings: { size: { method: 'traditional', amount: 1 }, source: 'close', wicks: false },
        },
      });
      await rig.settle();
      expect(rig.recorded()).toHaveLength(1);
      bump(2);
      await rig.advance(1);
      rig.tick(live());
      await rig.settle();
      expect(rig.recorded(), 'no brick is wide').toHaveLength(1);

      // Back on candles: another silent restart, then the candles' own alerts again.
      await rig.advance(1);
      const { construction: _construction, ...plain } = rig.alerts.pine.get(alert.id) as PineAlert;
      const { revision, ...unrevisioned } = plain;
      const saved = rig.alerts.pine.update(unrevisioned, revision);
      if (!saved.ok) throw new Error(saved.error.code);
      rig.runner.onAlertSaved(saved.value);
      await rig.settle();
      expect(rig.recorded()).toHaveLength(1);
      bump(0.5);
      await rig.advance(1);
      rig.tick(live());
      await rig.settle();
      expect(rig.recorded()).toHaveLength(2);
    },
    ENGINE_TEST_MS,
  );
});

describe('alert() and alertcondition() frequencies (pine/builtins/alert/mod.rs)', () => {
  /**
   * One alert on `bars()`, then one tick: of the forming bar, or of the next bar. Arming replays
   * the forming bar silently, and a once-per-bar call it raised there stays raised for that bar
   * (DegenView's first snapshot), so a once-per-bar event shows on the next bar.
   */
  async function oneTick(source: string, on: 'forming' | 'next'): Promise<Rig> {
    const rig = createRig();
    rig.add(script(source));
    await rig.settle();
    if (on === 'forming') {
      await rig.advance(1);
      rig.tick({ ...(bars()[4] as Candle), close: 103 });
    } else {
      await rig.advance(5 * HOUR + 1 - rig.clock.now());
      rig.tick(nextBar(103));
    }
    await rig.settle();
    return rig;
  }

  it(
    'alert_records_and_returns_the_event_on_realtime',
    async () => {
      const rig = await oneTick('alert("hi")', 'next');
      expect(rig.recorded().map((event) => event.message)).toEqual(['hi']);
      expect(rig.firings[0]?.dedupeKey).toMatch(/\|alert\.freq_once_per_bar$/);
    },
    ENGINE_TEST_MS,
  );

  it(
    'once_per_bar_fires_once_per_site',
    async () => {
      const rig = await oneTick('for i = 0 to 1\n    alert(i == 0 ? "a" : "b")', 'next');
      expect(rig.recorded().map((event) => event.message)).toEqual(['a']);
      // The bar's later ticks do not fire it again either.
      await rig.advance(1);
      rig.tick(nextBar(104));
      await rig.settle();
      expect(rig.recorded()).toHaveLength(1);
    },
    ENGINE_TEST_MS,
  );

  it(
    'once_per_bar_close_skips_unconfirmed',
    async () => {
      const rig = await oneTick('alert("x", "alert.freq_once_per_bar_close")', 'forming');
      expect(rig.recorded()).toEqual([]);
      expect(rig.firings).toEqual([]);
    },
    ENGINE_TEST_MS,
  );

  it(
    'an unknown frequency fires once per bar (DegenView stops the script with PINE4009, §5)',
    async () => {
      // A computed `alert.freq_nope` reaches PineTS as text it does not know, which the adapter
      // reads as `alert()`'s default (docs/pine-ts.md §4.f): the script keeps running.
      const rig = createRig();
      const odd = rig.add(
        script('f = close > 0 ? "alert.freq_nope" : "alert.freq_all"\nalert("x", f)'),
      );
      const good = rig.add(script('alert("fine", alert.freq_all)'));
      await rig.settle();
      expect(rig.alerts.pine.get(odd.id)?.state).toBe('active');
      // Two ticks of the forming bar: once per bar, so `x` (already counted by the first run,
      // which notifies nobody) stays quiet; then the next bar, where it fires once.
      await rig.advance(1);
      rig.tick({ ...(bars()[4] as Candle), close: 103 });
      await rig.settle();
      await rig.advance(1);
      rig.tick({ ...(bars()[4] as Candle), close: 104 });
      await rig.settle();
      expect(rig.recorded().filter((event) => event.alertId === odd.id)).toEqual([]);
      await rig.advance(5 * HOUR + 1 - rig.clock.now());
      rig.tick({ ...(bars()[4] as Candle), openTime: 5 * HOUR, closeTime: 6 * HOUR, close: 104 });
      await rig.settle();
      const recorded = rig.recorded();
      expect(recorded.filter((event) => event.alertId === odd.id).map((e) => e.message)).toEqual([
        'x',
      ]);
      expect(recorded.filter((event) => event.alertId === good.id).length).toBeGreaterThan(2);
      expect(rig.alerts.pine.get(odd.id)?.state).toBe('active');
    },
    ENGINE_TEST_MS,
  );

  it(
    'alertcondition_renders_the_template',
    async () => {
      const rig = createRig();
      rig.candles.set(
        BTC,
        '1h',
        bars().map((bar) => ({ ...bar, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 })),
      );
      rig.add(script('alertcondition(true, "T", "{{ticker}} {{close}}")'));
      await rig.settle();
      // The bar's close: PineTS fires an `alertcondition` once per bar on its ticks, and the
      // first run (which notifies nobody) had that one (docs/pine-ts.md §5).
      await rig.advance(5 * HOUR - rig.clock.now());
      rig.tick({
        openTime: 4 * HOUR,
        closeTime: 5 * HOUR,
        open: 1,
        high: 2,
        low: 0.5,
        close: 1.5,
        volume: 11,
      });
      await rig.settle();
      expect(rig.recorded().map((event) => event.message)).toEqual(['BTCUSDT 1.5']);
      // `alertcondition()` fires as `alert.freq_all`: every execution counts, so no key.
      expect(rig.firings[0]?.dedupeKey).toBeUndefined();
    },
    ENGINE_TEST_MS,
  );

  it(
    'interval_labels_follow_trading_views_names',
    async () => {
      // `{{interval}}` of a 10-second bar has no name, but no timeframe is under a minute.
      const lengths: [Timeframe, number][] = [
        ['1m', 60_000],
        ['1h', HOUR],
        ['1D', 24 * HOUR],
        ['1W', 7 * 24 * HOUR],
        ['1M', 30 * 24 * HOUR],
      ];
      const rig = createRig();
      const at = 10 * 30 * 24 * HOUR;
      await rig.advance(at - rig.clock.now());
      for (const [timeframe, length] of lengths) {
        const series = Array.from({ length: 5 }, (_, i) => ({
          openTime: at - (4 - i) * length - length / 2,
          closeTime: at - (3 - i) * length - length / 2,
          open: 1,
          high: 2,
          low: 0.5,
          close: 1.5,
          volume: 10,
        }));
        rig.candles.set(BTC, timeframe, series);
        rig.add(script('alertcondition(true, "T", "{{interval}}")'), {
          timeframe,
          scriptName: timeframe,
        });
      }
      await rig.settle();
      // The next bar of each timeframe: PineTS fires an `alertcondition` once per bar on its
      // ticks, and the forming bar's firing came in the first run, which notifies nobody (§5).
      for (const [timeframe, length] of lengths) {
        rig.tick(
          {
            openTime: at + length / 2,
            closeTime: at + (3 * length) / 2,
            open: 1,
            high: 2,
            low: 0.5,
            close: 1.6,
            volume: 11,
          },
          { timeframe },
        );
      }
      await rig.settle();
      const byTimeframe = Object.fromEntries(
        rig.recorded().map((event) => [event.timeframe, event.message]),
      );
      // PineTS 0.14.0 fills an `alertcondition()` message's placeholders itself ("`alertcondition()`
      // messages replace their placeholders", its changelog's alerts item), `{{interval}}` as the
      // script's `timeframe.period`: a v6 script's daily, weekly and monthly periods are `1D`,
      // `1W` and `1M`, where DegenView named them `D`, `W` and `M`.
      expect(byTimeframe).toEqual({ '1m': '1', '1h': '60', '1D': '1D', '1W': '1W', '1M': '1M' });
    },
    ENGINE_TEST_MS,
  );
});

describe('the runner as the server runs it', () => {
  it(
    'fires freq_once_per_bar_close exactly once per closed bar, and never during a rebuild',
    async () => {
      const rig = createRig();
      const alert = rig.add(script('alert("closed", alert.freq_once_per_bar_close)'));
      await rig.settle();
      const bar = (index: number, close: number, volume = 1_000): Candle => ({
        openTime: index * HOUR,
        closeTime: (index + 1) * HOUR,
        open: 100,
        high: 105,
        low: 95,
        close,
        volume,
      });
      const barTimes = () => rig.recorded().map((event) => event.barTime);

      // Ticks of the forming bar close nothing.
      await rig.advance(1);
      rig.tick(bar(4, 103));
      await rig.advance(1);
      rig.tick(bar(4, 104));
      await rig.settle();
      expect(barTimes()).toEqual([]);

      // A quiet market: no newer bar comes, and the run at the close plus 250 ms closes it.
      await rig.advance(5 * HOUR + CLOSE_RUN_DELAY_MS - rig.clock.now() - 1);
      expect(barTimes()).toEqual([]);
      await rig.advance(1);
      expect(barTimes()).toEqual([4 * HOUR]);

      // The next bar; its late final state of the bar before changes nothing.
      await rig.advance(250);
      rig.tick(bar(5, 101));
      rig.tick(bar(4, 104), { final: true });
      await rig.settle();
      expect(barTimes()).toEqual([4 * HOUR]);

      // Its close arrives as a final bar: once, and the timer after it adds nothing.
      await rig.advance(6 * HOUR - rig.clock.now());
      rig.tick(bar(5, 102), { final: true });
      await rig.settle();
      expect(barTimes()).toEqual([4 * HOUR, 5 * HOUR]);
      await rig.advance(CLOSE_RUN_DELAY_MS);
      expect(barTimes()).toEqual([4 * HOUR, 5 * HOUR]);

      // A bar closes while the feed is rebuilt (the bus said the bars may be wrong, and an older
      // bar did change): the rebuild replays that close silently.
      await rig.advance(50);
      rig.tick(bar(6, 103));
      await rig.settle();
      await rig.advance(7 * HOUR + 100 - rig.clock.now());
      rig.candles.upsert(BTC, '1h', bar(3, 102, 1_234));
      rig.candles.upsert(BTC, '1h', bar(7, 99));
      rig.bus.publish({ type: 'reset', market: BTC, timeframe: '1h', reason: 'revised' });
      await rig.settle();
      await rig.advance(CLOSE_RUN_DELAY_MS);
      expect(barTimes()).toEqual([4 * HOUR, 5 * HOUR]);

      // After it, closes fire again.
      await rig.advance(8 * HOUR + CLOSE_RUN_DELAY_MS - rig.clock.now());
      expect(barTimes()).toEqual([4 * HOUR, 5 * HOUR, 7 * HOUR]);
      expect(rig.alerts.pine.get(alert.id)?.lastTriggeredAt).toBe(8 * HOUR + CLOSE_RUN_DELAY_MS);
      for (const firing of rig.firings) {
        expect(firing.dedupeKey).toMatch(/\|alert\.freq_once_per_bar_close$/);
      }
      // Each firing is written at the revision the one before it left.
      expect(rig.firings.map((firing) => firing.basedOn)).toEqual([0, 1, 2]);
    },
    ENGINE_TEST_MS,
  );

  it(
    'keeps the other alerts running when one cannot run',
    async () => {
      const rig = createRig();
      // A chain of unary operators deep enough to overflow PineTS's stack: the nesting pre-check
      // refuses it before PineTS sees it.
      const trap = rig.add(script(`plot(${'-'.repeat(40_000)}close)\nalert("never")`));
      const sameFeed = rig.add(script('alert("btc", alert.freq_all)'));
      const otherFeed = rig.add(script('alert("eth", alert.freq_all)'), { market: ETH });
      await rig.settle();
      const trapped = rig.alerts.pine.get(trap.id);
      expect(trapped?.state).toBe('failed');
      expect(trapped?.error?.message).toContain('PINE8009');
      expect(rig.alerts.pine.get(sameFeed.id)?.state).toBe('active');
      expect(rig.alerts.pine.get(otherFeed.id)?.state).toBe('active');

      await rig.advance(1);
      rig.tick({ ...(bars()[4] as Candle), close: 103 });
      rig.tick({ ...(bars()[4] as Candle), close: 99 }, { market: ETH });
      await rig.settle();
      expect(rig.recorded().map((event) => [event.alertId, event.message])).toEqual([
        [sameFeed.id, 'btc'],
        [otherFeed.id, 'eth'],
      ]);
    },
    ENGINE_TEST_MS,
  );

  it(
    'keeps its subscriptions across a restart',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'md-pine-alerts-'));
      const file = join(root, 'data.sqlite');
      const logger = new RecordingLogger();
      const stores: DataStore[] = [];
      const open = (): DataStore => {
        const opened = openDataStore(file, logger);
        if (!opened.ok) throw new Error(opened.error.kind);
        stores.push(opened.store);
        return opened.store;
      };
      try {
        const before = createRig({ store: open() });
        const alert = before.add(script('alert("hi")'));
        await before.settle();
        await before.advance(5 * HOUR + 1 - before.clock.now());
        before.tick(nextBar(103));
        await before.settle();
        expect(before.recorded().map((event) => event.barTime)).toEqual([5 * HOUR]);
        await before.runner.stop();
        expect(before.engines.map((engine) => engine.closed)).toEqual([true]);
        stores.shift()?.close();

        const after = createRig({ store: open(), start: false });
        await after.advance(5 * HOUR + 2 - after.clock.now());
        after.candles.upsert(BTC, '1h', nextBar(103));
        after.runner.start();
        expect(after.bus.barDemand()).toEqual([{ market: BTC, timeframe: '1h' }]);
        await after.settle();
        // The bar it fired on before stays fired; the next bar fires again.
        await after.advance(1);
        after.tick(nextBar(104));
        await after.settle();
        expect(after.recorded()).toHaveLength(1);
        await after.advance(6 * HOUR + 1 - after.clock.now());
        after.tick({ ...nextBar(104), openTime: 6 * HOUR, closeTime: 7 * HOUR });
        await after.settle();
        expect(after.recorded().map((event) => event.barTime)).toEqual([5 * HOUR, 6 * HOUR]);
        expect(after.alerts.pine.get(alert.id)?.state).toBe('active');
        await after.runner.stop();
      } finally {
        for (const store of stores) store.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
    ENGINE_TEST_MS,
  );

  it(
    'spends a once alert on its first event and lets go of its market',
    async () => {
      const rig = createRig();
      const alert = rig.add(script('alert("hi", alert.freq_all)'), { frequency: 'once' });
      await rig.settle();
      await rig.advance(1);
      rig.tick({ ...(bars()[4] as Candle), close: 103 });
      await rig.settle();
      await rig.advance(1);
      rig.tick({ ...(bars()[4] as Candle), close: 104 });
      await rig.settle();
      expect(rig.recorded()).toHaveLength(1);
      expect(rig.alerts.pine.get(alert.id)?.state).toBe('triggered');
      expect(rig.bus.barDemand()).toEqual([]);
    },
    ENGINE_TEST_MS,
  );

  it(
    'fires an alert the user changed meanwhile as it now stands',
    async () => {
      const rig = createRig();
      const alert = rig.add(script('alert("hi", alert.freq_all)'));
      await rig.settle();
      // A note written without telling the runner: its held revision is stale.
      const { revision, ...rest } = rig.alerts.pine.get(alert.id) as PineAlert;
      expect(rig.alerts.pine.update({ ...rest, note: 'mine' }, revision).ok).toBe(true);
      await rig.advance(1);
      rig.tick({ ...(bars()[4] as Candle), close: 103 });
      await rig.settle();
      expect(rig.recorded()).toHaveLength(1);
      expect(rig.alerts.pine.get(alert.id)?.note).toBe('mine');
      expect(rig.firings.map((firing) => firing.basedOn)).toEqual([0, 1]);
    },
    ENGINE_TEST_MS,
  );

  it(
    'stops leaving no lease, timer or engine thread behind',
    async () => {
      const rig = createRig();
      rig.add(script('alert("x", alert.freq_once_per_bar_close)'));
      await rig.settle();
      expect(rig.bus.barDemand()).toHaveLength(1);
      expect(rig.clock.pending).toBe(1);
      expect(rig.engines).toHaveLength(1);
      await rig.runner.stop();
      expect(rig.bus.barDemand()).toEqual([]);
      expect(rig.clock.pending).toBe(0);
      expect(rig.engines.map((engine) => engine.closed)).toEqual([true]);
      await expect(rig.runner.compile(script('alert("x")'))).rejects.toThrow();
      rig.tick({ ...(bars()[4] as Candle), close: 103 });
      await rig.advance(HOUR);
      expect(rig.recorded()).toEqual([]);
    },
    ENGINE_TEST_MS,
  );
});

describe('a long-running feed and a failing engine', () => {
  it(
    'keeps the live bars that arrive while the history loads',
    async () => {
      const rig = createRig();
      rig.add(script('alert(str.tostring(close), alert.freq_once_per_bar_close)'));
      // On the bus only: the history being fetched does not have it.
      rig.bus.publish({
        type: 'bar',
        market: BTC,
        timeframe: '1h',
        candle: { ...(bars()[4] as Candle), close: 103.5 },
        final: false,
      });
      await rig.settle();
      await rig.advance(5 * HOUR + CLOSE_RUN_DELAY_MS - rig.clock.now());
      expect(rig.recorded().map((event) => event.message)).toEqual(['103.5']);
    },
    ENGINE_TEST_MS,
  );

  it(
    'tells the scripts of constructed bars the length of the candles they come from',
    async () => {
      // Rising candles three points apart: one-point bricks, three to a candle, whose open times
      // are a millisecond apart.
      const rig = createRig();
      const rising = (i: number): Candle => {
        const close = 100 + 3 * i;
        return {
          openTime: i * HOUR,
          closeTime: (i + 1) * HOUR,
          open: close - 1,
          high: close + 1,
          low: close - 1,
          close,
          volume: 1,
        };
      };
      rig.candles.set(BTC, '1h', [0, 1, 2, 3, 4].map(rising));
      rig.add(script('alertcondition(true, "T", "{{interval}}")'), {
        construction: {
          chartType: 'renko',
          settings: { size: { method: 'traditional', amount: 1 }, source: 'close', wicks: false },
        },
      });
      await rig.settle();
      await rig.advance(1);
      // One brick more: the brick before it closes and the new one forms, both on a 1h chart.
      rig.tick({ ...rising(4), close: rising(4).close + 1, high: rising(4).high + 1 });
      await rig.settle();
      expect(rig.recorded().map((event) => event.message)).toEqual(['60', '60']);
    },
    ENGINE_TEST_MS,
  );

  it(
    'drops the oldest candles at a closed bar, and the replay swallows no close',
    async () => {
      const rig = createRig({ historyLimit: 2 });
      rig.add(script('alert(str.tostring(bar_index), alert.freq_once_per_bar_close)'));
      await rig.settle();
      expect(rig.candles.queries.map((query) => query.limit)).toEqual([2]);
      const hourBar = (index: number): Candle => ({
        openTime: index * HOUR,
        closeTime: (index + 1) * HOUR,
        open: 100,
        high: 105,
        low: 95,
        close: 100 + index,
        volume: 1,
      });
      // Bars 3 and 4 are the history; 4 closes, then 5, 6 and 7 open and close.
      for (let index = 4; index <= 8; index += 1) {
        await rig.advance((index + 1) * HOUR + CLOSE_RUN_DELAY_MS - rig.clock.now());
        if (index < 8) rig.tick(hourBar(index + 1));
        await rig.settle();
      }
      // Bar 7 closed with five candles held, more than twice two: the feed kept bars 6 and 7, so
      // bar 8 is the third bar again.
      expect(rig.recorded().map((event) => event.message)).toEqual(['1', '2', '3', '4', '2']);
      expect(rig.recorded().map((event) => event.barTime)).toEqual(
        [4, 5, 6, 7, 8].map((index) => index * HOUR),
      );
    },
    ENGINE_TEST_MS,
  );

  it(
    'drops an engine feed whose last alert went while the feed was being created',
    async () => {
      let open = () => {};
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const created: string[] = [];
      const dropped: string[] = [];
      const rig = createRig({
        wrap: (engine) => ({
          ...engine,
          createFeed: async (feed, symbol, block, o) => {
            created.push(feed);
            await gate;
            return engine.createFeed(feed, symbol, block, o);
          },
          dropFeed: async (feed) => {
            dropped.push(feed);
            return engine.dropFeed(feed);
          },
        }),
      });
      const alert = rig.add(script('alert("x", alert.freq_all)'));
      await vi.waitFor(() => expect(created).toHaveLength(1));
      rig.runner.onAlertRemoved(alert.id);
      open();
      await rig.settle();
      expect(dropped).toEqual(created);
      expect(rig.bus.barDemand()).toEqual([]);
    },
    ENGINE_TEST_MS,
  );

  it(
    'fails the alert whose run the worker gave up on, and builds the others again',
    async () => {
      const stuck = script('alert("stuck", alert.freq_all)');
      let stuckInstance: string | undefined;
      let thrown = false;
      const rig = createRig({
        wrap: (engine) => ({
          ...engine,
          createInstance: async (id, spec) => {
            if (spec.source === stuck) stuckInstance = id;
            return engine.createInstance(id, spec);
          },
          run: async (id, o) => {
            if (id === stuckInstance && !thrown) {
              thrown = true;
              throw new WorkerEngineError('deadline', 'the worker stopped answering');
            }
            return engine.run(id, o);
          },
        }),
      });
      const failing = rig.add(stuck);
      const fine = rig.add(script('alert("fine", alert.freq_all)'));
      await rig.settle();
      expect(rig.alerts.pine.get(failing.id)?.error?.message).toBe(
        'The script took too long to run.',
      );
      expect(rig.alerts.pine.get(fine.id)?.state).toBe('active');
      // Every feed and instance is built again a moment later, replaying silently.
      await rig.advance(ENGINE_RESYNC_MS);
      expect(rig.recorded()).toEqual([]);
      await rig.advance(1);
      rig.tick({ ...(bars()[4] as Candle), close: 103 });
      await rig.settle();
      expect(rig.recorded().map((event) => [event.alertId, event.message])).toEqual([
        [fine.id, 'fine'],
      ]);
    },
    ENGINE_TEST_MS,
  );
});

describe('markets the runner cannot serve', () => {
  it('fails the alerts of a market the provider refuses, without starting the engine', async () => {
    const rig = createRig({ start: false });
    rig.candles.refuse(BTC, '1h', {
      kind: 'unknown_market',
      source: 'binance',
      message: 'Binance does not list BTCUSDT.',
    });
    rig.runner.start();
    const alert = rig.add(script('alert("x")'));
    await rig.settle();
    expect(rig.alerts.pine.get(alert.id)?.state).toBe('failed');
    expect(rig.alerts.pine.get(alert.id)?.error?.message).toBe('Binance does not list BTCUSDT.');
    expect(rig.bus.barDemand()).toEqual([]);
    expect(rig.engines).toEqual([]);
  });

  it(
    'asks again for a history that failed for now, and runs once it comes',
    async () => {
      const rig = createRig({ start: false });
      const unavailable: ProviderError = {
        kind: 'network',
        source: 'binance',
        message: 'Network error: HTTP 503',
      };
      rig.candles.refuse(BTC, '1h', unavailable, unavailable);
      rig.runner.start();
      const alert = rig.add(script('alert("x", alert.freq_all)'));
      await rig.settle();
      expect(rig.candles.queries).toHaveLength(1);
      expect(rig.alerts.pine.get(alert.id)?.state).toBe('active');
      await rig.advance(HISTORY_RETRY_MS - 1);
      expect(rig.candles.queries).toHaveLength(1);
      await rig.advance(1);
      expect(rig.candles.queries).toHaveLength(2);
      // The wait doubles after each failure.
      await rig.advance(2 * HISTORY_RETRY_MS - 1);
      expect(rig.candles.queries).toHaveLength(2);
      await rig.advance(1);
      expect(rig.candles.queries).toHaveLength(3);
      expect(rig.candles.queries[2]).toMatchObject({
        source: 'binance',
        symbol: 'BTCUSDT',
        timeframe: '1h',
      });
      rig.tick({ ...(bars()[4] as Candle), close: 103 });
      await rig.settle();
      expect(rig.recorded()).toHaveLength(1);
    },
    ENGINE_TEST_MS,
  );
});
