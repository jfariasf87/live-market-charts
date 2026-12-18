// Ported from DegenView src/ui/watchlist/rows.rs (`column_header`, `instrument_row`,
// `section_row`, `empty_section_row`) (GPL-3.0-only).
// The panel's rows: the column titles (a click sorts), a market's row (its name and the line under
// it, then each column right-aligned at DegenView's widths), a section's heading (its title, a
// hairline, its count and a fold chevron) and an open section's empty place. Colour is only data:
// the change up or down, a warning where a price is missing for a reason. A row whose price is old
// is drawn quieter. On a touch screen a row has a grip to drag it by and room for its menu button.

import { isPerpSource } from '@md/core/market/instrument';
import {
  changeText,
  isFreshnessCurrent,
  isPortfolioCardEntry,
  lastText,
  percentText,
  quoteDirection,
  volumeText,
  watchlistColumnSortKey,
} from '@md/core/watchlist';
import { SOURCE_DISPLAY_NAMES, SOURCE_SLUGS } from '@md/protocol/base';
import type { Quote } from '@md/protocol/market';
import type {
  WatchlistColumn,
  WatchlistDisplay,
  WatchlistMarket,
  WatchlistSection,
  WatchlistSortKey,
} from '@md/protocol/watchlist';
import { ChevronDown, ChevronRight, GripVertical, TriangleAlert } from 'lucide-react';
import type { CSSProperties, ReactNode, PointerEvent as ReactPointerEvent } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { COLUMN_GAP, columnWidth, rowHeight, subtitle } from './model.ts';

/** The row's insets: DegenView's leading 8 and trailing 12, and on touch the grip and the menu. */
const INSETS = 'ps-2 pe-3 coarse:ps-0 coarse:pe-12';

/** The colour of a change: up, down, or the quiet text colour when flat or missing. */
function changeTone(quote: Quote | undefined): string {
  switch (quoteDirection(quote)) {
    case 'up':
      return 'text-up';
    case 'down':
      return 'text-down';
    case 'flat':
      return 'text-text-secondary';
  }
}

// MARK: Column titles

