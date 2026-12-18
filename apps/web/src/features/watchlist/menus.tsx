// Ported from DegenView src/ui/watchlist/sidebar/{header.rs,menus.rs} (`list_selector`,
// `options_menu`, `section_menu`, `instrument_menu`, `membership_menu`) (GPL-3.0-only).
// The panel's pull-downs: the list menu under the title, the options menu, a row's menu and a
// section's. Each is as wide as its rows (the kit's panel), its rows 44 px on a touch screen.
// Ticking a list in Add to Watchlist, a column or Descending leaves the menu open, as DegenView's
// do, so several can change in one visit.

import {
  owningSection,
  setDisplayColumn,
  WATCHLIST_SORT_MANUAL,
  type WatchlistSort,
  watchlistContains,
  watchlistMarkets,
  watchlistSections,
} from '@md/core/watchlist';
import { SOURCE_SLUGS } from '@md/protocol/base';
import {
  type Watchlist,
  WatchlistColumn,
  type WatchlistDisplay,
  type WatchlistMarket,
  type WatchlistSection,
  WatchlistSortKey,
} from '@md/protocol/watchlist';
import {
  ArrowUpDown,
  ChartCandlestick,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clipboard,
  Columns3,
  Copy,
  Ellipsis,
  Layers,
  List,
  Pencil,
  Plus,
  Star,
  Trash2,
} from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { MENU_PANEL } from '../../ui/Menu.tsx';

const ROW =
  'flex h-7 cursor-default select-none items-center gap-2 whitespace-nowrap rounded-md px-2 outline-none coarse:h-11 data-[highlighted]:bg-selected data-[disabled]:opacity-50';

/** The menu's floating panel. */
function Panel({
  children,
  align = 'start',
}: {
  readonly children: ReactNode;
  readonly align?: 'start' | 'end';
}) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        align={align}
        sideOffset={4}
        collisionPadding={8}
        className={MENU_PANEL}
      >
        {children}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  );
}

/** A row that does something. */
function Item({
  icon,
  children,
  onSelect,
  destructive = false,
  disabled = false,
  title,
}: {
  readonly icon?: ReactNode;
  readonly children: ReactNode;
  readonly onSelect: () => void;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly title?: string;
}) {
  return (
    <DropdownMenu.Item
      onSelect={onSelect}
      disabled={disabled}
      title={title}
      className={cx(ROW, destructive ? 'text-down' : 'text-text')}
    >
      <span className="flex size-4 shrink-0 items-center justify-center text-text-secondary">
        {icon}
      </span>
      {children}
    </DropdownMenu.Item>
  );
}

/** A row with a check while it is on; `keepOpen` leaves the menu open after it is picked. */
function CheckRow({
  checked,
  onSelect,
  children,
  keepOpen = false,
  disabled = false,
  detail,
}: {
  readonly checked: boolean;
  readonly onSelect: () => void;
  readonly children: ReactNode;
  readonly keepOpen?: boolean;
  readonly disabled?: boolean;
  readonly detail?: string;
}) {
  return (
    <DropdownMenu.CheckboxItem
      checked={checked}
      disabled={disabled}
      onSelect={(event) => {
        if (keepOpen) event.preventDefault();
        onSelect();
      }}
      className={cx(ROW, 'ps-1.5 text-text')}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <DropdownMenu.ItemIndicator>
          <Check size={14} aria-hidden />
        </DropdownMenu.ItemIndicator>
      </span>
      <span className="flex-1">{children}</span>
      {detail === undefined ? null : (
        <span className="ps-6 text-caption text-text-tertiary">{detail}</span>
      )}
    </DropdownMenu.CheckboxItem>
  );
}

