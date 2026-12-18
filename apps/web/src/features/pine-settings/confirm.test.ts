// What the chart asks for of a script's confirm inputs, and what a click on the chart sets.
import type { InputDefinition } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import {
  asked,
  completes,
  confirmPlan,
  placeable,
  placedValues,
  roundedPrice,
  stepNames,
} from './confirm.ts';

function input(id: string, over: Partial<InputDefinition> = {}): InputDefinition {
  return {
    id,
    kind: 'time',
    control: 'standard',
    defaultValue: { kind: 'int', value: 0 },
    title: id.toUpperCase(),
    tooltip: null,
    group: null,
    inline: null,
    confirm: true,
    minValue: null,
    maxValue: null,
    step: null,
    options: null,
    optionTitles: null,
    hasActiveCondition: false,
    ...over,
  };
}

const PRICE: Partial<InputDefinition> = {
  kind: 'float',
  control: 'price',
  defaultValue: { kind: 'float', value: 0 },
};

describe('confirm inputs', () => {
  it('asks for a confirm input that can be changed and holds no value of the user’s own', () => {
    const start = input('start');
    expect(asked(start, {}, {})).toBe(true);
    expect(asked(start, { start: { kind: 'int', value: 5 } }, {})).toBe(false);
    expect(asked(start, {}, { start: false })).toBe(false);
    expect(asked(start, {}, { start: true })).toBe(true);
    expect(asked(input('plain', { confirm: false }), {}, {})).toBe(false);
  });

  it('a click sets a time or a price, nothing else', () => {
    expect(placeable(input('t'))).toBe(true);
    expect(placeable(input('p', PRICE))).toBe(true);
    expect(placeable(input('f', { ...PRICE, control: 'standard' }))).toBe(false);
    expect(placeable(input('n', { kind: 'int', defaultValue: { kind: 'int', value: 1 } }))).toBe(
      false,
    );
  });

  it('makes one step per time or price, in the script’s order, and leaves the rest to the dialog', () => {
    const inputs = [
      input('start'),
      input('length', { kind: 'int', defaultValue: { kind: 'int', value: 14 } }),
      input('level', PRICE),
      input('end'),
      input('later', { confirm: false }),
    ];
    const plan = confirmPlan(inputs, {}, {});
    expect(plan.steps.map((step) => [step.time?.id ?? null, step.price?.id ?? null])).toEqual([
      ['start', null],
      [null, 'level'],
      ['end', null],
    ]);
    expect(plan.inDialog.map((each) => each.id)).toEqual(['length']);
  });

  it('pairs a time and a price on one row into one click, each row its own', () => {
    const inputs = [
      input('t1', { inline: 'a' }),
      input('t2', { inline: 'b' }),
      input('p2', { ...PRICE, inline: 'b' }),
      input('p1', { ...PRICE, inline: 'a' }),
      input('t3', { inline: 'a' }),
    ];
    const plan = confirmPlan(inputs, {}, {});
    expect(plan.steps.map((step) => [step.time?.id ?? null, step.price?.id ?? null])).toEqual([
      ['t1', 'p1'],
      ['t2', 'p2'],
      // The row's time is taken: a second time on it is a click of its own.
      ['t3', null],
    ]);
  });

  it('skips what is set or inactive, and a pick asks for its one input whatever it holds', () => {
    const inputs = [input('start'), input('end', { hasActiveCondition: true }), input('free')];
    const values = { start: { kind: 'int', value: 9 } } as const;
    expect(confirmPlan(inputs, values, { end: false }).steps.map((s) => s.time?.id)).toEqual([
      'free',
    ]);
    expect(confirmPlan(inputs, values, {}, 'start').steps.map((s) => s.time?.id)).toEqual([
      'start',
    ]);
    const unplaceable = input('n', { kind: 'int', defaultValue: { kind: 'int', value: 1 } });
    expect(confirmPlan([unplaceable], {}, {}, 'n')).toEqual({ steps: [], inDialog: [] });
  });

  it('a click sets the step’s time and its price to eight significant digits', () => {
    const step = { time: input('t'), price: input('p', PRICE) };
    const placed = placedValues({ other: { kind: 'bool', value: true } }, step, {
      time: 1_700_000_000_000.7,
      price: 104_837.264_982,
    });
    expect(placed).toEqual({
      other: { kind: 'bool', value: true },
      t: { kind: 'int', value: 1_700_000_000_000 },
      p: { kind: 'float', value: 104_837.26 },
    });
    expect(roundedPrice(0.000_012_345_678_9)).toBe(0.000_012_345_679);
    expect(roundedPrice(-2.5)).toBe(-2.5);
    expect(roundedPrice(0)).toBe(0);
    expect(stepNames(step)).toEqual(['T', 'P']);
    expect(stepNames({ time: null, price: input('p', { ...PRICE, title: null }) })).toEqual(['p']);
  });

  it('a click over a pane sets no price, so a step that asks for one is not done', () => {
    const priced = { time: input('t'), price: input('p', PRICE) };
    const timed = { time: input('t'), price: null };
    expect(completes(priced, { time: 1, price: null })).toBe(false);
    expect(completes(priced, { time: 1, price: 2 })).toBe(true);
    expect(completes(timed, { time: 1, price: null })).toBe(true);
    expect(placedValues({}, timed, { time: 5, price: 7 })).toEqual({
      t: { kind: 'int', value: 5 },
    });
  });
});