/** A column title: a button where it sorts, with the arrow of the sort it holds. */
function Title({
  title,
  spoken,
  sortKey,
  display,
  onSort,
  className,
  style,
}: {
  readonly title: string;
  readonly spoken: string;
  readonly sortKey: WatchlistSortKey | undefined;
  readonly display: WatchlistDisplay;
  readonly onSort: (key: WatchlistSortKey) => void;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  const m = useMessages();
  const active = sortKey !== undefined && display.sort.key === sortKey;
  const arrow = active ? (display.sort.ascending ? ' ▲' : ' ▼') : '';
  const place = cx('flex h-full items-center whitespace-nowrap', className);
  if (sortKey === undefined) {
    return (
      <span className={place} style={style} title={spoken}>
        {title}
      </span>
    );
  }
  const sortLabel = m.watchlist.sortBy(spoken);
  return (
    <span className={place} style={style}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        aria-label={sortLabel}
        title={sortLabel}
        className={cx('h-full whitespace-nowrap hover:text-text', active && 'text-text')}
      >
        {title}
        {arrow}
      </button>
    </span>
  );
}

/** The column titles. A click sorts by it (`column_header`). */
export function ColumnHeader({
  display,
  onSort,
}: {
  readonly display: WatchlistDisplay;
  readonly onSort: (key: WatchlistSortKey) => void;
}) {
  const m = useMessages();
  return (
    <div className="mx-0.5 flex h-[22px] shrink-0 items-center pe-3 ps-2 text-[10.5px] text-text-secondary coarse:h-11 coarse:pe-12 coarse:ps-11">
      <Title
        title={m.watchlist.symbolColumn}
        spoken={m.watchlist.symbolSpoken}
        sortKey="symbol"
        display={display}
        onSort={onSort}
        className="min-w-0 flex-1"
      />
      {display.columns.map((column) => (
        <Title
          key={column}
          title={m.watchlist.columns[column].title}
          spoken={m.watchlist.columns[column].accessibility.toLowerCase()}
          sortKey={watchlistColumnSortKey(column)}
          display={display}
          onSort={onSort}
          className="shrink-0 justify-end"
          style={{ width: columnWidth(column), marginInlineStart: COLUMN_GAP }}
        />
      ))}
    </div>
  );
}

// MARK: A market's row

/** One column's text for `item`. */
function Cell({
  column,
  item,
  quote,
  display,
}: {
  readonly column: WatchlistColumn;
  readonly item: WatchlistMarket;
  readonly quote: Quote | undefined;
  readonly display: WatchlistDisplay;
}) {
  const m = useMessages();
  const source = item.market.source;
  const tone = changeTone(quote);
  let content: ReactNode;
  switch (column) {
    case 'last':
      if (quote?.last === undefined && quote?.note !== undefined) {
        content = (
          <span className="inline-flex text-caution" title={quote.note}>
            <TriangleAlert size={14} aria-label={quote.note} />
          </span>
        );
      } else if (display.showsDescription && !display.columns.includes('change')) {
        // Two-line rows carry the change under the price, unless it has a column of its own.
        content = (
          <span className="flex flex-col items-end">
            <span className="font-medium">{lastText(quote, source)}</span>
            <span className={cx('text-caption', tone)}>{changeText(quote, source)}</span>
          </span>
        );
      } else {
        content = lastText(quote, source);
      }
      break;
    case 'change':
      content = <span className={tone}>{changeText(quote, source)}</span>;
      break;
    case 'change_percent':
      content = <span className={tone}>{percentText(quote, source)}</span>;
      break;
    case 'volume':
      content = <span className="text-text-secondary">{volumeText(quote)}</span>;
      break;
    case 'exchange':
      content = <span className="text-text-secondary">{SOURCE_DISPLAY_NAMES[source]}</span>;
      break;
    case 'status':
      content = (
        <span className="text-text-secondary">
          {m.watchlist.freshness[quote?.freshness ?? 'unavailable']}
        </span>
      );
      break;
  }
  return (
    <span
      data-column={column}
      className="shrink-0 truncate text-end tabular-nums"
      style={{ width: columnWidth(column), marginInlineStart: COLUMN_GAP }}
    >
      {content}
    </span>
  );
}

/** What a market row is drawn with. */
export interface MarketRowProps {
  readonly item: WatchlistMarket;
  readonly display: WatchlistDisplay;
  readonly quote: Quote | undefined;
  /** It is the market the chart shows. */
  readonly charted: boolean;
  /** The keyboard acts on it. */
  readonly selected: boolean;
  /** It is the one being dragged. */
  readonly dragged: boolean;
  /** It takes the list's keyboard focus (roving: one row at a time). */
  readonly tabbable: boolean;
  readonly onClick: () => void;
  readonly onFocus: () => void;
  readonly onPointerDown: (event: ReactPointerEvent, grip: boolean) => void;
  readonly onContextMenu: () => void;
  /** Its menu, drawn over its trailing edge. */
  readonly menu: ReactNode;
}

/** A market's row (`instrument_row`). */
export function MarketRow({
  item,
  display,
  quote: held,
  charted,
  selected,
  dragged,
  tabbable,
  onClick,
  onFocus,
  onPointerDown,
  onContextMenu,
  menu,
}: MarketRowProps) {
  const m = useMessages();
  // A portfolio card has no price, so it shows dashes, not the "no quote" warning.
  const card = isPortfolioCardEntry(item);
  const quote = card ? undefined : held;
  const dimmed = quote?.last !== undefined && !isFreshnessCurrent(quote.freshness);
  const qualified = `${SOURCE_SLUGS[item.market.source]}:${item.market.symbol}`;
  const basis = quote?.reference?.kind;
  const tip =
    quote?.last === undefined && quote?.note !== undefined
      ? quote.note
      : [
          item.name,
          qualified,
          ...(basis === undefined ? [] : [m.watchlist.changeBasis[basis]]),
        ].join('\n');
  const spoken = card ? `${item.name} ${item.label ?? ''}`.trim() : `${item.name} ${qualified}`;
  return (
    <li
      data-watchlist-row=""
      data-entry={item.id}
      data-selected={selected || undefined}
      className="group relative px-0.5"
      style={{ height: rowHeight(display) }}
    >
      <button
        type="button"
        data-row-main=""
        tabIndex={tabbable ? 0 : -1}
        aria-label={spoken}
        aria-current={charted || undefined}
        title={tip}
        onClick={onClick}
        onFocus={onFocus}
        onPointerDown={(event) => onPointerDown(event, false)}
        onContextMenu={(event) => {
          event.preventDefault();
          onContextMenu();
        }}
        className={cx(
          'flex h-full w-full items-center rounded-[5px] text-start outline-none select-none focus-visible:outline-2 focus-visible:outline-selected-stroke coarse:min-h-11',
          INSETS,
          charted ? 'bg-selected' : selected ? 'bg-hover' : 'hover:bg-hover',
          dragged ? 'opacity-40' : dimmed && 'opacity-60',
        )}
      >
        <span
          aria-hidden
          onPointerDown={(event) => {
            event.stopPropagation();
            onPointerDown(event, true);
          }}
          className="hidden h-full w-11 shrink-0 touch-none items-center justify-center text-text-tertiary coarse:flex"
        >
          <GripVertical size={16} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <bdi dir="ltr" className="truncate text-[14px] leading-[18px] font-semibold">
              {item.name}
            </bdi>
            {isPerpSource(item.market.source) ? (
              <span className="shrink-0 rounded border border-card-border bg-well px-1 py-0.5 text-[10px] leading-none font-medium text-text-secondary">
                {m.watchlist.perp}
              </span>
            ) : null}
          </span>
          {display.showsDescription ? (
            <span className="truncate text-caption text-text-secondary">{subtitle(item)}</span>
          ) : null}
        </span>
        {display.columns.map((column) => (
          <Cell key={column} column={column} item={item} quote={quote} display={display} />
        ))}
      </button>
      {menu}
    </li>
  );
}

// MARK: A section's heading

/** What a section's heading is drawn with. */
export interface SectionRowProps {
  readonly section: WatchlistSection;
  /** The markets it shows. */
  readonly count: number;
  readonly first: boolean;
  readonly dragged: boolean;
  readonly onToggle: () => void;
  readonly onPointerDown: (event: ReactPointerEvent, grip: boolean) => void;
  readonly onContextMenu: () => void;
  readonly menu: ReactNode;
}

/**
 * A section's heading: its title in capitals, a hairline, its count and a fold chevron, flat on
 * the rows' own edges (`section_row`). A click folds it.
 */
export function SectionRow({
  section,
  count,
  first,
  dragged,
  onToggle,
  onPointerDown,
  onContextMenu,
  menu,
}: SectionRowProps) {
  const m = useMessages();
  const Chevron = section.collapsed ? ChevronRight : ChevronDown;
  return (
    <li data-watchlist-row="" data-entry={section.id} className="group relative px-0.5">
      <button
        type="button"
        aria-expanded={!section.collapsed}
        aria-label={m.watchlist.sectionAria(section.title, count)}
        title={
          section.collapsed ? m.watchlist.expandSectionTooltip : m.watchlist.collapseSectionTooltip
        }
        onClick={onToggle}
        onPointerDown={(event) => onPointerDown(event, false)}
        onContextMenu={(event) => {
          event.preventDefault();
          onContextMenu();
        }}
        style={{ paddingTop: first ? 6 : 16 }}
        className={cx(
          'flex w-full items-center gap-2 pb-1 text-start text-text-secondary outline-none select-none hover:text-text focus-visible:outline-2 focus-visible:outline-selected-stroke coarse:min-h-11',
          INSETS,
          dragged && 'opacity-50',
        )}
      >
        <span
          aria-hidden
          onPointerDown={(event) => {
            event.stopPropagation();
            onPointerDown(event, true);
          }}
          className="hidden w-11 shrink-0 touch-none justify-center text-text-tertiary coarse:flex"
        >
          <GripVertical size={16} />
        </span>
        <span className="min-w-10 truncate text-[10.5px] font-medium tracking-wide uppercase">
          {section.title}
        </span>
        <span aria-hidden className="h-px min-w-2 flex-1 bg-separator" />
        <span className="font-mono text-[10px] text-text-tertiary">{count}</span>
        <Chevron
          size={12}
          aria-hidden
          className={cx('shrink-0', section.collapsed && 'mirror-inline')}
        />
      </button>
      {menu}
    </li>
  );
}

/** What an open section with no markets shows; dropping a market under the heading puts it in. */
export function EmptySectionRow() {
  const m = useMessages();
  return (
    <li data-watchlist-row="" className="px-2 py-0.5">
      <div className="flex h-[30px] items-center justify-center rounded-md border border-dashed border-separator text-[11px] text-text-tertiary">
        {m.watchlist.emptySection}
      </div>
    </li>
  );
}
