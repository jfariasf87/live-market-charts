// The bar that asks for a script's confirm inputs on the chart (`pine-settings/confirm.ts`): one
// step at a time, a click or a tap on the chart sets the step's time (the bar under it) and price,
// or the time and price are typed. Escape or Cancel stops; the values are handed over once the
// last step is set. It floats over the chart's bottom, clear of the time axis, and needs no hover.
import type { ChartEngine } from '@md/chart/engine';
import type { InputValues } from '@md/protocol/pine';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import {
  type ChartPoint,
  completes,
  type PlacementStep,
  placedValues,
  stepNames,
} from '../pine-settings/confirm.ts';
import { parseDecimal, parseTime } from '../pine-settings/inputs.ts';
import { isTap, type PointerMark, pointAt } from './placing.ts';

export interface PlacementProps {
  readonly chart: ChartEngine;
  /** The chart's host, whose taps place the step. */
  readonly host: HTMLElement;
  /** The script's title. */
  readonly title: string;
  readonly steps: readonly PlacementStep[];
  /** The instance's values before the first step. */
  readonly values: InputValues;
  readonly onPlaced: (values: InputValues) => void;
  readonly onCancel: () => void;
}

const FIELD =
  'h-7 rounded-md border border-card-border bg-well px-2 text-text outline-none focus:border-selected-stroke coarse:h-11';

function markOf(event: PointerEvent): PointerMark {
  return { x: event.clientX, y: event.clientY, at: event.timeStamp };
}

/** The bar. */
export function Placement({
  chart,
  host,
  title,
  steps,
  values,
  onPlaced,
  onCancel,
}: PlacementProps) {
  const m = useMessages();
  const p = m.indicators.placement;
  const [index, setIndex] = useState(0);
  const [placed, setPlaced] = useState(values);
  const [timeText, setTimeText] = useState('');
  const [priceText, setPriceText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const timeId = useId();
  const priceId = useId();
  const step = steps[index];
  const latest = useRef({ step, placed, index, onPlaced, onCancel });
  latest.current = { step, placed, index, onPlaced, onCancel };

  const take = (point: ChartPoint) => {
    const now = latest.current;
    if (now.step === undefined) return;
    if (!completes(now.step, point)) {
      setProblem(p.overPrice);
      return;
    }
    const next = placedValues(now.placed, now.step, point);
    setProblem(null);
    setTimeText('');
    setPriceText('');
    if (now.index + 1 >= steps.length) {
      now.onPlaced(next);
      return;
    }
    setPlaced(next);
    setIndex(now.index + 1);
  };
  const takeRef = useRef(take);
  takeRef.current = take;

  // A tap on the chart places the step; a pan or a press and hold moves the chart as ever.
  useEffect(() => {
    let down: PointerMark | null = null;
    const onDown = (event: PointerEvent) => {
      down = event.isPrimary ? markOf(event) : null;
    };
    const onUp = (event: PointerEvent) => {
      const from = down;
      down = null;
      if (from === null || !isTap(from, markOf(event))) return;
      const box = host.getBoundingClientRect();
      const point = pointAt(chart.frame(), event.clientX - box.left, event.clientY - box.top);
      if (point !== null) takeRef.current(point);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') latest.current.onCancel();
    };
    host.addEventListener('pointerdown', onDown, true);
    host.addEventListener('pointerup', onUp, true);
    document.addEventListener('keydown', onKey);
    return () => {
      host.removeEventListener('pointerdown', onDown, true);
      host.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [chart, host]);

  if (step === undefined) return null;
  const names = stepNames(step);
  const prompt =
    names.length === 2 ? p.promptTwo(names[0] ?? '', names[1] ?? '') : p.promptOne(names[0] ?? '');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const typedTime = step.time === null ? null : parseTime(timeText);
    if (step.time !== null && typedTime === null) {
      setProblem(p.notATime);
      return;
    }
    const typedPrice = step.price === null ? null : parseDecimal(priceText);
    if (step.price !== null && typedPrice === null) {
      setProblem(p.notAPrice);
      return;
    }
    take({ time: typedTime ?? 0, price: typedPrice });
  };

  return (
    <section
      aria-label={p.region(title)}
      className="absolute bottom-10 inset-x-0 mx-auto z-20 flex w-max max-w-[calc(100%-32px)] flex-col gap-2 rounded-card border border-card-border bg-surface p-3 shadow-float"
    >
      <p className="font-medium">{prompt}</p>
      {steps.length > 1 ? (
        <p className="text-caption text-text-secondary">{p.step(index + 1, steps.length)}</p>
      ) : null}
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        {step.time === null ? null : (
          <>
            <label htmlFor={timeId} className="text-text-secondary">
              {p.typedTime}
            </label>
            <input
              id={timeId}
              value={timeText}
              placeholder={m.pineSettings.inputs.timePlaceholder}
              onChange={(event) => setTimeText(event.target.value)}
              className={cx(FIELD, 'w-[176px]')}
            />
          </>
        )}
        {step.price === null ? null : (
          <input
            id={priceId}
            aria-label={p.typedPrice}
            inputMode="decimal"
            value={priceText}
            placeholder={p.typedPrice}
            onChange={(event) => setPriceText(event.target.value)}
            className={cx(FIELD, 'w-[110px] text-end')}
          />
        )}
        <Button submit>{p.set}</Button>
        <span className="flex-1" />
        <Button tone="quiet" onClick={onCancel}>
          {m.common.cancel}
        </Button>
      </form>
      {problem === null ? null : (
        <p role="alert" className="text-caption text-down">
          {problem}
        </p>
      )}
    </section>
  );
}
