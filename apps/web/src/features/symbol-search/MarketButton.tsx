// Ported from DegenView src/ui/workspace/toolbar.rs (`left_items`, the symbol button)
// (GPL-3.0-only).
// The market at the left of the chart's toolbar, as its exchange names it, with the exchange
// beside it: pressing it opens the symbol picker on that market. It is the page's heading.
import { displaySymbol } from '@md/core/market/instrument';
import { type MarketRef, SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import { Search } from 'lucide-react';
import { useMessages } from '../../i18n/index.ts';
import { useSymbolPicker } from './api.ts';
import { pickerShortcutLabel } from './shortcut.ts';

/** The chart's market, as the button that searches for another. */
export function MarketButton({ market }: { readonly market: MarketRef }) {
  const m = useMessages();
  const picker = useSymbolPicker();
  return (
    <h1 className="flex min-w-0 shrink">
      <button
        type="button"
        onClick={() => picker.open()}
        aria-haspopup="dialog"
        aria-expanded={picker.isOpen}
        title={m.symbolSearch.buttonTitle(pickerShortcutLabel())}
        className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-md px-2 text-body text-text select-none hover:bg-hover coarse:min-h-11"
      >
        <Search size={16} aria-hidden className="shrink-0 text-text-secondary" />
        <span className="truncate font-semibold">
          {displaySymbol(market.source, market.symbol)}
        </span>
        <span className="shrink-0 text-text-secondary max-sm:hidden">
          {SOURCE_DISPLAY_NAMES[market.source]}
        </span>
      </button>
    </h1>
  );
}
