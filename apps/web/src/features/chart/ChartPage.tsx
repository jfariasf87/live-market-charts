// The chart page: renders the active saved layout's grid of charts with the toolbar (market,
// indicators, compare, timeframe, chart type, chart settings, undo/redo, save, grid picker,
// linked charts, layout menu) over it. Links (`/chart?source=...&symbol=...`) open that market in
// the active chart and stay in sync with it so the symbol picker and watchlists work seamlessly.
// The chart settings dialog changes the active chart's style and canvas as it is used. Alt+P and
// Alt+L toggle Percent and Logarithmic price scales on the active chart.
import type { ChartOptions } from '@md/chart/api';
import { ChartEngine, createChart } from '@md/chart/engine';
import { isLineChartSource } from '@md/core/chart/kind';
import { SOURCE_DISPLAY_NAMES, type Timeframe } from '@md/protocol/base';
import type { ChartType, PriceScaleMode } from '@md/protocol/layout';
import { SETTINGS_DEFAULTS } from '@md/protocol/settings';
import { useQuery } from '@tanstack/react-query';
import { SearchX, ServerCrash, TriangleAlert, WifiOff } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useExtensions } from '../../app/extensions.ts';
import { useApi } from '../../app/services.tsx';
import { settingsQuery } from '../../app/settings.ts';
import { useMessages } from '../../i18n/index.ts';
import { FittedToolbar, type Tool } from '../../mobile/Toolbar.tsx';
import { Banner } from '../../ui/Banner.tsx';
import { Button } from '../../ui/Button.tsx';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { TextLink } from '../../ui/TextLink.tsx';
import { useSocketState } from '../../ws/LiveSocketProvider.tsx';
import { ChartAlertButton } from '../alerts/chart.tsx';
import { DrawingProvider, DrawingRail, DrawingToolsButton } from '../drawing-ui/chart.tsx';
import { IndicatorsButton } from '../indicators/IndicatorsButton.tsx';
import { ComparePopover } from '../layout/ComparePopover.tsx';
import type { CompareStatus } from '../layout/compareStatus.ts';
import { LayoutProvider, useLayoutSession } from '../layout/context.tsx';
import { GridPicker } from '../layout/GridPicker.tsx';
import { LayoutGridView } from '../layout/LayoutGrid.tsx';
import { LayoutMenu } from '../layout/LayoutMenu.tsx';
import { LayoutUndoControls, useUndoKeys } from '../layout/LayoutUndoBridge.tsx';
import { LinkChartsPopover } from '../layout/LinkChartsPopover.tsx';
import { LayoutSaveControl } from '../layout/SaveControl.tsx';
import { activeChartOf, type ChartLinkOverrides } from '../layout/session.ts';
import { PaperBeside, PaperPanelToggle, withPaperLines } from '../paper/chart.tsx';
import type { PineSeams } from '../pine-runtime/useChartPine.ts';
import { ShareMenu, type ShareSeams } from '../share/index.ts';
import { MarketButton } from '../symbol-search/MarketButton.tsx';
import { WatchlistBeside, WatchlistPanelToggle, WatchlistStar } from '../watchlist/chart.tsx';
import { ChartSettingsButton } from './ChartSettings.tsx';
import { ChartTypeMenu } from './ChartTypeMenu.tsx';
import type { MakeChart } from './ChartView.tsx';
import {
  type ChartDefaults,
  type ChartRequest,
  chartSearch,
  DEFAULT_MARKET,
  isV1ChartType,
  readChartLink,
} from './params.ts';
import { scaleShortcut, toggledScaleMode } from './scale.ts';
import { TimeframePicker } from './TimeframePicker.tsx';

