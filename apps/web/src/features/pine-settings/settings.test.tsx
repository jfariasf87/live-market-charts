// Ported from DegenView src/ui/pine/settings_popover.rs, src/ui/pine/style_view.rs and
// src/pine_studio/inputs.rs (the drawing tests) (GPL-3.0-only); the Apply tests after them are ours.
// The settings dialog over the chart page, its inputs and style rows read from the real engine.
// DegenView's `gallery_of_the_popover` writes pictures for a person and is not ported.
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
import { useIndicatorsStore } from '../indicators/store.ts';
import {
  closesOf,
  plotted,
  press,
  reloadIndicators,
  renderIndicators,
  settled,
} from '../indicators/testing.tsx';
import { instance } from '../pine-runtime/testing.ts';

beforeEach(() => {
  viewport(1100);
  FakeWebSocket.reset();
  localStorage.clear();
  reloadIndicators();
});
afterEach(cleanup);

const RSI =
  '//@version=6\nindicator("My RSI", overlay = true)\nlen = input.int(14, "Length")\nplot(close)\n';
const SMA =
  '//@version=6\nindicator("Average", overlay = true)\nlength = input.int(3, "Length", minval = 1, maxval = 50)\nplot(ta.sma(close, length), "Average", color = color.red, linewidth = 2)\n';

/** The chart page with `instances`, and the settings of the one named `name` open. */
async function opened(name: string, ...instances: PineInstanceConfig[]) {
  localStorage.setItem('md.chart.pineInstances', JSON.stringify(instances));
  const page = await renderIndicators();
  await click(button(`Settings ${name}`));
  await settled();
  return page;
}

function dialog(): HTMLElement | null {
  return document.querySelector('[role="dialog"]');
}

function stored(): readonly PineInstanceConfig[] {
  return useIndicatorsStore.getState().instances;
}

/** The field a label names, whatever kind of element it is. */
function field(label: string): HTMLElement {
  const element = [...document.querySelectorAll('label')].find(
    (each) => each.textContent?.trim() === label,
  );
  const target = element?.htmlFor ? document.getElementById(element.htmlFor) : null;
  if (target === null) throw new Error(`No field is labelled ${label}.`);
  return target;
}

describe('the settings popover (settings_popover.rs)', () => {
  it('the_title_is_the_declaration_and_the_schema_comes_from_the_source', async () => {
    await opened('RSI', instance('a', RSI, { name: 'RSI' }));
    expect(dialog()?.querySelector('h2')?.textContent).toBe('My RSI');
    expect(byLabel('Length').value).toBe('14');
    expect(dialog()?.querySelectorAll('label')).toHaveLength(1);
  });

  it('the_popover_draws_both_pages_and_waits_for_a_choice', async () => {
    const before = [instance('a', SMA, { name: 'Average' })];
    await opened('Average', ...before);
    expect(hasText('Inputs 1')).toBe(true);
    await click(button('Style 1'));
    const hide = dialog()?.querySelector<HTMLElement>('button[aria-label="Hide Average"]');
    await click(hide as HTMLElement);
    expect(dialog()?.querySelector('button[aria-label="Show Average"]')).not.toBeNull();
    expect(stored()).toEqual(before);
  });

  it('a_script_with_nothing_to_style_stays_on_its_inputs', async () => {
    await opened(
      'Nothing',
      instance('a', '//@version=6\nindicator("Nothing")\n', { name: 'Nothing' }),
    );
    expect(hasText('This script has no inputs or style options.')).toBe(true);
    expect(hasText('Inputs 0')).toBe(false);
  });
});

describe('the Style page (style_view.rs)', () => {
  it('the_page_draws_rows_with_and_without_overrides', async () => {
    const plain = '//@version=6\nindicator("Plain", overlay = true)\nplot(close, "Close")\n';
    await opened('Plain', instance('a', plain, { name: 'Plain' }));
    // Only style: straight to it.
    expect(button('Hide Close')).toBeDefined();
    await click(button('Hide Close'));
    expect(button('Show Close')).toBeDefined();
    expect(button("Revert Close to the script's style")).toBeDefined();
    expect(stored()[0]?.styleOverrides).toEqual({});
  });
});

