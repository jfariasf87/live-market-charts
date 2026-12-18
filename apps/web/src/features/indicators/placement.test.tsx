// A script's confirm inputs on the chart page end to end: asked for when the script is added from
// the picker, set by a tap on the chart or typed, asked again when settings make one due, picked
// again from the settings, and cancelled (a just-added script leaves the chart again).
import type { PineInstanceConfig } from '@md/protocol/layout';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  button,
  byLabel,
  cleanup,
  click,
  FakeWebSocket,
  hasText,
  type,
  viewport,
} from '../../app/testing.tsx';
import { instance } from '../pine-runtime/testing.ts';
import { usePlacingStore } from './placing.ts';
import { useIndicatorsStore } from './store.ts';
import {
  chips,
  plotted,
  press,
  reloadIndicators,
  renderIndicators,
  savedScript,
  searchField,
  settled,
} from './testing.tsx';

beforeEach(() => {
  viewport(1100);
  FakeWebSocket.reset();
  localStorage.clear();
  reloadIndicators();
  usePlacingStore.setState({ requests: [] });
});
afterEach(cleanup);

/** The chart page's test bars: hourly from 2023-11-14T22:00:00Z, closing at 101 + index. */
const START = 1_699_999_200_000;
const HOUR = 3_600_000;

const ANCHORED = [
  '//@version=6',
  'indicator("Anchored", overlay = true)',
  'start = input.time(0, "Start", confirm = true)',
  'plot(time >= start ? close : na, "From")',
  '',
].join('\n');

const RANGED = [
  '//@version=6',
  'indicator("Ranged", overlay = true)',
  'mode = input.string("All", "Mode", options = ["All", "From"])',
  'start = input.time(0, "Start", confirm = true, active = mode == "From")',
  'plot(mode == "All" or time >= start ? close : na, "Shown")',
  '',
].join('\n');

const LEVEL = [
  '//@version=6',
  'indicator("Level", overlay = true)',
  'at = input.time(0, "At", confirm = true, inline = "p")',
  'level = input.price(0, "Level", confirm = true, inline = "p")',
  'plot(time >= at ? level : na, "Level")',
  '',
].join('\n');

/** The field a label names, whatever kind of element it is. */
function field(label: string): HTMLElement {
  const element = [...document.querySelectorAll('label')].find(
    (each) => each.textContent?.trim() === label,
  );
  const target = element?.htmlFor ? document.getElementById(element.htmlFor) : null;
  if (target === null) throw new Error(`No field is labelled ${label}.`);
  return target;
}

const COUNTED = [
  '//@version=6',
  'indicator("Counted", overlay = true)',
  'start = input.time(0, "Start", confirm = true)',
  'count = input.int(3, "Count", confirm = true)',
  'plot(time >= start ? close * count : na, "Counted")',
  '',
].join('\n');

function stored(): readonly PineInstanceConfig[] {
  return useIndicatorsStore.getState().instances;
}

function bar(): HTMLElement | null {
  return document.querySelector('section[aria-label^="Placing"]');
}

function host(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[role="application"]');
  if (element === null) throw new Error('No chart host.');
  return element;
}

/** A tap on the chart over bar `index`, `rise` pixels above the plot's middle. */
async function tap(page: Awaited<ReturnType<typeof renderIndicators>>, index: number, rise = 0) {
  const frame = page.engine().frame();
  const x = frame.projection.x(index);
  const y = frame.plot.y + frame.plot.height / 2 - rise;
  await act(async () => {
    const at = { bubbles: true, isPrimary: true, clientX: x, clientY: y };
    host().dispatchEvent(new PointerEvent('pointerdown', at));
    host().dispatchEvent(new PointerEvent('pointerup', at));
  });
  await settled();
}

/** The chart page with `scripts` in the library, and `name` added from the picker. */
async function added(name: string, ...scripts: [string, string][]) {
  const page = await renderIndicators(undefined, (server) => {
    server.scripts = scripts.map(([title, source], index) =>
      savedScript(String(index), title, source, 'indicator'),
    );
  });
  await click(button('Indicators'));
  await settled();
  await type(searchField() as HTMLInputElement, name);
  await press('Enter');
  await settled();
  return page;
}

