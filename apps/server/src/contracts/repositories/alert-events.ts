import type {
  AlertEvent,
  AlertUnseen,
  PineAlert,
  PriceAlert,
  PushOutcome,
} from '@md/protocol/alert';
import type { EntityId, EpochMs, Revision } from '@md/protocol/base';
import type { WebhookOutcome } from '@md/protocol/webhook';
import type { Page, PageRequest, StoreResult, Unrevisioned } from '../store.ts';

/** Which kind of alert an event came from. */
export type AlertKind = AlertEvent['kind'];

/** The event of an alert of kind `K`. */
export type AlertEventOf<K extends AlertKind> = Extract<AlertEvent, { kind: K }>;

type Firing<K extends AlertKind, Alert, Event> = {
  readonly kind: K;
  /** The alert as firing leaves it: `armed`, `state` and `lastTriggeredAt` set. */
  readonly alert: Unrevisioned<Alert>;
  /** The revision the runner read the alert at. */
  readonly basedOn: Revision;
  readonly event: Event;
  /**
   * Admits one firing per key, ever (DegenView's `claim_pine_alert_event`): a Pine alert's key is
   * stable per alert, call site, bar and frequency for the once-per-bar modes, so a bar's event is
   * recorded once even across a restart. Absent for `alert.freq_all`, where every execution counts,
   * and for price alerts, whose arming already fires them once per cross.
   */
  readonly dedupeKey?: string;
};

/** A firing as it is stored: the alert's new state and its event, with the delivery outcomes. */
export type FiringRecord =
  | Firing<'price', PriceAlert, Omit<AlertEventOf<'price'>, 'id'>>
  | Firing<'pine', PineAlert, Omit<AlertEventOf<'pine'>, 'id'>>;

/** What recording a firing did: the event and the alert's new revision, or nothing (a repeat). */
export type Recorded =
  | { readonly recorded: true; readonly event: AlertEvent; readonly revision: Revision }
  | { readonly recorded: false };

/**
 * Which events a page holds: of one kind, or of one alert (its kind and id), as DegenView's
 * history lists one alert's events from `alert_event_on_alert`. A price alert and a Pine alert may
 * share an id, so an id goes with its kind.
 */
export interface AlertEventFilter {
  readonly kind?: AlertKind;
  readonly alertId?: EntityId;
}

/**
 * How many events fired since the user last looked, and when that was (DegenView's
 * `last_seen_at`, a time rather than a flag on each event).
 */
export interface AlertSeen {
  readonly unseenCount: number;
  readonly lastSeenAt?: EpochMs;
}

/**
 * What alerts did (DegenView's `alert_event` rows, `AlertTriggerEvent`, the Pine claims of
 * `pine_alert_event`, and `alerts.lastSeenAt`). History is append-only: a row this version cannot
 * read is skipped, never a reason to lose the others.
 */
export interface AlertEventRepository {
  /**
   * Stores a firing: the alert at its new state, if it is still at `basedOn`, and its event under a
   * new id, in one transaction, before anything is delivered. A repeated `dedupeKey` records
   * nothing. A deleted alert (`not_found`) or one the user changed meanwhile (`revision_conflict`)
   * records nothing either: the runner reloads it.
   */
  record(firing: FiringRecord): StoreResult<Recorded, 'not_found' | 'revision_conflict'>;
  get(id: EntityId): AlertEvent | undefined;
  /** A page of events, newest first (by `at`, then by when each was recorded). */
  page(filter: AlertEventFilter, request: PageRequest): Page<AlertEvent>;
  /** Records how the event's Web Push went. */
  setPushOutcome(id: EntityId, outcome: PushOutcome): StoreResult<AlertEvent, 'not_found'>;
  /**
   * Records how the delivery to `outcome.endpointId` went, in place of that endpoint's outcome
   * (after the others when the event had none for it).
   */
  setWebhookOutcome(id: EntityId, outcome: WebhookOutcome): StoreResult<AlertEvent, 'not_found'>;
  /** Events after `lastSeenAt` are unseen; all of them when the user never looked. */
  seen(): AlertSeen;
  /**
   * Everything up to `through` has been seen. "Seen" is a time, not a flag on the events, and it
   * never goes back: an older `through` (another tab) keeps the later time.
   */
  markSeen(through: EpochMs): StoreResult<AlertUnseen>;
  /** Clears the history (DegenView's `ClearHistory`); when the user last looked stays. */
  clear(): StoreResult<void>;
}
