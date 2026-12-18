// Chart entry points for creating price alerts (W-08): a toolbar button and a right-click /
// long-press context menu on the chart plot or price axis that opens the price alert composer
// pre-filled with the market and price under the pointer.
import type { ContextMenuEvent } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import { formatAlertPrice } from '@md/core/alert';
import type { MarketRef } from '@md/protocol/base';
import { Bell, BellPlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { ToolbarButton } from '../chart/controls.tsx';
import { useAlertUiStore } from './store.ts';

/** Toolbar button on the chart page to create a price alert for the charted market. */
export function ChartAlertButton({ market }: { readonly market: MarketRef }) {
  const m = useMessages();
  const openPriceComposer = useAlertUiStore((state) => state.openPriceComposer);
  return (
    <ToolbarButton
      aria-label={m.alerts.chart.buttonAria}
      title={m.alerts.chart.buttonTitle}
      onClick={() => openPriceComposer({ initialMarket: market })}
    >
      <Bell size={15} aria-hidden />
      <span className="hidden sm:inline">{m.alerts.chart.buttonLabel}</span>
    </ToolbarButton>
  );
}

interface PriceContextMenu {
  readonly x: number;
  readonly y: number;
  readonly price: number;
}

/** Listens for chart plot/price-axis context menus and offers "Create alert at <price>". */
export function ChartAlertOverlay({
  chart,
  market,
}: {
  readonly chart: ChartEngine;
  readonly market: MarketRef;
}) {
  const m = useMessages();
  const openPriceComposer = useAlertUiStore((state) => state.openPriceComposer);
  const [menu, setMenu] = useState<PriceContextMenu | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stop = chart.on('contextMenu', (event: ContextMenuEvent) => {
      if (
        (event.target.kind === 'plot' || event.target.kind === 'price_axis') &&
        event.price !== null &&
        Number.isFinite(event.price) &&
        event.price > 0
      ) {
        setMenu({ x: event.x, y: event.y, price: event.price });
      } else {
        setMenu(null);
      }
    });
    return stop;
  }, [chart]);

  useEffect(() => {
    if (menu === null) return;
    // A press outside closes the menu. It is heard on its way down the page (the capture phase):
    // the press that opened the menu is still on its way up when the menu shows, and a listener
    // added then for the way up would take it for a press outside and close the menu at once.
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target) === true) return;
      setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null);
    };
    globalThis.addEventListener('pointerdown', close, true);
    globalThis.addEventListener('keydown', onKey);
    return () => {
      globalThis.removeEventListener('pointerdown', close, true);
      globalThis.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  if (menu === null) return null;

  const formatted = formatAlertPrice('usd', menu.price);
  return (
    <div
      ref={menuRef}
      role="menu"
      onPointerDown={(event) => event.stopPropagation()}
      style={{ left: menu.x, top: menu.y }}
      className="absolute z-40 w-max max-w-[calc(100%-16px)] rounded-lg bg-surface p-1 shadow-float"
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          const price = menu.price;
          setMenu(null);
          openPriceComposer({ initialMarket: market, initialPrice: price });
        }}
        className="flex h-7 w-full items-center gap-2 whitespace-nowrap rounded-md px-2 text-start text-text hover:bg-selected coarse:h-11"
      >
        <BellPlus size={14} aria-hidden className="text-text-secondary" />
        {m.alerts.chart.createAtPrice(formatted)}
      </button>
    </div>
  );
}
