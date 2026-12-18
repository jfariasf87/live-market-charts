// Ported from DegenView src/ui/chart/indicator_strip.rs (`show`, `chip`, `count_pill`,
// `overflow_list`, `item_menu`) (GPL-3.0-only).
// The chart's scripts over its top left, newest first: a chip each, three of them before a "+N"
// pill folds in the rest. A chip says beside its name that its last run failed (a triangle) or that
// a slow one is under way (the candles). Its eye, its settings and its x show on a mouse's hover; a
// press of the chip, a tap on a touch screen, opens its menu: Hide or Show, Settings…, Remove, and
// when the script failed, why, with Try again when that is what it waits for.
import type { PineInstanceConfig, PineInstanceId } from '@md/protocol/layout';
import {
  ChevronDown,
  Eye,
  EyeOff,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import type { ReactNode } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { MENU_PANEL } from '../../ui/Menu.tsx';
import type { InstanceStatus } from '../pine-runtime/runtime.ts';
import {
  applyStripAction,
  controlButtons,
  foldItems,
  markOf,
  removeAction,
  type StripAction,
  type StripItem,
  stripItems,
} from './strip.ts';

export interface IndicatorStripProps {
  readonly instances: readonly PineInstanceConfig[];
  readonly statuses: ReadonlyMap<PineInstanceId, InstanceStatus>;
  readonly onInstances: (next: readonly PineInstanceConfig[]) => void;
  readonly onRetry: (id: PineInstanceId) => void;
  readonly onSettings: (id: PineInstanceId) => void;
}

const ROW =
  'flex h-7 cursor-default select-none items-center gap-2 whitespace-nowrap rounded-md px-2 outline-none coarse:h-11 data-[highlighted]:bg-selected';

/** The mark beside a chip's name. */
function MarkOf({ item }: { readonly item: StripItem }) {
  const m = useMessages();
  const mark = markOf(item);
  if (mark === 'warning') {
    return (
      <TriangleAlert
        size={11}
        aria-label={m.indicators.strip.scriptFailed}
        className="shrink-0 text-caution"
      />
    );
  }
  if (mark === 'busy') return <LoadingIndicator size={11} label={m.indicators.strip.running} />;
  return null;
}

/** A chip's menu rows: its problem first, then what can be done with it. */
function ItemRows({
  item,
  act,
}: {
  readonly item: StripItem;
  readonly act: (action: StripAction) => void;
}) {
  const m = useMessages();
  return (
    <>
      {item.problem === null ? null : (
        <>
          <p
            role="alert"
            className="max-w-72 whitespace-normal px-2 py-1.5 text-caption text-text-secondary"
          >
            {item.problem.message}
          </p>
          {item.problem.retry ? (
            <DropdownMenu.Item className={ROW} onSelect={() => act({ kind: 'retry', id: item.id })}>
              <RotateCcw size={14} aria-hidden className="text-text-secondary" />
              {m.common.tryAgain}
            </DropdownMenu.Item>
          ) : null}
          <DropdownMenu.Separator className="my-1 h-px bg-separator" />
        </>
      )}
      {controlButtons(item, m).map((control) => (
        <DropdownMenu.Item
          key={control.action.kind}
          className={ROW}
          onSelect={() => act(control.action)}
        >
          <ControlIcon control={control.action.kind} visible={item.visible} size={14} />
          {control.action.kind === 'settings' ? m.indicators.strip.settingsEllipsis : control.label}
        </DropdownMenu.Item>
      ))}
      <DropdownMenu.Separator className="my-1 h-px bg-separator" />
      <DropdownMenu.Item className={cx(ROW, 'text-down')} onSelect={() => act(removeAction(item))}>
        <Trash2 size={14} aria-hidden />
        {m.indicators.strip.remove}
      </DropdownMenu.Item>
    </>
  );
}

/** A control's glyph: the eye open or shut, or the sliders. */
function ControlIcon({
  control,
  visible,
  size,
}: {
  readonly control: StripAction['kind'];
  readonly visible: boolean;
  readonly size: number;
}) {
  if (control === 'settings') return <SlidersHorizontal size={size} aria-hidden />;
  return visible ? <EyeOff size={size} aria-hidden /> : <Eye size={size} aria-hidden />;
}

/** A small bare button of a chip, shown while a mouse is over it. */
function ChipButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="hidden size-4 shrink-0 items-center justify-center rounded-full text-text-secondary group-focus-within:flex group-hover:flex hover:bg-hover hover:text-text coarse:!hidden"
    >
      {children}
    </button>
  );
}

