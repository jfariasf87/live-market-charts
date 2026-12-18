// A moment on a zone's clock, through `Intl`: fixed zones (New York's daylight saving, Kolkata's
// half hour), the device's own, and a name the runtime does not know.
import { describe, expect, it } from 'vitest';
import {
  deviceTimeZone,
  isKnownTimeZone,
  LOCAL_ZONE,
  timeZoneNames,
  zoneClock,
  zonedTimestamp,
} from './zone.ts';

const at = (iso: string): number => Date.parse(iso);

describe('a zone’s clock', () => {
  it('writes a moment on New York’s clock, standard and daylight time', () => {
    expect(zonedTimestamp(at('2026-01-15T12:00:00Z'), 'America/New_York')).toBe('2026-01-15 07:00');
    expect(zonedTimestamp(at('2026-07-15T12:00:00Z'), 'America/New_York')).toBe('2026-07-15 08:00');
    const clock = zoneClock('America/New_York');
    expect(clock.offsetMinutes(at('2026-01-15T12:00:00Z'))).toBe(-300);
    expect(clock.offsetMinutes(at('2026-07-15T12:00:00Z'))).toBe(-240);
    expect(clock.shortName(at('2026-01-15T12:00:00Z'))).toBe('EST');
    expect(clock.shortName(at('2026-07-15T12:00:00Z'))).toBe('EDT');
  });

  it('springs forward and falls back on the days daylight saving changes', () => {
    // 2026-03-08: 01:59 EST is followed by 03:00 EDT.
    expect(zonedTimestamp(at('2026-03-08T06:59:00Z'), 'America/New_York')).toBe('2026-03-08 01:59');
    expect(zonedTimestamp(at('2026-03-08T07:00:00Z'), 'America/New_York')).toBe('2026-03-08 03:00');
    // 2026-11-01: 01:30 comes twice, first in EDT, then in EST.
    expect(zonedTimestamp(at('2026-11-01T05:30:00Z'), 'America/New_York')).toBe('2026-11-01 01:30');
    expect(zonedTimestamp(at('2026-11-01T06:30:00Z'), 'America/New_York')).toBe('2026-11-01 01:30');
    const clock = zoneClock('America/New_York');
    expect(clock.wallClock(at('2026-11-01T05:30:00Z')).offsetMinutes).toBe(-240);
    expect(clock.wallClock(at('2026-11-01T06:30:00Z')).offsetMinutes).toBe(-300);
  });

  it('keeps Kolkata’s half hour, across midnight', () => {
    const clock = zoneClock('Asia/Kolkata');
    expect(clock.wallClock(at('2026-11-23T18:45:30Z'))).toEqual({
      year: 2026,
      month: 11,
      day: 24,
      hour: 0,
      minute: 15,
      second: 30,
      offsetMinutes: 330,
    });
    expect(zonedTimestamp(at('2026-11-23T18:29:00Z'), 'Asia/Kolkata')).toBe('2026-11-23 23:59');
    expect(clock.shortName(at('2026-11-23T18:45:30Z'))).toBe('GMT+5:30');
  });

  it('writes moments before 1970 and at the end of a year', () => {
    expect(zonedTimestamp(at('1969-12-31T23:59:00Z'), 'UTC')).toBe('1969-12-31 23:59');
    expect(zonedTimestamp(at('2027-01-01T04:59:00Z'), 'America/New_York')).toBe('2026-12-31 23:59');
  });

  it('is the device’s own zone for local, and UTC for a zone the runtime does not know', () => {
    const moment = at('2026-07-15T12:00:00Z');
    expect(zoneClock(LOCAL_ZONE).offsetMinutes(moment)).toBe(
      zoneClock(deviceTimeZone()).offsetMinutes(moment),
    );
    expect(zoneClock(LOCAL_ZONE).known).toBe(true);
    expect(isKnownTimeZone('Mars/Olympus_Mons')).toBe(false);
    const unknown = zoneClock('Mars/Olympus_Mons');
    expect(unknown.known).toBe(false);
    expect(unknown.timestamp(moment)).toBe('2026-07-15 12:00');
    expect(unknown.shortName(moment)).toBe('UTC');
    expect(zoneClock('America/New_York')).toBe(zoneClock('America/New_York'));
  });

  it('lists UTC first, then every zone the runtime knows', () => {
    const names = timeZoneNames();
    expect(names[0]).toBe('UTC');
    expect(names.filter((name) => name === 'UTC')).toHaveLength(1);
    expect(names).toContain('America/New_York');
    expect(names).toContain('Asia/Kolkata');
  });
});
