// Ported from DegenView src/ui/chart/symbol_picker/list.rs (`row`, `marks`, `venue_block`) and
// mod.rs (`list`, `section_heading`, `note_line`, `empty_state`) (GPL-3.0-only).
import { marketKey } from '@md/core/market/instrument';
import { searchResultBaseAsset } from '@md/core/market/search';
import { SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import type { SearchResult } from '@md/protocol/market';
import { Check, Plus, SearchX } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { amount } from './detail.ts';
import { marketKindLabel, marketName, subtitle } from './names.ts';
import { Monogram, PerpBadge } from './parts.tsx';
import type { Rows } from './rows.ts';

/** What the list shows. */
export type ListView =
  | { readonly kind: 'rows'; readonly rows: Rows }
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'failed';
      readonly title: string;
      readonly message: string;
      readonly retry: () => void;
    }
  | {
      readonly kind: 'empty';
      readonly title: string;
      readonly message: string;
      readonly action?: ReactNode;
    };

export interface RowMarks {
  readonly held: (result: SearchResult) => boolean;
  readonly adding: (result: SearchResult) => boolean;
  readonly adds: boolean;
}

export interface PickerListProps {
  readonly view: ListView;
  readonly id: string;
  readonly optionId: (index: number) => string;
  readonly highlight: number;
  readonly marks: RowMarks;
  readonly onHover: (index: number) => void;
  readonly onPick: (index: number) => void;
}

function Row({
  result,
  id,
  highlighted,
  marks,
  onHover,
  onPick,
}: {
  readonly result: SearchResult;
  readonly id: string;
  readonly highlighted: boolean;
  readonly marks: RowMarks;
  readonly onHover: () => void;
  readonly onPick: () => void;
}) {
  const m = useMessages();
  const venue = SOURCE_DISPLAY_NAMES[result.market.source];
  const kindLabel = marketKindLabel(result, m);
  const sub = subtitle(result);
  const held = marks.held(result);
  const isPrediction = result.kind === 'prediction';
  const probText =
    isPrediction && result.price !== undefined ? amount(result.market.source, result.price) : null;

  let mark: ReactNode = null;
  if (marks.adding(result)) mark = <LoadingIndicator size={14} />;
  else if (held) mark = <Check size={15} aria-hidden className="text-up" />;
  else if (marks.adds && highlighted) mark = <Plus size={14} aria-hidden />;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the keys reach rows through the search box (aria-activedescendant).
    <div
      role="option"
      id={id}
      tabIndex={-1}
      aria-selected={highlighted}
      aria-label={m.symbolSearch.rowAria(result.symbol, venue, kindLabel)}
      onMouseDown={(event) => event.preventDefault()}
      onPointerMove={(event) => {
        if (event.pointerType === 'mouse') onHover();
      }}
      onClick={onPick}
      className={cx(
        'flex h-14 cursor-default items-center gap-3 rounded-[10px] px-3 select-none',
        highlighted ? 'bg-selected' : 'hover:bg-hover',
      )}
    >
      <Monogram text={isPrediction ? result.symbol : searchResultBaseAsset(result)} size={36} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[15px] leading-5 font-semibold">{marketName(result)}</span>
          {result.kind === 'perp' ? <PerpBadge /> : null}
        </span>
        {sub === '' ? null : (
          <span className="truncate text-[13px] leading-4 text-text-secondary">{sub}</span>
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end">
        <span className="text-[14px] leading-5 font-medium tabular-nums">
          {probText !== null ? probText : venue}
        </span>
        <span className="text-[13px] leading-4 text-text-secondary">
          {probText !== null ? venue : kindLabel}
        </span>
      </span>
      <span className="flex size-7 shrink-0 items-center justify-center text-text-secondary">
        {mark}
      </span>
    </div>
  );
}

function Caption({ children }: { readonly children: string }) {
  return (
    <div
      aria-hidden
      className="flex h-7 items-end px-3 pb-1 text-[11.5px] font-semibold tracking-wide text-text-tertiary uppercase"
    >
      {children}
    </div>
  );
}

interface Group {
  readonly title: string | null;
  readonly from: number;
  readonly to: number;
}

function groupsOf(rows: Rows): Group[] {
  const starts = rows.heads.map((head) => head.at);
  const groups: Group[] = [];
  const first = starts[0] ?? rows.items.length;
  if (first > 0) groups.push({ title: null, from: 0, to: first });
  rows.heads.forEach((head, index) => {
    groups.push({ title: head.title, from: head.at, to: starts[index + 1] ?? rows.items.length });
  });
  return groups;
}

export function PickerList({
  view,
  id,
  optionId,
  highlight,
  marks,
  onHover,
  onPick,
}: PickerListProps) {
  const m = useMessages();
  if (view.kind === 'loading') {
    return (
      <div className="flex h-full min-h-48 items-center justify-center">
        <LoadingIndicator size={40} label={m.symbolSearch.searching} />
      </div>
    );
  }
  if (view.kind === 'failed') {
    return (
      <EmptyState
        icon={<SearchX size={32} aria-hidden />}
        title={view.title}
        message={view.message}
        action={<Button onClick={view.retry}>{m.common.tryAgain}</Button>}
      />
    );
  }
  if (view.kind === 'empty') {
    return (
      <EmptyState
        icon={<SearchX size={32} aria-hidden />}
        title={view.title}
        message={view.message}
        {...(view.action !== undefined ? { action: view.action } : {})}
      />
    );
  }
  const { rows } = view;
  const row = (index: number) => {
    const result = rows.items[index];
    if (result === undefined) return null;
    return (
      <Row
        key={`${index}:${marketKey(result.market)}`}
        result={result}
        id={optionId(index)}
        highlighted={index === highlight}
        marks={marks}
        onHover={() => onHover(index)}
        onPick={() => onPick(index)}
      />
    );
  };
  return (
    <div className="px-2.5 py-1.5">
      <div role="listbox" id={id} aria-label={m.symbolSearch.marketsAria}>
        {groupsOf(rows).map((group) => {
          const items = Array.from({ length: group.to - group.from }, (_, offset) =>
            row(group.from + offset),
          );
          return group.title === null ? (
            <Fragment key={`rows-${group.from}`}>{items}</Fragment>
          ) : (
            <fieldset
              key={`group-${group.from}`}
              aria-label={group.title}
              className="m-0 min-w-0 border-0 p-0"
            >
              <Caption>{group.title}</Caption>
              {items}
            </fieldset>
          );
        })}
      </div>
      {rows.note === null ? null : (
        <p className="px-3 py-2.5 text-[13px] text-text-secondary">{rows.note}</p>
      )}
    </div>
  );
}
