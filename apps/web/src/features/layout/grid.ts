// Pure layout grid and chart configuration operations over `@md/protocol/layout`.
// Keeps `charts` strictly in column-major order matching `grid.columns.flat()`, enforces
// `MAX_CHARTS_PER_LAYOUT`, validates layout names, and computes structural equality for dirty
// detection and no-op undo filtering.
import type { MarketRef, Timeframe } from '@md/protocol/base';
import {
  type ChartConfig,
  type ChartId,
  type ChartType,
  DEFAULT_LAYOUT_LINKING,
  DEFAULT_TIME_SYNC,
  type LayoutContent,
  type LayoutGrid,
  LayoutName,
  MAX_CHARTS_PER_LAYOUT,
  type PineInstanceConfig,
  type PriceScaleMode,
} from '@md/protocol/layout';
import { en, type Messages } from '../../i18n/index.ts';

/** One layout grid shape in the grid picker. */
export interface GridPreset {
  readonly id: string;
  readonly label: string;
  /** Number of stacked charts in each column, left to right. */
  readonly rowsPerColumn: readonly number[];
  readonly chartCount: number;
}

/** Localised label for a grid preset. */
export function gridPresetLabel(preset: GridPreset, messages: Messages = en): string {
  const presets: Readonly<Record<string, string>> = messages.layout.grid.presets;
  return presets[preset.id] ?? preset.label;
}

/** Standard grid presets from 1 chart up to `MAX_CHARTS_PER_LAYOUT` (16). */
export const GRID_PRESETS: readonly GridPreset[] = [
  { id: '1', label: 'Single chart', rowsPerColumn: [1], chartCount: 1 },
  { id: '2-cols', label: '2 columns', rowsPerColumn: [1, 1], chartCount: 2 },
  { id: '2-rows', label: '2 rows', rowsPerColumn: [2], chartCount: 2 },
  { id: '3-cols', label: '3 columns', rowsPerColumn: [1, 1, 1], chartCount: 3 },
  { id: '3-split', label: '1 left, 2 right', rowsPerColumn: [1, 2], chartCount: 3 },
  { id: '4-grid', label: '2×2 grid', rowsPerColumn: [2, 2], chartCount: 4 },
  { id: '6-grid', label: '3×2 grid', rowsPerColumn: [2, 2, 2], chartCount: 6 },
  { id: '9-grid', label: '3×3 grid', rowsPerColumn: [3, 3, 3], chartCount: 9 },
  { id: '16-grid', label: '4×4 grid (16)', rowsPerColumn: [4, 4, 4, 4], chartCount: 16 },
];

/** Defaults used when creating a fresh chart or initial layout. */
export interface ChartSeed {
  readonly market: MarketRef;
  readonly timeframe: Timeframe;
  readonly chartType: ChartType;
  readonly scaleMode?: PriceScaleMode;
  readonly pineInstances?: readonly PineInstanceConfig[];
}

/** Creates a valid `ChartConfig` with `id` and `seed`. */
export function createChartConfig(id: ChartId, seed: ChartSeed): ChartConfig {
  return {
    id,
    market: { source: seed.market.source, symbol: seed.market.symbol },
    timeframe: seed.timeframe,
    chartType: seed.chartType,
    scaleMode: seed.scaleMode ?? 'regular',
    pineInstances: seed.pineInstances === undefined ? [] : [...seed.pineInstances],
    overlays: [],
  };
}

/** Creates a single-chart default `LayoutContent`. */
export function createDefaultLayoutContent(chartId: ChartId, seed: ChartSeed): LayoutContent {
  return {
    grid: { columns: [[chartId]] },
    charts: [createChartConfig(chartId, seed)],
    linking: { ...DEFAULT_LAYOUT_LINKING },
    timeSync: { ...DEFAULT_TIME_SYNC },
    autosave: true,
  };
}

