// The zone the app writes its times in: the `timeZone` setting, `local` (this device's zone, its
// daylight saving included) or an IANA zone. Every page that shows a time reads it here; the
// Settings page and the chart's time-axis corner choose it from the same list. The charts also read
// here whether they count down to the forming candle's close (`barCountdown`).
import { deviceTimeZone, isKnownTimeZone, LOCAL_ZONE, timeZoneNames } from '@md/core/format';
import { SETTINGS_DEFAULTS } from '@md/protocol/settings';
import { useQuery } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useApi } from '../../app/services.tsx';
import { settingsQuery } from '../../app/settings.ts';
import { en, type Messages } from '../../i18n/index.ts';
import { useChooseSettings } from './choose.ts';

/** The zone times are shown in now. */
export function useTimeZone(): string {
  const api = useApi();
  const settings = useQuery(settingsQuery(api));
  return settings.data?.settings.timeZone ?? SETTINGS_DEFAULTS.timeZone;
}

/** Whether the charts count down to the forming candle's close (the `barCountdown` setting). */
export function useBarCountdown(): boolean {
  const api = useApi();
  const settings = useQuery(settingsQuery(api));
  return settings.data?.settings.barCountdown ?? SETTINGS_DEFAULTS.barCountdown;
}

/** Chooses the zone times are shown in, from outside the Settings page: it shows at once. */
export function useChooseTimeZone(): (zone: string) => void {
  const choose = useChooseSettings();
  return useCallback((zone: string) => choose({ timeZone: zone }), [choose]);
}

/** The zone an IANA name is, as a person reads it: `America/New York`. */
function zoneName(zone: string): string {
  return zone.replaceAll('_', ' ');
}

/** What the list calls a zone: `Local (America/Bogota)`, `UTC`, `America/New York`. */
export function zoneLabel(zone: string, messages: Messages = en): string {
  return zone === LOCAL_ZONE
    ? messages.settings.timeZone.localLabel(zoneName(deviceTimeZone()))
    : zoneName(zone);
}

/**
 * The zones a person can pick, in order: Local, UTC, then every zone the browser knows, with the
 * saved one first when the browser does not know it. `search` keeps those whose name holds it,
 * whatever its case, a space standing for an underscore.
 */
export function zoneChoices(
  saved: string,
  search: string,
  messages: Messages = en,
): readonly string[] {
  const known = timeZoneNames().filter((zone) => zone !== 'UTC');
  const unknown = saved !== LOCAL_ZONE && saved !== 'UTC' && !known.includes(saved);
  const all = [LOCAL_ZONE, 'UTC', ...(unknown ? [saved] : []), ...known];
  const wanted = search.trim().toLowerCase().replaceAll('_', ' ');
  if (wanted === '') return all;
  return all.filter((zone) => {
    const label = zoneLabel(zone, messages).toLowerCase();
    return label.includes(wanted) || (zone === LOCAL_ZONE && 'local'.includes(wanted));
  });
}

/** Whether the browser can show times in `zone`; one it cannot shows them in UTC. */
export function zoneShows(zone: string): boolean {
  return isKnownTimeZone(zone);
}