/** What the page is made with, which a test replaces. */
export interface ChartSeams {
  readonly createChart: MakeChart;
  /** The wall clock, in epoch milliseconds. */
  readonly now: () => number;
  /** The Pine engine and waits of the chart's scripts. */
  readonly pine?: PineSeams;
  /** The wait before drawings and layouts save: a test's timers, else the page's. */
  readonly timer?: (ms: number, callback: () => void) => () => void;
  /** Animation-frame hook for linked charts' zoom burst completion. */
  readonly requestFrame?: (callback: () => void) => void;
  /** Plays the paper fill sound: a test's counter, else the chime. */
  readonly playFillSound?: () => void;
  /** Image export seams for the toolbar's Share menu (tests). */
  readonly share?: ShareSeams;
}

/** `createChart`, as the engine it is: the page reads its layout to place the scale corner. */
function engineChart(host: HTMLElement, options: ChartOptions): ChartEngine {
  const chart = createChart(host, options);
  if (!(chart instanceof ChartEngine)) throw new TypeError('createChart made no chart engine.');
  return chart;
}

const wallClock = () => Date.now();

/** Whether a key press is typing: a field or an editable element has the keyboard. */
function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/** Extracts only the query fields explicitly present in `search`. */
function explicitOverrides(
  search: URLSearchParams,
  request: ChartRequest,
): ChartLinkOverrides | undefined {
  const hasMarket = search.has('source') || search.has('symbol');
  const hasTimeframe = search.has('timeframe');
  const hasType = search.has('type');
  const hasScale = search.has('scale');
  if (!hasMarket && !hasTimeframe && !hasType && !hasScale) return undefined;
  return {
    ...(hasMarket ? { market: request.market } : {}),
    ...(hasTimeframe ? { timeframe: request.timeframe } : {}),
    ...(hasType ? { chartType: request.chartType } : {}),
    ...(hasScale ? { scaleMode: request.scaleMode } : {}),
  };
}

/** Whether the chart is live: word of a lost connection, until it is back. */
function LiveStatus() {
  const m = useMessages();
  const state = useSocketState();
  if (state !== 'reconnecting') return null;
  return (
    <span
      role="status"
      title={m.chart.notLiveTitle}
      className="flex shrink-0 items-center gap-1.5 px-2 text-caption text-text-secondary"
    >
      <WifiOff size={14} aria-hidden />
      {m.chart.notLive}
    </span>
  );
}

