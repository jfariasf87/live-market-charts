// What the indicators keep on this device: the picker's favorites, and the chart's Pine instances
// from before saved layouts (`md.chart.pineInstances`), which the first layout takes over once
// (`readLegacyInstances`) and which are never written again. Since then `instances` mirrors the
// active chart's list (`ChartConfig.pineInstances`) for whoever reads the store. A stored instance
// that no longer reads as one is dropped alone; a favorite this build no longer knows is dropped
// on load. An instance saved for DegenView's engine is read as PineTS runs it
// (`@md/pine-bridge/migrate`).
import { BUNDLED_SOURCES } from '@md/indicators/bundled';
import { filterKnownFavorites } from '@md/indicators/catalog';
import { DEMO_SCRIPTS } from '@md/indicators/demos';
import { degenviewMigration } from '@md/pine-bridge/migrate';
import { PineInstanceConfig } from '@md/protocol/layout';
import { create } from 'zustand';

/** Where the chart's scripts are kept. */
export const INSTANCES_STORAGE_KEY = 'md.chart.pineInstances';

/** Where the picker's favorites are kept (DegenView's `indicatorPicker.favorites` setting). */
export const FAVORITES_STORAGE_KEY = 'md.indicatorPicker.favorites';

/** The browser's storage, when the page may use it. */
function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readJson(key: string): unknown {
  try {
    const text = storage()?.getItem(key);
    return text === null || text === undefined ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    storage()?.setItem(key, JSON.stringify(value));
  } catch {
    // A private window or full storage: it is kept for this visit only.
  }
}

const MIGRATION = degenviewMigration({ bundled: BUNDLED_SOURCES, demos: DEMO_SCRIPTS });

/** The stored instances that still read as instances, each id once, as PineTS runs them. */
export function readInstances(value: unknown): PineInstanceConfig[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((item) => {
    const parsed = PineInstanceConfig.safeParse(item);
    if (!parsed.success || seen.has(parsed.data.id)) return [];
    seen.add(parsed.data.id);
    return [MIGRATION.migratePineInstance(parsed.data as PineInstanceConfig)];
  });
}

/** The stored favorites this build still knows. */
export function readFavorites(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return filterKnownFavorites(value.filter((item): item is string => typeof item === 'string'));
}

export interface IndicatorsState {
  /** Read from the browser yet. */
  readonly loaded: boolean;
  readonly instances: readonly PineInstanceConfig[];
  readonly favorites: readonly string[];
  /** Reads what the browser kept, once. */
  load(): void;
  /** Mirrors the active layout chart's instances in memory without writing `localStorage`. */
  syncInstances(next: readonly PineInstanceConfig[]): void;
  /** Stars the entry kept as `stored`, or takes its star off. */
  toggleFavorite(stored: string): void;
}

export const useIndicatorsStore = create<IndicatorsState>((set, get) => ({
  loaded: false,
  instances: [],
  favorites: [],
  load() {
    if (get().loaded) return;
    set({
      loaded: true,
      instances: readInstances(readJson(INSTANCES_STORAGE_KEY)),
      favorites: readFavorites(readJson(FAVORITES_STORAGE_KEY)),
    });
  },
  syncInstances(next) {
    set({ instances: next });
  },
  toggleFavorite(stored) {
    const { favorites } = get();
    const next = favorites.includes(stored)
      ? favorites.filter((each) => each !== stored)
      : [...favorites, stored];
    set({ favorites: next });
    writeJson(FAVORITES_STORAGE_KEY, next);
  },
}));

/**
 * Reads the legacy `localStorage` Pine instance list once through the store's own load path
 * (preserving any migration done there) so the layout feature can seed the first saved layout.
 */
export function readLegacyInstances(): readonly PineInstanceConfig[] {
  const store = useIndicatorsStore.getState();
  store.load();
  return useIndicatorsStore.getState().instances;
}
