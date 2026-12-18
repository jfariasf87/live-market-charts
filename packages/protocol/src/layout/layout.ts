// Ported from DegenView src/model/chart/{persisted,layout,saved_view}.rs and
// src/model/chart/sync/mod.rs (GPL-3.0-only).
// A layout: one or more charts in a grid, how they are linked, and each chart's configuration.
// Drawings are not part of it: they belong to a market (`@md/protocol/drawing`). Every object of a
// layout keeps the fields it does not know, so a client older than the one that wrote a layout
// never drops a newer field when it saves.
import { z } from 'zod';
import { EntityId, EpochMs, MarketRef, Revision, Timeframe } from '../base/index.ts';
import { CanvasSettings } from './canvas.ts';
import { ChartStyle, ChartType } from './chart-type.ts';
import { ChartId } from './ids.ts';
import type { Known } from './known.ts';
import { CompareOverlay } from './overlay.ts';
import { PineInstanceConfig } from './pine.ts';
import { PriceScaleMode, SavedViewport } from './scale.ts';

/** Issues for every value of `ids` that appears more than once, at `path` plus its index. */
function refuseRepeats(
  ids: readonly string[],
  ctx: z.RefinementCtx,
  path: (index: number) => PropertyKey[],
  what: string,
): void {
  const seen = new Set<string>();
  ids.forEach((id, index) => {
    if (seen.has(id)) {
      ctx.addIssue({ code: 'custom', path: path(index), message: `${what} ${id} is repeated.` });
    }
    seen.add(id);
  });
}

/**
 * One chart of a layout (DegenView's `PersistedChart`, less what is not modelled yet: prediction
 * markets' extra series, portfolio cards and the native indicators, which are Pine scripts here).
 * Its drawings are those of its market and are stored apart.
 */
export const ChartConfig = z
  .looseObject({
    id: ChartId,
    market: MarketRef.loose(),
    /** A title shown instead of the provider's symbol (prediction events, DEX pairs). */
    title: z.string().trim().min(1).max(200).optional(),
    /** The candle length. With interval linking on, the app keeps it the same on every chart. */
    timeframe: Timeframe,
    /** What the bars are drawn as. A type the market cannot draw is drawn as candles. */
    chartType: ChartType,
    /** Palette, price format and every type's own settings; absent is all defaults. */
    style: ChartStyle.optional(),
    /** Background, grid, crosshair, watermark, scales, buttons and margins; absent is defaults. */
    canvas: CanvasSettings.optional(),
    scaleMode: PriceScaleMode,
    /** Where the chart was looking; absent is the newest bars at autoscale. */
    viewport: SavedViewport.optional(),
    /** The Pine scripts on the chart, in the order of their panes. */
    pineInstances: z.array(PineInstanceConfig),
    /** The markets compared on the chart, in visual order (later on top). */
    overlays: z.array(CompareOverlay),
  })
  .superRefine((chart, ctx) => {
    refuseRepeats(
      chart.pineInstances.map((instance) => instance.id),
      ctx,
      (index) => ['pineInstances', index, 'id'],
      'Pine instance',
    );
    refuseRepeats(
      chart.overlays.map((overlay) => overlay.id),
      ctx,
      (index) => ['overlays', index, 'id'],
      'Compared market',
    );
  });
export type ChartConfig = Known<z.infer<typeof ChartConfig>>;

/**
 * What the charts of a layout share (TradingView's "Sync in layout"). The focused chart leads:
 * changing its market or interval changes every chart's. Keeping the charts in step is the app's
 * job, not a rule of the document: when a switch turns on or a layout loads, every chart adopts
 * the first chart's value. A layout saved in between is accepted as it is, so no edit is lost.
 */
export const LayoutLinking = z.looseObject({
  /** Every chart shows the same market. DegenView has no such switch (each chart has its own). */
  symbol: z.boolean(),
  /** Every chart has the same timeframe, as DegenView's workspace (one timeframe per tab) has. */
  interval: z.boolean(),
  /** The crosshair is shared by time, so charts of different zoom point at the same instant. */
  crosshair: z.boolean(),
});
export type LayoutLinking = Known<z.infer<typeof LayoutLinking>>;

/** A new layout's linking: DegenView's behaviour, which shares the interval and the crosshair. */
export const DEFAULT_LAYOUT_LINKING = {
  symbol: false,
  interval: true,
  crosshair: true,
} satisfies LayoutLinking;

/**
 * Which part of one chart's horizontal navigation carries over to the others (DegenView's
 * `ChartSyncSettings`; TradingView's "Time" and "Date range"). Charts are matched by time, never
 * by bar index, and nothing vertical is shared. Price-based chart types neither lead nor follow.
 */
export const TimeSync = z.looseObject({
  /** Panning one chart moves the others to the same time at their right edge. */
  horizontalPosition: z.boolean(),
  /** Zooming one chart scales the others' bar counts by the same factor. */
  horizontalZoom: z.boolean(),
});
export type TimeSync = Known<z.infer<typeof TimeSync>>;