describe('the Inputs page (pine_studio/inputs.rs)', () => {
  it('every_kind_of_input_draws', async () => {
    const source = [
      '//@version=6',
      'indicator("Kinds", overlay = true)',
      'sym = input.symbol("BINANCE:BTCUSDT", "Symbol")',
      'tf = input.timeframe("60", "Timeframe")',
      'odd = input.timeframe("7", "Odd timeframe")',
      'sess = input.session("0930-1600", "Session")',
      'bad = input.session("garbage", "Bad session")',
      'notes = input.text_area("line one\\nline two", "Notes")',
      'p = input.price(1.5, "Price")',
      'src = input.source(hl2, "Source")',
      'on = input.bool(true, "On")',
      'tint = input.color(color.red, "Tint")',
      'when = input.time(timestamp("2024-03-09T14:30:00"), "When")',
      'plot(src)',
    ].join('\n');
    const before = [instance('a', source, { name: 'Kinds' })];
    await opened('Kinds', ...before);
    expect((field('Timeframe') as HTMLSelectElement).value).toBe('60');
    expect((field('Odd timeframe') as HTMLSelectElement).value).toBe('7');
    expect(field('Bad session').getAttribute('aria-invalid')).toBe('true');
    expect(field('Session').getAttribute('aria-invalid')).toBeNull();
    expect(field('Notes').tagName).toBe('TEXTAREA');
    expect(byLabel('Price').value).toBe('1.5');
    expect((field('Source') as HTMLSelectElement).value).toBe('hl2');
    expect(byLabel('Tint').value).toBe('#f23645');
    expect(byLabel('Symbol').placeholder).toBe('EXCHANGE:SYMBOL');
    expect(byLabel('When').value).toMatch(/^2024-03-\d\d \d\d:\d\d$/);
    // Nobody touched anything.
    await click(button('Apply'));
    await settled();
    expect(stored()[0]?.inputs).toEqual({});
  });

  it('a_greyed_out_input_cannot_be_changed_and_an_active_one_can', async () => {
    const source = (active: string) =>
      `//@version=6\nindicator("Flag", overlay = true)\nflag = input.bool(true, "Flag"${active})\nplot(close)\n`;
    await opened('Flag', instance('a', source(''), { name: 'Flag' }));
    expect(field('Flag').hasAttribute('disabled')).toBe(false);
    await click(field('Flag'));
    expect(field('Flag').getAttribute('aria-checked')).toBe('false');
    cleanup();
    reloadIndicators();
    FakeWebSocket.reset();
    await opened('Flag', instance('a', source(', active = false'), { name: 'Flag' }));
    await settled();
    expect(field('Flag').hasAttribute('disabled')).toBe(true);
  });
});

describe('applying (ours)', () => {
  it('new inputs run the script again with them; Cancel changes nothing', async () => {
    const page = await opened('Average', instance('a', SMA, { name: 'Average' }));
    await act(async () => byLabel('Length').focus());
    await type(byLabel('Length'), '5');
    await press('Escape');
    // Escape drops the edit in the field and leaves the dialog up.
    expect(dialog()).not.toBeNull();
    expect(byLabel('Length').value).toBe('3');
    await click(button('Increase Length'));
    await click(button('Increase Length'));
    expect(byLabel('Length').value).toBe('5');
    await click(button('Cancel'));
    await settled();
    expect(stored()[0]?.inputs).toEqual({});
    await click(button('Settings Average'));
    await settled();
    const made = page.pine.count('createInstance');
    const input = byLabel('Length');
    await act(async () => input.focus());
    await type(input, '99');
    await act(async () => input.blur());
    // Typed past its limit, the value is clamped when the field is left.
    expect(input.value).toBe('50');
    await act(async () => input.focus());
    await type(input, '5');
    await act(async () => input.blur());
    await click(button('Apply'));
    await settled();
    expect(dialog()).toBeNull();
    expect(stored()[0]?.inputs).toEqual({ length: { kind: 'int', value: 5 } });
    expect(page.pine.count('createInstance')).toBe(made + 1);
    expect(plotted(page.engine(), 'Average')[4]).toBe(closesOf(0, 5).reduce((a, b) => a + b) / 5);
  });

  it('style choices alone restyle without running, and Reset Style takes them back', async () => {
    const page = await opened('Average', instance('a', SMA, { name: 'Average' }));
    await click(button('Style 1'));
    await click(button('Thicker Average'));
    const runs = page.pine.count('run');
    await click(button('Apply'));
    await settled();
    const key = Object.keys(stored()[0]?.styleOverrides ?? {})[0] ?? '';
    expect(key).toMatch(/^plot\.\d+\.width$/);
    expect(stored()[0]?.styleOverrides[key]).toBe('3');
    expect(page.pine.count('run')).toBe(runs);
    expect(page.pine.count('setStyle')).toBe(1);
    expect(page.engine().frame().pine[0]?.output.plots[0]?.lineWidth).toBe(3);
    await click(button('Settings Average'));
    await settled();
    await click(button('Style 1'));
    await click(button('Reset Style'));
    await click(button('Apply'));
    await settled();
    expect(stored()[0]?.styleOverrides).toEqual({});
    expect(page.engine().frame().pine[0]?.output.plots[0]?.lineWidth).toBe(2);
  });

  it('Reset to Defaults clears the inputs', async () => {
    await opened(
      'Average',
      instance('a', SMA, { name: 'Average', inputs: { length: { kind: 'int', value: 7 } } }),
    );
    expect(byLabel('Length').value).toBe('7');
    await click(button('Reset to Defaults'));
    expect(byLabel('Length').value).toBe('3');
    await click(button('Apply'));
    await settled();
    expect(stored()[0]?.inputs).toEqual({});
  });
});
