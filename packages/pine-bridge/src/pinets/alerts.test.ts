// Ported from DegenView src/pine/builtins/alert/mod.rs (GPL-3.0-only).
// Its `interval_labels_follow_trading_views_names` test is ported literally; the rest are ours.

import { type ScannedAlertSite, scan } from '@md/pine-lang/scan';
import type { Candle } from '@md/protocol/base';
import { PineAlertEvent, type SymbolInfo } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import {
  type AlertInput,
  type AlertState,
  createAlertState,
  intervalLabel,
  type PineTsAlert,
  startOver,
  takeAlerts,
} from './alerts.ts';
import {
  BAR_SECONDS,
  degenViewRun,
  fixtureSource,
  recordedSteps,
  SPIKE_SYMBOL,
} from './test/alerts/fixtures.ts';

const sites = scan(fixtureSource('logs-and-alerts')).alertSites;

describe("§4.f's worked example (logs-and-alerts.json)", () => {
  // The dump's steps are fresh PineTS runs, so each is read as a full run (a new context: cursor
  // 0); the first is a rebuild, the others full runs in place of incremental updates (the ledger
  // stays). `tick 2 again` changed nothing: the engine does not run it.
  const emits: Readonly<Record<string, readonly number[] | 'no run'>> = {
    history: [],
    'tick 1': [150],
    'tick 2': [150],
    'tick 2 again': 'no run',
    'tick 3': [150],
    close: [150],
    'next bar': [],
  };
  const state = createAlertState();
  const handed = recordedSteps('logs-and-alerts').map((step) => {
    const emit = emits[step.label];
    if (emit === undefined) throw new Error(`no emit set for ${step.label}`);
    if (emit === 'no run') return { label: step.label, events: [] };
    startOver(state, step.label === 'history');
    const events = takeAlerts(state, {
      alerts: step.alerts,
      emit: new Set(emit),
      sites,
      bars: step.bars,
      barSeconds: BAR_SECONDS,
      symbol: SPIKE_SYMBOL,
      nowMs: step.nowMs,
    });
    return { label: step.label, events };
  });

  it('reads the four sites of the scanner', () => {
    expect(sites.map((site) => site.pinetsId)).toEqual([
      'alertcondition_0',
      'alert_0',
      'alert_1',
      'alert_2',
    ]);
  });

  it('hands over the events of the table, step by step', () => {
    const table = handed.map(({ label, events }) => ({
      label,
      events: events.map(({ site, message, frequency, isConfirmed }) => ({
        site,
        message,
        frequency,
        isConfirmed,
      })),
    }));
    expect(table).toEqual([
      { label: 'history', events: [] },
      {
        label: 'tick 1',
        events: [
          { site: 1, message: 'Close is 108.99', frequency: 'all', isConfirmed: false },
          { site: 2, message: 'A new bar', frequency: 'once_per_bar', isConfirmed: false },
        ],
      },
      {
        label: 'tick 2',
        events: [{ site: 1, message: 'Close is 108.34', frequency: 'all', isConfirmed: false }],
      },
      { label: 'tick 2 again', events: [] },
      {
        label: 'tick 3',
        events: [{ site: 1, message: 'Close is 107.68', frequency: 'all', isConfirmed: false }],
      },
      {
        label: 'close',
        events: [
          { site: 1, message: 'Close is 107.68', frequency: 'all', isConfirmed: true },
          {
            site: 3,
            message: 'The bar closed',
            frequency: 'once_per_bar_close',
            isConfirmed: true,
          },
        ],
      },
      { label: 'next bar', events: [] },
    ]);
  });

  it("matches DegenView's six events but for the site numbers and ids", () => {
    const events = handed.flatMap((step) => step.events);
    const degenView = degenViewRun('logs-and-alerts').alerts;
    const strip = ({ id: _id, site: _site, ...rest }: PineAlertEvent) => rest;
    expect(events.map(strip)).toEqual(degenView.map(strip));
    // DegenView's sites were its own call-site keys; ours index the scanner's sites.
    expect(degenView.map((event) => event.site)).toEqual([9, 10, 9, 9, 9, 11]);
    expect(events.map((event) => event.site)).toEqual([1, 2, 1, 1, 1, 3]);
    expect(events.map((event) => event.id)).toEqual([0, 1, 2, 3, 4, 5]);
    for (const event of events) expect(PineAlertEvent.parse(event)).toEqual(event);
  });
});

// MARK: The rules one by one

