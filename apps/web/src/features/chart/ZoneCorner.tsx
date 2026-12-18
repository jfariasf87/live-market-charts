// The time zone's name at the right end of a chart's time axis, which the chart draws, and the tap
// target over it: it opens the list of zones the Settings page picks from, and a pick shows on
// every chart at once. On a touch screen its target reaches 44 px around the name.
import type { Rect } from '@md/chart/api';
import { Popover } from 'radix-ui';
import { useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { MENU_PANEL } from '../../ui/Menu.tsx';
import { TimeZoneList } from '../settings/TimeZoneList.tsx';
import { zoneLabel } from '../settings/zone.ts';

export interface ZoneCornerProps {
  /** Where the chart draws the zone's name, in the chart host's CSS pixels. */
  readonly place: Rect;
  /** The zone in use: `local` or an IANA name. */
  readonly zone: string;
  readonly onPick: (zone: string) => void;
}

/** The zone's tap target and its list. */
export function ZoneCorner({ place, zone, onPick }: ZoneCornerProps) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const label = m.chart.timeZoneButtonLabel(zoneLabel(zone, m));
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          style={{ left: place.x, top: place.y, width: place.width, height: place.height }}
          className={cx(
            'absolute rounded-[5px] hover:bg-hover/60 data-[state=open]:bg-selected/60',
            "coarse:before:absolute coarse:before:-inset-3 coarse:before:content-['']",
          )}
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          side="top"
          sideOffset={4}
          collisionPadding={8}
          aria-label={m.chart.timeZonesAriaLabel}
          className={cx(MENU_PANEL, 'p-2')}
        >
          <TimeZoneList
            value={zone}
            autoFocus
            onPick={(picked) => {
              setOpen(false);
              onPick(picked);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
