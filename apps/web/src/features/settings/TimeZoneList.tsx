// The list a time zone is picked from, on the Settings page and from a chart's time-axis corner:
// a search field over Local, UTC and every zone the browser knows, the zone in use checked. A tap
// on a row picks it.
import { Check } from 'lucide-react';
import { useId, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { TextField } from '../../ui/TextField.tsx';
import { zoneChoices, zoneLabel, zoneShows } from './zone.ts';

export interface TimeZoneListProps {
  /** The zone in use: `local` or an IANA name. */
  readonly value: string;
  readonly onPick: (zone: string) => void;
  /** The search field takes the keys as the list opens (the chart's corner). */
  readonly autoFocus?: boolean;
}

/** The searchable list of zones. */
export function TimeZoneList({ value, onPick, autoFocus = false }: TimeZoneListProps) {
  const m = useMessages();
  const [search, setSearch] = useState('');
  const listId = useId();
  const zones = zoneChoices(value, search, m);
  return (
    <div className="flex w-max max-w-full flex-col gap-2">
      <TextField
        label={m.settings.timeZone.searchLabel}
        type="search"
        value={search}
        placeholder={m.settings.timeZone.searchPlaceholder}
        autoFocus={autoFocus}
        aria-controls={listId}
        onChange={(event) => setSearch(event.target.value)}
      />
      {zones.length === 0 ? (
        <p className="px-1 text-caption text-text-secondary">{m.settings.timeZone.noMatch}</p>
      ) : (
        <ul
          id={listId}
          aria-label={m.settings.timeZone.listLabel}
          className="flex max-h-64 flex-col overflow-y-auto rounded-md border border-card-border"
        >
          {zones.map((zone) => {
            const picked = zone === value;
            return (
              <li key={zone}>
                <button
                  type="button"
                  aria-pressed={picked}
                  onClick={() => onPick(zone)}
                  className={cx(
                    'flex min-h-8 w-full items-center gap-2 px-2.5 text-start hover:bg-hover coarse:min-h-11',
                    picked && 'bg-selected',
                  )}
                >
                  <span className="flex size-4 shrink-0 items-center justify-center">
                    {picked ? <Check size={14} aria-hidden /> : null}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{zoneLabel(zone, m)}</span>
                  {zoneShows(zone) ? null : (
                    <span className="shrink-0 text-caption text-text-secondary">
                      {m.settings.timeZone.shownAsUtc}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
