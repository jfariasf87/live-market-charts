// Ported from DegenView src/model/alert/engine.rs (GPL-3.0-only).
import type {
  PriceAlert,
  PriceAlertCondition,
  PriceAlertFrequency,
  PushOutcome,
} from '@md/protocol/alert';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fallsBy, hydratePriceAlert, type MarketQuote, risesBy } from '../index.ts';
import { DEFAULT_ALERT_NOTIFICATION_SETTINGS } from '../notification/index.ts';
import { AlertEngine, evaluate } from './index.ts';

const T0 = 1_700_000_000_000;

let idCounter = 0;
function nextTestId(prefix = 'id'): string {
  idCounter += 1;
  return `${prefix}_${idCounter}`;
}

function makeAlert(
  symbol: string,
  condition: PriceAlertCondition,
  frequency: PriceAlertFrequency = 'once',
  nowMs = T0,
): PriceAlert {
  return hydratePriceAlert({
    id: nextTestId('pa'),
    market: { source: 'binance', symbol },
    symbol,
    name: symbol,
    condition,
    frequency,
    createdAt: nowMs,
    updatedAt: nowMs,
  });
}

function makeQuote(symbol: string, price: number, at: number, fingerprint: string): MarketQuote {
  return {
    market: { source: 'binance', symbol },
    symbol,
    name: symbol,
    price,
    currency: 'usd',
    sourceTimestampMs: at,
    receivedAtMs: at,
    maximumAgeSecs: 60.0,
    fingerprint,
  };
}

function engineWith(
  condition: PriceAlertCondition,
  frequency: PriceAlertFrequency,
): { readonly engine: AlertEngine; readonly id: string } {
  const alert = makeAlert('BTCUSDT', condition, frequency, T0);
  const engine = new AlertEngine();
  engine.saveAlert(alert, undefined, T0);
  return { engine, id: alert.id };
}

function feed(engine: AlertEngine, prices: readonly number[]): number[] {
  const firedIndexes: number[] = [];
  for (let index = 0; index < prices.length; index++) {
    const price = prices[index];
    if (price === undefined) continue;
    const at = T0 + index * 1_000;
    const events = engine.process(makeQuote('BTCUSDT', price, at, `q${index}`));
    if (events.length > 0) {
      firedIndexes.push(index);
    }
  }
  return firedIndexes;
}

