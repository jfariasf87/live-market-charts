// What the watchlists remember on this device besides what the server holds: the list picked, whether
// the panel beside the chart is open, and the chart last shown, whose timeframe, type and scale a
// row opened from the Watchlist tab keeps. Kept in the browser's storage, so a reload opens the same.
import { EntityId, MarketRef, Timeframe } from '@md/protocol/base';
import { ChartType, PriceScaleMode } from '@md/protocol/layout';
import { create } from 'zustand';
import { type ChartRequest, isV1ChartType } from '../chart/params.ts';

/** Where the browser keeps it. */
export const WATCHLIST_STORAGE_KEY = 'md.watchlist';

interface Remembered {
  /** The list picked; `null` shows Favorites. */
  readonly picked: EntityId | null;
  /** Whether the panel beside the chart is open; `null` until it is opened or closed once. */
  readonly panelOpen: boolean | null;
  readonly chart: ChartRequest | null;
}

export const NOTHING_REMEMBERED: Remembered = { picked: null, panelOpen: null, chart: null };

/** The browser's storage, when the page may use it. */
function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A remembered chart, when it still reads as one. */
function readChart(value: unknown): ChartRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const fields = value as Readonly<Record<string, unknown>>;
  const market = MarketRef.safeParse(fields.market);
  const timeframe = Timeframe.safeParse(fields.timeframe);
  const type = ChartType.safeParse(fields.chartType);
  const scale = PriceScaleMode.safeParse(fields.scaleMode);
  if (!(market.success && timeframe.success && type.success && scale.success)) return null;
  if (!isV1ChartType(type.data)) return null;
  return {
    market: market.data,
    timeframe: timeframe.data,
    chartType: type.data,
    scaleMode: scale.data,
  };
}

function read(): Remembered {
  try {
    const text = storage()?.getItem(WATCHLIST_STORAGE_KEY);
    if (text === null || text === undefined) return NOTHING_REMEMBERED;
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return NOTHING_REMEMBERED;
    const fields = value as Readonly<Record<string, unknown>>;
    const picked = EntityId.safeParse(fields.picked);
    return {
      picked: picked.success ? picked.data : null,
      panelOpen: typeof fields.panelOpen === 'boolean' ? fields.panelOpen : null,
      chart: readChart(fields.chart),
    };
  } catch {
    return NOTHING_REMEMBERED;
  }
}

function write(state: Remembered): void {
  try {
    storage()?.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // A private window or full storage: it is remembered for this visit only.
  }
}

export interface WatchlistUi extends Remembered {
  /** Remembers the list picked. */
  pick(id: EntityId | null): void;
  setPanelOpen(open: boolean): void;
  /** Remembers the chart shown, for the rows the Watchlist tab opens. */
  rememberChart(chart: ChartRequest): void;
}

function sameChart(a: ChartRequest | null, b: ChartRequest): boolean {
  return (
    a !== null &&
    a.market.source === b.market.source &&
    a.market.symbol === b.market.symbol &&
    a.timeframe === b.timeframe &&
    a.chartType === b.chartType &&
    a.scaleMode === b.scaleMode
  );
}

/** The watchlists' own state on this device. */
export const useWatchlistUi = create<WatchlistUi>()((set, get) => {
  const update = (change: Partial<Remembered>) => {
    set(change);
    const { picked, panelOpen, chart } = get();
    write({ picked, panelOpen, chart });
  };
  return {
    ...read(),
    pick(id) {
      if (get().picked !== id) update({ picked: id });
    },
    setPanelOpen(open) {
      if (get().panelOpen !== open) update({ panelOpen: open });
    },
    rememberChart(chart) {
      if (!sameChart(get().chart, chart)) update({ chart });
    },
  };
});
