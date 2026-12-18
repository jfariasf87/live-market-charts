// How much one layout may hold, beyond the protocol's own bounds. The personal app adds no limit of
// its own; an app that does (the online site's charts and indicators per layout) passes it in
// `Services`, and the layout refuses an edit that would go past it, saying which limit in the
// active catalog's words (`layout.limits`).
import { type LayoutContent, MAX_CHARTS_PER_LAYOUT } from '@md/protocol/layout';
import type { Messages } from '../i18n/en.ts';
import { useOptionalServices } from './services.tsx';

/** The limits a layout edit can meet. */
export type LimitKind = 'charts' | 'indicators';

export interface LayoutLimits {
  /** The most charts on one layout. */
  readonly maxCharts: number;
  /** The most Pine indicators on all the charts of one layout together; `null`: no limit. */
  readonly maxIndicators: number | null;
}

/** The personal app's: the protocol's bounds and nothing more. */
export const NO_EXTRA_LIMITS: LayoutLimits = {
  maxCharts: MAX_CHARTS_PER_LAYOUT,
  maxIndicators: null,
};

/** The indicators on every chart of `content`. */
export function indicatorCount(content: Pick<LayoutContent, 'charts'>): number {
  return content.charts.reduce((sum, chart) => sum + chart.pineInstances.length, 0);
}

/**
 * The limit an edit from `before` to `after` goes past, if any. An edit that leaves a layout over a
 * limit no fuller than it was (one opened from before the limit, an edit elsewhere) is let through.
 */
export function limitCrossed(
  limits: LayoutLimits,
  before: Pick<LayoutContent, 'charts'>,
  after: Pick<LayoutContent, 'charts'>,
): LimitKind | null {
  const charts = after.charts.length;
  if (charts > limits.maxCharts && charts > before.charts.length) return 'charts';
  const indicators = indicatorCount(after);
  if (
    limits.maxIndicators !== null &&
    indicators > limits.maxIndicators &&
    indicators > indicatorCount(before)
  ) {
    return 'indicators';
  }
  return null;
}

/** What a refused edit says of `kind`'s limit. */
export function limitMessage(kind: LimitKind, limits: LayoutLimits, messages: Messages): string {
  return kind === 'charts'
    ? messages.layout.limits.charts(limits.maxCharts)
    : messages.layout.limits.indicators(limits.maxIndicators ?? 0);
}

/** The app's layout limits. */
export function useLayoutLimits(): LayoutLimits {
  return useOptionalServices()?.limits ?? NO_EXTRA_LIMITS;
}