/** The active layout workspace inside `DrawingProvider`. */
function LayoutWorkspace({ seams }: { readonly seams: ChartSeams }) {
  const m = useMessages();
  const extensions = useExtensions();
  const Workspace = extensions.chartWorkspace;
  const ToolbarExtra = extensions.chartToolbar;
  const PanelToggles = extensions.chartPanelToggles;
  const Beside = extensions.chartBeside;
  const { session, state } = useLayoutSession();
  useUndoKeys();
  const [activeCompare, setActiveCompare] = useState<readonly CompareStatus[]>([]);
  const [shareError, setShareError] = useState<string | null>(null);
  const activeChart = activeChartOf(state);

  const chartId = activeChart?.id ?? null;
  const scaleMode = activeChart?.scaleMode ?? 'regular';

  const setScale = useCallback(
    (next: PriceScaleMode) => {
      if (chartId !== null) session.setScaleMode(chartId, next);
    },
    [chartId, session],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || typing(event.target)) return;
      const pressed = scaleShortcut(event);
      if (pressed === null) return;
      event.preventDefault();
      setScale(toggledScaleMode(scaleMode, pressed));
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, [scaleMode, setScale]);

  if (activeChart === null) return null;

  const { market, timeframe, chartType, pineInstances } = activeChart;
  const drawn: ChartType = isLineChartSource(market.source) ? 'line' : chartType;
  const activeRequest: ChartRequest = {
    market,
    timeframe,
    chartType: isV1ChartType(chartType) ? chartType : 'candles',
    scaleMode,
  };

  const setTimeframe = (next: Timeframe) => session.setTimeframe(activeChart.id, next);
  const setType = (next: ChartType) => {
    if (isV1ChartType(next)) session.setChartType(activeChart.id, next);
  };
  const setInstances = (next: readonly (typeof pineInstances)[number][]) =>
    session.setPineInstances(activeChart.id, next);

  // The toolbar's tools in their order. What does not fit goes to its More menu, the highest rank
  // first; a phone keeps only the market, the timeframe, the chart type, indicators and drawing
  // in the bar.
  const tools: readonly Tool[] = [
    {
      id: 'market',
      group: 'market',
      rank: 'pinned',
      shrinks: true,
      node: <MarketButton market={market} />,
    },
    {
      id: 'star',
      group: 'market',
      rank: 5,
      phoneMenu: true,
      node: <WatchlistStar chart={activeRequest} />,
    },
    {
      id: 'indicators',
      group: 'studies',
      rank: 2,
      node: (
        <IndicatorsButton market={market} instances={pineInstances} onInstances={setInstances} />
      ),
    },
    {
      id: 'compare',
      group: 'studies',
      rank: 6,
      phoneMenu: true,
      node: <ComparePopover statuses={activeCompare} />,
    },
    {
      id: 'timeframe',
      group: 'timeframe',
      rank: 'pinned',
      node: <TimeframePicker current={timeframe} source={market.source} onPick={setTimeframe} />,
    },
    {
      id: 'type',
      group: 'type',
      rank: 1,
      node: <ChartTypeMenu type={drawn} source={market.source} onPick={setType} />,
    },
    { id: 'drawing', group: 'type', rank: 1, node: <DrawingToolsButton /> },
    {
      id: 'settings',
      group: 'type',
      rank: 5,
      phoneMenu: true,
      node: (
        <ChartSettingsButton
          type={drawn}
          style={activeChart.style}
          canvas={activeChart.canvas}
          onStyle={(style, burst) => session.setChartStyle(activeChart.id, style, burst)}
          onCanvas={(canvas, burst) => session.setChartCanvas(activeChart.id, canvas, burst)}
        />
      ),
    },
    ...(extensions.alerts === false
      ? []
      : [
          {
            id: 'alert',
            group: 'actions',
            rank: 7,
            phoneMenu: true,
            node: <ChartAlertButton market={market} />,
          } satisfies Tool,
        ]),
    { id: 'paper', group: 'actions', rank: 4, phoneMenu: true, node: <PaperPanelToggle /> },
    { id: 'undo', group: 'actions', rank: 8, phoneMenu: true, node: <LayoutUndoControls /> },
    { id: 'live', group: 'end', rank: 'pinned', end: true, node: <LiveStatus /> },
    { id: 'save', group: 'end', rank: 1, end: true, node: <LayoutSaveControl /> },
    { id: 'grid', group: 'end', rank: 9, end: true, phoneMenu: true, node: <GridPicker /> },
    {
      id: 'link',
      group: 'end',
      rank: 10,
      end: true,
      phoneMenu: true,
      node: <LinkChartsPopover />,
    },
    {
      id: 'share',
      group: 'end',
      rank: 11,
      end: true,
      phoneMenu: true,
      node: <ShareMenu now={seams.now} onError={setShareError} seams={seams.share} />,
    },
    { id: 'layout', group: 'end', rank: 3, end: true, phoneMenu: true, node: <LayoutMenu /> },
    ...(ToolbarExtra === undefined
      ? []
      : [
          {
            id: 'extension',
            group: 'end',
            rank: 'pinned',
            end: true,
            node: <ToolbarExtra />,
          } satisfies Tool,
        ]),
    // The buttons of the panels beside the chart, last and side by side: they show and hide what
    // sits at that edge, and go to the menu together.
    {
      id: 'panels',
      group: 'end',
      rank: 3,
      end: true,
      node: (
        <>
          <WatchlistPanelToggle />
          {PanelToggles === undefined ? null : <PanelToggles />}
        </>
      ),
    },
  ];

  return (
    <div className="flex h-full flex-col">
      <FittedToolbar label={m.chart.toolbarLabel} tools={tools} />

      {state.save === 'failed' ? (
        <Banner
          tone="caution"
          icon={<TriangleAlert size={16} aria-hidden />}
          action={
            <Button tone="quiet" onClick={() => session.retrySave()}>
              {m.common.tryAgain}
            </Button>
          }
        >
          {m.chart.saveFailed(state.saveError ?? m.errors.unknown)}
        </Banner>
      ) : null}

      {state.conflictNotice !== null ? (
        <Banner
          tone="caution"
          icon={<TriangleAlert size={16} aria-hidden />}
          action={
            <Button tone="quiet" onClick={() => session.dismissConflict()}>
              {m.common.dismiss}
            </Button>
          }
        >
          {state.conflictNotice}
        </Banner>
      ) : null}

      {state.actionError !== null ? (
        <Banner
          tone="caution"
          icon={<TriangleAlert size={16} aria-hidden />}
          action={
            <Button tone="quiet" onClick={() => session.dismissActionError()}>
              {m.common.dismiss}
            </Button>
          }
        >
          {state.actionError}
        </Banner>
      ) : null}

      {shareError !== null ? (
        <Banner
          tone="caution"
          icon={<TriangleAlert size={16} aria-hidden />}
          action={
            <Button tone="quiet" onClick={() => setShareError(null)}>
              {m.common.dismiss}
            </Button>
          }
        >
          {shareError}
        </Banner>
      ) : null}

      <div className="relative flex min-h-0 flex-1">
        <div dir="ltr" className="flex min-h-0 min-w-0 flex-1">
          <DrawingRail />
          <LayoutGridView seams={seams} onActiveCompare={setActiveCompare} />
        </div>
        <WatchlistBeside chart={activeRequest} />
        <PaperBeside market={market} timer={seams.timer} playFill={seams.playFillSound} />
        {Beside === undefined ? null : <Beside />}
      </div>
      {Workspace === undefined ? null : <Workspace />}
    </div>
  );
}

