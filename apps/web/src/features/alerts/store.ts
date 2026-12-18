// Shared UI state for the Alerts feature: the alert composer dialog (opened from the Alerts page
// or from a chart) and live in-app alert banners received over the WebSocket.
import type { AlertEvent, PineAlert, PriceAlert } from '@md/protocol/alert';
import type { MarketRef, Timeframe } from '@md/protocol/base';
import { create } from 'zustand';

export type AlertComposerState =
  | {
      readonly kind: 'price';
      readonly alert?: PriceAlert;
      readonly initialMarket?: MarketRef;
      readonly initialPrice?: number;
    }
  | {
      readonly kind: 'pine';
      readonly alert?: PineAlert;
      readonly initialMarket?: MarketRef;
      readonly initialTimeframe?: Timeframe;
    };

interface AlertUiStore {
  readonly composer: AlertComposerState | null;
  readonly banners: readonly AlertEvent[];
  openPriceComposer(options?: {
    readonly alert?: PriceAlert;
    readonly initialMarket?: MarketRef;
    readonly initialPrice?: number;
  }): void;
  openPineComposer(options?: {
    readonly alert?: PineAlert;
    readonly initialMarket?: MarketRef;
    readonly initialTimeframe?: Timeframe;
  }): void;
  closeComposer(): void;
  pushBanner(event: AlertEvent): void;
  dismissBanner(id: string): void;
  clearBanners(): void;
}

const MAX_BANNERS = 4;

export const useAlertUiStore = create<AlertUiStore>((set) => ({
  composer: null,
  banners: [],
  openPriceComposer(options = {}) {
    set({ composer: { kind: 'price', ...options } });
  },
  openPineComposer(options = {}) {
    set({ composer: { kind: 'pine', ...options } });
  },
  closeComposer() {
    set({ composer: null });
  },
  pushBanner(event) {
    set((state) => ({
      banners: [event, ...state.banners.filter((each) => each.id !== event.id)].slice(
        0,
        MAX_BANNERS,
      ),
    }));
  },
  dismissBanner(id) {
    set((state) => ({
      banners: state.banners.filter((each) => each.id !== id),
    }));
  },
  clearBanners() {
    set({ banners: [] });
  },
}));