/** Generates a random `LocalId`-compatible chart id (`[A-Za-z0-9_-]{1,64}`). */
export function randomChartId(): ChartId {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === 'function') {
    return `c_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Returns the active chart if present, otherwise the first chart in the layout. */
export function findActiveChart(
  content: LayoutContent,
  activeChartId: ChartId | null,
): ChartConfig | undefined {
  if (activeChartId !== null) {
    const found = content.charts.find((chart) => chart.id === activeChartId);
    if (found !== undefined) return found;
  }
  return content.charts[0];
}

/** Returns the `GridPreset` matching `grid`, or `null` for a custom arrangement. */
export function matchingGridPreset(grid: LayoutGrid): GridPreset | null {
  const shape = grid.columns.map((column) => column.length);
  return (
    GRID_PRESETS.find(
      (preset) =>
        preset.rowsPerColumn.length === shape.length &&
        preset.rowsPerColumn.every((rows, index) => rows === shape[index]),
    ) ?? null
  );
}

/** Packs `charts` into `columns` following `rowsPerColumn`, keeping grid order exact. */
function packColumns(
  charts: readonly ChartConfig[],
  rowsPerColumn: readonly number[],
): ChartId[][] {
  const columns: ChartId[][] = [];
  let cursor = 0;
  for (const count of rowsPerColumn) {
    const slice = charts.slice(cursor, cursor + count).map((chart) => chart.id);
    if (slice.length > 0) columns.push(slice);
    cursor += count;
  }
  return columns;
}

/**
 * Applies `preset` to `content`: keeps existing charts in order up to `preset.chartCount`, creates
 * new charts from `template` (the active or first chart) when growing, and packs columns cleanly.
 */
export function applyGridPreset(
  content: LayoutContent,
  preset: GridPreset,
  newId: () => ChartId,
  activeChartId: ChartId | null = null,
): LayoutContent {
  const targetCount = Math.min(Math.max(1, preset.chartCount), MAX_CHARTS_PER_LAYOUT);
  const template = findActiveChart(content, activeChartId) ?? content.charts[0];
  if (template === undefined) return content;

  const charts: ChartConfig[] = content.charts.slice(0, targetCount).map((chart) => ({ ...chart }));
  const usedIds = new Set(charts.map((chart) => chart.id));
  while (charts.length < targetCount) {
    let id = newId();
    while (usedIds.has(id)) id = newId();
    usedIds.add(id);
    charts.push(
      createChartConfig(id, {
        market: template.market,
        timeframe: template.timeframe,
        chartType: template.chartType,
        scaleMode: 'regular',
      }),
    );
  }
  const columns = packColumns(charts, preset.rowsPerColumn);
  return {
    ...content,
    grid: { ...content.grid, columns },
    charts,
  };
}

/**
 * Adds one chart to `content` up to `MAX_CHARTS_PER_LAYOUT`. Places it in a new column while fewer
 * than 4 columns exist and the grid is balanced, otherwise appends to the shortest column, then
 * reorders `charts` to match `grid.columns.flat()`.
 */
export function addChartToGrid(
  content: LayoutContent,
  newId: () => ChartId,
  activeChartId: ChartId | null = null,
): { readonly content: LayoutContent; readonly addedId: ChartId | null } {
  if (content.charts.length >= MAX_CHARTS_PER_LAYOUT) {
    return { content, addedId: null };
  }
  const template = findActiveChart(content, activeChartId) ?? content.charts[0];
  if (template === undefined) return { content, addedId: null };

  const usedIds = new Set(content.charts.map((chart) => chart.id));
  let id = newId();
  while (usedIds.has(id)) id = newId();

  const added = createChartConfig(id, {
    market: template.market,
    timeframe: template.timeframe,
    chartType: template.chartType,
    scaleMode: 'regular',
  });

  const columns = content.grid.columns.map((column) => [...column]);
  if (columns.length < 2) {
    columns.push([id]);
  } else {
    let shortestIndex = 0;
    for (let i = 1; i < columns.length; i += 1) {
      if ((columns[i]?.length ?? 0) < (columns[shortestIndex]?.length ?? 0)) {
        shortestIndex = i;
      }
    }
    if (columns.length < 4 && (columns[shortestIndex]?.length ?? 0) >= columns.length) {
      columns.push([id]);
    } else {
      columns[shortestIndex]?.push(id);
    }
  }

  const byId = new Map<ChartId, ChartConfig>(content.charts.map((chart) => [chart.id, chart]));
  byId.set(id, added);
  const charts = columns
    .flat()
    .map((chartId) => byId.get(chartId))
    .filter((chart): chart is ChartConfig => chart !== undefined);

  return {
    content: { ...content, grid: { ...content.grid, columns }, charts },
    addedId: id,
  };
}

/**
 * Removes `chartId` from `content`. Refuses to remove the last remaining chart so a layout always
 * holds at least one chart. Drops any column that becomes empty and keeps `charts` in grid order.
 */
export function removeChartFromGrid(
  content: LayoutContent,
  chartId: ChartId,
): { readonly content: LayoutContent; readonly removed: boolean } {
  if (content.charts.length <= 1) return { content, removed: false };
  if (!content.charts.some((chart) => chart.id === chartId)) {
    return { content, removed: false };
  }
  const columns = content.grid.columns
    .map((column) => column.filter((id) => id !== chartId))
    .filter((column) => column.length > 0);
  const byId = new Map<ChartId, ChartConfig>(content.charts.map((chart) => [chart.id, chart]));
  const charts = columns
    .flat()
    .map((id) => byId.get(id))
    .filter((chart): chart is ChartConfig => chart !== undefined);

  return {
    content: { ...content, grid: { ...content.grid, columns }, charts },
    removed: true,
  };
}

/** Validates a layout name against `@md/protocol/layout`'s `LayoutName` schema. */
export function validateLayoutName(
  raw: string,
  messages: Messages = en,
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string } {
  const parsed = LayoutName.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, message: messages.layout.menu.nameEmpty };
  if (trimmed.length > 48) return { ok: false, message: messages.layout.menu.nameTooLong };
  return { ok: false, message: messages.layout.menu.nameControlChars };
}

/**
 * Canonical fingerprint of a layout's persisted configuration (DegenView's `LayoutSnapshot`):
 * compares grid, charts (excluding transient `viewport`), linking, timeSync, and autosave.
 */
export function layoutFingerprint(content: LayoutContent): string {
  return JSON.stringify({
    grid: content.grid.columns,
    linking: content.linking,
    timeSync: content.timeSync,
    autosave: content.autosave,
    charts: content.charts.map(({ viewport: _viewport, ...rest }) => rest),
  });
}

/** Whether two `LayoutContent` values have the same persisted configuration. */
export function sameLayoutContent(a: LayoutContent, b: LayoutContent): boolean {
  return layoutFingerprint(a) === layoutFingerprint(b);
}
