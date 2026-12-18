// Ported from DegenView src/ui/workspace/link_charts.rs (GPL-3.0-only).
// Toolbar "Link charts" popover: switches for syncing symbol, timeframe, crosshair, horizontal
// position, and zoom level across the layout's charts. Every switch saves as it is toggled;
// price-based charts that cannot participate in time/crosshair sync are named in the note.
import { Link2, Unlink } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { Switch } from '../../ui/Switch.tsx';
import { ToolbarButton } from '../chart/controls.tsx';
import { useLayoutSession } from './context.tsx';
import { anyLinkActive, unlinkedChartNames } from './linking.ts';

/** Toolbar trigger and popover for layout linking and time sync settings. */
export function LinkChartsPopover() {
  const m = useMessages();
  const l = m.layout.link;
  const { session, state } = useLayoutSession();
  const active = state.active;
  if (active === null) return null;

  const { linking, timeSync, charts } = active;
  const linked = anyLinkActive(linking, timeSync);
  const excluded = unlinkedChartNames(charts, m);
  const label = linked ? l.titleActive : l.titleOff;

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <ToolbarButton
          aria-label={l.buttonLabel}
          title={label}
          className={cx(linked && charts.length > 1 && 'bg-selected')}
        >
          {linked ? (
            <Link2 size={16} aria-hidden className="text-text" />
          ) : (
            <Unlink size={16} aria-hidden className="text-text-secondary" />
          )}
        </ToolbarButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          side="bottom"
          sideOffset={6}
          collisionPadding={8}
          aria-label={l.buttonLabel}
          className="z-50 flex w-[min(300px,calc(100vw-16px))] flex-col gap-2 rounded-lg bg-surface p-3 shadow-float"
        >
          <p className="text-body font-semibold text-text">{l.heading}</p>
          <div className="flex flex-col gap-1.5">
            <Switch
              label={l.syncSymbol}
              checked={linking.symbol}
              onChange={(symbol) => session.setLinking({ symbol })}
            />
            <Switch
              label={l.syncTimeframe}
              checked={linking.interval}
              onChange={(interval) => session.setLinking({ interval })}
            />
            <Switch
              label={l.syncCrosshair}
              checked={linking.crosshair}
              onChange={(crosshair) => session.setLinking({ crosshair })}
            />
            <div className="my-1 h-px bg-separator" />
            <Switch
              label={l.syncHorizontalPosition}
              checked={timeSync.horizontalPosition}
              onChange={(horizontalPosition) => session.setTimeSync({ horizontalPosition })}
            />
            <Switch
              label={l.syncZoomLevel}
              checked={timeSync.horizontalZoom}
              onChange={(horizontalZoom) => session.setTimeSync({ horizontalZoom })}
            />
          </div>
          <div className="border-t border-separator pt-2 text-caption text-text-secondary">
            <p>{l.verticalIndependent}</p>
            {excluded.length > 0 ? (
              <p className="mt-1">{l.excludedNote(excluded.join(', '))}</p>
            ) : null}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
