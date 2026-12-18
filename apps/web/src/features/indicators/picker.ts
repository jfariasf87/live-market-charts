// Ported from DegenView src/ui/chart/indicator_picker/mod.rs (`action_for`, `resolve_selection`,
// `read_keys`, `columns_for`, `meta_line`) (GPL-3.0-only).
// What the indicator picker decides, apart from how it is drawn: the catalog it lists for the
// chart, what a pick adds, how the keys move the selection, and the instance a pick puts on the
// chart. Volume, DegenView's one native here, is left out: the chart draws no volume series yet.
import type { BundledIndicator } from '@md/indicators/bundled';
import {
  type Availability,
  allEntries,
  availability,
  type CatalogEntry,
  type CatalogTarget,
} from '@md/indicators/catalog';
import { PINE_ENGINE, type PineInstanceConfig, type PineScriptRef } from '@md/protocol/layout';
import type { ScriptSummary } from '@md/protocol/pine';
import { en, type Messages } from '../../i18n/index.ts';

/** What a pick asks the chart to do. */
export type PickerAction =
  | { readonly kind: 'add_bundled'; readonly indicator: BundledIndicator }
  | { readonly kind: 'add_script'; readonly script: ScriptSummary };

/** The picker's catalog: the bundled scripts, then the saved ones that run (not libraries). */
export function pickerEntries(scripts: readonly ScriptSummary[]): CatalogEntry[] {
  return allEntries(scripts.filter((script) => script.kind !== 'library')).filter(
    (entry) => entry.origin !== 'native',
  );
}

/** The chart action behind an entry's button, or `null` when it is blocked. */
export function actionFor(entry: CatalogEntry, status: Availability): PickerAction | null {
  if (status.kind === 'blocked' || status.kind === 'remove') return null;
  if (entry.bundled !== null) return { kind: 'add_bundled', indicator: entry.bundled };
  if (entry.script !== null) return { kind: 'add_script', script: entry.script };
  return null;
}

/** What Return adds: never a take-off, which is the button's job. */
export function returnAction(entry: CatalogEntry, target: CatalogTarget | null) {
  const status = availability(entry, target);
  return status.kind === 'remove' ? null : actionFor(entry, status);
}

/** The keys the picker takes. */
export type PickerKey = 'down' | 'up' | 'left' | 'right' | 'enter' | 'shift_enter' | 'favorite';

/**
 * The picker's reading of a key press: arrows and Return always; Left and Right only while the
 * search field is empty or does not have the keyboard; F only when nothing is being typed.
 */
export function pickerKey(
  event: {
    readonly key: string;
    readonly shiftKey: boolean;
    readonly altKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
  },
  searchFocused: boolean,
  queryEmpty: boolean,
): PickerKey | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  const sideways = !searchFocused || queryEmpty;
  switch (event.key) {
    case 'ArrowDown':
      return event.shiftKey ? null : 'down';
    case 'ArrowUp':
      return event.shiftKey ? null : 'up';
    case 'ArrowLeft':
      return sideways && !event.shiftKey ? 'left' : null;
    case 'ArrowRight':
      return sideways && !event.shiftKey ? 'right' : null;
    case 'Enter':
      return event.shiftKey ? 'shift_enter' : 'enter';
    case 'f':
    case 'F':
      return !searchFocused && !event.shiftKey ? 'favorite' : null;
    default:
      return null;
  }
}

/** Cards per row for a grid area `width` wide. */
export function columnsFor(width: number): number {
  if (width >= 600) return 3;
  if (width >= 360) return 2;
  return 1;
}

/**
 * The selection after `key` in `flat`, by its stored key: Down and Up a row of `columns`, Left and
 * Right one card, the ends holding. Without a selection it is the first card.
 */
export function moveSelection(
  flat: readonly CatalogEntry[],
  selected: string | null,
  key: PickerKey | null,
  columns: number,
): string | null {
  if (flat.length === 0) return null;
  const found = flat.findIndex((entry) => entry.storedKey === selected);
  const current = Math.max(found, 0);
  const last = flat.length - 1;
  let next = current;
  if (key === 'down') next = Math.min(current + columns, last);
  if (key === 'up') next = Math.max(current - columns, 0);
  if (key === 'right') next = Math.min(current + 1, last);
  if (key === 'left') next = Math.max(current - 1, 0);
  return flat[next]?.storedKey ?? null;
}

/** `Momentum · Separate pane`, `Trend · Overlay`, `Your script`. */
export function metaLine(entry: CatalogEntry, messages: Messages = en): string {
  const placement = entry.overlay
    ? messages.indicators.meta.overlay
    : messages.indicators.meta.separatePane;
  return entry.family === null
    ? messages.indicators.meta.yourScript
    : `${messages.indicators.families[entry.family]} · ${placement}`;
}

/** The chart's script ids, as availability reads them (`builtin:<id>` for a bundled one). */
export function onChartScriptIds(instances: readonly PineInstanceConfig[]): string[] {
  return instances.flatMap((instance) => {
    const script = instance.script;
    if (script === undefined) return [];
    return [script.kind === 'bundled' ? `builtin:${script.id}` : script.id];
  });
}

/** A new instance id: random, so two devices editing one layout never make the same. */
function newInstanceId(): string {
  return globalThis.crypto.randomUUID();
}

/** A script put on the chart as it is now, after the ones already there, at its defaults. */
export function newInstance(
  name: string,
  source: string,
  script: PineScriptRef,
): PineInstanceConfig {
  return {
    id: newInstanceId(),
    script,
    name: name.trim().slice(0, 200) || 'Script',
    source,
    inputs: {},
    visible: true,
    styleOverrides: {},
    engine: PINE_ENGINE,
    visualOrder: 'script',
    paneCollapsed: false,
  };
}