/** A row that opens a menu beside it. */
function Submenu({
  icon,
  label,
  children,
  disabled = false,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly children: ReactNode;
  readonly disabled?: boolean;
}) {
  return (
    <DropdownMenu.Sub>
      <DropdownMenu.SubTrigger
        disabled={disabled}
        className={cx(ROW, 'text-text data-[state=open]:bg-selected')}
      >
        <span className="flex size-4 shrink-0 items-center justify-center text-text-secondary">
          {icon}
        </span>
        <span className="flex-1">{label}</span>
        <ChevronRight size={14} aria-hidden className="mirror-inline ms-4 text-text-secondary" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent sideOffset={2} collisionPadding={8} className={MENU_PANEL}>
          {children}
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
}

function Separator() {
  return <DropdownMenu.Separator className="my-1 h-px bg-separator" />;
}

function Heading({ children }: { readonly children: ReactNode }) {
  return (
    <DropdownMenu.Label className="whitespace-nowrap px-2 pt-1.5 pb-1 text-caption text-text-secondary">
      {children}
    </DropdownMenu.Label>
  );
}

/** A bare icon button of the panel: a faint tint on hover, lit while on or open. */
export function PanelButton({ className, ...rest }: ComponentProps<'button'>) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        'flex size-7 shrink-0 items-center justify-center rounded-md text-text-secondary coarse:size-11',
        'hover:bg-hover hover:text-text aria-pressed:bg-selected aria-pressed:text-text data-[state=open]:bg-selected data-[state=open]:text-text',
        'disabled:text-text-tertiary disabled:hover:bg-transparent',
        className,
      )}
    />
  );
}

// MARK: The list menu

/** What the list menu does. */
export interface ListMenuActions {
  readonly pick: (list: Watchlist) => void;
  readonly create: () => void;
  readonly rename: (list: Watchlist) => void;
  readonly copy: (list: Watchlist) => void;
  readonly remove: (list: Watchlist) => void;
}

/**
 * The title with its chevron, which opens every list (Favorites with its star, each with its count
 * of markets) and what can be done to them (`list_selector`).
 */
export function ListMenu({
  lists,
  current,
  actions,
}: {
  readonly lists: readonly Watchlist[];
  readonly current: Watchlist | undefined;
  readonly actions: ListMenuActions;
}) {
  const m = useMessages();
  const title = current?.name ?? m.watchlist.watchlistsTitle;
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={m.watchlist.menus.listTriggerAria(title)}
          className="-ms-1.5 flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 hover:bg-hover data-[state=open]:bg-selected coarse:h-11"
        >
          <span className="truncate text-[14px] font-semibold">{title}</span>
          <ChevronDown size={12} aria-hidden className="shrink-0 text-text-secondary" />
        </button>
      </DropdownMenu.Trigger>
      <Panel>
        {lists.length > 0 ? (
          <>
            <Heading>{m.watchlist.watchlistsTitle}</Heading>
            <div className="max-h-[min(50dvh,360px)] overflow-y-auto">
              {lists.map((list) => (
                <CheckRow
                  key={list.id}
                  checked={list.id === current?.id}
                  onSelect={() => actions.pick(list)}
                  detail={String(watchlistMarkets(list).length)}
                >
                  <span className="flex items-center gap-2">
                    {list.isFavorites ? (
                      <Star
                        size={14}
                        aria-hidden
                        fill="currentColor"
                        className="text-text-secondary"
                      />
                    ) : (
                      <List size={14} aria-hidden className="text-text-secondary" />
                    )}
                    {list.name}
                  </span>
                </CheckRow>
              ))}
            </div>
            <Separator />
          </>
        ) : null}
        <Item icon={<Plus size={14} aria-hidden />} onSelect={actions.create}>
          {m.watchlist.menus.createNew}
        </Item>
        {current === undefined ? null : (
          <>
            <Item icon={<Pencil size={14} aria-hidden />} onSelect={() => actions.rename(current)}>
              {m.watchlist.menus.rename}
            </Item>
            <Item icon={<Copy size={14} aria-hidden />} onSelect={() => actions.copy(current)}>
              {m.watchlist.menus.makeCopy}
            </Item>
            <Separator />
            <Item
              icon={<Trash2 size={14} aria-hidden />}
              destructive
              disabled={current.isFavorites}
              title={current.isFavorites ? m.watchlist.menus.favoritesNotDeletableTitle : undefined}
              onSelect={() => actions.remove(current)}
            >
              {m.watchlist.menus.delete}
            </Item>
          </>
        )}
      </Panel>
    </DropdownMenu.Root>
  );
}

// MARK: The options menu

/**
 * The header's options: a new section, the sort (Manual is the stored order; another key sorts
 * largest first, Symbol A to Z, and Descending flips it) and the columns (`options_menu`).
 */
