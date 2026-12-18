// Ported from DegenView src/model/alert/feed.rs (GPL-3.0-only).
// Markets that active price alerts need quotes for, unseen event tracking, and day grouping.

import type { PriceAlert } from '@md/protocol/alert';
import type { EntityId, EpochMs, MarketRef } from '@md/protocol/base';
import { civilFromDays, divEuclid, remEuclid } from '../../format/index.ts';
import { marketKey } from '../../market/instrument/index.ts';
import { type AlertDomainEvent, domainEventId, domainEventOccurredAtMs } from '../index.ts';

// MARK: Active alert market feeds

/**
 * The deduplicated set of markets that active (and non-muted) price alerts need quotes for,
 * in first-seen order. Markets are deduplicated by canonical `marketKey`.
 */
export function requiredAlertMarkets(
  alerts: readonly PriceAlert[],
  mutedIds?: ReadonlySet<EntityId>,
): MarketRef[] {
  const seen = new Set<string>();
  const markets: MarketRef[] = [];
  for (const alert of alerts) {
    if (alert.state !== 'active') continue;
    if (mutedIds?.has(alert.id)) continue;
    const key = marketKey(alert.market);
    if (seen.has(key)) continue;
    seen.add(key);
    markets.push(alert.market);
  }
  return markets;
}

/** The canonical `SLUG:SYMBOL` keys of markets active alerts need quotes for. */
export function requiredAlertMarketKeys(
  alerts: readonly PriceAlert[],
  mutedIds?: ReadonlySet<EntityId>,
): Set<string> {
  const keys = new Set<string>();
  for (const alert of alerts) {
    if (alert.state !== 'active') continue;
    if (mutedIds?.has(alert.id)) continue;
    keys.add(marketKey(alert.market));
  }
  return keys;
}

// MARK: Unseen alerts

/** The setting key that holds the last-seen timestamp. */
export const LAST_SEEN_KEY = 'alerts.lastSeenAt';

/**
 * How many alerts have fired since the user last looked at the Alerts view.
 * "Seen" is a timestamp, not a flag on the events.
 */
export class UnseenAlerts {
  private lastSeenAtMs: number;
  private readonly unseenIds: Set<EntityId>;
  private activeWindow: boolean;

  private constructor(lastSeenAtMs: number) {
    this.lastSeenAtMs = lastSeenAtMs;
    this.unseenIds = new Set();
    this.activeWindow = false;
  }

  /**
   * A first run has nothing to compare against, so history from before now is not "new":
   * `toSave` is the timestamp to persist when there was none.
   */
  static create(
    savedLastSeenMs: EpochMs | undefined,
    nowMs: EpochMs,
  ): { readonly unseen: UnseenAlerts; readonly toSave: EpochMs | undefined } {
    if (savedLastSeenMs !== undefined) {
      return { unseen: new UnseenAlerts(savedLastSeenMs), toSave: undefined };
    }
    return { unseen: new UnseenAlerts(nowMs), toSave: nowMs };
  }

  count(): number {
    return this.unseenIds.size;
  }

  lastSeenMs(): number {
    return this.lastSeenAtMs;
  }

  windowIsActive(): boolean {
    return this.activeWindow;
  }

  /** The Alerts view became active: everything so far is seen, and so is what arrives while it stays. */
  windowDidBecomeActive(nowMs: EpochMs): number {
    this.activeWindow = true;
    return this.markAllSeen(nowMs);
  }

  windowDidResign(): void {
    this.activeWindow = false;
  }

  /** Feeds one published event. Returns a new last-seen timestamp to save, if it moved. */
  receive(event: AlertDomainEvent): number | undefined {
    const occurredAt = domainEventOccurredAtMs(event);
    if (occurredAt <= this.lastSeenAtMs) {
      return undefined;
    }
    if (this.activeWindow) {
      return this.markAllSeen(occurredAt);
    }
    this.unseenIds.add(domainEventId(event));
    return undefined;
  }

  private markAllSeen(upToMs: number): number {
    this.unseenIds.clear();
    this.lastSeenAtMs = Math.max(this.lastSeenAtMs, upToMs);
    return this.lastSeenAtMs;
  }
}

// MARK: Day grouping

export interface DaySection<T> {
  /** Midnight of the day, in the viewer's time zone, as a UTC instant. */
  readonly dayStartMs: number;
  readonly title: string;
  readonly items: T[];
}

const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const DAY_MS = 86_400_000;

function dayTitle(dayStartMs: number, todayStartMs: number, offsetMs: number): string {
  if (dayStartMs === todayStartMs) {
    return 'Today';
  }
  if (dayStartMs === todayStartMs - DAY_MS) {
    return 'Yesterday';
  }
  const days = divEuclid(dayStartMs + offsetMs, DAY_MS);
  const [year, month, day] = civilFromDays(days);
  const [todayYear] = civilFromDays(divEuclid(todayStartMs + offsetMs, DAY_MS));
  // 1970-01-01 was a Thursday; Monday = 0.
  const weekday = WEEKDAYS[remEuclid(days + 3, 7)] ?? '';
  const monthName = MONTHS[month - 1] ?? '';
  let title = `${weekday}, ${monthName} ${day}`;
  if (year !== todayYear) {
    title += `, ${year}`;
  }
  return title;
}

/**
 * Buckets time-stamped items under "Today", "Yesterday" and dated headings, newest day
 * first. Items inside a day keep the newest-first order of the whole list; an empty input
 * gives no sections. `utcOffsetSecs` is the viewer's offset from UTC.
 */
export function daySections<T>(
  items: readonly T[],
  dateMs: (item: T) => number,
  nowMs: number,
  utcOffsetSecs: number,
): DaySection<T>[] {
  const offsetMs = utcOffsetSecs * 1_000;
  const dayStart = (ms: number): number => divEuclid(ms + offsetMs, DAY_MS) * DAY_MS - offsetMs;
  const today = dayStart(nowMs);

  const ordered = [...items].sort((a, b) => dateMs(b) - dateMs(a));
  const sections: DaySection<T>[] = [];
  for (const item of ordered) {
    const day = dayStart(dateMs(item));
    const last = sections[sections.length - 1];
    if (last !== undefined && last.dayStartMs === day) {
      last.items.push(item);
    } else {
      sections.push({
        dayStartMs: day,
        title: dayTitle(day, today, offsetMs),
        items: [item],
      });
    }
  }
  return sections;
}
