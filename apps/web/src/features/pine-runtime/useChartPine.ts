// A chart view's scripts: the tap its data feed drives the chart through, the runs of its Pine
// instances on what the tap hears, and how each instance is doing. The chart's market, drawn type,
// theme and visible range are handed over as they change; a phone runs over its newest 2,000
// bars, in an engine recycled at 512 MB.
import type { ChartEngine } from '@md/chart/engine';
import { isLineChartSource } from '@md/core/chart/kind';
import type { MarketRef } from '@md/protocol/base';
import type {
  ChartStyle,
  ChartType,
  PineInstanceConfig,
  PineInstanceId,
} from '@md/protocol/layout';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLayout, useMediaQuery, useResolvedTheme } from '../../app/media.ts';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { useOptionalLiveSocket } from '../../ws/LiveSocketProvider.tsx';
import type { Timer } from '../../ws/socket.ts';
import { ChartBarsTap } from './bars.ts';
import { browserEngine, type RuntimeEngine } from './engine.ts';
import { chartThemeOf, PHONE_HISTORY_BARS } from './rules.ts';
import { ChartPineRuntime, type InstanceStatus } from './runtime.ts';

/** What the runs are made with, which a test replaces. */
export interface PineSeams {
  /** The engine; the page's worker by default. */
  readonly engine?: () => RuntimeEngine;
  /** The close-time and busy waits; `setTimeout` by default. */
  readonly timer?: Timer;
}

export interface ChartPineOptions {
  readonly market: MarketRef;
  /** The type the chart draws. */
  readonly chartType: ChartType;
  /** The chart's style, which a price-based type builds its bars by. */
  readonly style: ChartStyle;
  readonly instances: readonly PineInstanceConfig[];
  /** The wall clock, in epoch milliseconds. */
  readonly now: () => number;
  readonly seams?: PineSeams;
}

export interface ChartPine {
  /** What the data feed drives instead of the chart: it passes everything on to it. */
  readonly bars: ChartBarsTap | null;
  readonly runtime: ChartPineRuntime | null;
  readonly statuses: ReadonlyMap<PineInstanceId, InstanceStatus>;
}

const NO_STATUSES: ReadonlyMap<PineInstanceId, InstanceStatus> = new Map();

const browserTimer: Timer = (ms, callback) => {
  const id = setTimeout(callback, ms);
  return () => clearTimeout(id);
};

/** The Pine scripts of one chart view. */
export function useChartPine(chart: ChartEngine | null, options: ChartPineOptions): ChartPine {
  const m = useMessages();
  const api = useApi();
  // Outside the frame (a room's viewer) there is no socket: `request.*` series do not follow.
  const socket = useOptionalLiveSocket();
  const phone = useLayout() === 'phone';
  const coarse = useMediaQuery('(pointer: coarse)');
  const theme = useResolvedTheme();
  const bars = useMemo(() => (chart === null ? null : new ChartBarsTap(chart)), [chart]);
  const [runtime, setRuntime] = useState<ChartPineRuntime | null>(null);
  const [statuses, setStatuses] = useState(NO_STATUSES);
  // The latest of what the runtime is made with, read when it asks.
  const made = useRef({ api, socket, phone, coarse, seams: options.seams, now: options.now, m });
  made.current = { api, socket, phone, coarse, seams: options.seams, now: options.now, m };

  useEffect(() => {
    if (chart === null || bars === null) return;
    const next = new ChartPineRuntime({
      chart,
      bars,
      engine: () => {
        const { seams, api: client, socket: live, coarse: touch } = made.current;
        return (
          seams?.engine?.() ??
          browserEngine({
            api: client,
            coarsePointer: touch,
            ...(live === null ? {} : { socket: live }),
          })
        );
      },
      now: () => made.current.now(),
      timer: made.current.seams?.timer ?? browserTimer,
      onStatus: setStatuses,
      messages: () => made.current.m,
    });
    const stop = chart.on('viewportChanged', ({ visibleTimes }) =>
      next.setVisibleRange(visibleTimes === null ? null : [visibleTimes.first, visibleTimes.last]),
    );
    setRuntime(next);
    return () => {
      stop();
      next.dispose();
      setRuntime(null);
      setStatuses(NO_STATUSES);
    };
  }, [chart, bars]);

  const { source, symbol } = options.market;
  const { chartType, style } = options;
  useEffect(() => {
    runtime?.setContext({
      market: { source, symbol },
      chartType,
      style,
      theme: chartThemeOf(theme),
      takesIndicators: !isLineChartSource(source),
      cap: phone ? PHONE_HISTORY_BARS : null,
    });
  }, [runtime, source, symbol, chartType, style, theme, phone]);

  useEffect(() => {
    runtime?.setInstances(options.instances);
  }, [runtime, options.instances]);

  return { bars, runtime, statuses };
}
