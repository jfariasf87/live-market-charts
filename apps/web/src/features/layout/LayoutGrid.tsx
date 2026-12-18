// Renders the active layout's grid of charts:
// - Desktop & tablet: columns left-to-right, charts stacked top-to-bottom per column, each a real
//   `ChartView` registered with the layout's `ChartLinks`. With 2+ charts each cell gets a title, a
//   compact header showing its market, its exchange, its timeframe and a remove button, unless the
//   `chartTitles` setting hides them; tapping a cell makes it active, and the active one is framed.
// - Phone: shows one chart at a time, with a 44 px touch-friendly tab strip to switch charts.
import type { ChartEngine } from '@md/chart/engine';
import { isLineChartSource } from '@md/core/chart/kind';
import { displaySymbol } from '@md/core/market/instrument';
import { SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import type { ChartConfig, ChartId, ChartType } from '@md/protocol/layout';
import { API_ROUTES } from '@md/protocol/rest';
import { X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useExtensions } from '../../app/extensions.ts';
import { useLayout } from '../../app/media.ts';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { ChartAlertOverlay } from '../alerts/chart.tsx';
import type { ChartSeams } from '../chart/ChartPage.tsx';
import { ChartView } from '../chart/ChartView.tsx';
import { useChartDrawings } from '../drawing-ui/chart.tsx';
import { useChartTitles } from '../settings/chartTitles.ts';
import type { CompareStatus } from './compareStatus.ts';
import { useLayoutSession } from './context.tsx';
import { activeChartOf } from './session.ts';

function drawnTypeFor(chart: ChartConfig): ChartType {
  return isLineChartSource(chart.market.source) ? 'line' : chart.chartType;
}

/** One cell in the layout grid. */
function LayoutChartCell({
  chart,
  index,
  isActive,
  inGrid,
  showHeader,
  seams,
  onActivate,
  onRemove,
  onActiveCompare,
}: {
  readonly chart: ChartConfig;
  readonly index: number;
  readonly isActive: boolean;
  /** Whether other charts are beside it, so the active one must stand out. */
  readonly inGrid: boolean;
  readonly showHeader: boolean;
  readonly seams: ChartSeams;
  readonly onActivate: () => void;
  readonly onRemove: () => void;
  readonly onActiveCompare: (statuses: readonly CompareStatus[]) => void;
}) {
  const m = useMessages();
  const { session, links, registerChart } = useLayoutSession();
  const drawing = useChartDrawings();
  const alerts = useExtensions().alerts ?? true;
  const api = useApi();
  // State, not a ref: the chart view hands its engine over after the first render, and the
  // drawings of an inactive cell load once it is there.
  const [engine, setEngine] = useState<ChartEngine | null>(null);
  const drawn = drawnTypeFor(chart);

  const handleChart = useCallback(
    (made: ChartEngine | null) => {
      setEngine(made);
      registerChart(chart.id, made);
      if (made === null) {
        links.remove(chart.id);
      } else {
        links.add(chart.id, made);
      }
    },
    [chart.id, links, registerChart],
  );

  // Inactive cells still display their market's saved drawings read-only; when activated,
  // `DrawingProvider`'s `DrawingSession` binds and owns interactive editing & saving.
  const { source, symbol } = chart.market;
  useEffect(() => {
    if (isActive || engine === null) return;
    const controller = new AbortController();
    api
      .call(
        API_ROUTES.drawing.getDrawings,
        { query: { source, symbol } },
        { signal: controller.signal },
      )
      .then((doc) => {
        if (!controller.signal.aborted) engine.setDrawings(doc.drawings);
      })
      .catch(() => {
        // Non-fatal for inactive cell preview; active cell's DrawingSession reports load errors.
      });
    return () => controller.abort();
  }, [api, engine, isActive, source, symbol]);

  const symbolText = chart.title ?? displaySymbol(source, symbol);
  const exchange = SOURCE_DISPLAY_NAMES[source];

  return (
    <section
      aria-label={m.layout.cell.ariaLabel(index + 1, symbolText, exchange, chart.timeframe)}
      data-chart-id={chart.id}
      data-active={isActive ? 'true' : 'false'}
      onPointerDownCapture={() => {
        if (!isActive) onActivate();
      }}
      className={cx(
        'relative flex min-h-0 min-w-0 flex-1 flex-col bg-background',
        showHeader &&
          (isActive
            ? 'ring-1 ring-selected-stroke ring-inset'
            : 'ring-1 ring-separator ring-inset'),
      )}
    >
      {showHeader ? (
        <div
          className={cx(
            'flex h-7 shrink-0 items-center justify-between gap-2 border-b border-separator px-2 text-caption coarse:min-h-11',
            isActive ? 'bg-selected text-text' : 'bg-chrome text-text-secondary',
          )}
        >
          <button
            type="button"
            aria-current={isActive ? 'true' : undefined}
            onClick={onActivate}
            className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-start"
          >
            <span className="truncate font-semibold">{symbolText}</span>
            <span className="min-w-0 truncate text-text-secondary">{exchange}</span>
            <span className="shrink-0 text-text-tertiary">{chart.timeframe}</span>
          </button>
          <button
            type="button"
            aria-label={m.layout.cell.removeAria(index + 1)}
            title={m.layout.cell.removeTitle}
            onClick={(event) => {
              event.stopPropagation();
              onRemove();
            }}
            className="flex size-5 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
          >
            <X size={12} aria-hidden />
          </button>
        </div>
      ) : null}
      <ChartView
        market={chart.market}
        timeframe={chart.timeframe}
        chartType={drawn}
        scaleMode={chart.scaleMode}
        onScaleMode={(mode) => session.setScaleMode(chart.id, mode)}
        style={chart.style}
        canvas={chart.canvas}
        viewport={chart.viewport}
        onViewport={(viewport) => session.setViewport(chart.id, viewport)}
        createChart={seams.createChart}
        now={seams.now}
        pine={{
          instances: chart.pineInstances,
          onInstances: (next) => session.setPineInstances(chart.id, next),
          seams: seams.pine,
        }}
        overlays={chart.overlays}
        onOverlayCommand={(command) => session.editOverlay(chart.id, command)}
        onCompareStatus={isActive ? onActiveCompare : undefined}
        drawings={drawing.drawings}
        overlay={
          isActive
            ? (engine, host) => (
                <>
                  {drawing.overlay(engine, host)}
                  {alerts ? <ChartAlertOverlay chart={engine} market={chart.market} /> : null}
                </>
              )
            : undefined
        }
        onChart={handleChart}
      />
      {inGrid && isActive && !showHeader ? (
        // Over the chart, which covers the section's own ring.
        <div
          aria-hidden
          data-active-frame=""
          className="pointer-events-none absolute inset-0 ring-1 ring-selected-stroke ring-inset"
        />
      ) : null}
    </section>
  );
}

/** Touch-friendly chart switcher bar shown on a phone when a layout has 2+ charts. */
function PhoneChartSwitcher({
  charts,
  activeId,
  onSelect,
}: {
  readonly charts: readonly ChartConfig[];
  readonly activeId: ChartId;
  readonly onSelect: (id: ChartId) => void;
}) {
  const m = useMessages();
  if (charts.length <= 1) return null;
  return (
    <div
      role="tablist"
      aria-label={m.layout.cell.phoneTabsLabel}
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-separator bg-chrome px-2 py-1"
    >
      {charts.map((chart, index) => {
        const selected = chart.id === activeId;
        const name = chart.title ?? displaySymbol(chart.market.source, chart.market.symbol);
        const exchange = SOURCE_DISPLAY_NAMES[chart.market.source];
        return (
          <button
            key={chart.id}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={m.layout.cell.ariaLabel(index + 1, name, exchange, chart.timeframe)}
            onClick={() => onSelect(chart.id)}
            className={cx(
              'inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md px-3 text-caption select-none',
              selected
                ? 'bg-selected font-semibold text-text ring-1 ring-selected-stroke ring-inset'
                : 'text-text-secondary hover:bg-hover',
            )}
          >
            <span className="tabular-nums text-text-tertiary">{index + 1}</span>
            <span>{name}</span>
            <span className="text-text-secondary">{exchange}</span>
            <span className="text-text-tertiary">{chart.timeframe}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Renders the active layout's charts in a responsive grid (or single-chart switcher on phone). */
export function LayoutGridView({
  seams,
  onActiveCompare,
}: {
  readonly seams: ChartSeams;
  readonly onActiveCompare: (statuses: readonly CompareStatus[]) => void;
}) {
  const { session, state } = useLayoutSession();
  const device = useLayout();
  const titles = useChartTitles();
  const active = state.active;
  const activeChart = activeChartOf(state);

  if (active === null || activeChart === null) return null;

  const chartsById = new Map(active.charts.map((chart) => [chart.id, chart]));
  const indexById = new Map(active.charts.map((chart, index) => [chart.id, index]));

  // Phone: render only the active chart at a time, with a tap bar to switch between charts.
  if (device === 'phone') {
    const activeIndex = indexById.get(activeChart.id) ?? 0;
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PhoneChartSwitcher
          charts={active.charts}
          activeId={activeChart.id}
          onSelect={(id) => session.setActiveChart(id)}
        />
        <LayoutChartCell
          key={activeChart.id}
          chart={activeChart}
          index={activeIndex}
          isActive
          inGrid={false}
          showHeader={false}
          seams={seams}
          onActivate={() => session.setActiveChart(activeChart.id)}
          onRemove={() => session.removeChart(activeChart.id)}
          onActiveCompare={onActiveCompare}
        />
      </div>
    );
  }

  const multiple = active.charts.length > 1;

  return (
    <div
      data-layout-grid=""
      className={cx('flex min-h-0 min-w-0 flex-1', multiple && 'gap-px bg-separator')}
    >
      {active.grid.columns.map((column, colIndex) => (
        <div
          key={column[0] ?? `col-${colIndex}`}
          data-layout-column={colIndex}
          className={cx('flex min-h-0 min-w-0 flex-1 flex-col', multiple && 'gap-px bg-separator')}
        >
          {column.map((chartId) => {
            const chart = chartsById.get(chartId);
            if (chart === undefined) return null;
            const index = indexById.get(chartId) ?? 0;
            const isActive = chart.id === activeChart.id;
            return (
              <LayoutChartCell
                key={chart.id}
                chart={chart}
                index={index}
                isActive={isActive}
                inGrid={multiple}
                showHeader={multiple && titles}
                seams={seams}
                onActivate={() => session.setActiveChart(chart.id)}
                onRemove={() => session.removeChart(chart.id)}
                onActiveCompare={onActiveCompare}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
}
