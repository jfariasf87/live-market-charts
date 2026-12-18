import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  CHART_TYPE_GROUP,
  CHART_TYPE_SETTINGS_KEY,
  CHART_TYPES,
  ChartStyle,
} from '../layout/index.ts';
import {
  AlertDelivery,
  AlertEvent,
  AlertEventPage,
  AlertEventQuery,
  AlertEventsSeen,
  AlertStateChange,
  AlertUnseen,
  CONSTRUCTED_CHART_TYPES,
  type ConstructedChartType,
  DEFAULT_PRICE_ALERT_MESSAGE,
  MAX_ALERT_WEBHOOKS,
  PineAlert,
  PineAlertConstruction,
  PineAlertCreate,
  PineAlertList,
  PriceAlert,
  PriceAlertCondition,
  PriceAlertCreate,
  PriceAlertList,
  PriceAlertUpdate,
  PushOutcome,
} from './index.ts';

function roundTrip<T extends z.ZodType>(schema: T, value: z.output<T>): void {
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
}

/** Refused, with an issue at `path`: the refinement under test fired, not some other check. */
function refused(schema: z.ZodType, value: unknown, path: (string | number)[]): void {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(path);
}

const T0 = 1_763_700_000_000;
const btc = { source: 'binance', symbol: 'BTCUSDT' } as const;

const conditions = {
  crossing_up: { kind: 'crossing_up', level: 100_000 },
  crossing_down: { kind: 'crossing_down', level: 90_000 },
  crossing: { kind: 'crossing', level: 95_000 },
  rises_by: { kind: 'rises_by', percent: 5, reference: 96_000, level: 100_800 },
  falls_by: { kind: 'falls_by', percent: 10, reference: 96_000, level: 86_400 },
} as const satisfies Record<PriceAlertCondition['kind'], PriceAlertCondition>;

const priceAlert: PriceAlert = {
  id: 'pa_3',
  revision: 2,
  market: btc,
  symbol: 'BTC',
  name: 'Bitcoin',
  condition: conditions.crossing_up,
  currency: 'usd',
  frequency: 'once',
  note: 'Take profit',
  message: '{"text":"{{ticker}} crossed {{close}} at {{time}}"}',
  delivery: { push: true, webhookIds: ['wh_discord', 'wh_bot'] },
  state: 'active',
  armed: true,
  createdAt: T0 - 3_600_000,
  updatedAt: T0,
};

const pineAlert: PineAlert = {
  id: 'pn_1',
  revision: 0,
  scriptName: 'RSI Cross',
  script: { kind: 'library', id: 'sc_rsi' },
  source:
    '//@version=6\nindicator("RSI Cross")\nalertcondition(ta.crossover(ta.rsi(close, 14), 70), "RSI > 70")',
  inputs: {
    length: { kind: 'int', value: 14 },
    src: { kind: 'source', value: 'close' },
    lineColor: { kind: 'color', value: 0x2962ffff },
  },
  market: { source: 'coinbase', symbol: 'ETH-USD' },
  timeframe: '1h',
  frequency: 'once_per_bar_close',
  delivery: { push: false, webhookIds: [] },
  state: 'active',
  createdAt: T0,
  updatedAt: T0,
};

const events = {
  price: {
    kind: 'price',
    id: 'ev_9',
    at: T0,
    origin: 'live',
    title: 'BTC price alert',
    message: '{"text":"BTCUSDT crossed 100012.5 at 2025-11-21T05:00:00Z"}',
    push: { state: 'delivered', attempts: 1, devices: 2, lastAttemptAt: T0 + 300 },
    webhooks: [
      { endpointId: 'wh_discord', state: 'delivered', statusCode: 204 },
      { endpointId: 'wh_bot', state: 'failed', error: 'timeout' },
    ],
    alertId: 'pa_3',
    market: btc,
    symbol: 'BTC',
    condition: conditions.crossing_up,
    observedPrice: 100_012.5,
    currency: 'usd',
    candle: {
      openTime: T0 - 60_000,
      open: 99_950,
      high: 100_020,
      low: 99_940,
      close: 100_012.5,
      volume: 31.4,
      timeframe: '1m',
    },
  },
  pine: {
    kind: 'pine',
    id: 'ev_10',
    at: T0 + 3_600_000,
    origin: 'catch_up',
    title: 'RSI Cross · ETH-USD · 1h',
    message: 'RSI > 70',
    webhooks: [],
    alertId: 'pn_1',
    market: { source: 'coinbase', symbol: 'ETH-USD' },
    timeframe: '1h',
    scriptName: 'RSI Cross',
    barTime: T0,
  },
} as const satisfies Record<AlertEvent['kind'], AlertEvent>;