const SYMBOL: SymbolInfo = {
  ticker: 'ETHUSDT',
  tickerId: 'BYBIT:ETHUSDT',
  currency: 'USDT',
  kind: 'crypto',
  baseCurrency: 'ETH',
  chart: 'standard',
};

const BARS: readonly Candle[] = [
  { openTime: 0, closeTime: 59_999, open: 10, high: 12, low: 9, close: 11, volume: 100 },
  { openTime: 60_000, closeTime: 119_999, open: 11, high: 13.5, low: 10.25, close: 13, volume: 7 },
];

/** The scanner's sites of a script with one of each call. */
const SITES: readonly ScannedAlertSite[] = scan(
  [
    '//@version=6',
    'indicator("Sites")',
    'alertcondition(close > open, "Up", "Up on {{ticker}}")',
    'alert("every", alert.freq_all)',
    'alert("once")',
    'alert("at close", alert.freq_once_per_bar_close)',
    'alertcondition(close < open, "Down")',
  ].join('\n'),
).alertSites;

function event(id: string, bar: number, extra: Partial<PineTsAlert> = {}): PineTsAlert {
  const type = id.startsWith('alertcondition') ? 'alertcondition' : 'alert';
  return { type, id, message: id, bar_index: bar, time: BARS[bar]?.openTime ?? 0, ...extra };
}

function take(
  state: AlertState,
  alerts: readonly PineTsAlert[],
  overrides: Partial<AlertInput> = {},
) {
  return takeAlerts(state, {
    alerts,
    emit: new Set([1]),
    sites: SITES,
    bars: BARS,
    barSeconds: 60,
    symbol: SYMBOL,
    nowMs: 90_000,
    ...overrides,
  });
}

describe('takeAlerts', () => {
  it('numbers sites as the scanner lists them', () => {
    expect(SITES.map((site) => site.pinetsId)).toEqual([
      'alertcondition_0',
      'alert_0',
      'alert_1',
      'alert_2',
      'alertcondition_1',
    ]);
  });

  it('builds the whole event', () => {
    const [only] = take(createAlertState(), [
      event('alert_0', 1, { message: 'every', freq: 'all', time: 61_000 }),
    ]);
    expect(only).toEqual({
      id: 0,
      site: 1,
      bar: 1,
      // The bar's open time, not the time PineTS recorded.
      time: 60_000,
      message: 'every',
      frequency: 'all',
      isRealtime: true,
      isConfirmed: false,
    });
  });

  it('keeps only the events of bars the update ran as realtime', () => {
    const alerts = [event('alert_0', 0, { freq: 'all' }), event('alert_0', 1, { freq: 'all' })];
    expect(take(createAlertState(), alerts).map((e) => e.bar)).toEqual([1]);
    const both = take(createAlertState(), alerts, { emit: new Set([0, 1]) });
    expect(both.map((e) => e.bar)).toEqual([0, 1]);
    expect(take(createAlertState(), alerts, { emit: new Set() })).toEqual([]);
  });

  it('drops an event that names no site, and gives it no id', () => {
    const state = createAlertState();
    const events = take(state, [
      event('alert_9', 1, { freq: 'all' }),
      event('alertcondition_7', 1),
      event('alert_0', 1, { freq: 'all' }),
    ]);
    expect(events.map((e) => [e.id, e.site])).toEqual([[0, 1]]);
  });

  it('drops an event on a bar the run did not cover', () => {
    const events = take(createAlertState(), [event('alert_0', 2, { freq: 'all' })], {
      emit: new Set([2]),
    });
    expect(events).toEqual([]);
  });

  it("takes an alert()'s frequency from its freq, once_per_bar when it has none it knows", () => {
    const state = createAlertState();
    const alerts = [
      event('alert_0', 1, { freq: 'all' }),
      event('alert_1', 1),
      event('alert_2', 1, { freq: 'once_per_bar_close' }),
      event('alert_0', 1, { freq: 'every_tick' }),
      event('alertcondition_0', 1, { freq: 'once_per_bar' }),
    ];
    expect(take(state, alerts).map((e) => e.frequency)).toEqual([
      'all',
      'once_per_bar',
      'once_per_bar_close',
      'once_per_bar',
      'all',
    ]);
  });

  it('gives ids from a counter that a new context or a rebuild never resets', () => {
    const state = createAlertState();
    const alerts = [event('alert_0', 1, { freq: 'all' }), event('alert_0', 1, { freq: 'all' })];
    expect(take(state, alerts).map((e) => e.id)).toEqual([0, 1]);
    startOver(state, false);
    expect(take(state, alerts).map((e) => e.id)).toEqual([2, 3]);
    startOver(state, true);
    expect(take(state, alerts).map((e) => e.id)).toEqual([4, 5]);
  });
});

