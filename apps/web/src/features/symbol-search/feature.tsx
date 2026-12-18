// The symbol picker: no page of its own, only a `mount` in the signed-in frame, which draws the
// picker while it is open and opens it on ⌘K / Ctrl+K. Other features open it with
// `useSymbolPicker` (`api.ts`).
import { defineFeature, type Feature } from '../../app/feature.ts';
import type { Timer } from '../../ws/socket.ts';
import { SymbolPickerMount, type SymbolSearchSeams } from './SymbolPicker.tsx';

const browserTimer: Timer = (ms, callback) => {
  const id = setTimeout(callback, ms);
  return () => clearTimeout(id);
};

/** The browser's storage, when the page may use it. */
function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The symbol-search feature, made with `seams` in place of the browser's (a test's timers). */
export function symbolSearchFeature(seams?: Partial<SymbolSearchSeams>): Feature {
  const resolved: SymbolSearchSeams = {
    timer: seams?.timer ?? browserTimer,
    storage: seams?.storage ?? browserStorage,
  };
  function SymbolSearch() {
    return <SymbolPickerMount seams={resolved} />;
  }
  return defineFeature({ id: 'symbol-search', mount: SymbolSearch });
}

export const feature = symbolSearchFeature();