describe('alert engine (engine.rs)', () => {
  it('crossing_above_fires_once_and_spends_a_once_alert', () => {
    const { engine, id } = engineWith({ kind: 'crossing_up', level: 100.0 }, 'once');
    expect(feed(engine, [90.0, 95.0, 101.0, 102.0, 90.0, 105.0])).toEqual([2]);
    const alert = engine.snapshot().alerts[0];
    expect(alert?.id).toBe(id);
    expect(alert?.state).toBe('triggered');
    expect(alert?.armed).toBe(false);
    expect(engine.snapshot().history.length).toBe(1);
    const event = engine.snapshot().history[0];
    expect([event?.observedPrice, event?.condition.level]).toEqual([101.0, 100.0]);
    expect(event?.origin).toBe('live');
    expect(engine.activeMarkets()).toEqual([]);
  });

  it('the_first_quote_only_establishes_the_side', () => {
    // Already above the target on the first quote: not a crossing.
    const { engine } = engineWith({ kind: 'crossing_up', level: 100.0 }, 'once');
    expect(feed(engine, [150.0, 160.0])).toEqual([]);
    expect(engine.snapshot().alerts[0]?.armed).toBe(false);
    // It re-arms once the price drops back below, then fires on the next cross.
    expect(feed(engine, [90.0])).toEqual([]);
    expect(engine.snapshot().alerts[0]?.armed).toBe(true);
  });

  it('crossing_below_mirrors_crossing_above', () => {
    const { engine } = engineWith({ kind: 'crossing_down', level: 100.0 }, 'once');
    expect(feed(engine, [110.0, 105.0, 99.0])).toEqual([2]);

    // Touching the target exactly counts as crossed.
    const { engine: exact } = engineWith({ kind: 'crossing_down', level: 100.0 }, 'once');
    expect(feed(exact, [110.0, 100.0])).toEqual([1]);
  });

  it('every_time_rearms_only_after_going_back_across', () => {
    const { engine } = engineWith({ kind: 'crossing_up', level: 100.0 }, 'every_time');
    const fired = feed(engine, [90.0, 101.0, 105.0, 110.0, 95.0, 101.0, 102.0, 99.0, 100.0]);
    expect(fired).toEqual([1, 5, 8]);
    expect(engine.snapshot().alerts[0]?.state).toBe('active');
    expect(engine.snapshot().history.length).toBe(3);
  });

  it('percent_conditions_fire_at_their_derived_target', () => {
    const { engine: up } = engineWith(risesBy(50.0, 100.0), 'once');
    expect(feed(up, [100.0, 140.0, 150.0])).toEqual([2]);

    const { engine: down } = engineWith(fallsBy(50.0, 100.0), 'once');
    expect(feed(down, [100.0, 60.0, 50.0])).toEqual([2]);
  });

  it('stale_quotes_wrong_assets_and_repeated_fingerprints_are_ignored', () => {
    const { engine } = engineWith({ kind: 'crossing_up', level: 100.0 }, 'every_time');
    engine.process(makeQuote('BTCUSDT', 90.0, T0, 'a'));

    const stale: MarketQuote = {
      ...makeQuote('BTCUSDT', 101.0, T0 + 1_000, 'b'),
      receivedAtMs: T0 + 120_000,
    };
    expect(engine.process(stale)).toEqual([]);

    expect(engine.process(makeQuote('ETHUSDT', 101.0, T0 + 2_000, 'c'))).toEqual([]);

    const first = engine.process(makeQuote('BTCUSDT', 101.0, T0 + 3_000, 'd'));
    expect(first.length).toBe(1);
    // Same fingerprint again is ignored...
    expect(engine.process(makeQuote('BTCUSDT', 101.0, T0 + 3_500, 'd'))).toEqual([]);
    // ...but a dip and fresh candle across the target fires.
    engine.process(makeQuote('BTCUSDT', 90.0, T0 + 4_000, 'e'));
    const again = engine.process(makeQuote('BTCUSDT', 101.0, T0 + 5_000, 'e2'));
    expect(again.length).toBe(1);
  });

  it('alerts_in_another_currency_wait_for_a_matching_conversion', () => {
    const alert: PriceAlert = {
      ...makeAlert('BTCUSDT', { kind: 'crossing_up', level: 100.0 }, 'once', T0),
      currency: 'eur',
    };
    const engine = new AlertEngine();
    engine.saveAlert(alert, 90.0, T0);

    // A USD-converted quote is not for this alert.
    expect(engine.process(makeQuote('BTCUSDT', 105.0, T0, 'x'), 105.0, 'usd')).toEqual([]);

    // The EUR conversion is, and it is the converted figure that is compared.
    const events = engine.process(makeQuote('BTCUSDT', 500.0, T0 + 1_000, 'x2'), 101.0, 'eur');
    expect(events.length).toBe(1);
    expect(events[0]?.observedPrice).toBe(101.0);
    expect(events[0]?.currency).toBe('eur');
  });

  it('saving_with_a_baseline_arms_by_side_and_resets_history_of_quotes', () => {
    const alert: PriceAlert = {
      ...makeAlert('BTCUSDT', { kind: 'crossing_up', level: 100.0 }, 'once', T0),
      armed: true,
    };
    // DegenView keeps `last_fingerprint` on the alert; here it is the runtime track.
    const engine = new AlertEngine({
      snapshot: { runtime: { [alert.id]: { lastFingerprint: 'old' } } },
    });
    expect(engine.runtimeFor(alert.id)?.lastFingerprint).toBe('old');
    engine.saveAlert(alert, 120.0, T0 + 5);
    const saved = engine.snapshot().alerts[0];
    expect(saved?.armed).toBe(false);
    expect(engine.runtimeFor(alert.id)?.previousValue).toBe(120.0);
    expect(engine.runtimeFor(alert.id)?.lastFingerprint).toBeUndefined();
    expect(saved?.updatedAt).toBe(T0 + 5);

    // Re-saving the same id replaces rather than duplicates.
    engine.saveAlert(alert, 80.0, T0 + 9);
    expect(engine.snapshot().alerts.length).toBe(1);
    expect(engine.snapshot().alerts[0]?.id).toBe(alert.id);
    expect(engine.snapshot().alerts[0]?.armed).toBe(true);
  });

  it('pausing_stops_evaluation_and_resuming_rebaselines', () => {
    const { engine, id } = engineWith({ kind: 'crossing_up', level: 100.0 }, 'once');
    feed(engine, [90.0]);
    engine.setState(id, 'paused', undefined, T0 + 1);
    expect(engine.activeMarkets()).toEqual([]);
    expect(engine.process(makeQuote('BTCUSDT', 120.0, T0 + 2_000, 'p'))).toEqual([]);

    // Resumed while already above: no instant trigger, wait for a dip.
    engine.setState(id, 'active', 120.0, T0 + 3);
    expect(engine.snapshot().alerts[0]?.armed).toBe(false);
    expect(engine.activeMarkets().length).toBe(1);
    expect(engine.process(makeQuote('BTCUSDT', 121.0, T0 + 4_000, 'p2'))).toEqual([]);

    // Unknown id is a no-op.
    engine.setState('unknown_999', 'active', undefined, T0);
  });

  it('every_write_bumps_the_revision', () => {
    const engine = new AlertEngine();
    expect(engine.snapshot().revision).toBe(0);
    engine.updateSettings(DEFAULT_ALERT_NOTIFICATION_SETTINGS);
    engine.clearHistory();
    expect(engine.snapshot().revision).toBe(2);
  });

  it('identical_alerts_are_detected_but_not_against_themselves', () => {
    const engine = new AlertEngine();
    const alert = makeAlert('BTCUSDT', { kind: 'crossing_up', level: 100.0 });
    engine.saveAlert(alert, undefined, T0);
    expect(engine.findIdentical(alert)).toBeUndefined();

    const twin = makeAlert('BTCUSDT', { kind: 'crossing_up', level: 100.0 });
    expect(engine.findIdentical(twin)).toBeDefined();

    const different = makeAlert('BTCUSDT', { kind: 'crossing_up', level: 101.0 });
    expect(engine.findIdentical(different)).toBeUndefined();
  });

  it('delivery_and_health_updates_land_on_the_right_rows', () => {
    const { engine } = engineWith({ kind: 'crossing_up', level: 100.0 }, 'once');
    feed(engine, [90.0, 101.0]);
    const eventId = engine.snapshot().history[0]?.id ?? '';
    const delivered: PushOutcome = {
      state: 'delivered',
      attempts: 1,
      devices: 1,
    };
    engine.markDelivery(eventId, delivered);
    engine.markDelivery('unknown_424242', { state: 'pending', attempts: 0, devices: 0 });
    expect(engine.snapshot().history[0]?.push).toEqual(delivered);
    // DegenView's runtime health (app or agent owner, macOS permission) has no counterpart here.
  });

  it('an_engine_resumes_from_a_loaded_snapshot', () => {
    const { engine } = engineWith({ kind: 'crossing_up', level: 100.0 }, 'once');
    feed(engine, [90.0]);
    const saved = JSON.parse(JSON.stringify(engine.snapshot()));
    const resumed = new AlertEngine({ snapshot: saved });
    expect(resumed.activeMarkets().length).toBe(1);
    const events = resumed.process(makeQuote('BTCUSDT', 101.0, T0 + 9_000, 'r'));
    expect(events.length).toBe(1);
  });

  // MARK: Muted alerts

  it('a_muted_alert_is_defined_but_never_evaluated_or_polled', () => {
    const { engine, id } = engineWith({ kind: 'crossing_up', level: 100.0 }, 'once');
    expect(engine.setMuted(new Set([id]))).toBe(true);
    expect(feed(engine, [90.0, 101.0, 90.0, 101.0])).toEqual([]);
    expect(engine.activeMarkets()).toEqual([]);
    expect(engine.snapshot().alerts.length).toBe(1);
    expect(engine.snapshot().alerts[0]?.state).toBe('active');
    expect(engine.snapshot().history).toEqual([]);
  });

  it('switching_a_muted_alert_on_starts_afresh_and_cannot_fire_from_a_stale_comparison', () => {
    const { engine, id } = engineWith({ kind: 'crossing_up', level: 100.0 }, 'once');
    expect(feed(engine, [90.0])).toEqual([]);
    engine.setMuted(new Set([id]));
    expect(engine.setMuted(new Set())).toBe(true);
    expect(engine.runtimeFor(id)?.previousValue).toBeUndefined();

    // First quote after switching on is already above target: not a crossing.
    const events = engine.process(makeQuote('BTCUSDT', 150.0, T0 + 9_000, 'fresh-1'));
    expect(events).toEqual([]);
    expect(engine.activeMarkets().length).toBe(1);
  });

  it('muting_other_alerts_leaves_this_one_running', () => {
    const { engine } = engineWith({ kind: 'crossing_up', level: 100.0 }, 'once');
    expect(engine.setMuted(new Set())).toBe(false);
    engine.setMuted(new Set(['other_alert']));
    expect(feed(engine, [90.0, 101.0])).toEqual([1]);
  });

  it('setting_the_same_mute_set_does_not_touch_the_revision', () => {
    const { engine, id } = engineWith({ kind: 'crossing_up', level: 100.0 }, 'once');
    engine.setMuted(new Set([id]));
    const revision = engine.snapshot().revision;
    expect(engine.setMuted(new Set([id]))).toBe(false);
    expect(engine.snapshot().revision).toBe(revision);
  });
});

