// What paper trading remembers on this device: whether its panel is open on the chart page. Kept
// in the browser's storage, so a reload opens it as it was left.
import { create } from 'zustand';

/** Where the browser keeps it. */
export const PAPER_STORAGE_KEY = 'md.paper';

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readOpen(): boolean {
  try {
    const text = storage()?.getItem(PAPER_STORAGE_KEY);
    if (text === null || text === undefined) return false;
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && 'panelOpen' in value
      ? value.panelOpen === true
      : false;
  } catch {
    return false;
  }
}

interface PaperUi {
  readonly panelOpen: boolean;
  setPanelOpen(open: boolean): void;
}

export const usePaperUi = create<PaperUi>((set) => ({
  panelOpen: readOpen(),
  setPanelOpen(open) {
    set({ panelOpen: open });
    try {
      storage()?.setItem(PAPER_STORAGE_KEY, JSON.stringify({ panelOpen: open }));
    } catch {
      // A browser that keeps nothing still opens and closes the panel for this visit.
    }
  },
}));