export function OptionsMenu({
  display,
  onAddSection,
  onDisplay,
  disabled,
}: {
  readonly display: WatchlistDisplay;
  readonly onAddSection: () => void;
  readonly onDisplay: (display: WatchlistDisplay) => void;
  readonly disabled: boolean;
}) {
  const m = useMessages();
  const { sort } = display;
  const manual = sort.key === 'manual';
  const setSort = (next: WatchlistSort) => onDisplay({ ...display, sort: next });
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <PanelButton
          aria-label={m.watchlist.menus.optionsLabel}
          title={m.watchlist.menus.optionsLabel}
          disabled={disabled}
        >
          <Ellipsis size={16} aria-hidden />
        </PanelButton>
      </DropdownMenu.Trigger>
      <Panel align="end">
        <Item icon={<Plus size={14} aria-hidden />} onSelect={onAddSection}>
          {m.watchlist.menus.addSection}
        </Item>
        <Separator />
        <Submenu icon={<ArrowUpDown size={14} aria-hidden />} label={m.watchlist.menus.sortBy}>
          {WatchlistSortKey.options.map((key) => (
            <CheckRow
              key={key}
              checked={sort.key === key}
              onSelect={() =>
                setSort(
                  key === 'manual'
                    ? { ...WATCHLIST_SORT_MANUAL }
                    : { key, ascending: key === 'symbol' },
                )
              }
            >
              {m.watchlist.sortKeys[key]}
            </CheckRow>
          ))}
          <Separator />
          <CheckRow
            checked={!sort.ascending && !manual}
            disabled={manual}
            keepOpen
            onSelect={() => setSort({ key: sort.key, ascending: !sort.ascending })}
          >
            {m.watchlist.menus.descending}
          </CheckRow>
        </Submenu>
        <Submenu icon={<Columns3 size={14} aria-hidden />} label={m.watchlist.menus.columns}>
          {WatchlistColumn.options.map((column) => {
            const visible = display.columns.includes(column);
            return (
              <CheckRow
                key={column}
                checked={visible}
                keepOpen
                onSelect={() => onDisplay(setDisplayColumn(display, column, !visible))}
              >
                {m.watchlist.columns[column].accessibility}
              </CheckRow>
            );
          })}
          <Separator />
          <CheckRow
            checked={display.showsDescription}
            keepOpen
            onSelect={() => onDisplay({ ...display, showsDescription: !display.showsDescription })}
          >
            {m.watchlist.menus.showSubtitle}
          </CheckRow>
        </Submenu>
      </Panel>
    </DropdownMenu.Root>
  );
}

// MARK: A row's menu

/** What a market row's menu does. */
export interface RowMenuActions {
  readonly open: () => void;
  /** Adds the market to `list`, or takes it out (`membership_menu`). */
  readonly toggleIn: (list: Watchlist, member: boolean) => void;
  readonly newListWith: () => void;
  readonly moveTo: (section: WatchlistSection | undefined) => void;
  readonly copy: (text: string) => void;
  readonly remove: () => void;
}

/** The trigger of a row's menu: on a touch screen always there, else on hover, focus or while lit. */
function RowMenuTrigger({
  label,
  shown,
  tabbable,
}: {
  readonly label: string;
  readonly shown: boolean;
  /** In the Tab order: a section's, and the lit row's (the other rows' would be hundreds of stops). */
  readonly tabbable: boolean;
}) {
  return (
    <DropdownMenu.Trigger asChild>
      <PanelButton
        aria-label={label}
        title={label}
        tabIndex={tabbable ? 0 : -1}
        className={cx(
          'absolute top-1/2 end-1.5 size-[22px] -translate-y-1/2 bg-chrome coarse:end-0.5 coarse:size-11 coarse:bg-transparent',
          shown
            ? 'opacity-100'
            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100 coarse:opacity-100',
        )}
      >
        <Ellipsis size={14} aria-hidden />
      </PanelButton>
    </DropdownMenu.Trigger>
  );
}