/** Coordinates layout load state, URL synchronization, and the active chart's `DrawingProvider`. */
function LayoutPageShell({
  seams,
  defaults,
}: {
  readonly seams: ChartSeams;
  readonly defaults: ChartDefaults;
}) {
  const m = useMessages();
  const { session, state } = useLayoutSession();
  const [search, setSearch] = useSearchParams();
  const syncedInitialRef = useRef(false);
  const lastWrittenSearchRef = useRef<string | null>(null);
  const activeChart = activeChartOf(state);

  const canonical = useMemo(() => {
    if (activeChart === null) return null;
    return chartSearch({
      market: activeChart.market,
      timeframe: activeChart.timeframe,
      chartType: isV1ChartType(activeChart.chartType) ? activeChart.chartType : 'candles',
      scaleMode: activeChart.scaleMode,
    });
  }, [activeChart]);

  // Keep `/chart?...` synchronized with the active chart in both directions:
  // - External navigations (symbol picker, watchlist row, link) apply into the active chart.
  // - Layout/chart edits (timeframe, type, scale, focus, layout switch, undo) update the link.
  useEffect(() => {
    if (activeChart === null || canonical === null) return;
    const searchStr = search.toString();

    if (!syncedInitialRef.current) {
      syncedInitialRef.current = true;
      lastWrittenSearchRef.current = canonical;
      if (canonical !== searchStr) setSearch(canonical, { replace: true });
      return;
    }

    if (searchStr !== lastWrittenSearchRef.current) {
      lastWrittenSearchRef.current = searchStr;
      const parsed = readChartLink(search, defaults);
      if (parsed.ok) {
        const overrides = explicitOverrides(search, parsed.request);
        const changed = overrides !== undefined && session.applyLink(overrides);
        if (!changed && canonical !== searchStr) {
          lastWrittenSearchRef.current = canonical;
          setSearch(canonical, { replace: true });
        }
      }
      return;
    }

    if (canonical !== searchStr) {
      lastWrittenSearchRef.current = canonical;
      setSearch(canonical, { replace: true });
    }
  }, [activeChart, canonical, defaults, search, session, setSearch]);

  if (state.phase === 'loading') {
    return (
      <div className="flex h-full items-center justify-center">
        <LoadingIndicator size={32} label={m.chart.loading} />
      </div>
    );
  }

  if (state.phase === 'failed' || activeChart === null) {
    return (
      <EmptyState
        icon={<ServerCrash size={32} aria-hidden />}
        title={m.chart.layoutsLoadFailedTitle}
        message={state.loadError ?? m.chart.layoutsLoadFailedFallback}
        action={
          <Button tone="prominent" onClick={() => void session.start()}>
            {m.common.tryAgain}
          </Button>
        }
      />
    );
  }

  return (
    <DrawingProvider
      market={activeChart.market}
      timeline={session.timeline}
      now={seams.now}
      {...(seams.timer === undefined ? {} : { timer: seams.timer })}
    >
      <LayoutWorkspace seams={seams} />
    </DrawingProvider>
  );
}

