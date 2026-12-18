// Ported from DegenView src/model/alert/{mod.rs,pine.rs,engine.rs,notification.rs,message.rs} (GPL-3.0-only).
// Price alerts, Pine alert subscriptions and the events they fire. The server evaluates both
// whether or not a browser is open; evaluation, arming and message rendering live in @md/core.
import { z } from 'zod';
import { EntityId, EpochMs, MarketRef, Revision, StoredInput, Timeframe } from '../base/index.ts';
import {
  CandleSettings,
  type ChartType,
  KagiSettings,
  LineBreakSettings,
  PineScriptRef,
  PointFigureSettings,
  RangeSettings,
  RenkoSettings,
} from '../layout/index.ts';
import type { Known } from '../layout/known.ts';
import { PineSource } from '../pine/index.ts';
import {
  IdParams,
  isDistinct,
  PageQuery,
  pageOf,
  RevisionField,
  RevisionQuery,
} from '../rest/conventions.ts';
import { defineRoutes } from '../route/index.ts';
import { WebhookOutcome } from '../webhook/index.ts';

/** The most price alerts, and separately the most Pine alerts (DegenView's MCP `MAX_ALERTS`). */
export const MAX_ALERTS = 500;
/** The most webhook endpoints one alert posts to. */
export const MAX_ALERT_WEBHOOKS = 20;
/** The longest message template and the longest note. */
export const MAX_ALERT_MESSAGE_CHARS = 4000;

/**
 * Every `{{placeholder}}` a message template can use (DegenView's `message::SUPPORTED_PLACEHOLDERS`).
 * An unknown name, or a value the trigger did not carry, stays in the text as written.
 */
export const ALERT_MESSAGE_PLACEHOLDERS = [
  'ticker',
  'exchange',
  'open',
  'high',
  'low',
  'close',
  'volume',
  'time',
  'timenow',
  'interval',
] as const;

/** What a price alert with no template of its own says (`message::DEFAULT_PRICE_ALERT_TEMPLATE`). */
export const DEFAULT_PRICE_ALERT_MESSAGE = '{{ticker}} alert: {{close}}';

/** The fiat currencies an alert can state its level in (DegenView's `AlertCurrency`). */
export const AlertCurrency = z.enum(['usd', 'eur', 'gbp', 'jpy', 'chf']);
export type AlertCurrency = z.infer<typeof AlertCurrency>;

/**
 * Where an alert is delivered besides the in-app banner (which follows the `alertBanners`
 * setting): Web Push to every registered device, and the webhook endpoints it names.
 */
export const AlertDelivery = z.object({
  push: z.boolean(),
  webhookIds: z
    .array(EntityId)
    .max(MAX_ALERT_WEBHOOKS)
    .refine(isDistinct, 'an endpoint is named twice'),
});
export type AlertDelivery = z.infer<typeof AlertDelivery>;

const Note = z.string().trim().min(1).max(MAX_ALERT_MESSAGE_CHARS);
const MessageTemplate = z.string().min(1).max(MAX_ALERT_MESSAGE_CHARS);

/** A price level: positive and finite. */
const Level = z.number().positive();

// MARK: Price alerts

/**
 * What a price alert watches for. It fires when the price crosses `level` from the far side, not
 * while it merely sits past it (DegenView's `alert::engine`). `rises_by` and `falls_by` carry the
 * reference price and the level derived from it when the alert was made; only `level` is
 * evaluated.
 */
export const PriceAlertCondition = z.discriminatedUnion('kind', [
  /** The price rises to the level (DegenView's `CrossesAbove`). */
  z.object({ kind: z.literal('crossing_up'), level: Level }),
  /** The price falls to the level (`CrossesBelow`). */
  z.object({ kind: z.literal('crossing_down'), level: Level }),
  /** The price crosses the level either way; after firing it waits for the next cross. */
  z.object({ kind: z.literal('crossing'), level: Level }),
  /** The price rises `percent` above `reference` (`RisesBy`): `level = reference × (1 + percent/100)`. */
  z
    .object({
      kind: z.literal('rises_by'),
      percent: z.number().positive(),
      reference: Level,
      level: Level,
    })
    .refine((condition) => condition.level > condition.reference, {
      path: ['level'],
      message: 'a rise ends above its reference',
    }),
  /** The price falls `percent` below `reference` (`FallsBy`): `level = reference × (1 − percent/100)`. */
  z
    .object({
      kind: z.literal('falls_by'),
      percent: z.number().positive().lt(100),
      reference: Level,
      level: Level,
    })
    .refine((condition) => condition.level < condition.reference, {
      path: ['level'],
      message: 'a fall ends below its reference',
    }),
]);
export type PriceAlertCondition = z.infer<typeof PriceAlertCondition>;

