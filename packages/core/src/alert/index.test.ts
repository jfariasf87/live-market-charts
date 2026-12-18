// Ported from DegenView src/model/alert/mod.rs (GPL-3.0-only).
import {
  type PriceAlertCondition,
  PriceAlertCondition as PriceAlertConditionSchema,
} from '@md/protocol/alert';
import { describe, expect, it } from 'vitest';
import { defaultAlertPersistenceSnapshot, parseAlertSnapshot } from './engine/index.ts';
import {
  type AlertDomainEvent,
  conditionCrossesAbove,
  conditionLevel,
  currencyCode,
  domainEventId,
  domainEventOccurredAtMs,
  fallsBy,
  formatAlertPrice,
  hydratePriceAlert,
  isArmedAt,
  isQuoteFresh,
  type MarketQuote,
  plainAlertPrice,
  risesBy,
} from './index.ts';

describe('alert model (mod.rs)', () => {
  it('conditions_round_trip_and_unknown_tags_survive', () => {
    const conditions: PriceAlertCondition[] = [
      { kind: 'crossing_up', level: 100.0 },
      { kind: 'crossing_down', level: 90.5 },
      { kind: 'crossing', level: 95.0 },
      risesBy(50.0, 100.0),
      fallsBy(25.0, 200.0),
    ];
    for (const condition of conditions) {
      const json = JSON.stringify(condition);
      expect(PriceAlertConditionSchema.parse(JSON.parse(json))).toEqual(condition);
    }
    // Protocol intentionally omits DegenView's `Unsupported` variant; unknown or incomplete tags
    // fail schema validation cleanly at the boundary.
    expect(PriceAlertConditionSchema.safeParse({ kind: 'touchesVwap', level: 1 }).success).toBe(
      false,
    );
    expect(PriceAlertConditionSchema.safeParse({ kind: 'rises_by', level: 1 }).success).toBe(false);
  });

  it('percent_conditions_derive_their_target', () => {
    const up = risesBy(10.0, 100.0);
    expect(Math.abs(conditionLevel(up) - 110.0)).toBeLessThan(1e-9);
    expect(conditionCrossesAbove(up)).toBe(true);
    const down = fallsBy(25.0, 80.0);
    expect(Math.abs(conditionLevel(down) - 60.0)).toBeLessThan(1e-9);
    expect(conditionCrossesAbove(down)).toBe(false);
  });

  it('armed_means_the_price_still_has_to_cross', () => {
    const above: PriceAlertCondition = { kind: 'crossing_up', level: 100.0 };
    expect(isArmedAt(above, 99.0)).toBe(true);
    expect(isArmedAt(above, 100.0)).toBe(false);

    const below: PriceAlertCondition = { kind: 'crossing_down', level: 100.0 };
    expect(isArmedAt(below, 101.0)).toBe(true);
    expect(isArmedAt(below, 100.0)).toBe(false);

    const either: PriceAlertCondition = { kind: 'crossing', level: 100.0 };
    expect(isArmedAt(either, 99.0)).toBe(true);
    expect(isArmedAt(either, 101.0)).toBe(true);
    expect(isArmedAt(either, 100.0)).toBe(false);
  });

  it('old_alert_rows_decode_with_defaults', () => {
    const alert = hydratePriceAlert({
      id: '7',
      market: { source: 'binance', symbol: 'BTCUSDT' },
      symbol: 'BTC',
      name: 'Bitcoin',
      condition: { kind: 'crossing_up', level: 70_000 },
    });
    expect(alert.id).toBe('7');
    expect(alert.armed).toBe(true);
    expect(alert.state).toBe('active');
    expect(alert.frequency).toBe('once');
    expect(alert.currency).toBe('usd');
    expect(alert.delivery.webhookIds).toEqual([]);
    expect(alert.message).toBeUndefined();
  });

  it('snapshots_round_trip_and_tolerate_missing_sections', () => {
    const snapshot = defaultAlertPersistenceSnapshot();
    snapshot.alerts.push(
      hydratePriceAlert({
        id: 'pa_1',
        market: { source: 'binance', symbol: 'btcusdt' },
        symbol: 'BTC',
        name: 'Bitcoin',
        condition: { kind: 'crossing_up', level: 1.0 },
        createdAt: 5,
        updatedAt: 5,
      }),
    );
    snapshot.revision = 3;
    const json = JSON.stringify(snapshot);
    expect(parseAlertSnapshot(JSON.parse(json))).toEqual(snapshot);

    const empty = parseAlertSnapshot(JSON.parse('{}'));
    expect(empty.settings.alertsEnabled).toBe(true);
    expect(empty.revision).toBe(0);
  });

  it('quotes_go_stale_after_their_window', () => {
    const quote = (receivedAtMs: number): MarketQuote => ({
      market: { source: 'binance', symbol: 'btcusdt' },
      symbol: 'BTC',
      name: 'Bitcoin',
      price: 1.0,
      currency: 'usd',
      sourceTimestampMs: 1_000_000,
      receivedAtMs,
      maximumAgeSecs: 30.0,
      fingerprint: 'f',
    });
    expect(isQuoteFresh(quote(1_030_000))).toBe(true);
    expect(isQuoteFresh(quote(1_030_001))).toBe(false);
  });

  it('domain_events_expose_their_id_and_time', () => {
    const price: AlertDomainEvent = {
      kind: 'price_alert_triggered',
      eventId: '4',
      atMs: 9,
    };
    expect([domainEventId(price), domainEventOccurredAtMs(price)]).toEqual(['4', 9]);
  });

  it('prices_read_naturally_at_every_magnitude', () => {
    expect(formatAlertPrice('usd', 67_432.19)).toBe('$67,432.19');
    expect(formatAlertPrice('usd', 67_432.199)).toBe('$67,432.20');
    expect(formatAlertPrice('usd', 1.234_567)).toBe('$1.2346');
    expect(formatAlertPrice('usd', 1.5)).toBe('$1.50');
    expect(formatAlertPrice('usd', 0.000_002_78)).toBe('$0.00000278');
    expect(formatAlertPrice('usd', 0.0)).toBe('$0.00');
    expect(formatAlertPrice('usd', 1_234_567.0)).toBe('$1,234,567.00');
    expect(formatAlertPrice('usd', -12.5)).toBe('-$12.50');
  });

  it('plain_prices_parse_back', () => {
    expect(plainAlertPrice('usd', 67_432.19)).toBe('67432.19');
    expect(plainAlertPrice('usd', 0.000_002_78)).toBe('0.00000278');
    expect(plainAlertPrice('jpy', 10_234.6)).toBe('10235');
    expect(plainAlertPrice('usd', -3.5)).toBe('-3.50');
    for (const value of [67_432.19, 1.2346, 0.000_002_78]) {
      const text = plainAlertPrice('usd', value);
      expect(Math.abs(Number(text) - value)).toBeLessThan(value * 1e-3);
    }
  });

  it('yen_has_no_fraction_from_one_up_and_other_symbols_prefix', () => {
    expect(formatAlertPrice('jpy', 10_234.6)).toBe('¥10,235');
    expect(formatAlertPrice('jpy', 0.5)).toBe('¥0.5');
    expect(formatAlertPrice('eur', 2.0)).toBe('€2.00');
    expect(formatAlertPrice('gbp', 3.14161)).toBe('£3.1416');
    expect(formatAlertPrice('chf', 1_000.0)).toBe('CHF 1,000.00');
    expect(currencyCode('usd')).toBe('USD');
  });

  it("rounds an exact tie to the even digit, as Rust's {:.N} does", () => {
    // `toFixed` alone would write $1,000.13, $1.0313 and ¥10,235.
    expect(formatAlertPrice('usd', 1_000.125)).toBe('$1,000.12');
    expect(formatAlertPrice('usd', 1.031_25)).toBe('$1.0312');
    expect(formatAlertPrice('usd', 1_000.375)).toBe('$1,000.38');
    expect(formatAlertPrice('jpy', 10_234.5)).toBe('¥10,234');
    expect(plainAlertPrice('usd', 1_000.125)).toBe('1000.12');
  });
});