/** A new layout's time sync: both on, DegenView's default. */
export const DEFAULT_TIME_SYNC = {
  horizontalPosition: true,
  horizontalZoom: true,
} satisfies TimeSync;

/**
 * Where the charts sit (DegenView's `ChartColumn`s): equal-width columns from left to right, each
 * a stack of charts from top to bottom, by chart id. One chart is one column of one; a split is
 * two columns of one or one column of two; a grid is columns of several.
 */
export const LayoutGrid = z.looseObject({
  columns: z.array(z.array(ChartId).min(1)),
});
export type LayoutGrid = Known<z.infer<typeof LayoutGrid>>;

/** The most charts one layout holds (ours: TradingView's largest layout has 16). */
export const MAX_CHARTS_PER_LAYOUT = 16;

/** A layout's name as the user typed it: trimmed, 1 to 48 characters, no control characters. */
export const LayoutName = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .refine((name) => !/\p{Cc}/u.test(name), { message: 'A name has no control characters.' });
export type LayoutName = z.infer<typeof LayoutName>;

const layoutContent = {
  grid: LayoutGrid,
  /** The charts in grid order: column by column, top to bottom, as `grid.columns` lists them. */
  charts: z.array(ChartConfig).max(MAX_CHARTS_PER_LAYOUT),
  linking: LayoutLinking,
  timeSync: TimeSync,
  /** Edits write back on their own, without a Save. */
  autosave: z.boolean(),
};

type LayoutContentValue = {
  grid: LayoutGrid;
  charts: ChartConfig[];
};

/**
 * The rules a layout's parts keep between them: chart ids are unique, the grid places every chart
 * once and nothing else, and `charts` is in grid order.
 */
function checkLayoutContent(layout: LayoutContentValue, ctx: z.RefinementCtx): void {
  const ids = layout.charts.map((chart) => chart.id);
  refuseRepeats(ids, ctx, (index) => ['charts', index, 'id'], 'Chart');
  const known = new Set(ids);
  const placed = layout.grid.columns.flat();
  placed.forEach((id) => {
    if (!known.has(id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['grid', 'columns'],
        message: `Chart ${id} is not in the layout.`,
      });
    }
  });
  refuseRepeats(placed, ctx, () => ['grid', 'columns'], 'Chart');
  if (placed.length !== ids.length || placed.some((id, index) => id !== ids[index])) {
    ctx.addIssue({
      code: 'custom',
      path: ['charts'],
      message: 'The charts are listed in grid order, each placed exactly once.',
    });
  }
}

/** What a layout holds, as a create or an update sends it. */
export const LayoutContent = z.looseObject(layoutContent).superRefine(checkLayoutContent);
export type LayoutContent = Known<z.infer<typeof LayoutContent>>;

/** A saved layout (DegenView's `SavedView`), stored and served as one document. */
export const Layout = z
  .looseObject({
    id: EntityId,
    name: LayoutName,
    revision: Revision,
    createdAt: EpochMs,
    updatedAt: EpochMs,
    ...layoutContent,
  })
  .superRefine(checkLayoutContent);
export type Layout = Known<z.infer<typeof Layout>>;

/** A layout in the list: enough to name it and open it. Read only, never written back. */
export const LayoutSummary = z.object({
  id: EntityId,
  name: LayoutName,
  revision: Revision,
  createdAt: EpochMs,
  updatedAt: EpochMs,
  chartCount: z.number().int().min(0).max(MAX_CHARTS_PER_LAYOUT),
});
export type LayoutSummary = z.infer<typeof LayoutSummary>;

/** `POST /layouts`: a new layout. The server assigns its id, times and revision 0. */
export const CreateLayoutBody = z
  .looseObject({ name: LayoutName, ...layoutContent })
  .superRefine(checkLayoutContent);
export type CreateLayoutBody = Known<z.infer<typeof CreateLayoutBody>>;

/**
 * `PUT /layouts/:id`: replaces what the layout holds. `revision` is the one the client read; a
 * layout written since is not overwritten (409 `revision_conflict`). Fields this version does not
 * know are stored as sent, which is how an older client writes a newer one's fields back.
 */
export const UpdateLayoutBody = z
  .looseObject({ revision: Revision, ...layoutContent })
  .superRefine(checkLayoutContent);
export type UpdateLayoutBody = Known<z.infer<typeof UpdateLayoutBody>>;

/** `PATCH /layouts/:id`: renames a layout. */
export const RenameLayoutBody = z.object({ name: LayoutName });
export type RenameLayoutBody = z.infer<typeof RenameLayoutBody>;

/**
 * `POST /layouts/:id/duplicate`: a copy under a new id and revision 0. Without a name the server
 * names it "<name> copy", the original's name cut to fit.
 */
export const DuplicateLayoutBody = z.object({ name: LayoutName.optional() });
export type DuplicateLayoutBody = z.infer<typeof DuplicateLayoutBody>;

/** The `:id` of a layout route. */
export const LayoutParams = z.object({ id: EntityId });
export type LayoutParams = z.infer<typeof LayoutParams>;
