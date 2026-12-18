// The app's one way of writing a moment in a time zone: the wall clock a zone shows at a moment, its
// short name, and the zones there are, all through `Intl` (the runtime's own time zone data). The
// zone is `local`, the zone of the device showing the time (its daylight saving included), or an
// IANA name; a name the runtime does not know is written as UTC.
import { civilFromDays, daysFromCivil, divEuclid, remEuclid } from './calendar.ts';

/** The zone of the device showing a time, as the `timeZone` setting names it. */
export const LOCAL_ZONE = 'local';

/** A moment as a zone's clock shows it. */
export interface WallClock {
  readonly year: number;
  /** From 1. */
  readonly month: number;
  /** From 1. */
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  /** How far the zone's clock is ahead of UTC at the moment, in minutes. */
  readonly offsetMinutes: number;
}

/** A zone's clock: what it shows at any moment, and how it is written. */
export interface ZoneClock {
  /** The zone as it was asked for: `local` or an IANA name. */
  readonly zone: string;
  /** Whether the runtime knows the zone; one it does not is UTC. */
  readonly known: boolean;
  /** How far the zone's clock is ahead of UTC at `epochMs`, in minutes. */
  offsetMinutes(epochMs: number): number;
  /** The zone's clock at `epochMs`. */
  wallClock(epochMs: number): WallClock;
  /** `epochMs` as `YYYY-MM-DD HH:MM` on the zone's clock. */
  timestamp(epochMs: number): string;
  /** The zone's short name at `epochMs`: `EST`, `GMT+5:30`, `UTC`. */
  shortName(epochMs: number): string;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** The span one offset is kept for: no zone changes its offset more often than this. */
const OFFSET_SPAN_MS = 15 * MINUTE_MS;
/** The most offsets a clock keeps before it forgets them all. */
const MAX_KEPT_OFFSETS = 100_000;

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/** The `Intl` zone option of `zone`: none for the device's own. */
function intlZone(zone: string): string | undefined {
  return zone === LOCAL_ZONE ? undefined : zone;
}

/** Whether the runtime knows `zone`. */
export function isKnownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: intlZone(zone) });
    return true;
  } catch {
    return false;
  }
}

/** The IANA name of the device's own zone. */
export function deviceTimeZone(): string {
  return new Intl.DateTimeFormat('en-US').resolvedOptions().timeZone;
}

/**
 * The names IANA gave zones that `Intl` (CLDR) still lists under their old ones: a person looking
 * for Kolkata, Kyiv or Ho Chi Minh finds them by today's name.
 */
const RENAMED: Readonly<Record<string, string>> = {
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};

/** Every IANA zone the runtime knows, by today's names, with `UTC` first. */
export function timeZoneNames(): readonly string[] {
  const names = new Set<string>(['UTC']);
  for (const zone of Intl.supportedValuesOf('timeZone')) {
    const renamed = RENAMED[zone];
    names.add(renamed !== undefined && isKnownTimeZone(renamed) ? renamed : zone);
  }
  return [...names];
}

function makeClock(zone: string): ZoneClock {
  const known = isKnownTimeZone(zone);
  const timeZone = known ? intlZone(zone) : 'UTC';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const names = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' });
  const offsets = new Map<number, number>();

  /** The offset `Intl` reads at `epochMs`: its wall clock less the moment, whole seconds. */
  const readOffset = (epochMs: number): number => {
    const field: Record<string, number> = {};
    for (const part of parts.formatToParts(epochMs)) {
      if (part.type !== 'literal') field[part.type] = Number(part.value);
    }
    const days = daysFromCivil(field.year ?? 1970, field.month ?? 1, field.day ?? 1);
    const wall =
      days * DAY_MS +
      ((field.hour ?? 0) * 60 + (field.minute ?? 0)) * MINUTE_MS +
      (field.second ?? 0) * 1_000;
    return Math.round((wall - divEuclid(epochMs, 1_000) * 1_000) / MINUTE_MS);
  };

  const offsetMinutes = (epochMs: number): number => {
    const span = divEuclid(epochMs, OFFSET_SPAN_MS);
    const kept = offsets.get(span);
    if (kept !== undefined) return kept;
    if (offsets.size >= MAX_KEPT_OFFSETS) offsets.clear();
    const offset = readOffset(span * OFFSET_SPAN_MS);
    offsets.set(span, offset);
    return offset;
  };

  const wallClock = (epochMs: number): WallClock => {
    const offset = offsetMinutes(epochMs);
    const local = epochMs + offset * MINUTE_MS;
    const [year, month, day] = civilFromDays(divEuclid(local, DAY_MS));
    const seconds = Math.floor(remEuclid(local, DAY_MS) / 1_000);
    return {
      year,
      month,
      day,
      hour: Math.floor(seconds / 3_600),
      minute: Math.floor((seconds % 3_600) / 60),
      second: seconds % 60,
      offsetMinutes: offset,
    };
  };

  return {
    zone,
    known,
    offsetMinutes,
    wallClock,
    timestamp(epochMs) {
      const at = wallClock(epochMs);
      return `${pad(at.year, 4)}-${pad(at.month, 2)}-${pad(at.day, 2)} ${pad(at.hour, 2)}:${pad(at.minute, 2)}`;
    },
    shortName(epochMs) {
      return names.formatToParts(epochMs).find((part) => part.type === 'timeZoneName')?.value ?? '';
    },
  };
}

const CLOCKS = new Map<string, ZoneClock>();

/** The clock of `zone` (`local` or an IANA name), made once and kept. */
export function zoneClock(zone: string): ZoneClock {
  let clock = CLOCKS.get(zone);
  if (clock === undefined) {
    clock = makeClock(zone);
    CLOCKS.set(zone, clock);
  }
  return clock;
}

/** `epochMs` as `YYYY-MM-DD HH:MM` on `zone`'s clock: every time the app writes for a person. */
export function zonedTimestamp(epochMs: number, zone: string): string {
  return zoneClock(zone).timestamp(epochMs);
}
