// What other features use of the symbol picker. A watchlist's plus opens it to add markets:
//
//   const picker = useSymbolPicker();
//   picker.open({
//     purpose: 'add',
//     target: list.name,
//     onPick: (result) => addToList(list.id, result),   // may return a promise
//     isAdded: (market) => listHolds(list.id, market),  // read the list as it is now
//   });
//
// `open()` with no request charts the market picked, as ⌘K does.
import { type SymbolPickerRequest, usePickerStore } from './store.ts';

export type { AddPickRequest, ChartPickRequest, SymbolPickerRequest } from './store.ts';

/** The picker, as another feature reaches it. */
export interface SymbolPicker {
  /** Whether it is open. */
  readonly isOpen: boolean;
  /** Opens it for `request`, by default to chart a market; an open picker starts again. */
  open(request?: SymbolPickerRequest): void;
  close(): void;
}

const CHART: SymbolPickerRequest = { purpose: 'chart' };

/** The symbol picker. */
export function useSymbolPicker(): SymbolPicker {
  const isOpen = usePickerStore((state) => state.current !== null);
  const openPicker = usePickerStore((state) => state.openPicker);
  const close = usePickerStore((state) => state.closePicker);
  return { isOpen, open: (request = CHART) => openPicker(request), close };
}
