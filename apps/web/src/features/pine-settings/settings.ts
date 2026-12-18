// Ported from DegenView src/ui/pine/settings_popover.rs (`PineSettingsPopover::open`,
// `visible_page`, `applied_style`) (GPL-3.0-only).
// What the settings dialog decides: its title, which page it shows, and what Apply hands the chart:
// the inputs (a change re-runs the script) and the style choices that still belong to an output
// the script draws (a change only restyles it).
import type { PineInstanceConfig } from '@md/protocol/layout';
import type {
  Declaration,
  InputDefinition,
  InputValues,
  StyleOverrides,
  StyleRow,
} from '@md/protocol/pine';
import { en, type Messages } from '../../i18n/en.ts';
import { pruneValues } from './inputs.ts';
import { pruned } from './style.ts';

export type Page = 'inputs' | 'style';

/** The dialog's title: the script's declared title, else "Script". */
export function dialogTitle(declaration: Declaration | null, m: Messages = en): string {
  const declared = declaration?.title.trim() ?? '';
  return declared.length === 0 ? m.pineSettings.defaultTitle : declared;
}

/**
 * The page to show: the chosen one when the script has it, else the one it does have. A script
 * with neither shows the (empty) inputs page.
 */
export function visiblePage(hasInputs: boolean, hasStyle: boolean, chosen: Page): Page {
  if (!hasInputs && hasStyle) return 'style';
  if (hasInputs && hasStyle) return chosen;
  return 'inputs';
}

/** The style choices that still belong to an output the script draws (all, before it has run). */
export function appliedStyle(style: StyleOverrides, rows: readonly StyleRow[]): StyleOverrides {
  return rows.length === 0 ? style : pruned(style, rows);
}

/**
 * The instance as Apply leaves it. Ours: values of inputs the script no longer has, or has with
 * another type, are dropped with it.
 */
export function appliedInstance(
  instance: PineInstanceConfig,
  inputs: InputValues,
  schema: readonly InputDefinition[],
  style: StyleOverrides,
  rows: readonly StyleRow[],
): PineInstanceConfig {
  return {
    ...instance,
    inputs: pruneValues(inputs, schema),
    styleOverrides: appliedStyle(style, rows),
  };
}
