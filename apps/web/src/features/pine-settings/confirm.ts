// Which of a script's inputs the chart asks for, and what a click on the chart sets. An input
// declared with `confirm = true` (a fixed range's start, an anchored average's date) is asked for
// when the script is added and when its settings are applied, while it can be changed (its
// `active` condition holds) and holds no value of the user's own. A time, a price, or a time and a
// price on one row (`inline`) is set by one click on the chart, or typed; any other kind of input
// is asked for in the settings dialog. A time input can also be picked on the chart from the
// settings at any time (`only`).
import type { InputDefinition, InputValues } from '@md/protocol/pine';

/** One click on the chart and the inputs it sets: a time, a price, or both. */
export interface PlacementStep {
  readonly time: InputDefinition | null;
  readonly price: InputDefinition | null;
}

/** What the chart asks for, in the order the script declares the inputs. */
export interface ConfirmPlan {
  readonly steps: readonly PlacementStep[];
  /** Confirm inputs no click can set (a number, a word, a colour): the settings dialog asks. */
  readonly inDialog: readonly InputDefinition[];
}

/** Where a click lands: the time of the bar under it, and the price, over the price chart. */
export interface ChartPoint {
  readonly time: number;
  readonly price: number | null;
}

/** Whether a click on the chart can set `input`: a time, or a price (`input.price`). */
export function placeable(input: InputDefinition): boolean {
  return input.kind === 'time' || input.control === 'price';
}

/** Whether the chart asks for `input` now. */
export function asked(
  input: InputDefinition,
  values: InputValues,
  active: Readonly<Record<string, boolean>>,
): boolean {
  return input.confirm && active[input.id] !== false && !Object.hasOwn(values, input.id);
}

/**
 * The steps and the dialog's inputs for `inputs` holding `values`. With `only`, that one input
 * alone (a pick from the settings), when a click can set it.
 */
export function confirmPlan(
  inputs: readonly InputDefinition[],
  values: InputValues,
  active: Readonly<Record<string, boolean>>,
  only: string | null = null,
): ConfirmPlan {
  const chosen =
    only === null
      ? inputs.filter((input) => asked(input, values, active))
      : inputs.filter((input) => input.id === only && placeable(input));
  const steps: { time: InputDefinition | null; price: InputDefinition | null }[] = [];
  const inDialog: InputDefinition[] = [];
  for (const input of chosen) {
    if (!placeable(input)) {
      inDialog.push(input);
      continue;
    }
    const slot = input.kind === 'time' ? 'time' : 'price';
    // A time and a price on one row are one click, as TradingView pairs them.
    const partner =
      input.inline === null
        ? undefined
        : steps.find((step) => {
            const other = step.time ?? step.price;
            return step[slot] === null && other?.inline === input.inline;
          });
    if (partner === undefined) {
      steps.push({ time: slot === 'time' ? input : null, price: slot === 'price' ? input : null });
    } else {
      partner[slot] = input;
    }
  }
  return { steps, inDialog };
}

/** The inputs' names a step asks for, in its order: time first. */
export function stepNames(step: PlacementStep): string[] {
  return [step.time, step.price].flatMap((input) =>
    input === null ? [] : [input.title ?? input.id],
  );
}

/** Eight significant digits: the place a click means, without the pixel's noise. */
export function roundedPrice(price: number): number {
  if (price === 0 || !Number.isFinite(price)) return price;
  const scale = 10 ** (7 - Math.floor(Math.log10(Math.abs(price))));
  return Math.round(price * scale) / scale;
}

/**
 * `values` with what `point` sets for `step`. A price step whose click missed the price chart
 * (over a pane) keeps the price as it was.
 */
export function placedValues(
  values: InputValues,
  step: PlacementStep,
  point: ChartPoint,
): InputValues {
  const next: Record<string, InputValues[string]> = { ...values };
  if (step.time !== null) next[step.time.id] = { kind: 'int', value: Math.trunc(point.time) };
  if (step.price !== null && point.price !== null) {
    next[step.price.id] = { kind: 'float', value: roundedPrice(point.price) };
  }
  return next;
}

/** Whether `point` sets everything `step` asks for. */
export function completes(step: PlacementStep, point: ChartPoint): boolean {
  return step.price === null || point.price !== null;
}