describe('pure evaluate() contract and bidirectional crossing', () => {
  it('evaluates bidirectional crossing up and down for every_time and once', () => {
    const repeating = makeAlert('BTCUSDT', { kind: 'crossing', level: 100.0 }, 'every_time', T0);
    let alerts: PriceAlert[] = [repeating];
    const prices = [90, 110, 120, 90, 100, 100, 105, 95];
    let prev: number | undefined;
    const firedAt: number[] = [];

    for (let i = 0; i < prices.length; i++) {
      const price = prices[i];
      if (price === undefined) continue;
      const res = evaluate(alerts, prev, price, T0 + i * 1_000);
      if (res.fired.length > 0) firedAt.push(i);
      alerts = res.next;
      prev = price;
    }
    // 90->110 (cross up), 120->90 (cross down), 90->100 (touch up), 105->95 (re-armed at 105, cross down)
    expect(firedAt).toEqual([1, 3, 4, 7]);
    expect(alerts[0]?.state).toBe('active');

    const onceAlert = makeAlert('BTCUSDT', { kind: 'crossing', level: 100.0 }, 'once', T0);
    const step0 = evaluate([onceAlert], undefined, 110, T0);
    expect(step0.fired).toEqual([]);
    const step1 = evaluate(step0.next, 110, 95, T0 + 1_000);
    expect(step1.fired.length).toBe(1);
    expect(step1.next[0]?.state).toBe('triggered');
    const step2 = evaluate(step1.next, 95, 110, T0 + 2_000);
    expect(step2.fired).toEqual([]);
  });

  it('respects paused state and market/currency filters without mutating input alerts', () => {
    const active = makeAlert('BTCUSDT', { kind: 'crossing_up', level: 100 }, 'once', T0);
    const paused: PriceAlert = {
      ...makeAlert('BTCUSDT', { kind: 'crossing_up', level: 100 }, 'once', T0),
      state: 'paused',
    };
    const eur: PriceAlert = {
      ...makeAlert('BTCUSDT', { kind: 'crossing_up', level: 100 }, 'once', T0),
      currency: 'eur',
    };
    const input = [active, paused, eur];
    const res = evaluate(input, 90, 105, T0 + 1_000, {
      market: { source: 'binance', symbol: 'btcusdt' },
      currency: 'usd',
    });
    expect(res.fired.map((f) => f.alertId)).toEqual([active.id]);
    expect(active.state).toBe('active');
    expect(res.next[0]?.state).toBe('triggered');
    expect(res.next[1]?.state).toBe('paused');
    expect(res.next[2]?.state).toBe('active');
  });

  it('treats BTC, btcusdt and BTC/USDT on Binance as one market in engine, evaluate and findIdentical', () => {
    const engine = new AlertEngine();
    const alert = makeAlert('BTC', { kind: 'crossing_up', level: 100.0 }, 'once', T0);
    engine.saveAlert(alert, undefined, T0);

    // Identical detection matches across spellings on Binance, not across exchanges.
    expect(
      engine.findIdentical(makeAlert('BTC/USDT', { kind: 'crossing_up', level: 100.0 })),
    ).toBeDefined();
    expect(
      engine.findIdentical(makeAlert('btcusdt', { kind: 'crossing_up', level: 100.0 })),
    ).toBeDefined();
    const bybitTwin = hydratePriceAlert({
      id: nextTestId('pa'),
      market: { source: 'bybit', symbol: 'BTCUSDT' },
      symbol: 'BTC',
      condition: { kind: 'crossing_up', level: 100.0 },
      createdAt: T0,
      updatedAt: T0,
    });
    expect(engine.findIdentical(bybitTwin)).toBeUndefined();

    // Quotes using different Binance spellings arm and trigger the `BTC` alert.
    expect(engine.process(makeQuote('btcusdt', 90.0, T0 + 1_000, 'q1'))).toEqual([]);
    const fired = engine.process(makeQuote('BTC/USDT', 105.0, T0 + 2_000, 'q2'));
    expect(fired).toHaveLength(1);
    expect(fired[0]?.alertId).toBe(alert.id);

    // Pure `evaluate` market filter also matches across spellings.
    const fresh = makeAlert('BTC', { kind: 'crossing_up', level: 100.0 }, 'once', T0);
    const evalRes = evaluate([fresh], 90, 105, T0 + 3_000, {
      market: { source: 'binance', symbol: 'BTC/USDT' },
    });
    expect(evalRes.fired.map((f) => f.alertId)).toEqual([fresh.id]);
  });
});

