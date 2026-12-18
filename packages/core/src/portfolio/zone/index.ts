// The offset of a named time zone at an instant, for the midnights that stamp a portfolio's daily
// history (`@md/core/portfolio/history`'s `ZoneOffset`). DegenView reads the system's zone; the
// server is told the zone the person reads times in, so a daylight-saving day is 23 or 25 hours.
import type { EpochMs } from '@md/protocol/base';

/** The offset east of UTC, in seconds, of `timeZone` at each instant. */
export type ZoneOffsetAt = (atMs: EpochMs) => number;

const FIELDS = ['year', 'month', 'day', 'hour', 'minute', 'second'] as const;

/**
 * The offset function of `timeZone` (`UTC`, `Europe/Madrid`), or `undefined` for a name this
 * server's time zone data does not know.
 */
export function zoneOffset(timeZone: string): ZoneOffsetAt | undefined {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
  } catch {
    return undefined;
  }
  return (atMs) => {
    const whole = Math.floor(atMs / 1_000) * 1_000;
    const parts = new Map(format.formatToParts(whole).map((part) => [part.type, part.value]));
    const [year, month, day, hour, minute, second] = FIELDS.map((field) =>
      Number(parts.get(field)),
    );
    const wall = Date.UTC(
      year ?? 1970,
      (month ?? 1) - 1,
      day ?? 1,
      hour ?? 0,
      minute ?? 0,
      second ?? 0,
    );
    return Math.round((wall - whole) / 1_000);
  };
}
