// Pure layout edits that respect `LayoutLinking` (symbol, interval, crosshair) and `TimeSync`
// (horizontalPosition, horizontalZoom).
import { effectiveChartType, isSyntheticChartType } from '@md/core/chart/kind';
import { displaySymbol, sameMarket } from '@md/core/market/instrument';
import type { MarketRef, Timeframe } from '@md/protocol/base';
import type {
  ChartConfig,
  ChartId,
  ChartType,
  LayoutContent,
  LayoutLinking,
  PineInstanceConfig,
  PriceScaleMode,
  TimeSync,
} from '@md/protocol/layout';
import { en, type Messages } from '../../i18n/index.ts';
import { findActiveChart } from './grid.ts';
import { movedChart } from './views.ts';

function mapChart(
  content: LayoutContent,
  chartId: ChartId,
  update: (chart: ChartConfig) => ChartConfig,
): LayoutContent {
  let changed = false;
  const charts = content.charts.map((chart) => {
    if (chart.id !== chartId) return chart;
    const next = update(chart);
    if (next !== chart) changed = true;
    return next;
  });
  return changed ? { ...content, charts } : content;
}

/**
 * Changes the market of `chartId`, or of every chart in the layout when `linking.symbol` is on.
 */
export function updateChartMarket(
  content: LayoutContent,
  chartId: ChartId,
  market: MarketRef,
  title?: string,
): LayoutContent {
  const applyTo = (chart: ChartConfig): ChartConfig => {
    const nextTitle = title ?? undefined;
    if (sameMarket(chart.market, market) && chart.title === nextTitle) return chart;
    const { title: _oldTitle, ...rest } = chart;
    const next: ChartConfig = {
      ...rest,
      market: { source: market.source, symbol: market.symbol },
      ...(nextTitle === undefined ? {} : { title: nextTitle }),
    };
    // A new title alone leaves the chart where it is looking.
    return sameMarket(chart.market, market) ? next : movedChart(chart, next);
  };
  if (content.linking.symbol) {
    let changed = false;
    const charts = content.charts.map((chart) => {
      const next = applyTo(chart);
      if (next !== chart) changed = true;
      return next;
    });
    return changed ? { ...content, charts } : content;
  }
  return mapChart(content, chartId, applyTo);
}

/**
 * Changes the timeframe of `chartId`, or of every chart in the layout when `linking.interval` is on.
 */
export function updateChartTimeframe(
  content: LayoutContent,
  chartId: ChartId,
  timeframe: Timeframe,
): LayoutContent {
  const applyTo = (chart: ChartConfig): ChartConfig =>
    chart.timeframe === timeframe ? chart : movedChart(chart, { ...chart, timeframe });
  if (content.linking.interval) {
    let changed = false;
    const charts = content.charts.map((chart) => {
      const next = applyTo(chart);
      if (next !== chart) changed = true;
      return next;
    });
    return changed ? { ...content, charts } : content;
  }
  return mapChart(content, chartId, applyTo);
}

/** Changes the chart type of `chartId` only (chart type is always per-chart). */
export function updateChartType(
  content: LayoutContent,
  chartId: ChartId,
  chartType: ChartType,
): LayoutContent {
  return mapChart(content, chartId, (chart) =>
    chart.chartType === chartType ? chart : { ...chart, chartType },
  );
}

/** Changes the price-scale mode of `chartId` only (vertical scales remain independent). */
export function updateChartScaleMode(
  content: LayoutContent,
  chartId: ChartId,
  scaleMode: PriceScaleMode,
): LayoutContent {
  return mapChart(content, chartId, (chart) =>
    chart.scaleMode === scaleMode ? chart : { ...chart, scaleMode },
  );
}

/** Replaces the Pine instances of `chartId`. */
export function updateChartPineInstances(
  content: LayoutContent,
  chartId: ChartId,
  pineInstances: readonly PineInstanceConfig[],
): LayoutContent {
  return mapChart(content, chartId, (chart) => ({
    ...chart,
    pineInstances: [...pineInstances],
  }));
}

/**
 * Updates `content.linking`. Per `@md/protocol/layout`, turning `symbol` or `interval` on adopts
 * the focused (or first) chart's value across every chart in the layout.
 */
export function updateLinking(
  content: LayoutContent,
  patch: Partial<LayoutLinking>,
  activeChartId: ChartId | null = null,
): LayoutContent {
  const nextLinking: LayoutLinking = { ...content.linking, ...patch };
  if (
    nextLinking.symbol === content.linking.symbol &&
    nextLinking.interval === content.linking.interval &&
    nextLinking.crosshair === content.linking.crosshair
  ) {
    return content;
  }
  const leader = findActiveChart(content, activeChartId);
  let charts = content.charts;
  if (leader !== undefined) {
    const syncSymbol = !content.linking.symbol && nextLinking.symbol;
    const syncInterval = !content.linking.interval && nextLinking.interval;
    if (syncSymbol || syncInterval) {
      charts = content.charts.map((chart) => {
        let updated = chart;
        if (syncSymbol && !sameMarket(updated.market, leader.market)) {
          const { title: _oldTitle, ...rest } = updated;
          updated = {
            ...rest,
            market: { source: leader.market.source, symbol: leader.market.symbol },
            ...(leader.title === undefined ? {} : { title: leader.title }),
          };
        }
        if (syncInterval && updated.timeframe !== leader.timeframe) {
          updated = { ...updated, timeframe: leader.timeframe };
        }
        return updated === chart ? chart : movedChart(chart, updated);
      });
    }
  }
  return { ...content, linking: nextLinking, charts };
}

/**
 * Updates `content.timeSync`. Turning a switch on moves nothing until the next navigation; turning
 * one off leaves every chart where it is (chart-sync.md).
 */
export function updateTimeSync(content: LayoutContent, patch: Partial<TimeSync>): LayoutContent {
  const nextTimeSync: TimeSync = { ...content.timeSync, ...patch };
  if (
    nextTimeSync.horizontalPosition === content.timeSync.horizontalPosition &&
    nextTimeSync.horizontalZoom === content.timeSync.horizontalZoom
  ) {
    return content;
  }
  return { ...content, timeSync: nextTimeSync };
}

/** Whether any linking or time-sync switch is enabled on the layout. */
export function anyLinkActive(linking: LayoutLinking, timeSync: TimeSync): boolean {
  return (
    linking.symbol ||
    linking.interval ||
    linking.crosshair ||
    timeSync.horizontalPosition ||
    timeSync.horizontalZoom
  );
}

/**
 * Charts that cannot participate in time or crosshair sync because they draw a price-based type
 * (`chart-sync.md`, Which charts take part).
 */
export function unlinkedChartNames(
  charts: readonly ChartConfig[],
  messages: Messages = en,
): string[] {
  const names: string[] = [];
  for (const chart of charts) {
    const effective = effectiveChartType(chart.chartType, chart.market.source);
    if (isSyntheticChartType(effective)) {
      const symbol = displaySymbol(chart.market.source, chart.market.symbol);
      const label = messages.chartTypes[effective];
      names.push(`${symbol} (${label})`);
    }
  }
  return names;
}