describe('the cursor', () => {
  it('never hands over an event before it again', () => {
    const state = createAlertState();
    const first = [event('alert_0', 1, { freq: 'all', message: 'one' })];
    expect(take(state, first).map((e) => e.message)).toEqual(['one']);
    expect(state.cursor).toBe(1);
    // `updateTail` appends to the same `ctx.alerts`.
    const grown = [...first, event('alert_0', 1, { freq: 'all', message: 'two' })];
    expect(take(state, grown).map((e) => e.message)).toEqual(['two']);
    expect(take(state, grown)).toEqual([]);
    expect(state.cursor).toBe(2);
  });

  it('moves past the events it drops as well', () => {
    const state = createAlertState();
    const alerts = [event('alert_0', 0, { freq: 'all' }), event('alert_9', 1)];
    expect(take(state, alerts)).toEqual([]);
    expect(state.cursor).toBe(2);
    expect(take(state, alerts, { emit: new Set([0]) })).toEqual([]);
  });

  it('goes back to 0 for a new context', () => {
    const state = createAlertState();
    const alerts = [event('alert_0', 1, { freq: 'all', message: 'again' })];
    take(state, alerts);
    startOver(state, false);
    expect(state.cursor).toBe(0);
    expect(take(state, alerts).map((e) => e.message)).toEqual(['again']);
    take(state, alerts);
    startOver(state, true);
    expect(state.cursor).toBe(0);
    expect(take(state, alerts).map((e) => e.message)).toEqual(['again']);
  });
});

describe('the ledger', () => {
  it('hands a once_per_bar event over once per bar, across contexts', () => {
    const state = createAlertState();
    const once = [event('alert_1', 1)];
    expect(take(state, once)).toHaveLength(1);
    startOver(state, false);
    expect(take(state, once)).toEqual([]);
    // Within one context too: a second event of the site on the bar.
    const fresh = createAlertState();
    expect(take(fresh, [event('alert_1', 1), event('alert_1', 1)])).toHaveLength(1);
  });

  it('hands a once_per_bar_close event over once per bar', () => {
    const state = createAlertState();
    const atClose = [event('alert_2', 1, { freq: 'once_per_bar_close' })];
    expect(take(state, atClose, { nowMs: 120_000 })).toHaveLength(1);
    startOver(state, false);
    expect(take(state, atClose, { nowMs: 120_000 })).toEqual([]);
  });

  it('never deduplicates an all event', () => {
    const state = createAlertState();
    const every = [event('alert_0', 1, { freq: 'all' }), event('alert_0', 1, { freq: 'all' })];
    expect(take(state, every)).toHaveLength(2);
    startOver(state, false);
    expect(take(state, every)).toHaveLength(2);
    const conditions = [event('alertcondition_0', 1), event('alertcondition_0', 1)];
    startOver(state, false);
    expect(take(state, conditions)).toHaveLength(2);
    startOver(state, false);
    expect(take(state, conditions)).toHaveLength(2);
  });

  it('keys an event by its site, its bar and its frequency', () => {
    const state = createAlertState();
    const events = take(
      state,
      [
        event('alert_1', 1),
        event('alert_0', 1, { freq: 'once_per_bar' }),
        event('alert_1', 1, { freq: 'once_per_bar_close' }),
        event('alert_1', 0),
        event('alert_1', 1),
      ],
      { emit: new Set([0, 1]) },
    );
    expect(events.map((e) => [e.site, e.bar, e.frequency])).toEqual([
      [2, 1, 'once_per_bar'],
      [1, 1, 'once_per_bar'],
      [2, 1, 'once_per_bar_close'],
      [2, 0, 'once_per_bar'],
    ]);
    expect([...state.ledger]).toEqual([
      '2|60000|once_per_bar',
      '1|60000|once_per_bar',
      '2|60000|once_per_bar_close',
      '2|0|once_per_bar',
    ]);
  });

  it('is cleared by a rebuild only', () => {
    const state = createAlertState();
    const once = [event('alert_1', 1)];
    take(state, once);
    startOver(state, false);
    expect(state.ledger.size).toBe(1);
    startOver(state, true);
    expect(state.ledger.size).toBe(0);
    expect(take(state, once)).toHaveLength(1);
  });
});

