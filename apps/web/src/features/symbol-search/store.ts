// Ported from DegenView src/ui/chart/symbol_picker/mod.rs (`SymbolPicker::open`,
// `open_for_watchlist`, `close`, `PickMode`) (GPL-3.0-only).
// Whether the picker is open, and what for. One picker serves the whole signed-in app: the
// feature's `mount` draws it while a request is open, and any feature opens it (`api.ts`). Each
// opening starts afresh, and closing it forgets the request, so a list's `onPick` is held only
// while its picker is open.
import type { MarketRef } from '@md/protocol/base';
import type { SearchResult } from '@md/protocol/market';
import { create } from 'zustand';

/** A picker that charts the market picked (⌘K, the chart's market button). */
export interface ChartPickRequest {
  readonly purpose: 'chart';
}

/**
 * A picker that adds markets to a list (a watchlist's plus): a pick calls `onPick` instead of
 * charting, and the picker stays open for the next market.
 */
export interface AddPickRequest {
  readonly purpose: 'add';
  /** What the markets are added to, as the picker names it: "Favorites". */
  readonly target: string;
  /**
   * Adds the market. What it returns is awaited: the footer says "Added BTCUSDT" once it returns
   * or its promise resolves; a throw or a rejection shows the error's message instead, and nothing
   * counts as added. While it runs, the market is not added a second time.
   */
  readonly onPick: (result: SearchResult) => unknown;
  /**
   * Whether the list holds `market` already: its row shows a check, and picking it adds nothing.
   * Asked on every draw, so it should read the list as it is now.
   */
  readonly isAdded: (market: MarketRef) => boolean;
}

export type SymbolPickerRequest = ChartPickRequest | AddPickRequest;

/** An open picker. */
export interface OpenPicker {
  readonly request: SymbolPickerRequest;
  /** Counts openings, so each one starts with fresh state. */
  readonly id: number;
  /** What had the keyboard when it opened, which gets it back when it closes. */
  readonly returnFocus: HTMLElement | null;
}

interface PickerState {
  readonly current: OpenPicker | null;
  openPicker(request: SymbolPickerRequest): void;
  closePicker(): void;
}

/** What has the keyboard now, when it is an element that can take it back. */
function focused(): HTMLElement | null {
  const active = typeof document === 'undefined' ? null : document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

let openings = 0;

/** The picker's state. */
export const usePickerStore = create<PickerState>()((set, get) => ({
  current: null,
  openPicker(request) {
    openings += 1;
    // Opened again while open, it hands the keyboard back to what had it first.
    const returnFocus = get().current?.returnFocus ?? focused();
    set({ current: { request, id: openings, returnFocus } });
  },
  closePicker() {
    set({ current: null });
  },
}));
