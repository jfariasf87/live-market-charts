// Ported from DegenView src/pine/builtins/alert/frequency.rs, src/store/pine.rs and the Pine part
// of src/host/alert/mod.rs (GPL-3.0-only).
// Which events a Pine alert notifies, the keys that admit a once-per-bar event once, and the
// firing it hands the sink.
import { MAX_ALERT_MESSAGE_CHARS, type PineAlert } from '@md/protocol/alert';
import { ALERT_FREQUENCIES, type PineAlertEvent } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { MemoryAlertEventRepository } from '../../contracts/testing/alert-events.ts';
import { MemoryAlertRepository } from '../../contracts/testing/documents.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { createAlertSink } from '../events/sink.ts';
import { admission, firingOf, PINE_FREQUENCY_NAMES, pineAlertTitle } from './firing.ts';

const ALERT: PineAlert = {
  id: '7',
  revision: 2,
  scriptName: 'RSI Cross',
  source: '//@version=6\nindicator("S")\nalert("x")',
  inputs: {},
  market: { source: 'binance', symbol: 'BTCUSDT' },
  timeframe: '1h',
  delivery: { push: false, webhookIds: [] },
  state: 'active',
  createdAt: 0,
  updatedAt: 0,
};

function event(overrides: Partial<PineAlertEvent> = {}): PineAlertEvent {
  return {
    id: 1,
    site: 3,
    bar: 4,
    time: 1_000,
    message: 'crossed',
    frequency: 'once_per_bar',
    isRealtime: true,
    isConfirmed: false,
    ...overrides,
  };
}

describe('alert frequencies', () => {
  it('round_trips', () => {
    expect(ALERT_FREQUENCIES.map((frequency) => PINE_FREQUENCY_NAMES[frequency])).toEqual([
      'alert.freq_all',
      'alert.freq_once_per_bar',
      'alert.freq_once_per_bar_close',
    ]);
    expect(new Set(Object.values(PINE_FREQUENCY_NAMES)).size).toBe(ALERT_FREQUENCIES.length);
  });

  it('keys a once-per-bar event by alert, call site, bar and frequency, and an alert.freq_all one not at all (pine_alert_dedupe_key)', () => {
    expect(admission(ALERT, event())).toEqual({
      admitted: true,
      dedupeKey: '7|3|1000|alert.freq_once_per_bar',
    });
    expect(admission(ALERT, event({ frequency: 'once_per_bar_close', isConfirmed: true }))).toEqual(
      { admitted: true, dedupeKey: '7|3|1000|alert.freq_once_per_bar_close' },
    );
    expect(admission(ALERT, event({ frequency: 'all' }))).toEqual({ admitted: true });
    expect(admission({ ...ALERT, frequency: 'once' }, event({ frequency: 'all' }))).toEqual({
      admitted: true,
    });
  });

  it('never notifies a historical execution (dispatch_pine)', () => {
    expect(admission(ALERT, event({ isRealtime: false })).admitted).toBe(false);
    expect(
      admission({ ...ALERT, frequency: 'once_per_bar' }, event({ isRealtime: false })).admitted,
    ).toBe(false);
  });

  it('caps every call at one event per bar for the whole alert', () => {
    const capped = { ...ALERT, frequency: 'once_per_bar' as const };
    const first = admission(capped, event({ site: 3, frequency: 'all' }));
    const second = admission(capped, event({ site: 9, frequency: 'once_per_bar' }));
    expect(first).toEqual({ admitted: true, dedupeKey: '7|alert|1000|alert.freq_once_per_bar' });
    expect(second).toEqual(first);
    expect(admission(capped, event({ time: 2_000 }))).not.toEqual(first);
  });

  it('caps every call at the bar closing execution, once', () => {
    const capped = { ...ALERT, frequency: 'once_per_bar_close' as const };
    expect(admission(capped, event({ frequency: 'all' })).admitted).toBe(false);
    expect(admission(capped, event({ frequency: 'all', isConfirmed: true }))).toEqual({
      admitted: true,
      dedupeKey: '7|alert|1000|alert.freq_once_per_bar_close',
    });
  });
});

describe('the firing', () => {
  it('carries what the script raised, on the alert as firing leaves it', () => {
    const firing = firingOf(ALERT, event(), 5_000, '7|3|1000|alert.freq_once_per_bar');
    expect(firing).toEqual({
      kind: 'pine',
      alert: { ...ALERT, revision: undefined, lastTriggeredAt: 5_000 },
      basedOn: 2,
      event: {
        kind: 'pine',
        at: 5_000,
        origin: 'live',
        title: 'RSI Cross · BTCUSDT · 1h',
        message: 'crossed',
        alertId: '7',
        market: ALERT.market,
        timeframe: '1h',
        scriptName: 'RSI Cross',
        barTime: 1_000,
      },
      dedupeKey: '7|3|1000|alert.freq_once_per_bar',
    });
    expect('revision' in firing.alert).toBe(false);
    expect('dedupeKey' in firingOf(ALERT, event(), 5_000, undefined)).toBe(false);
  });

  it('spends a once alert, and clips a message longer than an event holds', () => {
    const once = firingOf({ ...ALERT, frequency: 'once' }, event(), 5_000, undefined);
    expect(once.alert.state).toBe('triggered');
    const long = firingOf(ALERT, event({ message: 'x'.repeat(70_000) }), 5_000, undefined);
    expect(long.event.message.length).toBe(MAX_ALERT_MESSAGE_CHARS * 4);
    expect(pineAlertTitle(ALERT)).toBe('RSI Cross · BTCUSDT · 1h');
  });

  it('pine_event_claims_dedupe_stable_keys_but_not_frequency_all', () => {
    const alerts = new MemoryAlertRepository();
    const events = new MemoryAlertEventRepository(alerts);
    const sink = createAlertSink({ alertEvents: events, logger: new RecordingLogger() });
    const { id: _id, revision: _revision, ...draft } = ALERT;
    const inserted = alerts.pine.insert(draft);
    if (!inserted.ok) throw new Error('insert');
    let held: PineAlert = inserted.value;
    const fire = (raised: PineAlertEvent, at: number) => {
      const admitted = admission(held, raised);
      if (!admitted.admitted) throw new Error('refused');
      const written = sink.fire(firingOf(held, raised, at, admitted.dedupeKey));
      if (!written.ok) throw new Error(written.error.code);
      if (written.value.recorded) {
        held = { ...held, lastTriggeredAt: at, revision: written.value.revision };
        return written.value.event.id;
      }
      return undefined;
    };
    const first = fire(event(), 2_000);
    expect(first).toBeDefined();
    expect(fire(event(), 2_001)).toBeUndefined();
    const allA = fire(event({ frequency: 'all' }), 2_002);
    const allB = fire(event({ frequency: 'all' }), 2_003);
    expect(allA).toBeDefined();
    expect(allB).toBeDefined();
    expect(new Set([first, allA, allB]).size).toBe(3);
  });
});