/** Whether a fired alert is spent (`once`) or re-arms once the price has gone back (`every_time`). */
export const PriceAlertFrequency = z.enum(['once', 'every_time']);
export type PriceAlertFrequency = z.infer<typeof PriceAlertFrequency>;

/** Where a price alert stands: watching, paused by the user, or spent after firing once. */
export const PriceAlertState = z.enum(['active', 'paused', 'triggered']);
export type PriceAlertState = z.infer<typeof PriceAlertState>;

/** What the user sets on a price alert. */
const PriceAlertFields = {
  market: MarketRef,
  /** The short label a row shows: "BTC", "AAPL" (DegenView's `AlertAsset::symbol`). */
  symbol: z.string().trim().min(1).max(64),
  /** "Bitcoin" (`AlertAsset::name`). */
  name: z.string().trim().min(1).max(200).optional(),
  condition: PriceAlertCondition,
  /** The currency `level` is stated in; quotes in another currency are converted before comparing. */
  currency: AlertCurrency,
  frequency: PriceAlertFrequency,
  /** The user's own note, shown with the alert. */
  note: Note.optional(),
  /** The message template; absent says `DEFAULT_PRICE_ALERT_MESSAGE`. */
  message: MessageTemplate.optional(),
  delivery: AlertDelivery,
};

/** A stored price alert (DegenView's `PriceAlert`). */
export const PriceAlert = z
  .object({
    id: EntityId,
    revision: Revision,
    ...PriceAlertFields,
    state: PriceAlertState,
    /** Whether the price is on the far side of the level, so the next cross counts. Set by the server. */
    armed: z.boolean(),
    lastTriggeredAt: EpochMs.optional(),
    createdAt: EpochMs,
    updatedAt: EpochMs,
  })
  .refine((alert) => alert.state !== 'triggered' || alert.frequency === 'once', {
    path: ['state'],
    message: 'only a once alert is spent by firing',
  });
export type PriceAlert = z.infer<typeof PriceAlert>;

/**
 * The body of `POST /alerts/price`. Fails with `alert_duplicate` (same market, condition, currency
 * and frequency), `alert_limit_reached` or `unknown_webhook_endpoint`.
 */
export const PriceAlertCreate = z.object(PriceAlertFields);
export type PriceAlertCreate = z.infer<typeof PriceAlertCreate>;

/** The body of `PUT /alerts/price/:id`: every field and the revision read. */
export const PriceAlertUpdate = z.object({ ...RevisionField, ...PriceAlertFields });
export type PriceAlertUpdate = z.infer<typeof PriceAlertUpdate>;

export const PriceAlertList = z.object({ alerts: z.array(PriceAlert).max(MAX_ALERTS) });
export type PriceAlertList = z.infer<typeof PriceAlertList>;

/**
 * The body of the pause and resume routes. Resuming judges the price afresh: the next quote must
 * cross from where it is then, so a spent `once` alert can be re-armed this way.
 */
export const AlertStateChange = z.object({ ...RevisionField, state: z.enum(['active', 'paused']) });
export type AlertStateChange = z.infer<typeof AlertStateChange>;

// MARK: Pine alerts

/**
 * How often a Pine alert may notify. Absent, each `alert()` call fires as its own `freq` says
 * (`alert.freq_all`, `alert.freq_once_per_bar`, `alert.freq_once_per_bar_close`), as DegenView's
 * subscriptions do; a frequency here caps every call.
 */
export const PineAlertFrequency = z.enum([
  /** The first event, then the alert is spent (`triggered`). */
  'once',
  /** At most one event per bar. */
  'once_per_bar',
  /** Only on a bar's closing execution. */
  'once_per_bar_close',
]);
export type PineAlertFrequency = z.infer<typeof PineAlertFrequency>;