/** A market row's actions (`instrument_menu`). */
export function RowMenu({
  item,
  list,
  lists,
  shown,
  open,
  onOpenChange,
  actions,
  canCopy,
}: {
  readonly item: WatchlistMarket;
  readonly list: Watchlist;
  readonly lists: readonly Watchlist[];
  readonly shown: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly actions: RowMenuActions;
  readonly canCopy: boolean;
}) {
  const m = useMessages();
  const sections = watchlistSections(list);
  const owner = owningSection(list, item.id);
  const qualified = `${SOURCE_SLUGS[item.market.source]}:${item.market.symbol}`;
  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <RowMenuTrigger
        label={m.watchlist.menus.rowActionsAria(item.name)}
        shown={shown}
        tabbable={shown}
      />
      <Panel align="end">
        <Item icon={<ChartCandlestick size={14} aria-hidden />} onSelect={actions.open}>
          {m.watchlist.menus.openInChart}
        </Item>
        <Separator />
        <Submenu icon={<Star size={14} aria-hidden />} label={m.watchlist.menus.addToWatchlist}>
          {lists.map((each) => {
            const member = watchlistContains(each, item.market);
            return (
              <CheckRow
                key={each.id}
                checked={member}
                keepOpen
                onSelect={() => actions.toggleIn(each, member)}
              >
                {each.name}
              </CheckRow>
            );
          })}
          <Separator />
          <Item icon={<Plus size={14} aria-hidden />} onSelect={actions.newListWith}>
            {m.watchlist.menus.newWatchlistEllipsis}
          </Item>
        </Submenu>
        {sections.length > 0 ? (
          <Submenu icon={<Layers size={14} aria-hidden />} label={m.watchlist.menus.moveToSection}>
            <CheckRow checked={owner === undefined} onSelect={() => actions.moveTo(undefined)}>
              {m.watchlist.menus.noSection}
            </CheckRow>
            {sections.map((section) => (
              <CheckRow
                key={section.id}
                checked={owner?.id === section.id}
                onSelect={() => actions.moveTo(section)}
              >
                {section.title}
              </CheckRow>
            ))}
          </Submenu>
        ) : null}
        {canCopy ? (
          <>
            <Separator />
            <Item
              icon={<Copy size={14} aria-hidden />}
              onSelect={() => actions.copy(item.market.symbol)}
            >
              {m.watchlist.menus.copySymbol}
            </Item>
            <Item
              icon={<Clipboard size={14} aria-hidden />}
              onSelect={() => actions.copy(qualified)}
            >
              {m.watchlist.menus.copyQualifiedSymbol}
            </Item>
          </>
        ) : null}
        <Separator />
        <Item icon={<Trash2 size={14} aria-hidden />} destructive onSelect={actions.remove}>
          {m.watchlist.menus.removeFromWatchlist}
        </Item>
      </Panel>
    </DropdownMenu.Root>
  );
}

// MARK: A section's menu

/** What a section's menu does. */
export interface SectionMenuActions {
  readonly toggle: () => void;
  readonly rename: () => void;
  readonly addSection: () => void;
  readonly remove: () => void;
}

/** A section's actions (`section_menu`). */
export function SectionMenu({
  section,
  shown,
  open,
  onOpenChange,
  actions,
}: {
  readonly section: WatchlistSection;
  readonly shown: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly actions: SectionMenuActions;
}) {
  const m = useMessages();
  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <RowMenuTrigger
        label={m.watchlist.menus.sectionActionsAria(section.title)}
        shown={shown}
        tabbable
      />
      <Panel align="end">
        <Item
          icon={
            section.collapsed ? (
              <ChevronDown size={14} aria-hidden />
            ) : (
              <ChevronUp size={14} aria-hidden />
            )
          }
          onSelect={actions.toggle}
        >
          {section.collapsed ? m.watchlist.menus.expandSection : m.watchlist.menus.collapseSection}
        </Item>
        <Item icon={<Pencil size={14} aria-hidden />} onSelect={actions.rename}>
          {m.watchlist.menus.renameSection}
        </Item>
        <Item icon={<Plus size={14} aria-hidden />} onSelect={actions.addSection}>
          {m.watchlist.menus.addSection}
        </Item>
        <Separator />
        <Item icon={<Trash2 size={14} aria-hidden />} destructive onSelect={actions.remove}>
          {m.watchlist.menus.deleteSection}
        </Item>
      </Panel>
    </DropdownMenu.Root>
  );
}