describe('alert', () => {
  it('round-trips a price alert with every condition', () => {
    expect(Object.keys(conditions).sort()).toEqual(
      PriceAlertCondition.options.map((option) => option.shape.kind.value).sort(),
    );
    for (const condition of Object.values(conditions)) {
      roundTrip(PriceAlert, { ...priceAlert, condition });
    }
    roundTrip(PriceAlertList, {
      alerts: [priceAlert, { ...priceAlert, id: 'pa_4', state: 'triggered' }],
    });
    expect(DEFAULT_PRICE_ALERT_MESSAGE).toBe('{{ticker}} alert: {{close}}');
  });

  it('round-trips the price alert write bodies', () => {
    const { id, revision, state, armed, createdAt, updatedAt, ...fields } = priceAlert;
    roundTrip(PriceAlertCreate, fields);
    roundTrip(PriceAlertUpdate, { revision, ...fields, frequency: 'every_time' });
    roundTrip(AlertStateChange, { revision, state: 'paused' });
  });

  it('refuses a level that is not a positive price', () => {
    refused(PriceAlertCondition, { kind: 'crossing', level: 0 }, ['level']);
    refused(PriceAlertCondition, { kind: 'crossing_up', level: -5 }, ['level']);
  });

  it('refuses a rise that does not end above its reference', () => {
    refused(PriceAlertCondition, { ...conditions.rises_by, level: 95_000 }, ['level']);
  });

  it('refuses a fall that does not end below its reference, or falls 100%', () => {
    refused(PriceAlertCondition, { ...conditions.falls_by, level: 97_000 }, ['level']);
    refused(PriceAlertCondition, { ...conditions.falls_by, percent: 100 }, ['percent']);
  });

  it('refuses a triggered state on an alert that repeats', () => {
    refused(PriceAlert, { ...priceAlert, state: 'triggered', frequency: 'every_time' }, ['state']);
  });

  it('refuses an endpoint named twice, or too many', () => {
    refused(AlertDelivery, { push: true, webhookIds: ['wh_1', 'wh_1'] }, ['webhookIds']);
    const many = Array.from({ length: MAX_ALERT_WEBHOOKS + 1 }, (_, i) => `wh_${i}`);
    refused(AlertDelivery, { push: true, webhookIds: many }, ['webhookIds']);
  });

  it('only pauses or resumes through the state route', () => {
    refused(AlertStateChange, { revision: 1, state: 'triggered' }, ['state']);
  });

  it('round-trips a Pine alert in every state', () => {
    roundTrip(PineAlert, pineAlert);
    roundTrip(PineAlert, { ...pineAlert, state: 'paused' });
    roundTrip(PineAlert, { ...pineAlert, frequency: 'once', state: 'triggered' });
    roundTrip(PineAlert, {
      ...pineAlert,
      state: 'failed',
      error: { message: 'line 3: Undeclared identifier `rsii`', at: T0 },
    });
    const { frequency: _, ...perCall } = pineAlert;
    roundTrip(PineAlert, perCall);
    const { id, revision, state, createdAt, updatedAt, ...fields } = pineAlert;
    roundTrip(PineAlertCreate, fields);
    roundTrip(PineAlertList, { alerts: [pineAlert] });
  });

  it('round-trips a Pine alert on every price-based chart type', () => {
    const constructions = {
      heikin_ashi: { chartType: 'heikin_ashi' },
      renko: {
        chartType: 'renko',
        settings: { size: { method: 'traditional', amount: 250 }, source: 'high_low', wicks: true },
      },
      line_break: { chartType: 'line_break', settings: { lines: 2 } },
      kagi: { chartType: 'kagi', settings: { size: { method: 'percent', percent: 2 } } },
      point_and_figure: {
        chartType: 'point_and_figure',
        settings: { size: { method: 'atr', atrLength: 20 }, reversal: 3, source: 'close' },
      },
      range: { chartType: 'range', settings: { size: { method: 'percent', percent: 0.5 } } },
    } as const satisfies Record<ConstructedChartType, PineAlertConstruction>;
    for (const construction of Object.values(constructions)) {
      roundTrip(PineAlert, { ...pineAlert, construction });
    }
    roundTrip(PineAlertCreate, {
      scriptName: 'Bricks',
      script: { kind: 'bundled', id: 'supertrend' },
      source: '//@version=6\nindicator("Bricks")\nalert("brick")',
      inputs: {},
      market: btc,
      timeframe: '15m',
      construction: constructions.renko,
      delivery: { push: true, webhookIds: [] },
    });
  });

  it('constructs exactly the price-based chart types, with the settings their charts keep', () => {
    expect([...CONSTRUCTED_CHART_TYPES].sort()).toEqual(
      CHART_TYPES.filter((type) => CHART_TYPE_GROUP[type] === 'price_based').sort(),
    );
    expect(PineAlertConstruction.options.map((option) => option.shape.chartType.value)).toEqual([
      ...CONSTRUCTED_CHART_TYPES,
    ]);
    for (const option of PineAlertConstruction.options) {
      const key = CHART_TYPE_SETTINGS_KEY[option.shape.chartType.value];
      expect(option.shape.settings.unwrap(), key).toBe(ChartStyle.shape[key].unwrap());
    }
  });

  it('refuses a construction of a chart type that draws the candles as they are', () => {
    for (const chartType of ['candles', 'line', 'columns', 'baseline']) {
      refused(PineAlert, { ...pineAlert, construction: { chartType } }, [
        'construction',
        'chartType',
      ]);
    }
  });

  it('refuses construction settings the chart type does not take', () => {
    const construction = { chartType: 'line_break', settings: { lines: 0 } };
    refused(PineAlert, { ...pineAlert, construction }, ['construction', 'settings', 'lines']);
  });

  it('refuses a failed Pine alert without its error, and an error on a running one', () => {
    refused(PineAlert, { ...pineAlert, state: 'failed' }, ['error']);
    refused(PineAlert, { ...pineAlert, error: { message: 'boom', at: T0 } }, ['error']);
  });

  it('refuses a triggered Pine alert that is not a once alert', () => {
    refused(PineAlert, { ...pineAlert, state: 'triggered' }, ['state']);
  });

  it('refuses more than 500 inputs', () => {
    const inputs = Object.fromEntries(
      Array.from({ length: 501 }, (_, i) => [`in${i}`, { kind: 'bool', value: true }]),
    );
    refused(PineAlert, { ...pineAlert, inputs }, ['inputs']);
  });

  it('round-trips an event of each kind', () => {
    expect(Object.keys(events).sort()).toEqual(
      AlertEvent.options.map((option) => option.shape.kind.value).sort(),
    );
    for (const event of Object.values(events)) roundTrip(AlertEvent, event);
    roundTrip(AlertEventPage, {
      items: [events.pine, events.price],
      nextCursor: 'c_ev_9',
      unseenCount: 1,
      lastSeenAt: T0 + 60_000,
    });
    expect(AlertEventQuery.parse({ kind: 'price', alertId: 'pa_3', limit: '25' })).toEqual({
      kind: 'price',
      alertId: 'pa_3',
      limit: 25,
    });
    expect(AlertEventQuery.parse({ kind: 'pine' })).toEqual({ kind: 'pine' });
    roundTrip(AlertEventsSeen, { through: T0 + 3_600_000 });
    roundTrip(AlertUnseen, { unseenCount: 0, lastSeenAt: T0 + 3_600_000 });
  });

  it('refuses an alert id without its kind', () => {
    refused(AlertEventQuery, { alertId: 'pa_3' }, ['kind']);
  });

  it('refuses an event whose webhook outcome breaks its own rules', () => {
    const webhooks = [{ endpointId: 'wh_bot', state: 'failed' }];
    refused(AlertEvent, { ...events.price, webhooks }, ['webhooks', 0, 'error']);
  });

  it('refuses a failed push that says not why', () => {
    refused(PushOutcome, { state: 'failed', attempts: 2, devices: 0 }, ['error']);
  });

  it('refuses a retry time on a push that did not fail', () => {
    const delivered = { state: 'delivered', attempts: 1, devices: 1, nextRetryAt: T0 };
    refused(PushOutcome, delivered, ['nextRetryAt']);
  });
});