/**
 * Where a Pine alert stands. It runs its own source snapshot, so editing or deleting the library
 * script it came from never changes or silences it (DegenView's `ScriptChanged` and
 * `ScriptDeleted` bind a subscription to a chart, which a server-side alert has none of).
 */
export const PineAlertState = z.enum([
  'active',
  'paused',
  /** A `once` alert that fired. */
  'triggered',
  /** The script failed to compile or stopped with a runtime error; `error` says what happened. */
  'failed',
]);
export type PineAlertState = z.infer<typeof PineAlertState>;

/**
 * The chart types whose bars are built from the market's candles rather than drawn from them: the
 * price-based group (`CHART_TYPE_GROUP`, DegenView's `ChartType::is_synthetic`). Only these can be
 * a Pine alert's construction.
 */
export const CONSTRUCTED_CHART_TYPES = [
  'heikin_ashi',
  'renko',
  'line_break',
  'kagi',
  'point_and_figure',
  'range',
] as const satisfies readonly ChartType[];
export type ConstructedChartType = (typeof CONSTRUCTED_CHART_TYPES)[number];

/**
 * The bars a Pine alert's script runs over when it was armed on a price-based chart (DegenView's
 * `ChartRun`): the chart type and that type's settings, copied from the chart's
 * `ChartStyle[CHART_TYPE_SETTINGS_KEY[chartType]]`. Absent settings take `CHART_STYLE_DEFAULTS`,
 * as on the chart. Only the fields that shape the bars count (brick, reversal and range sizes,
 * sources, wicks, line counts); colours ride along unused.
 *
 * The server builds these bars from the alert's candles (`ChartRun::feed`), the script sees the
 * type through `chart.is_*`, and `timeframe.in_seconds()` reads the alert's `timeframe`, since
 * bars that follow price cannot tell their length from their times (`with_bar_seconds`). A type
 * outside `CONSTRUCTED_CHART_TYPES` is refused: the other types draw the candles as they are.
 */
export const PineAlertConstruction = z.discriminatedUnion('chartType', [
  z.object({ chartType: z.literal('heikin_ashi'), settings: CandleSettings.optional() }),
  z.object({ chartType: z.literal('renko'), settings: RenkoSettings.optional() }),
  z.object({ chartType: z.literal('line_break'), settings: LineBreakSettings.optional() }),
  z.object({ chartType: z.literal('kagi'), settings: KagiSettings.optional() }),
  z.object({ chartType: z.literal('point_and_figure'), settings: PointFigureSettings.optional() }),
  z.object({ chartType: z.literal('range'), settings: RangeSettings.optional() }),
]);
export type PineAlertConstruction = Known<z.infer<typeof PineAlertConstruction>>;

/** What the user sets on a Pine alert (DegenView's `PineAlertSubscription`). */
const PineAlertFields = {
  /** The script's name when the alert was made, shown in lists and notification titles. */
  scriptName: z.string().trim().min(1).max(200),
  /** The bundled indicator or library script it was made from; absent when it came from neither. */
  script: PineScriptRef.optional(),
  /** The source the alert runs, stored with it so the server needs no other copy. */
  source: PineSource.min(1),
  /** The inputs captured when it was armed, by input id; a missing one takes its default. */
  inputs: z
    .record(z.string().min(1).max(200), StoredInput)
    .refine((inputs) => Object.keys(inputs).length <= 500, 'at most 500 inputs'),
  market: MarketRef,
  timeframe: Timeframe,
  /** The chart's construction when it was armed on a price-based chart; absent runs on candles. */
  construction: PineAlertConstruction.optional(),
  frequency: PineAlertFrequency.optional(),
  note: Note.optional(),
  delivery: AlertDelivery,
};

/** A stored Pine alert. */
export const PineAlert = z
  .object({
    id: EntityId,
    revision: Revision,
    ...PineAlertFields,
    state: PineAlertState,
    /** `failed` only, and always there. */
    error: z.object({ message: z.string().min(1).max(2000), at: EpochMs }).optional(),
    lastTriggeredAt: EpochMs.optional(),
    createdAt: EpochMs,
    updatedAt: EpochMs,
  })
  .superRefine((alert, ctx) => {
    if ((alert.error !== undefined) !== (alert.state === 'failed')) {
      ctx.addIssue({ code: 'custom', path: ['error'], message: 'an error marks a failed alert' });
    }
    if (alert.state === 'triggered' && alert.frequency !== 'once') {
      ctx.addIssue({
        code: 'custom',
        path: ['state'],
        message: 'only a once alert is spent by firing',
      });
    }
  });