// MARK: Property tests (fast-check)

const positivePriceArb = fc.integer({ min: 1, max: 2_000 }).map((n) => n / 10);

const conditionArb: fc.Arbitrary<PriceAlertCondition> = fc.oneof(
  positivePriceArb.map((level) => ({ kind: 'crossing_up' as const, level })),
  positivePriceArb.map((level) => ({ kind: 'crossing_down' as const, level })),
  positivePriceArb.map((level) => ({ kind: 'crossing' as const, level })),
  fc
    .tuple(fc.integer({ min: 1, max: 200 }), positivePriceArb)
    .map(([percent, reference]) => risesBy(percent, reference)),
  fc
    .tuple(fc.integer({ min: 1, max: 99 }), positivePriceArb)
    .map(([percent, reference]) => fallsBy(percent, reference)),
);

/**
 * The steps of `path` that cross the level, written from the definition rather than the engine's
 * armed flag: a step from strictly the far side to the level or past it. The first price only
 * sets the side. A cross always starts strictly on the far side, where the engine has re-armed,
 * so a repeating alert fires on exactly these steps and a once alert on the first of them.
 */
function crossingSteps(condition: PriceAlertCondition, path: readonly number[]): number[] {
  const { level } = condition;
  const up = (from: number, to: number): boolean => from < level && to >= level;
  const down = (from: number, to: number): boolean => from > level && to <= level;
  const steps: number[] = [];
  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1] as number;
    const to = path[i] as number;
    const crossed =
      condition.kind === 'crossing'
        ? up(from, to) || down(from, to)
        : condition.kind === 'crossing_up' || condition.kind === 'rises_by'
          ? up(from, to)
          : down(from, to);
    if (crossed) steps.push(i);
  }
  return steps;
}

