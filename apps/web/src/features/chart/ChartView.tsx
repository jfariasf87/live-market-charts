// One chart on the page: the engine in its host, kept at the host's size and in the app's theme,
// drawing the chart type, the style, the canvas and the price scale it is given, over the bars its
// feed brings. Over it: the candle indicator while the history loads, word that the market has no
// bars yet, why it did not load with a way to try again, the compare overlay strip, the price-scale
// corner, and the time zone's name at the time axis' end, which opens the list of zones. Its times
// are written in the zone the settings name, and under the last price it counts down to the
// forming candle's close while the setting is on and live updates come. Above it, a line for each
// thing that went wrong while it shows (live updates stopped, missed bars, older bars). It opens
// where it was saved looking once its first bars arrive, and says where the person moves it. The
// countdown and its scripts' candle closes read the server's clock, as the live socket keeps it.
import type { ChartOptions, DrawingPort, OverlayLegendEntry, Rect } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import { isLineChartSource } from '@md/core/chart/kind';
import type { OverlayCommand } from '@md/core/chart/overlay';
import { marketKey } from '@md/core/market/instrument';
import { type MarketRef, SOURCE_DISPLAY_NAMES, type Timeframe } from '@md/protocol/base';
import type {
  CanvasSettings,
  ChartStyle,
  ChartType,
  CompareOverlay,
  OverlayId,
  PineInstanceConfig,
  PriceScaleMode,
  SavedViewport,
} from '@md/protocol/layout';
import { API_ROUTES } from '@md/protocol/rest';
import { ChartCandlestick, ServerCrash, TriangleAlert } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useResolvedTheme } from '../../app/media.ts';
import { useApi } from '../../app/services.tsx';
import { chartPalette, themedStyle } from '../../app/theme.ts';
import { type Messages, useMessages } from '../../i18n/index.ts';
import { Banner } from '../../ui/Banner.tsx';
import { Button } from '../../ui/Button.tsx';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { useOptionalLiveSocket } from '../../ws/LiveSocketProvider.tsx';
import { ChartIndicators } from '../indicators/ChartIndicators.tsx';
import { OverlayStrip } from '../layout/ComparePopover.tsx';
import type { CompareStatus } from '../layout/compareStatus.ts';
import { type PineSeams, useChartPine } from '../pine-runtime/useChartPine.ts';
import { useBarCountdown, useChooseTimeZone, useTimeZone } from '../settings/zone.ts';
import {
  type FeedNotice,
  type FeedState,
  type FetchCandles,
  LOADING,
  NOTICE_KINDS,
  SeriesFeed,
  type SubscribeBars,
} from './feed.ts';
import { keepSameLegend } from './legend.ts';
import { ScaleCorner } from './ScaleCorner.tsx';
import { cornerButton, cornerCell } from './scale.ts';
import { ZoneCorner } from './ZoneCorner.tsx';

/** Makes the chart engine in its host (`@md/chart/engine`'s `createChart`, or a test's). */
export type MakeChart = (host: HTMLElement, options: ChartOptions) => ChartEngine;

/**
 * Where a chart's bars come from: by default the market routes and the tab's live socket; a chart
 * that follows another's (a room's viewer) hands its own.
 */
export interface SeriesSource {
  readonly fetchCandles: FetchCandles;
  readonly subscribeBars: SubscribeBars;
  /** How far the server's clock is ahead of the device's, in milliseconds. */
  readonly clockOffset: () => number;
}

