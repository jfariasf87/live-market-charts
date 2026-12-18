// Ported from DegenView src/ui/chart/indicator_strip.rs (`items`, `Item::mark`, `control_buttons`,
// `remove_action`, `VISIBLE_CHIP_LIMIT`) (GPL-3.0-only).
// The chart's scripts as the chips over its top left: newest first, three of them before the rest
// fold into a "+N" pill, each with what it says beside its name (a failure outranks a run under
// way) and its controls. DegenView's built-in chips are Pine scripts here, so every chip is one.
import type { PineInstanceConfig, PineInstanceId } from '@md/protocol/layout';
import { en, type Messages } from '../../i18n/index.ts';
import type { InstanceProblem } from '../pine-runtime/problems.ts';
import type { InstanceStatus } from '../pine-runtime/runtime.ts';

/** The strip shows this many chips before folding the rest into a "+N" pill. */
export const VISIBLE_CHIP_LIMIT = 3;

/** One chip. */
export interface StripItem {
  readonly id: PineInstanceId;
  readonly title: string;
  readonly visible: boolean;
  readonly problem: InstanceProblem | null;
  /** The script is still running and has been for a while. */
  readonly busy: boolean;
}

/** What a chip says about its script beside the name. */
export type Mark = 'warning' | 'busy';

/** The strip's items, left to right: the chart's scripts newest first. */
export function stripItems(
  instances: readonly PineInstanceConfig[],
  statuses: ReadonlyMap<PineInstanceId, InstanceStatus>,
): StripItem[] {
  return [...instances].reverse().map((instance) => {
    const status = statuses.get(instance.id);
    return {
      id: instance.id,
      title: instance.name,
      visible: instance.visible,
      problem: status?.problem ?? null,
      busy: status?.busy ?? false,
    };
  });
}

/** The chips drawn, and the rest in the pill: the oldest fold first. */
export function foldItems(items: readonly StripItem[]): {
  readonly chips: readonly StripItem[];
  readonly folded: readonly StripItem[];
} {
  return { chips: items.slice(0, VISIBLE_CHIP_LIMIT), folded: items.slice(VISIBLE_CHIP_LIMIT) };
}

/** The mark beside the name: a failure outranks a run in progress. */
export function markOf(item: StripItem): Mark | null {
  if (item.problem !== null) return 'warning';
  return item.busy ? 'busy' : null;
}

/** What one of a chip's controls does. */
export type StripAction =
  | { readonly kind: 'toggle_visible'; readonly id: PineInstanceId }
  | { readonly kind: 'settings'; readonly id: PineInstanceId }
  | { readonly kind: 'remove'; readonly id: PineInstanceId }
  | { readonly kind: 'retry'; readonly id: PineInstanceId };

/** A control of a chip: its words and what it does. */
export interface StripControl {
  readonly label: string;
  readonly action: StripAction;
}

/** The controls a chip shows before its x: its eye, then its settings. */
export function controlButtons(item: StripItem, messages: Messages = en): StripControl[] {
  return [
    {
      label: item.visible ? messages.indicators.strip.hide : messages.indicators.strip.show,
      action: { kind: 'toggle_visible', id: item.id },
    },
    { label: messages.indicators.strip.settings, action: { kind: 'settings', id: item.id } },
  ];
}

/** What the x does. */
export function removeAction(item: StripItem): StripAction {
  return { kind: 'remove', id: item.id };
}

/** The chart's scripts after a chip's control: shown or hidden, or one fewer. */
export function applyStripAction(
  instances: readonly PineInstanceConfig[],
  action: StripAction,
): readonly PineInstanceConfig[] {
  switch (action.kind) {
    case 'toggle_visible':
      return instances.map((instance) =>
        instance.id === action.id ? { ...instance, visible: !instance.visible } : instance,
      );
    case 'remove':
      return instances.filter((instance) => instance.id !== action.id);
    case 'settings':
    case 'retry':
      return instances;
  }
}