export type PineAlert = Known<z.infer<typeof PineAlert>>;

/**
 * The body of `POST /alerts/pine`. Fails with `pine_compile_error`, `pine_no_alert_calls`,
 * `alert_limit_reached` or `unknown_webhook_endpoint`.
 */
export const PineAlertCreate = z.object(PineAlertFields);
export type PineAlertCreate = Known<z.infer<typeof PineAlertCreate>>;

/** The body of `PUT /alerts/pine/:id`. A new source, inputs or construction start the script over. */
export const PineAlertUpdate = z.object({ ...RevisionField, ...PineAlertFields });
export type PineAlertUpdate = Known<z.infer<typeof PineAlertUpdate>>;

export const PineAlertList = z.object({ alerts: z.array(PineAlert).max(MAX_ALERTS) });
export type PineAlertList = Known<z.infer<typeof PineAlertList>>;

// MARK: Events

/**
 * The candle a price quote was read from (DegenView's `AlertCandleSnapshot`), in the market's
 * own quote currency: the `{{open}}` … `{{volume}}`, `{{time}}` and `{{interval}}` values.
 */
export const AlertCandle = z.object({
  openTime: EpochMs,
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  volume: z.number().min(0),
  timeframe: Timeframe,
});
export type AlertCandle = z.infer<typeof AlertCandle>;

/**
 * How the server learned of the event: as it happened, or late, after a gap in its quotes
 * (DegenView's `AlertEventOrigin::CatchUp`). A late event is recorded and shown but never posted
 * to webhooks.
 */
export const AlertEventOrigin = z.enum(['live', 'catch_up']);
export type AlertEventOrigin = z.infer<typeof AlertEventOrigin>;

/**
 * How a Web Push notification went (DegenView's `AlertDeliveryRecord`): `suppressed` when
 * notifications are off or after the last retry failed.
 */
export const PushOutcome = z
  .object({
    state: z.enum(['pending', 'delivered', 'suppressed', 'failed']),
    attempts: z.number().int().min(0),
    /** Devices the push service accepted it for. */
    devices: z.number().int().min(0),
    lastAttemptAt: EpochMs.optional(),
    /** `failed` only: when it is tried again. */
    nextRetryAt: EpochMs.optional(),
    error: z.string().min(1).max(500).optional(),
  })
  .superRefine((outcome, ctx) => {
    if (outcome.state === 'failed' && outcome.error === undefined) {
      ctx.addIssue({ code: 'custom', path: ['error'], message: 'a failed push says why' });
    }
    if (outcome.nextRetryAt !== undefined && outcome.state !== 'failed') {
      ctx.addIssue({ code: 'custom', path: ['nextRetryAt'], message: 'only a failure is retried' });
    }
  });
export type PushOutcome = z.infer<typeof PushOutcome>;

/** What every event says, whichever alert fired it. */
const EventFields = {
  id: EntityId,
  /** When the server judged the trigger. */
  at: EpochMs,
  origin: AlertEventOrigin,
  /** The notification title: "BTC price alert", "Delayed BTC price alert", "RSI Cross · BTCUSDT · 1h". */
  title: z.string().min(1).max(500),
  /** The rendered message: the template's for a price alert, what the script raised for a Pine alert. */
  message: z.string().max(MAX_ALERT_MESSAGE_CHARS * 4),
  /** Absent when the alert asked for no push. */
  push: PushOutcome.optional(),
  /** One per endpoint the alert named. */
  webhooks: z.array(WebhookOutcome).max(MAX_ALERT_WEBHOOKS),
};