export interface ChartViewProps {
  readonly market: MarketRef;
  readonly timeframe: Timeframe;
  /** The type the chart draws. */
  readonly chartType: ChartType;
  readonly scaleMode: PriceScaleMode;
  readonly onScaleMode: (mode: PriceScaleMode) => void;
  /** The chart's colours, price format and each type's settings (`ChartConfig.style`). */
  readonly style?: ChartStyle | undefined;
  /** The chart's background, grid and the rest of its canvas (`ChartConfig.canvas`). */
  readonly canvas?: CanvasSettings | undefined;
  /**
   * Where the chart is to look (`ChartConfig.viewport`): read when the first bars of a market
   * arrive, so a reload, a layout switch or a new timeframe opens it there.
   */
  readonly viewport?: SavedViewport | undefined;
  /** The person moved the view: where it is now. */
  readonly onViewport?: ((viewport: SavedViewport) => void) | undefined;
  readonly createChart: MakeChart;
  /** The wall clock, in epoch milliseconds. */
  readonly now: () => number;
  /** The chart's Pine scripts (`ChartConfig.pineInstances`), run on its bars. */
  readonly pine?: {
    readonly instances: readonly PineInstanceConfig[];
    readonly onInstances: (next: readonly PineInstanceConfig[]) => void;
    readonly seams?: PineSeams | undefined;
  };
  /** The markets compared over this chart (`ChartConfig.overlays`). */
  readonly overlays?: readonly CompareOverlay[];
  /** Applies a compare overlay command (hide/show, remove, etc.) to this chart. */
  readonly onOverlayCommand?: (command: OverlayCommand) => void;
  /** Reports each compared market as the page shows it: how it is drawn, how its data is. */
  readonly onCompareStatus?: ((statuses: readonly CompareStatus[]) => void) | undefined;
  /** The drawing framework the chart is made with (W-07); read once, when the chart is made. */
  readonly drawings?: DrawingPort;
  /** What floats over the chart once it is made: the drawings' toolbar, menus and editor. */
  readonly overlay?: ((chart: ChartEngine, host: HTMLElement) => ReactNode) | undefined;
  /** Called with the engine once made, and `null` before it is destroyed (for `ChartLinks`). */
  readonly onChart?: (chart: ChartEngine | null) => void;
  /** Where the bars come from; default the market routes and the live socket. */
  readonly series?: SeriesSource;
  /**
   * Only looked at (a room's viewer, whose charts follow the owner's): the chart shows its
   * crosshair under a hovering mouse or a finger held still and takes no other input, and what
   * floats over it (the scripts' strip, the corners, the notices) takes none. Read once, when the
   * chart is made.
   */
  readonly look?: boolean;
}

const NO_SCRIPTS: readonly PineInstanceConfig[] = [];
const NO_OVERLAYS: readonly CompareOverlay[] = [];
const NO_FEED_STATES: ReadonlyMap<OverlayId, FeedState> = new Map();
const DEFAULT_STYLE: ChartStyle = {};
const DEFAULT_CANVAS: CanvasSettings = {};

/** Where the price-scale button is, and what it says. */
interface Corner extends Rect {
  readonly logarithmicDrawn: boolean;
}

/** A touch screen is backed at no more than this many device pixels a CSS pixel, as the engine's. */
const TOUCH_DPR_CAP = 2;

function deviceRatio(view: Window): number {
  const ratio = view.devicePixelRatio > 0 ? view.devicePixelRatio : 1;
  const coarse = view.matchMedia?.('(pointer: coarse)').matches === true;
  return coarse ? Math.min(ratio, TOUCH_DPR_CAP) : ratio;
}

/** The corner as the chart's layout has it now; `null` when the cell cannot hold the button. */
function cornerOf(chart: ChartEngine): Corner | null {
  const layout = chart.layout();
  const cell = cornerCell(layout.plot, layout.split.main);
  const place = cell === null ? null : cornerButton(cell);
  if (place === null) return null;
  // With no bar in view there is no price to judge: nothing waits.
  return { ...place, logarithmicDrawn: chart.frame().scale?.logarithmic ?? true };
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function sameCorner(a: Corner | null, b: Corner | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.logarithmicDrawn === b.logarithmicDrawn
  );
}

