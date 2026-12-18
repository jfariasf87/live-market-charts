// Adding the open Pine script to the active chart of the active layout via `newInstance` and
// `LayoutSession.setPineInstances`. Libraries are refused with a clear user-facing reason.
import type { EntityId } from '@md/protocol/base';
import type { ChartConfig, PineInstanceConfig } from '@md/protocol/layout';
import type { ScriptType } from '@md/protocol/pine';
import { en, type Messages } from '../../i18n/en.ts';
import { newInstance } from '../indicators/picker.ts';
import type { LayoutLoadPhase, LayoutSession } from '../layout/session.ts';
import type { PineEditorError } from './errors.ts';

export type AddToChartEligibility =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: PineEditorError };

/**
 * Decides whether a script of `kind` can be added to `activeChart`. Libraries cannot run on a
 * chart directly and explain why; loading or missing layouts also explain why.
 */
export function evaluateAddToChart(
  options: {
    readonly kind: ScriptType | null;
    readonly activeChart: ChartConfig | null;
    readonly layoutPhase: LayoutLoadPhase;
  },
  m: Messages = en,
): AddToChartEligibility {
  const e = m.pineEditor.errors;
  if (options.kind === null) {
    return { ok: false, error: { kind: 'invalid', message: e.addOpenFirst } };
  }
  if (options.kind === 'library') {
    return { ok: false, error: { kind: 'library_refused', message: e.addLibraryRefused } };
  }
  if (options.layoutPhase === 'loading') {
    return { ok: false, error: { kind: 'no_chart', message: e.addLoadingChart } };
  }
  if (options.activeChart === null) {
    return { ok: false, error: { kind: 'no_chart', message: e.addNoActiveChart } };
  }
  return { ok: true };
}

export type AddToChartOutcome =
  | { readonly ok: true; readonly instance: PineInstanceConfig; readonly chart: ChartConfig }
  | { readonly ok: false; readonly error: PineEditorError };

/**
 * Adds the open script as a new instance on `activeChart` through `session.setPineInstances`,
 * then flushes the layout so the change persists immediately on the server.
 */
export async function addScriptToActiveChart(
  options: {
    readonly scriptId: EntityId;
    readonly name: string;
    readonly source: string;
    readonly kind: ScriptType;
    readonly activeChart: ChartConfig | null;
    readonly layoutPhase: LayoutLoadPhase;
    readonly session: Pick<LayoutSession, 'setPineInstances' | 'flush'>;
  },
  m: Messages = en,
): Promise<AddToChartOutcome> {
  const check = evaluateAddToChart(
    {
      kind: options.kind,
      activeChart: options.activeChart,
      layoutPhase: options.layoutPhase,
    },
    m,
  );
  if (!check.ok) return check;
  const chart = options.activeChart;
  if (chart === null) {
    return {
      ok: false,
      error: { kind: 'no_chart', message: m.pineEditor.errors.addNoActiveChart },
    };
  }
  const instance = newInstance(options.name, options.source, {
    kind: 'library',
    id: options.scriptId,
  });
  options.session.setPineInstances(chart.id, [...chart.pineInstances, instance]);
  await options.session.flush();
  return { ok: true, instance, chart };
}