/** One script's chip. */
function Chip({
  item,
  act,
}: {
  readonly item: StripItem;
  readonly act: (action: StripAction) => void;
}) {
  const m = useMessages();
  return (
    <div className="group pointer-events-auto flex h-5 shrink-0 items-center gap-1 rounded-full bg-card pe-1 ps-2 hover:bg-card-hover coarse:h-11 coarse:pe-2">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            aria-label={
              item.problem === null ? item.title : m.indicators.strip.chipFailed(item.title)
            }
            title={item.problem?.message}
            className={cx(
              'flex min-w-0 items-center gap-1 self-stretch text-[10px] font-medium outline-none coarse:text-caption',
              item.visible ? 'text-text/70' : 'text-text-secondary line-through',
            )}
          >
            <span className="max-w-[110px] truncate">{item.title}</span>
            <MarkOf item={item} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={4}
            collisionPadding={8}
            className={MENU_PANEL}
          >
            <ItemRows item={item} act={act} />
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {controlButtons(item, m).map((control) => (
        <ChipButton
          key={control.action.kind}
          label={m.indicators.strip.actionFor(control.label, item.title)}
          onClick={() => act(control.action)}
        >
          <ControlIcon control={control.action.kind} visible={item.visible} size={10} />
        </ChipButton>
      ))}
      <ChipButton
        label={m.indicators.strip.removeFor(item.title)}
        onClick={() => act(removeAction(item))}
      >
        <X size={10} aria-hidden />
      </ChipButton>
    </div>
  );
}

/** The "+N" pill: every folded script, each with its menu. */
function CountPill({
  items,
  act,
}: {
  readonly items: readonly StripItem[];
  readonly act: (action: StripAction) => void;
}) {
  const m = useMessages();
  const more = m.indicators.strip.moreIndicators(items.length);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={more}
          title={more}
          className="pointer-events-auto flex h-5 shrink-0 items-center gap-1 rounded-full bg-card px-2 text-[10px] font-medium text-text/70 outline-none hover:bg-card-hover data-[state=open]:bg-selected coarse:h-11 coarse:text-caption"
        >
          +{items.length}
          <ChevronDown size={8} aria-hidden />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className={MENU_PANEL}
        >
          <DropdownMenu.Label className="px-2 pt-1.5 pb-1 text-caption text-text-secondary">
            {m.indicators.buttonLabel}
          </DropdownMenu.Label>
          {items.map((item) => (
            <DropdownMenu.Sub key={item.id}>
              <DropdownMenu.SubTrigger className={ROW}>
                <span className={cx(!item.visible && 'text-text-secondary line-through')}>
                  {item.title}
                </span>
                <MarkOf item={item} />
              </DropdownMenu.SubTrigger>
              <DropdownMenu.Portal>
                <DropdownMenu.SubContent collisionPadding={8} className={MENU_PANEL}>
                  <ItemRows item={item} act={act} />
                </DropdownMenu.SubContent>
              </DropdownMenu.Portal>
            </DropdownMenu.Sub>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** The strip. Nothing at all on a chart without scripts. */
export function IndicatorStrip({
  instances,
  statuses,
  onInstances,
  onRetry,
  onSettings,
}: IndicatorStripProps) {
  const m = useMessages();
  const items = stripItems(instances, statuses);
  if (items.length === 0) return null;
  const act = (action: StripAction) => {
    if (action.kind === 'retry') onRetry(action.id);
    else if (action.kind === 'settings') onSettings(action.id);
    else onInstances(applyStripAction(instances, action));
  };
  const { chips, folded } = foldItems(items);
  return (
    <div
      role="toolbar"
      aria-label={m.indicators.strip.toolbarLabel}
      // The strip is as wide as the chart: only its chips take the pointer, and the chart keeps it
      // beside and between them, its crosshair with it.
      className="pointer-events-none flex max-w-full flex-wrap items-center gap-1"
    >
      {chips.map((item) => (
        <Chip key={item.id} item={item} act={act} />
      ))}
      {folded.length === 0 ? null : <CountPill items={folded} act={act} />}
    </div>
  );
}