/** What each notice says. */
function noticeText(notice: FeedNotice, m: Messages): string {
  switch (notice.kind) {
    case 'live':
      return m.chart.notices.live(notice.message);
    case 'gap':
      return m.chart.notices.gap(notice.message);
    case 'older':
      return m.chart.notices.older(notice.message);
  }
}

/** The chart, its states, its compare overlays and its corner. */
export function ChartView({
  market,
  timeframe,
  chartType,
  scaleMode,
  onScaleMode,
  style = DEFAULT_STYLE,
  canvas = DEFAULT_CANVAS,
  viewport,
  onViewport,
  createChart,
  now,
  pine,
  overlays = NO_OVERLAYS,
  onOverlayCommand,
  onCompareStatus,
  drawings,
  overlay,
  onChart,
  series,
  look = false,
}: ChartViewProps) {
  const m = useMessages();
  const messagesRef = useRef(m);
  messagesRef.current = m;
  const firstText = useRef(m.chartCanvas);
  const api = useApi();
  const socket = useOptionalLiveSocket();
  const feedSource = useMemo<SeriesSource>(() => {
    if (series !== undefined) return series;
    if (socket === null) throw new Error('A chart needs the frame’s live socket or a series.');
    return {
      fetchCandles: (query, signal) => api.call(API_ROUTES.market.candles, { query }, { signal }),
      subscribeBars: (market, timeframe, handlers) =>
        socket.subscribeBars(market, timeframe, handlers),
      clockOffset: () => socket.clockOffset,
    };
  }, [series, api, socket]);
  const theme = useResolvedTheme();
  const palette = chartPalette(theme);
  // The theme's up, down and line colours where the chart is on its defaults; its own kept.
  const drawnStyle = useMemo(() => themedStyle(style, theme), [style, theme]);
  const firstPalette = useRef(palette);
  const firstDrawings = useRef(drawings);
  const firstLook = useRef(look);
  // The wall clock corrected by the server's, from the live socket's pongs: whether a candle is
  // still forming and when it closes are the server's to say, not a device clock set wrong's.
  const serverNow = useCallback(() => now() + feedSource.clockOffset(), [now, feedSource]);
  const firstWallClock = useRef(serverNow);
  const hostRef = useRef<HTMLDivElement>(null);
  const feedRef = useRef<SeriesFeed | null>(null);
  const overlayFeedsRef = useRef<
    Map<OverlayId, { readonly key: string; readonly feed: SeriesFeed }>
  >(new Map());
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const onViewportRef = useRef(onViewport);
  onViewportRef.current = onViewport;
  /** Asks for the corner to be placed again on the next frame. */
  const placeCorner = useRef<() => void>(() => {});
  const [chart, setChart] = useState<ChartEngine | null>(null);
  const [feed, setFeed] = useState<FeedState>(LOADING);
  const [corner, setCorner] = useState<Corner | null>(null);
  const [zonePlace, setZonePlace] = useState<Rect | null>(null);
  const zone = useTimeZone();
  const chooseZone = useChooseTimeZone();
  const countdown = useBarCountdown();
  const [overlayLegend, setOverlayLegend] = useState<readonly OverlayLegendEntry[]>([]);
  /** Each compared market's feed's state: whether its history failed, has none, or went stale. */
  const [overlayFeedStates, setOverlayFeedStates] =
    useState<ReadonlyMap<OverlayId, FeedState>>(NO_FEED_STATES);
  const compareStatuses = useMemo(
    () =>
      overlayLegend.map(
        (entry): CompareStatus => ({
          entry,
          feed: overlayFeedStates.get(entry.id) ?? null,
          retry: (what) => {
            const held = overlayFeedsRef.current.get(entry.id)?.feed;
            if (what === 'history') held?.retry();
            else held?.retryNotice(what);
          },
        }),
      ),
    [overlayLegend, overlayFeedStates],
  );
  const { source, symbol } = market;
  const scripts = useChartPine(chart, {
    market,
    chartType,
    style,
    instances: pine?.instances ?? NO_SCRIPTS,
    now: serverNow,
    seams: pine?.seams,
  });
  const tapped = scripts.bars;

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const port = firstDrawings.current;
    const made = createChart(host, {
      palette: firstPalette.current,
      wallClock: firstWallClock.current,
      text: firstText.current,
      ...(port === undefined ? {} : { drawings: port }),
      ...(firstLook.current ? { look: true } : {}),
    });
    setChart(made);
    return () => {
      made.destroy();
      setChart(null);
    };
  }, [createChart]);

  // Register/unregister with `ChartLinks` without recreating the chart engine on layout switches.
  useEffect(() => {
    if (chart === null || onChart === undefined) return;
    onChart(chart);
    return () => onChart(null);
  }, [chart, onChart]);

  // The corner follows the layout: the axis is as wide as its labels, which move with the view.
  useEffect(() => {
    if (chart === null) return;
    let frame = 0;
    const place = () => {
      frame = 0;
      const next = cornerOf(chart);
      setCorner((held) => (sameCorner(held, next) ? held : next));
      const place = chart.frame().timeZone.place;
      setZonePlace((held) => (sameRect(held, place) ? held : place));
    };
    const schedule = () => {
      if (frame === 0) frame = globalThis.requestAnimationFrame(place);
    };
    placeCorner.current = schedule;
    const stop = chart.on('viewportChanged', schedule);
    schedule();
    return () => {
      stop();
      if (frame !== 0) globalThis.cancelAnimationFrame(frame);
      placeCorner.current = () => {};
    };
  }, [chart]);

  // The engine does not watch its host: a new size, or a new pixel ratio, is handed over here.
  useEffect(() => {
    const host = hostRef.current;
    if (chart === null || host === null) return;
    const view = host.ownerDocument.defaultView ?? window;
    let stopRatio = () => {};
    const measure = () => {
      const box = host.getBoundingClientRect();
      chart.resize({ cssWidth: box.width, cssHeight: box.height, dpr: deviceRatio(view) });
      placeCorner.current();
    };
    const watchRatio = () => {
      const query = view.matchMedia?.(`(resolution: ${view.devicePixelRatio}dppx)`);
      const changed = () => {
        stopRatio();
        watchRatio();
        measure();
      };
      query?.addEventListener('change', changed);
      stopRatio = () => query?.removeEventListener('change', changed);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    watchRatio();
    return () => {
      observer.disconnect();
      stopRatio();
    };
  }, [chart]);

  useEffect(() => {
    if (chart === null) return;
    chart.setPalette(palette);
    placeCorner.current();
  }, [chart, palette]);

  useEffect(() => {
    if (chart === null) return;
    chart.setText(m.chartCanvas);
    placeCorner.current();
  }, [chart, m.chartCanvas]);

  useEffect(() => {
    if (chart === null) return;
    chart.setChartType(chartType);
    placeCorner.current();
  }, [chart, chartType]);

  useEffect(() => {
    if (chart === null) return;
    chart.setScaleMode(scaleMode);
    placeCorner.current();
  }, [chart, scaleMode]);

  useEffect(() => {
    if (chart === null) return;
    chart.setStyle(drawnStyle);
    placeCorner.current();
  }, [chart, drawnStyle]);

  useEffect(() => {
    if (chart === null) return;
    chart.setCanvas(canvas);
    placeCorner.current();
  }, [chart, canvas]);

  // A market's first bars put the chart where it is to look. Declared before the feed's effect,
  // so it listens before the feed hands the chart a bar.
  useEffect(() => {
    if (chart === null) return;
    let restore = true;
    return chart.on('barsChanged', ({ count }) => {
      if (!restore || count === 0) return;
      restore = false;
      const saved = viewportRef.current;
      if (saved !== undefined) chart.setViewport(saved);
    });
  }, [chart, source, symbol, timeframe]);

  // Where the person moves the chart is kept; the data's own moves and the app's are not.
  useEffect(() => {
    if (chart === null) return;
    return chart.on('viewportChanged', ({ cause }) => {
      if (cause === 'user') onViewportRef.current?.(chart.getViewport());
    });
  }, [chart]);

  useEffect(() => {
    if (chart === null) return;
    chart.setTimeZone(zone);
    placeCorner.current();
  }, [chart, zone]);

  // Live updates that stopped leave the forming candle's close unknown: no countdown then.
  const liveStopped = feed.notices.some((notice) => notice.kind === 'live');
  useEffect(() => {
    chart?.setBarCountdown(countdown && !liveStopped);
  }, [chart, countdown, liveStopped]);

  useEffect(() => {
    if (chart === null) return;
    const series = new SeriesFeed({
      market: { source, symbol },
      timeframe,
      // The scripts hear every bar the chart is handed.
      chart: tapped ?? chart,
      fetchCandles: feedSource.fetchCandles,
      subscribeBars: feedSource.subscribeBars,
      now,
      onState: setFeed,
      onBars: () => placeCorner.current(),
      messages: () => messagesRef.current,
    });
    feedRef.current = series;
    series.start();
    return () => {
      series.dispose();
      feedRef.current = null;
    };
  }, [chart, tapped, source, symbol, timeframe, feedSource, now]);

  // Hand the compare overlay list to the engine and drive a `SeriesFeed` per visible overlay.
  // Declared after the main `SeriesFeed` effect so `setMarket` has already run before overlay
  // feeds start on a market or timeframe change.
  useEffect(() => {
    if (chart === null) return;
    chart.setOverlayList(overlays);

    const activeFeeds = overlayFeedsRef.current;
    const mainKey = marketKey({ source, symbol });
    const wanted = new Map<OverlayId, { readonly key: string; readonly overlay: CompareOverlay }>();
    for (const item of overlays) {
      if (!item.visible) continue;
      const overlayKey = marketKey(item.market);
      if (overlayKey === mainKey) continue;
      wanted.set(item.id, {
        key: `${mainKey}|${timeframe}|${overlayKey}`,
        overlay: item,
      });
    }

    for (const [id, entry] of [...activeFeeds.entries()]) {
      const next = wanted.get(id);
      if (next === undefined || next.key !== entry.key) {
        entry.feed.dispose();
        activeFeeds.delete(id);
      }
    }

    for (const [id, { key, overlay: item }] of wanted) {
      if (activeFeeds.has(id)) continue;
      // A feed says its state as it starts, so a market's state is always its newest feed's.
      const overlayFeed = new SeriesFeed({
        market: item.market,
        timeframe,
        chart: chart.overlayBars(id),
        fetchCandles: feedSource.fetchCandles,
        subscribeBars: feedSource.subscribeBars,
        now,
        onState: (state) => setOverlayFeedStates((held) => new Map(held).set(id, state)),
        onBars: () => {
          placeCorner.current();
          setOverlayLegend(keepSameLegend(chart.overlayLegend()));
        },
        messages: () => messagesRef.current,
      });
      activeFeeds.set(id, { key, feed: overlayFeed });
      overlayFeed.start();
    }

    setOverlayLegend(keepSameLegend(chart.overlayLegend()));
  }, [chart, overlays, source, symbol, timeframe, feedSource, now]);

  // The page hears each compared market as it shows: the active chart's go to the Compare menu.
  useEffect(() => {
    onCompareStatus?.(compareStatuses);
  }, [onCompareStatus, compareStatuses]);

  // Dispose all overlay feeds when the chart instance goes away.
  useEffect(() => {
    if (chart === null) return;
    const activeFeeds = overlayFeedsRef.current;
    const refresh = () => setOverlayLegend(keepSameLegend(chart.overlayLegend()));
    const stopViewport = chart.on('viewportChanged', refresh);
    const stopBars = chart.on('barsChanged', refresh);
    return () => {
      stopViewport();
      stopBars();
      for (const entry of activeFeeds.values()) entry.feed.dispose();
      activeFeeds.clear();
    };
  }, [chart]);

  const notices = NOTICE_KINDS.flatMap((kind) =>
    feed.notices.filter((notice) => notice.kind === kind),
  );
  // What floats over the chart; on a chart only looked at it takes no input.
  const floating = (
    <>
      {/* A market drawn as a line takes no scripts: no chip says they run on it (R17). */}
      {pine === undefined || feed.phase === 'failed' || isLineChartSource(source) ? null : (
        <ChartIndicators
          chart={chart}
          host={hostRef.current}
          instances={pine.instances}
          statuses={scripts.statuses}
          onInstances={pine.onInstances}
          onRetry={(id) => scripts.runtime?.retry(id)}
          settings={scripts.runtime}
        />
      )}
      {overlays.length > 0 && onOverlayCommand !== undefined && feed.phase !== 'failed' ? (
        <OverlayStrip overlays={overlays} statuses={compareStatuses} onCommand={onOverlayCommand} />
      ) : null}
      {chart === null || hostRef.current === null ? null : overlay?.(chart, hostRef.current)}
      {feed.phase === 'loading' ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <LoadingIndicator size={32} label={m.chart.loading} />
        </div>
      ) : null}
      {feed.phase === 'empty' ? (
        <div className="absolute inset-0 bg-surface">
          <EmptyState
            icon={<ChartCandlestick size={32} aria-hidden />}
            title={m.chart.noBarsTitle}
            message={m.chart.noBarsMessage(SOURCE_DISPLAY_NAMES[source], timeframe, symbol)}
          />
        </div>
      ) : null}
      {feed.phase === 'failed' && feed.problem !== null ? (
        <div className="absolute inset-0 bg-surface">
          <EmptyState
            icon={<ServerCrash size={32} aria-hidden />}
            title={feed.problem.title}
            message={feed.problem.message}
            action={
              <Button tone="prominent" onClick={() => feedRef.current?.retry()}>
                {m.common.tryAgain}
              </Button>
            }
          />
        </div>
      ) : null}
      {zonePlace === null || feed.phase === 'failed' || feed.phase === 'empty' ? null : (
        <ZoneCorner place={zonePlace} zone={zone} onPick={chooseZone} />
      )}
      {corner === null || feed.phase === 'failed' || feed.phase === 'empty' ? null : (
        <ScaleCorner
          place={corner}
          mode={scaleMode}
          logarithmicDrawn={corner.logarithmicDrawn}
          onPick={onScaleMode}
        />
      )}
    </>
  );
  const noticeBanners = (
    <>
      {notices.map((notice) => (
        <Banner
          key={notice.kind}
          tone="caution"
          icon={<TriangleAlert size={16} aria-hidden />}
          action={
            <Button tone="quiet" onClick={() => feedRef.current?.retryNotice(notice.kind)}>
              {m.common.tryAgain}
            </Button>
          }
        >
          {noticeText(notice, m)}
        </Banner>
      ))}
    </>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {look ? (
        <div inert className="contents">
          {noticeBanners}
        </div>
      ) : (
        noticeBanners
      )}
      <div className="relative min-h-0 flex-1">
        <div
          ref={hostRef}
          role="application"
          aria-roledescription={m.chart.roleDescription}
          aria-label={m.chart.ariaLabel(symbol, SOURCE_DISPLAY_NAMES[source], timeframe)}
          // A focused chart takes its keys (Escape puts a drag back); one only looked at takes none.
          tabIndex={look ? -1 : 0}
          onKeyDown={(event) => {
            if (!look && chart?.key(event.nativeEvent) === true) event.preventDefault();
          }}
          className="absolute inset-0 outline-none"
        />
        {look ? (
          <div inert className="contents">
            {floating}
          </div>
        ) : (
          floating
        )}
      </div>
    </div>
  );
}