/** The chart page, backed by saved layouts and synchronized with its link. */
export function ChartPage({ seams }: { readonly seams?: Partial<ChartSeams> }) {
  const m = useMessages();
  const resolved: ChartSeams = {
    // Each chart also shows the paper account's positions and working orders.
    createChart: withPaperLines(seams?.createChart ?? engineChart),
    now: seams?.now ?? wallClock,
    ...(seams?.pine === undefined ? {} : { pine: seams.pine }),
    ...(seams?.timer === undefined ? {} : { timer: seams.timer }),
    ...(seams?.requestFrame === undefined ? {} : { requestFrame: seams.requestFrame }),
    ...(seams?.playFillSound === undefined ? {} : { playFillSound: seams.playFillSound }),
    ...(seams?.share === undefined ? {} : { share: seams.share }),
  };
  const api = useApi();
  const settings = useQuery(settingsQuery(api));
  const [search] = useSearchParams();
  // A link that names its timeframe and type needs no settings; one that leaves them out waits
  // for the person's defaults (or their defaults' defaults, when the settings fail).
  const waiting = !(search.has('timeframe') && search.has('type')) && settings.isPending;
  const values = settings.data?.settings ?? {};
  const defaults = useMemo<ChartDefaults>(
    () => ({
      timeframe: values.defaultTimeframe ?? SETTINGS_DEFAULTS.defaultTimeframe,
      chartType: values.defaultChartType ?? SETTINGS_DEFAULTS.defaultChartType,
    }),
    [values.defaultChartType, values.defaultTimeframe],
  );
  const link = waiting ? null : readChartLink(search, defaults);

  if (link === null) {
    return (
      <div className="flex h-full items-center justify-center">
        <LoadingIndicator size={32} label={m.chart.loading} />
      </div>
    );
  }
  if (!link.ok) {
    const fallback = chartSearch({
      market: DEFAULT_MARKET,
      timeframe: defaults.timeframe,
      chartType: 'candles',
      scaleMode: 'regular',
    });
    return (
      <EmptyState
        icon={<SearchX size={32} aria-hidden />}
        title={m.chart.badLinkTitle}
        message={m.chart.badLinkMessage}
        action={
          <TextLink to={`/chart?${fallback}`}>
            {m.chart.openDefaultMarket(
              DEFAULT_MARKET.symbol,
              SOURCE_DISPLAY_NAMES[DEFAULT_MARKET.source],
            )}
          </TextLink>
        }
      />
    );
  }

  const overrides = explicitOverrides(search, link.request);
  return (
    <LayoutProvider
      initialSeed={{
        market: link.request.market,
        timeframe: link.request.timeframe,
        chartType: link.request.chartType,
        scaleMode: link.request.scaleMode,
      }}
      {...(overrides === undefined ? {} : { linkOverrides: overrides })}
      {...(resolved.timer === undefined ? {} : { timer: resolved.timer })}
      {...(resolved.requestFrame === undefined ? {} : { requestFrame: resolved.requestFrame })}
    >
      <LayoutPageShell seams={resolved} defaults={defaults} />
    </LayoutProvider>
  );
}