/** Something an alert did (DegenView's `AlertTriggerEvent`, and a Pine alert's notification). */
export const AlertEvent = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('price'),
    ...EventFields,
    alertId: EntityId,
    market: MarketRef,
    symbol: z.string().min(1).max(64),
    condition: PriceAlertCondition,
    /** The price that crossed the level, in `currency`. */
    observedPrice: z.number(),
    currency: AlertCurrency,
    /** The candle the quote came from; absent for a late event. */
    candle: AlertCandle.optional(),
  }),
  z.object({
    kind: z.literal('pine'),
    ...EventFields,
    alertId: EntityId,
    market: MarketRef,
    timeframe: Timeframe,
    scriptName: z.string().min(1).max(200),
    /** The open time of the bar the script raised the alert on. */
    barTime: EpochMs,
  }),
]);
export type AlertEvent = z.infer<typeof AlertEvent>;

/**
 * The query of `GET /alerts/events`: a page, optionally of one kind of alert, or of one alert (its
 * kind and id: a price alert and a Pine alert may share an id).
 */
export const AlertEventQuery = PageQuery.extend({
  kind: z.enum(['price', 'pine']).optional(),
  alertId: EntityId.optional(),
}).refine((query) => query.alertId === undefined || query.kind !== undefined, {
  path: ['kind'],
  message: 'an alert id needs its kind',
});
export type AlertEventQuery = z.infer<typeof AlertEventQuery>;

/**
 * A page of events, newest first, and how many fired since the user last looked. "Seen" is a time,
 * not a flag on the events (DegenView's `alerts.lastSeenAt`).
 */
export const AlertEventPage = pageOf(AlertEvent).extend({
  unseenCount: z.number().int().min(0),
  lastSeenAt: EpochMs.optional(),
});
export type AlertEventPage = z.infer<typeof AlertEventPage>;

/** The body of `POST /alerts/events/seen`: everything up to `through` has been seen. */
export const AlertEventsSeen = z.object({ through: EpochMs });
export type AlertEventsSeen = z.infer<typeof AlertEventsSeen>;

export const AlertUnseen = z.object({
  unseenCount: z.number().int().min(0),
  lastSeenAt: EpochMs,
});
export type AlertUnseen = z.infer<typeof AlertUnseen>;

// MARK: Routes

export const routes = defineRoutes({
  listPrice: { method: 'GET', path: '/alerts/price', response: PriceAlertList },
  createPrice: {
    method: 'POST',
    path: '/alerts/price',
    body: PriceAlertCreate,
    response: PriceAlert,
  },
  getPrice: { method: 'GET', path: '/alerts/price/:id', params: IdParams, response: PriceAlert },
  updatePrice: {
    method: 'PUT',
    path: '/alerts/price/:id',
    params: IdParams,
    body: PriceAlertUpdate,
    response: PriceAlert,
  },
  setPriceState: {
    method: 'POST',
    path: '/alerts/price/:id/state',
    params: IdParams,
    body: AlertStateChange,
    response: PriceAlert,
  },
  removePrice: {
    method: 'DELETE',
    path: '/alerts/price/:id',
    params: IdParams,
    query: RevisionQuery,
    response: null,
  },
  listPine: { method: 'GET', path: '/alerts/pine', response: PineAlertList },
  createPine: { method: 'POST', path: '/alerts/pine', body: PineAlertCreate, response: PineAlert },
  getPine: { method: 'GET', path: '/alerts/pine/:id', params: IdParams, response: PineAlert },
  updatePine: {
    method: 'PUT',
    path: '/alerts/pine/:id',
    params: IdParams,
    body: PineAlertUpdate,
    response: PineAlert,
  },
  /** Resuming a `failed` alert compiles and runs its script again. */
  setPineState: {
    method: 'POST',
    path: '/alerts/pine/:id/state',
    params: IdParams,
    body: AlertStateChange,
    response: PineAlert,
  },
  removePine: {
    method: 'DELETE',
    path: '/alerts/pine/:id',
    params: IdParams,
    query: RevisionQuery,
    response: null,
  },
  events: {
    method: 'GET',
    path: '/alerts/events',
    query: AlertEventQuery,
    response: AlertEventPage,
  },
  markSeen: {
    method: 'POST',
    path: '/alerts/events/seen',
    body: AlertEventsSeen,
    response: AlertUnseen,
  },
  /** Clears the history (DegenView's `ClearHistory`); webhook delivery records stay. */
  clearEvents: { method: 'DELETE', path: '/alerts/events', response: null },
});