describe('confirm inputs on the chart (ours)', () => {
  it('a script added with a confirm time asks for it, and a tap sets the bar’s time', async () => {
    const page = await added('Anchored', ['Anchored', ANCHORED]);
    expect(chips()).toEqual(['Anchored']);
    expect(bar()?.getAttribute('aria-label')).toBe('Placing Anchored');
    expect(hasText('Click or tap the chart where “Start” goes.')).toBe(true);
    await tap(page, 12);
    expect(bar()).toBeNull();
    expect(stored()[0]?.inputs).toEqual({ start: { kind: 'int', value: START + 12 * HOUR } });
    const values = plotted(page.engine(), 'Anchored');
    expect(values.slice(0, 12).every((value) => value === null)).toBe(true);
    expect(values[12]).toBe(113);
    expect(usePlacingStore.getState().requests).toEqual([]);
  });

  it('a pan is not a tap, and the time can be typed instead', async () => {
    const page = await added('Anchored', ['Anchored', ANCHORED]);
    const frame = page.engine().frame();
    const y = frame.plot.y + 40;
    await act(async () => {
      host().dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          isPrimary: true,
          clientX: 300,
          clientY: y,
        }),
      );
      host().dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, isPrimary: true, clientX: 360, clientY: y }),
      );
    });
    await settled();
    expect(bar()).not.toBeNull();
    await click(button('Set'));
    expect(hasText('Write the time as YYYY-MM-DD HH:MM.')).toBe(true);
    await type(byLabel('Or type the time'), '2023-11-15 05:00');
    await click(button('Set'));
    await settled();
    expect(bar()).toBeNull();
    const typed = stored()[0]?.inputs.start;
    expect(typed?.kind).toBe('int');
    // Typed in the device's zone, as the settings' time field reads it.
    const local = new Date(2023, 10, 15, 5, 0).getTime();
    expect(typed?.value).toBe(local);
  });

  it('cancelling a script just added takes it off the chart; Escape cancels too', async () => {
    await added('Anchored', ['Anchored', ANCHORED]);
    await click(button('Cancel'));
    await settled();
    expect(chips()).toEqual([]);
    expect(stored()).toEqual([]);
    expect(bar()).toBeNull();

    cleanup();
    reloadIndicators();
    FakeWebSocket.reset();
    await added('Anchored', ['Anchored', ANCHORED]);
    expect(bar()).not.toBeNull();
    await press('Escape');
    expect(stored()).toEqual([]);
  });

  it('a script with nothing due asks for nothing', async () => {
    await added('Ranged', ['Ranged', RANGED]);
    expect(chips()).toEqual(['Ranged']);
    expect(bar()).toBeNull();
    expect(usePlacingStore.getState().requests).toEqual([]);
  });

  it('applying settings that make a confirm input due asks for it; cancelling keeps the script', async () => {
    localStorage.setItem(
      'md.chart.pineInstances',
      JSON.stringify([instance('r', RANGED, { name: 'Ranged' })]),
    );
    const page = await renderIndicators();
    await click(button('Settings Ranged'));
    await settled();
    // A time not set yet (the epoch) shows empty, with its form as the placeholder.
    expect((field('Start') as HTMLInputElement).value).toBe('');
    expect((field('Start') as HTMLInputElement).placeholder).toBe('YYYY-MM-DD HH:MM');
    const mode = field('Mode') as HTMLSelectElement;
    await act(async () => {
      mode.value = 'From';
      mode.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click(button('Apply'));
    await settled();
    expect(hasText('Click or tap the chart where “Start” goes.')).toBe(true);
    await click(button('Cancel'));
    await settled();
    expect(chips()).toEqual(['Ranged']);
    expect(stored()[0]?.inputs).toEqual({ mode: { kind: 'string', value: 'From' } });

    // Still unset, so applying again asks again.
    await click(button('Settings Ranged'));
    await settled();
    await click(button('Apply'));
    await settled();
    await tap(page, 10);
    expect(stored()[0]?.inputs.start).toEqual({ kind: 'int', value: START + 10 * HOUR });

    // Picked again from the settings: the one input, whatever it holds.
    await click(button('Settings Ranged'));
    await settled();
    await click(button('Pick Start on the chart'));
    await settled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await tap(page, 20);
    expect(stored()[0]?.inputs).toEqual({
      mode: { kind: 'string', value: 'From' },
      start: { kind: 'int', value: START + 20 * HOUR },
    });
    const values = plotted(page.engine(), 'Ranged');
    expect(values[19]).toBeNull();
    expect(values[20]).toBe(121);
  });

  it('a confirm input no click can set opens the settings once the clicks are done', async () => {
    const page = await added('Counted', ['Counted', COUNTED]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await tap(page, 5);
    expect(stored()[0]?.inputs).toEqual({ start: { kind: 'int', value: START + 5 * HOUR } });
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Counted');
    // Applied as they are, the settings ask for nothing again.
    await click(button('Apply'));
    await settled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(bar()).toBeNull();
  });

  it('a time and a price on one row are one tap, which must land on the price chart', async () => {
    const page = await added('Level', ['Level', LEVEL]);
    expect(hasText('Click or tap the chart where “At” and “Level” go.')).toBe(true);
    await tap(page, 8, 30);
    const frame = page.engine().frame();
    const price = frame.projection.priceAt(frame.plot.y + frame.plot.height / 2 - 30);
    const inputs = stored()[0]?.inputs;
    expect(inputs?.at).toEqual({ kind: 'int', value: START + 8 * HOUR });
    expect(inputs?.level?.kind).toBe('float');
    expect(Number(inputs?.level?.value)).toBeCloseTo(price, 3);
  });
});