/** Feeds `path` to `evaluate` one step at a time: the steps that fired and the alert after. */
function evaluatePath(
  alert: PriceAlert,
  path: readonly number[],
): { readonly fired: number[]; readonly last: PriceAlert | undefined } {
  let alerts = [alert];
  let previous: number | undefined;
  const fired: number[] = [];
  path.forEach((price, i) => {
    const result = evaluate(alerts, previous, price, T0 + i * 1_000);
    for (const _ of result.fired) fired.push(i);
    alerts = result.next;
    previous = price;
  });
  return { fired, last: alerts[0] };
}

/** Feeds `path` to an `AlertEngine` as quotes, as the server runner will: the steps that fired. */
function enginePath(alert: PriceAlert, path: readonly number[]): number[] {
  const engine = new AlertEngine();
  engine.saveAlert(alert, undefined, T0);
  const fired: number[] = [];
  path.forEach((price, i) => {
    const at = T0 + i * 1_000;
    for (const _ of engine.process(makeQuote('BTCUSDT', price, at, `q${i}`))) fired.push(i);
  });
  return fired;
}

/** A condition and a price path that lands on, near and across its level. */
const caseArb = conditionArb.chain((condition) =>
  fc.tuple(
    fc.constant(condition),
    fc.array(fc.oneof(positivePriceArb, fc.constant(condition.level)), {
      minLength: 1,
      maxLength: 60,
    }),
  ),
);

describe('alert engine property tests (fast-check)', () => {
  it('a once-alert fires at most once over any price path', () => {
    fc.assert(
      fc.property(caseArb, ([condition, path]) => {
        const alert = makeAlert('BTCUSDT', condition, 'once', T0);
        const first = crossingSteps(condition, path).slice(0, 1);
        const { fired, last } = evaluatePath(alert, path);
        expect(fired.length).toBeLessThanOrEqual(1);
        expect(fired).toEqual(first);
        expect(last?.state).toBe(fired.length === 1 ? 'triggered' : 'active');
        if (fired.length === 1) expect(last?.armed).toBe(false);
        expect(enginePath(alert, path)).toEqual(first);
      }),
      { numRuns: 500 },
    );
  });

  it('a repeating alert fires on every crossing and stays active', () => {
    fc.assert(
      fc.property(caseArb, ([condition, path]) => {
        const alert = makeAlert('BTCUSDT', condition, 'every_time', T0);
        const steps = crossingSteps(condition, path);
        const { fired, last } = evaluatePath(alert, path);
        expect(fired).toEqual(steps);
        expect(last?.state).toBe('active');
        expect(enginePath(alert, path)).toEqual(steps);
      }),
      { numRuns: 500 },
    );
  });
});
