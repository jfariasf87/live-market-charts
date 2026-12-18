// Ported from DegenView src/ui/kit/timeframe_picker/{grid,state,warning}.rs (GPL-3.0-only).
// The timeframe picker's model, without drawing: the chips it lists by section, four to a row, and
// how the arrow keys move between them; what the field holds and which timeframe Return would
// chart; and the line that warns when the chart's source cannot draw it.
import { sourceServes } from '@md/core/market/natives';
import {
  nominalMs,
  PRESET_TIMEFRAMES,
  parseTimeframe,
  type TimeframeParseError,
  type TimeframeSection,
  timeframeSection,
} from '@md/core/market/timeframe';
import { SOURCE_DISPLAY_NAMES, type SourceId, type Timeframe } from '@md/protocol/base';
import { en, type Messages } from '../../i18n/index.ts';

/** Chips in one row. */
const COLUMNS = 4;

/** An arrow key's way across the chips. */
export type Step = 'up' | 'down' | 'left' | 'right';

/** The sections, in the picker's order. */
const SECTIONS = ['minutes', 'hours', 'days_and_up'] as const satisfies readonly TimeframeSection[];

/** A section's heading. */
export const SECTION_TITLES: Readonly<Record<TimeframeSection, string>> = {
  minutes: 'Minutes',
  hours: 'Hours',
  days_and_up: 'Days and up',
};

/** The chips the picker lists, by section, each sorted by duration. */
export interface TimeframeGrid {
  readonly sections: readonly {
    readonly section: TimeframeSection;
    readonly timeframes: readonly Timeframe[];
  }[];
}

/**
 * The presets and `extra` (in DegenView the pinned timeframes; here the chart's own timeframe when
 * it is none of the presets, so the one it is on is always a chip), grouped by section and sorted
 * by duration within one. A timeframe is listed once.
 */
export function timeframeGrid(extra: readonly Timeframe[]): TimeframeGrid {
  return {
    sections: SECTIONS.map((section) => {
      const shown: Timeframe[] = [];
      for (const timeframe of [...PRESET_TIMEFRAMES, ...extra]) {
        if (timeframeSection(timeframe) === section && !shown.includes(timeframe)) {
          shown.push(timeframe);
        }
      }
      // Stable: lengths that tie (`7D` and `1W`) keep the order they were met in.
      shown.sort((a, b) => nominalMs(a) - nominalMs(b));
      return { section, timeframes: shown };
    }),
  };
}

/** Every chip, in reading order. */
export function gridTimeframes(grid: TimeframeGrid): Timeframe[] {
  return grid.sections.flatMap((section) => section.timeframes);
}

/** A section's chips in rows of `COLUMNS`. */
function rowsOf(timeframes: readonly Timeframe[]): Timeframe[][] {
  const rows: Timeframe[][] = [];
  for (let start = 0; start < timeframes.length; start += COLUMNS) {
    rows.push(timeframes.slice(start, start + COLUMNS));
  }
  return rows;
}

/**
 * Where `from` goes under `step`, or `null` at an edge. Up and Down keep the column and clamp to
 * the row they land in; Left and Right walk the chips in reading order. From a timeframe that is
 * no chip (a typed one) Down and Right go to the first chip.
 */
export function stepFrom(grid: TimeframeGrid, from: Timeframe, step: Step): Timeframe | null {
  const rows = grid.sections.flatMap((section) => rowsOf(section.timeframes));
  const all = gridTimeframes(grid);
  const row = rows.findIndex((chips) => chips.includes(from));
  if (row === -1) return step === 'down' || step === 'right' ? (all[0] ?? null) : null;
  const column = rows[row]?.indexOf(from) ?? 0;
  const land = (chips: readonly Timeframe[] | undefined): Timeframe | null =>
    chips === undefined ? null : (chips[Math.min(column, chips.length - 1)] ?? null);
  const index = all.indexOf(from);
  switch (step) {
    case 'up':
      return land(rows[row - 1]);
    case 'down':
      return land(rows[row + 1]);
    case 'left':
      return all[index - 1] ?? null;
    case 'right':
      return all[index + 1] ?? null;
  }
}

/** The field's text, read as a timeframe. */
export type Typed =
  | { readonly kind: 'empty' }
  | { readonly kind: 'valid'; readonly timeframe: Timeframe }
  | { readonly kind: 'invalid'; readonly error: TimeframeParseError };

/** What `query` says. */
export function readTyped(query: string): Typed {
  if (query.trim() === '') return { kind: 'empty' };
  const parsed = parseTimeframe(query);
  return parsed.ok
    ? { kind: 'valid', timeframe: parsed.value }
    : { kind: 'invalid', error: parsed.error };
}

/**
 * The timeframe Return would chart: where the arrows left off (`moved`), else what is typed, else
 * the current one. Nothing while the text is no timeframe.
 */
export function highlighted(
  query: string,
  moved: Timeframe | null,
  current: Timeframe,
): Timeframe | null {
  if (moved !== null) return moved;
  const typed = readTyped(query);
  switch (typed.kind) {
    case 'empty':
      return current;
    case 'valid':
      return typed.timeframe;
    case 'invalid':
      return null;
  }
}

/**
 * "CoinGecko can't chart 1m", naming up to two sources and counting more; `null` when every source
 * can.
 */
export function cannotChart(
  sources: readonly SourceId[],
  timeframe: Timeframe,
  messages: Messages = en,
): string | null {
  const refusing: SourceId[] = [];
  for (const source of sources) {
    if (!sourceServes(source, timeframe) && !refusing.includes(source)) refusing.push(source);
  }
  return refusing.length === 0 ? null : refusalSentence(refusing, timeframe, messages);
}

/** The warning for the sources `refusing`, in the order met. */
export function refusalSentence(
  refusing: readonly SourceId[],
  timeframe: Timeframe,
  messages: Messages = en,
): string {
  const [first, second] = refusing;
  if (first !== undefined && refusing.length === 1) {
    return messages.chart.timeframePicker.cannotChartOne(SOURCE_DISPLAY_NAMES[first], timeframe);
  }
  if (first !== undefined && second !== undefined && refusing.length === 2) {
    return messages.chart.timeframePicker.cannotChartTwo(
      SOURCE_DISPLAY_NAMES[first],
      SOURCE_DISPLAY_NAMES[second],
      timeframe,
    );
  }
  return messages.chart.timeframePicker.cannotChartMany(refusing.length, timeframe);
}