describe('messages', () => {
  it("passes an alert()'s message through as PineTS made it", () => {
    const [only] = take(createAlertState(), [
      event('alert_0', 1, { freq: 'all', message: 'Close {{close}}' }),
    ]);
    expect(only?.message).toBe('Close {{close}}');
    const [none] = take(createAlertState(), [
      { type: 'alert', id: 'alert_0', freq: 'all', bar_index: 1, time: 60_000 },
    ]);
    expect(none?.message).toBe('');
  });

  it("renders an alertcondition()'s message with the bar's placeholders", () => {
    const template = [
      '{{ticker}}',
      '{{exchange}}',
      '{{interval}}',
      '{{open}}',
      '{{high}}',
      '{{low}}',
      '{{close}}',
      '{{volume}}',
      '{{time}}',
      '{{timenow}}',
      '{{plot_0}}',
    ].join(' ');
    const [only] = take(createAlertState(), [
      event('alertcondition_0', 1, { title: 'Up', message: template }),
    ]);
    expect(only?.message).toBe(
      'ETHUSDT BYBIT 1 11 13.5 10.25 13 7 1970-01-01T00:01:00Z 1970-01-01T00:01:30Z {{plot_0}}',
    );
  });

  it('upper-cases the exchange of the ticker id', () => {
    const symbol: SymbolInfo = { ...SYMBOL, tickerId: 'bybit:ETHUSDT' };
    const [only] = take(
      createAlertState(),
      [event('alertcondition_0', 1, { message: '{{exchange}}' })],
      { symbol },
    );
    expect(only?.message).toBe('BYBIT');
  });

  it('falls back to the title when the message is empty or missing', () => {
    const state = createAlertState();
    const events = take(state, [
      event('alertcondition_1', 1, { title: 'Down on {{ticker}}', message: '' }),
      { type: 'alertcondition', id: 'alertcondition_1', title: 'Down', bar_index: 1, time: 0 },
      { type: 'alertcondition', id: 'alertcondition_1', message: '', bar_index: 1, time: 0 },
    ]);
    expect(events.map((e) => e.message)).toEqual(['Down on ETHUSDT', 'Down', '']);
  });

  it('leaves {{interval}} as written without a bar length, or under a minute', () => {
    const condition = [event('alertcondition_0', 1, { message: 'on {{interval}}' })];
    expect(take(createAlertState(), condition, { barSeconds: null })[0]?.message).toBe(
      'on {{interval}}',
    );
    expect(take(createAlertState(), condition, { barSeconds: 30 })[0]?.message).toBe(
      'on {{interval}}',
    );
    expect(take(createAlertState(), condition, { barSeconds: 14_400 })[0]?.message).toBe('on 240');
  });
});

describe('isConfirmed', () => {
  it("is the bar's close time at or before nowMs", () => {
    const alerts = [event('alert_0', 1, { freq: 'all' })];
    const confirmed = (nowMs: number) =>
      take(createAlertState(), alerts, { nowMs })[0]?.isConfirmed;
    expect(confirmed(119_998)).toBe(false);
    expect(confirmed(119_999)).toBe(true);
    expect(confirmed(120_000)).toBe(true);
  });
});

describe('intervalLabel', () => {
  it('interval_labels_follow_trading_views_names', () => {
    expect(intervalLabel(60.0)).toBe('1');
    expect(intervalLabel(3600.0)).toBe('60');
    expect(intervalLabel(86_400.0)).toBe('D');
    expect(intervalLabel(7.0 * 86_400.0)).toBe('W');
    expect(intervalLabel(30.0 * 86_400.0)).toBe('M');
    expect(intervalLabel(10.0)).toBeNull();
  });

  it('covers every case of the table at its edges', () => {
    const day = 86_400;
    const cases: readonly (readonly [number, string | null])[] = [
      [59.9, null],
      [90, '1'],
      [day - 1, '1439'],
      [1.4 * day, 'D'],
      [1.5 * day, '2D'],
      [6.6 * day, 'W'],
      [27 * day, '27D'],
      [27.5 * day, 'M'],
      [31 * day, 'M'],
      [32 * day, '32D'],
      [87 * day, '87D'],
      [88 * day, '3M'],
      [93 * day, '3M'],
      [94 * day, '94D'],
      [359 * day, '359D'],
      [360 * day, '12M'],
      [370 * day, '12M'],
      [371 * day, '371D'],
    ];
    for (const [seconds, label] of cases)
      expect([seconds, intervalLabel(seconds)]).toEqual([seconds, label]);
  });
});
