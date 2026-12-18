// Ported from DegenView src/model/alert/feed.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { type AlertDomainEvent, hydratePriceAlert } from '../index.ts';
import {
  DAY_MS,
  daySections,
  LAST_SEEN_KEY,
  requiredAlertMarketKeys,
  requiredAlertMarkets,
  UnseenAlerts,
} from './index.ts';

function priceEvent(id: string, atMs: number): AlertDomainEvent {
  return {
    kind: 'price_alert_triggered',
    eventId: id,
    atMs,
  };
}

// 2024-01-17 (Wednesday) 12:00 UTC.
const NOW = 1_705_492_800_000;

describe('alert feed (feed.rs)', () => {
  it('a_first_run_treats_old_history_as_seen', () => {
    const { unseen, toSave } = UnseenAlerts.create(undefined, 1_000);
    expect(toSave).toBe(1_000);
    expect(unseen.lastSeenMs()).toBe(1_000);
    expect(LAST_SEEN_KEY).toBe('alerts.lastSeenAt');

    const { unseen: resumed, toSave: resumedSave } = UnseenAlerts.create(500, 1_000);
    expect([resumed.lastSeenMs(), resumedSave]).toEqual([500, undefined]);
  });

  it('only_events_after_the_last_look_count_and_each_counts_once', () => {
    const { unseen } = UnseenAlerts.create(1_000, 5_000);
    expect(unseen.receive(priceEvent('1', 900))).toBeUndefined();
    expect(unseen.receive(priceEvent('2', 1_000))).toBeUndefined();
    expect(unseen.count()).toBe(0);

    unseen.receive(priceEvent('3', 2_000));
    unseen.receive(priceEvent('3', 2_000));
    unseen.receive(priceEvent('4', 2_500));
    expect(unseen.count()).toBe(2);
  });

  it('opening_the_window_clears_the_count_and_moves_the_timestamp', () => {
    const { unseen } = UnseenAlerts.create(1_000, 5_000);
    unseen.receive(priceEvent('1', 2_000));
    expect(unseen.windowDidBecomeActive(3_000)).toBe(3_000);
    expect(unseen.count()).toBe(0);
    expect(unseen.windowIsActive()).toBe(true);

    // Re-activating with an older clock never moves the timestamp backwards.
    unseen.windowDidResign();
    expect(unseen.windowIsActive()).toBe(false);
    expect(unseen.windowDidBecomeActive(2_000)).toBe(3_000);
  });

  it('alerts_firing_while_the_window_is_key_are_seen_at_once', () => {
    const { unseen } = UnseenAlerts.create(1_000, 5_000);
    unseen.windowDidBecomeActive(3_000);
    expect(unseen.receive(priceEvent('9', 4_000))).toBe(4_000);
    expect(unseen.count()).toBe(0);

    // After the window resigns, new ones count again.
    unseen.windowDidResign();
    unseen.receive(priceEvent('10', 5_000));
    expect(unseen.count()).toBe(1);

    // A late-arriving older event is ignored.
    unseen.receive(priceEvent('11', 3_500));
    expect(unseen.count()).toBe(1);
  });

  it('items_group_under_today_yesterday_and_dated_headings', () => {
    const items: readonly (readonly [string, number])[] = [
      ['older', NOW - 3 * DAY_MS],
      ['today-early', NOW - 2 * 3_600_000],
      ['yesterday', NOW - DAY_MS],
      ['today-late', NOW - 1_000],
      ['last-year', NOW - 400 * DAY_MS],
    ];
    const sections = daySections(items, (item) => item[1], NOW, 0);
    expect(sections.map((s) => s.title)).toEqual([
      'Today',
      'Yesterday',
      'Sunday, January 14',
      'Tuesday, December 13, 2022',
    ]);
    expect(sections[0]?.items.map((item) => item[0])).toEqual(['today-late', 'today-early']);
  });

  it('days_follow_the_viewers_time_zone', () => {
    // 23:30 UTC on Jan 16 is already Jan 17 in UTC+2.
    const late = NOW - 12 * 3_600_000 - 1_800_000;
    expect(daySections([late], (ms) => ms, NOW, 0)[0]?.title).toBe('Yesterday');
    expect(daySections([late], (ms) => ms, NOW, 2 * 3_600)[0]?.title).toBe('Today');
    expect(daySections([late], (ms) => ms, NOW, -5 * 3_600)[0]?.title).toBe('Yesterday');
  });

  it('empty_input_has_no_sections_and_days_before_the_epoch_work', () => {
    expect(daySections<number>([], (ms) => ms, NOW, 0)).toEqual([]);
    const sections = daySections([-1_000], (ms) => ms, 0, 0);
    expect(sections[0]?.title).toBe('Yesterday');
    expect(sections[0]?.dayStartMs).toBe(-DAY_MS);
  });

  it('requiredAlertMarkets deduplicates aliases and ignores paused, triggered and muted alerts', () => {
    const alerts = [
      hydratePriceAlert({
        id: 'a0',
        market: { source: 'binance', symbol: 'BTC' },
        symbol: 'BTC',
        condition: { kind: 'crossing_up', level: 110 },
        state: 'active',
      }),
      hydratePriceAlert({
        id: 'a1',
        market: { source: 'binance', symbol: 'btcusdt' },
        symbol: 'BTC',
        condition: { kind: 'crossing_up', level: 100 },
        state: 'active',
      }),
      hydratePriceAlert({
        id: 'a2',
        market: { source: 'binance', symbol: 'BTC/USDT' },
        symbol: 'BTC',
        condition: { kind: 'crossing_down', level: 80 },
        state: 'active',
      }),
      hydratePriceAlert({
        id: 'a3',
        market: { source: 'coinbase', symbol: 'ETH-USD' },
        symbol: 'ETH',
        condition: { kind: 'crossing', level: 3000 },
        state: 'paused',
      }),
      hydratePriceAlert({
        id: 'a4',
        market: { source: 'kraken', symbol: 'SOL/USD' },
        symbol: 'SOL',
        condition: { kind: 'crossing_up', level: 200 },
        state: 'triggered',
      }),
      hydratePriceAlert({
        id: 'a5',
        market: { source: 'bybit', symbol: 'BTCUSDT' },
        symbol: 'BTC',
        condition: { kind: 'crossing_up', level: 100 },
        state: 'active',
      }),
    ];

    expect(requiredAlertMarkets(alerts)).toEqual([
      { source: 'binance', symbol: 'BTC' },
      { source: 'bybit', symbol: 'BTCUSDT' },
    ]);
    expect([...requiredAlertMarketKeys(alerts)]).toEqual(['BINANCE:BTCUSDT', 'BYBIT:BTCUSDT']);
    expect(requiredAlertMarkets(alerts, new Set(['a5']))).toEqual([
      { source: 'binance', symbol: 'BTC' },
    ]);
  });
});
