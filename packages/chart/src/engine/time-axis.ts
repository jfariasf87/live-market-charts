// The time axis' ticks on round times of the chart's time zone: the bars where a new minute,
// hour, day, month or year of a step that keeps the labels apart begins on the zone's clock (the
// hour, midnight, the first of a month), each labelled by the largest unit that changes there. The
// bars stay as the exchange cut them; only where the labels go and what they say follow the zone.
import { timeTickStep } from '@md/core/chart/canvas';
import { daysFromCivil, type WallClock, type ZoneClock } from '@md/core/format';
import { BAR_STRIDE } from '@md/protocol/base';
import { type AxisTick, BAR_OFFSET, barCount } from '../api/index.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A step of the axis: a number of one clock unit. */
interface TickStep {
  readonly unit: 'minute' | 'hour' | 'day' | 'month' | 'year';
  readonly count: number;
  /** About how long it is, to pick the step that keeps the labels apart. */
  readonly ms: number;
}

/** The steps, shortest first: each divides the unit above it, so its ticks stay on round times. */
const TICK_STEPS: readonly TickStep[] = [
  ...[1, 2, 5, 10, 15, 30].map(
    (count) => ({ unit: 'minute', count, ms: count * MINUTE_MS }) as const,
  ),
  ...[1, 2, 3, 4, 6, 12].map((count) => ({ unit: 'hour', count, ms: count * HOUR_MS }) as const),
  ...[1, 2, 3, 7, 14].map((count) => ({ unit: 'day', count, ms: count * DAY_MS }) as const),
  ...[1, 2, 3, 6].map((count) => ({ unit: 'month', count, ms: count * 30.44 * DAY_MS }) as const),
  ...[1, 2, 5, 10, 25, 50, 100].map(
    (count) => ({ unit: 'year', count, ms: count * 365.25 * DAY_MS }) as const,
  ),
];

/** Which round time a tick stands on: the largest unit of the clock that changes at its bar. */
type TickRank = 'year' | 'month' | 'day' | 'time';

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

/** What a tick of `rank` says: `2026`, `2026-11`, `11-24`, or `09:30`. */
function tickLabel(clock: WallClock, rank: TickRank): string {
  switch (rank) {
    case 'year':
      return pad(clock.year, 4);
    case 'month':
      return `${pad(clock.year, 4)}-${pad(clock.month)}`;
    case 'day':
      return `${pad(clock.month)}-${pad(clock.day)}`;
    case 'time':
      return `${pad(clock.hour)}:${pad(clock.minute)}`;
  }
}

/** The largest unit of the clock that changes from `before` to `at`. */
function rankOf(before: WallClock, at: WallClock): TickRank {
  if (at.year !== before.year) return 'year';
  if (at.month !== before.month) return 'month';
  if (at.day !== before.day) return 'day';
  return 'time';
}

const RANKS: Readonly<Record<TickRank, number>> = { time: 0, day: 1, month: 2, year: 3 };

/** The period of `step` a moment's clock is in: equal for moments in the same one. */
function periodOf(clock: WallClock, step: TickStep): number {
  const days = daysFromCivil(clock.year, clock.month, clock.day);
  switch (step.unit) {
    case 'minute':
      return Math.floor((days * 1_440 + clock.hour * 60 + clock.minute) / step.count);
    case 'hour':
      return days * 24 + Math.floor(clock.hour / step.count);
    case 'day':
      // Within each month, from its first: the 1st, 8th, 15th, 22nd and 29th for a week.
      return (clock.year * 12 + clock.month) * 32 + Math.floor((clock.day - 1) / step.count);
    case 'month':
      return Math.floor((clock.year * 12 + clock.month - 1) / step.count);
    case 'year':
      return Math.floor(clock.year / step.count);
  }
}

/** Whether `clock` stands exactly at the start of a period of `step`. */
function startsPeriod(clock: WallClock, step: TickStep): boolean {
  if (clock.second !== 0) return false;
  const midnight = clock.hour === 0 && clock.minute === 0;
  switch (step.unit) {
    case 'minute':
      return clock.minute % step.count === 0;
    case 'hour':
      return clock.minute === 0 && clock.hour % step.count === 0;
    case 'day':
      return midnight && (clock.day - 1) % step.count === 0;
    case 'month':
      return midnight && clock.day === 1 && (clock.month - 1) % step.count === 0;
    case 'year':
      return midnight && clock.day === 1 && clock.month === 1 && clock.year % step.count === 0;
  }
}

/** The step whose labels stand at least `bars` bars of about `barMs` apart. */
function tickStep(bars: number, barMs: number): TickStep {
  const wanted = bars * barMs;
  const last = TICK_STEPS[TICK_STEPS.length - 1] as TickStep;
  return TICK_STEPS.find((step) => step.ms >= wanted && step.ms >= barMs) ?? last;
}

/** What the time axis is made from. */
export interface TimeAxisInput {
  readonly bars: Float64Array;
  /** The bars in view, `[start, end)`. */
  readonly start: number;
  readonly end: number;
  readonly slotWidth: number;
  /** How wide one label is drawn. */
  readonly labelWidth: number;
  readonly clock: ZoneClock;
}

/**
 * The ticks of the bars in view: every bar that begins a period of the step on the zone's clock
 * (the first bar after the previous one's period, or a first bar standing exactly at one). The
 * step keeps labels about as far apart as `timeTickStep` asks over the bars' average length; where
 * a gap in the bars brings two closer than half that, the one on the larger unit stays.
 */
export function timeAxisTicks(input: TimeAxisInput): AxisTick[] {
  const { bars, clock } = input;
  const count = barCount(bars);
  const start = Math.max(0, input.start);
  const end = Math.min(count, input.end);
  if (end <= start) return [];
  const openAt = (index: number): number => bars[index * BAR_STRIDE + BAR_OFFSET.openTime] ?? 0;
  const first = openAt(0);
  const span = count > 1 ? (openAt(count - 1) - first) / (count - 1) : MINUTE_MS;
  const barMs = span > 0 ? span : MINUTE_MS;
  const apart = timeTickStep(input.slotWidth, input.labelWidth);
  const step = tickStep(apart, barMs);
  const minimum = Math.max(1, Math.ceil(apart / 2));

  const ticks: (AxisTick & { readonly rank: TickRank })[] = [];
  let before = start > 0 ? clock.wallClock(openAt(start - 1)) : null;
  for (let index = start; index < end; index += 1) {
    const at = clock.wallClock(openAt(index));
    const begins =
      before === null ? startsPeriod(at, step) : periodOf(at, step) !== periodOf(before, step);
    if (begins) {
      const rank = before === null ? rankAtStart(at) : rankOf(before, at);
      const tick = { value: index, label: tickLabel(at, rank), rank };
      const previous = ticks.at(-1);
      if (previous !== undefined && index - previous.value < minimum) {
        if (RANKS[rank] > RANKS[previous.rank]) ticks[ticks.length - 1] = tick;
      } else {
        ticks.push(tick);
      }
    }
    before = at;
  }
  return ticks.map(({ value, label }) => ({ value, label }));
}

/** The rank of a first bar standing at the start of a period: the largest unit it starts. */
function rankAtStart(at: WallClock): TickRank {
  if (at.hour !== 0 || at.minute !== 0) return 'time';
  if (at.day !== 1) return 'day';
  return at.month === 1 ? 'year' : 'month';
}
