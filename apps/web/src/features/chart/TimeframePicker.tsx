// Ported from DegenView src/ui/kit/timeframe_picker/mod.rs (`show`, `Body`, `typed_row`, `note`,
// `footer`) and keys.rs (GPL-3.0-only).
// The toolbar's timeframe button and the popover under it: a field that reads any timeframe
// ("22m", "3h", "2D"), the presets as chips by section, four to a row and all one width, a line
// that warns when the chart's source cannot draw the highlighted one, and the keys: Return charts
// the highlighted timeframe, the arrows move the highlight (Left and Right only while the field is
// empty), Escape closes. It reports the pick; the page applies it.
//
// Not here: pinning (⇧Return and the chips' Unpin menu), which needs a setting to keep the pins in.
import { PRESET_TIMEFRAMES } from '@md/core/market/timeframe';
import type { SourceId, Timeframe } from '@md/protocol/base';
import { ChevronDown, Clock } from 'lucide-react';
import { Popover } from 'radix-ui';
import { Fragment, type KeyboardEvent, useId, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { MENU_PANEL } from '../../ui/Menu.tsx';
import { ToolbarButton } from './controls.tsx';
import {
  cannotChart,
  gridTimeframes,
  highlighted,
  readTyped,
  type Step,
  stepFrom,
  timeframeGrid,
} from './timeframes.ts';

const STEPS: Readonly<Record<string, Step>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

export interface TimeframePickerProps {
  /** The timeframe the chart is on: lit, and what an empty field points at. */
  readonly current: Timeframe;
  /** The chart's market source, for the line that warns of a timeframe it cannot draw. */
  readonly source: SourceId;
  readonly onPick: (timeframe: Timeframe) => void;
}

/** A line of caption text across the popover, cut at its edge; it never widens it. */
function Note({ children }: { readonly children: string }) {
  return (
    <p
      className="w-0 min-w-full truncate px-2 py-1 text-caption text-text-secondary"
      title={children}
    >
      {children}
    </p>
  );
}

/** The timeframe button and its picker. */
export function TimeframePicker({ current, source, onPick }: TimeframePickerProps) {
  const m = useMessages();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  /** A chip the arrow keys moved to; typing takes the choice back to what the text says. */
  const [moved, setMoved] = useState<Timeframe | null>(null);
  const grid = timeframeGrid(PRESET_TIMEFRAMES.includes(current) ? [] : [current]);
  const typed = readTyped(query);
  const target = highlighted(query, moved, current);
  const warning = target === null ? null : cannotChart([source], target, m);

  const openChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setQuery('');
      setMoved(null);
    }
  };
  const pick = (timeframe: Timeframe) => {
    openChange(false);
    if (timeframe !== current) onPick(timeframe);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (target !== null) pick(target);
      return;
    }
    const step = STEPS[event.key];
    if (step === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    // With text in the field, Left and Right move its caret.
    if ((step === 'left' || step === 'right') && query !== '') return;
    event.preventDefault();
    const to = target === null ? null : stepFrom(grid, target, step);
    if (to !== null) setMoved(to);
  };

  return (
    <Popover.Root open={open} onOpenChange={openChange}>
      <Popover.Trigger asChild>
        <ToolbarButton
          aria-label={m.chart.timeframePicker.buttonLabel(m.timeframe.describe(current))}
        >
          <span className="font-medium">{current}</span>
          <ChevronDown
            size={14}
            aria-hidden
            className={cx('text-text-secondary transition-transform', open && 'rotate-180')}
          />
        </ToolbarButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label={m.chart.timeframePicker.ariaLabel}
          className={cx(MENU_PANEL, 'flex flex-col gap-1')}
        >
          <div className="w-0 min-w-full">
            <div className="flex h-7 items-center gap-2 rounded-md bg-well px-2 coarse:h-11">
              <Clock size={14} aria-hidden className="shrink-0 text-text-secondary" />
              <label htmlFor={fieldId} className="sr-only">
                {m.chart.timeframePicker.inputLabel}
              </label>
              <input
                id={fieldId}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setMoved(null);
                }}
                onKeyDown={onKeyDown}
                placeholder={m.chart.timeframePicker.placeholder}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                className="h-full min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-tertiary"
              />
            </div>
          </div>
          <div className="my-1 h-px bg-separator" />
          {typed.kind === 'valid' && !gridTimeframes(grid).includes(typed.timeframe) ? (
            <div className="w-0 min-w-full">
              <button
                type="button"
                onClick={() => pick(typed.timeframe)}
                className={cx(
                  'flex h-7 w-full items-center gap-4 rounded-md px-2 hover:bg-selected coarse:h-11',
                  target === typed.timeframe && 'bg-selected',
                )}
              >
                <span className="font-medium text-text">
                  {m.chart.timeframePicker.chartIt(typed.timeframe)}
                </span>
                <span className="ms-auto truncate text-text-secondary">
                  {m.timeframe.describe(typed.timeframe)}
                </span>
              </button>
            </div>
          ) : null}
          {typed.kind === 'invalid' ? <Note>{m.timeframe.error(typed.error)}</Note> : null}
          <div className="grid grid-cols-4 gap-[7px] px-2 pb-1">
            {grid.sections.map(({ section, timeframes }) => (
              <Fragment key={section}>
                <p className="col-span-4 pt-1 text-caption text-text-secondary">
                  {m.timeframe.sections[section]}
                </p>
                {timeframes.map((timeframe) => (
                  <button
                    key={timeframe}
                    type="button"
                    title={m.timeframe.describe(timeframe)}
                    aria-current={timeframe === current ? 'true' : undefined}
                    onClick={() => pick(timeframe)}
                    className={cx(
                      'h-7 rounded-md px-5 text-center whitespace-nowrap coarse:h-11',
                      timeframe === current
                        ? 'bg-selected font-semibold text-text'
                        : 'bg-card text-text hover:bg-card-hover',
                      target === timeframe && 'ring-1 ring-selected-stroke ring-inset',
                    )}
                  >
                    {timeframe}
                  </button>
                ))}
              </Fragment>
            ))}
          </div>
          {warning === null ? null : <Note>{warning}</Note>}
          <div className="my-1 h-px bg-separator coarse:hidden" />
          <p className="w-0 min-w-full px-2 pb-1 text-caption text-text-tertiary coarse:hidden">
            {m.chart.timeframePicker.footer}
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
