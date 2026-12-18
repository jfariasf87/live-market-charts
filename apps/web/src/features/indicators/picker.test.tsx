// Ported from DegenView src/ui/chart/indicator_picker/tests.rs (GPL-3.0-only).
// The picker over the chart page, with the saved scripts on the fake server and the real engine
// running what it adds. DegenView's RSI is a native there and a bundled script here, so Discover's
// first card adds the bundled RSI.
import { findBundled } from '@md/indicators/bundled';
import { allEntries, type CatalogTarget } from '@md/indicators/catalog';
import { sectionBlocks } from '@md/indicators/sections';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { button, cleanup, click, FakeWebSocket, type, viewport } from '../../app/testing.tsx';
import {
  actionFor,
  columnsFor,
  moveSelection,
  pickerEntries,
  pickerKey,
  returnAction,
} from './picker.ts';
import { FAVORITES_STORAGE_KEY, useIndicatorsStore } from './store.ts';
import {
  cards,
  press,
  reloadIndicators,
  renderIndicators,
  searchField,
  selectedCard,
  settled,
} from './testing.tsx';

const MARKET: CatalogTarget = { takesIndicators: true, showVolume: false, onChartScriptIds: [] };

beforeEach(() => {
  viewport(1100);
  FakeWebSocket.reset();
  localStorage.clear();
  reloadIndicators();
});
afterEach(cleanup);

/** The chart page with the picker open. */
async function opened(path?: string) {
  const page = await renderIndicators(path);
  await click(button('Indicators'));
  await settled();
  return page;
}

function names(): string[] {
  return useIndicatorsStore.getState().instances.map((instance) => instance.name);
}

describe('IndicatorPicker (indicator_picker/tests.rs)', () => {
  it('the_picker_opens_with_the_search_field_focused', async () => {
    await opened();
    expect(searchField()).not.toBeNull();
    expect(document.activeElement).toBe(searchField());
  });

  it('actions_follow_what_the_entry_is', () => {
    const catalog = allEntries();
    const macd = catalog.find((entry) => entry.storedKey === 'bundled:macd');
    const volume = catalog.find((entry) => entry.storedKey === 'native:volume');
    if (macd === undefined || volume === undefined) throw new Error('missing entries');
    expect(actionFor(macd, { kind: 'add_another' })).toEqual({
      kind: 'add_bundled',
      indicator: findBundled('macd'),
    });
    expect(actionFor(macd, { kind: 'add' })).toEqual({
      kind: 'add_bundled',
      indicator: findBundled('macd'),
    });
    expect(actionFor(macd, { kind: 'blocked', reason: 'no' })).toBeNull();
    expect(actionFor(volume, { kind: 'add' })).toBeNull();
  });

  it('return_adds_the_selected_indicator_and_closes', async () => {
    await opened();
    // Discover leads with Popular, whose first entry is RSI.
    expect(selectedCard()).toBe('RSI');
    await press('Enter');
    expect(names()).toEqual(['RSI']);
    expect(searchField()).toBeNull();
  });

  it('shift_return_adds_and_keeps_the_picker_open', async () => {
    await opened();
    await press('Enter', { shiftKey: true });
    await press('Enter', { shiftKey: true });
    expect(names()).toEqual(['RSI', 'RSI']);
    expect(searchField()).not.toBeNull();
  });

  it('down_moves_one_row_and_up_moves_back', () => {
    const columns = columnsFor(1040 - 224 - 304);
    const flat = sectionBlocks({ kind: 'discover' }, pickerEntries([]), new Set(), 1).flatMap(
      (block) => block.entries,
    );
    const first = flat[0]?.storedKey ?? null;
    const down = moveSelection(flat, first, 'down', columns);
    expect(down).toBe(flat[columns]?.storedKey);
    expect(moveSelection(flat, down, 'up', columns)).toBe(first);
    // The ends hold: Up from the first stays on the first.
    expect(moveSelection(flat, first, 'up', columns)).toBe(first);
  });

  it('searching_lists_matches_across_sections_and_return_adds_the_first', async () => {
    await opened();
    await type(searchField() as HTMLInputElement, 'macd');
    expect(cards()).toEqual(['MACD']);
    await press('Enter');
    expect(names()).toEqual(['MACD']);
    expect(useIndicatorsStore.getState().instances[0]?.script).toEqual({
      kind: 'bundled',
      id: 'macd',
    });
  });

  it('a_saved_script_is_found_and_added', async () => {
    await opened();
    await type(searchField() as HTMLInputElement, 'alpha');
    await press('Enter');
    await settled();
    const [added] = useIndicatorsStore.getState().instances;
    expect(added?.name).toBe('Alpha Script');
    expect(added?.script).toEqual({ kind: 'library', id: 'a' });
    expect(added?.source).toContain('plot(close * 2)');
  });

  it('nothing_is_added_without_a_chart_or_for_an_indicator_that_cannot_run_there', async () => {
    const macd = pickerEntries([]).find((entry) => entry.storedKey === 'bundled:macd');
    if (macd === undefined) throw new Error('no MACD');
    expect(returnAction(macd, null)).toBeNull();
    expect(returnAction(macd, { ...MARKET, takesIndicators: false })).toBeNull();
    // A chart that takes none has the button disabled.
    await renderIndicators('/chart?source=polymarket&symbol=0xabc&timeframe=1h&type=candles');
    expect(button('Indicators').disabled).toBe(true);
  });

  it('return_never_takes_an_indicator_off', () => {
    const volume = allEntries().find((entry) => entry.storedKey === 'native:volume');
    if (volume === undefined) throw new Error('no Volume');
    expect(returnAction(volume, { ...MARKET, showVolume: true })).toBeNull();
  });

  it('escape_closes_the_picker', async () => {
    await opened();
    await press('Escape');
    expect(searchField()).toBeNull();
    expect(names()).toEqual([]);
  });

  it('picking_a_sidebar_section_changes_the_list_and_clears_the_search', async () => {
    await opened();
    await type(searchField() as HTMLInputElement, 'macd');
    await click(button('Volatility'));
    await settled();
    expect(searchField()?.value).toBe('');
    searchField()?.focus();
    await press('Enter');
    // The first volatility entry in catalog order is Bollinger Bands.
    expect(names()).toEqual(['Bollinger Bands']);
  });

  it('f_stars_the_selected_indicator_only_when_not_typing', async () => {
    await opened();
    // The search field has the focus, so F is a letter.
    await press('f');
    expect(useIndicatorsStore.getState().favorites).toEqual([]);
    searchField()?.blur();
    const content = document.querySelector<HTMLElement>('[role="dialog"]');
    content?.focus();
    await press('f');
    expect(useIndicatorsStore.getState().favorites).toEqual(['bundled:rsi']);
    await press('f');
    expect(useIndicatorsStore.getState().favorites).toEqual([]);
  });

  it('favorites_are_kept_in_the_store_and_come_back', async () => {
    const store = useIndicatorsStore.getState();
    store.load();
    store.toggleFavorite('bundled:macd');
    store.toggleFavorite('bundled:ema');
    useIndicatorsStore.getState().toggleFavorite('bundled:ema');
    reloadIndicators();
    useIndicatorsStore.getState().load();
    expect(useIndicatorsStore.getState().favorites).toEqual(['bundled:macd']);
    // A key this build no longer knows is dropped on load.
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(['bundled:gone', 'bundled:rsi']));
    reloadIndicators();
    useIndicatorsStore.getState().load();
    expect(useIndicatorsStore.getState().favorites).toEqual(['bundled:rsi']);
  });

  it('a_narrow_window_drops_the_detail_panel_and_still_draws', async () => {
    viewport(760);
    await opened();
    expect(document.querySelector('aside')).toBeNull();
    await type(searchField() as HTMLInputElement, 'rsi');
    await press('Enter');
    expect(names()[0]).toBe('RSI');
  });

  it('a_click_on_a_card_selects_it_and_asks_for_another_frame', async () => {
    await opened();
    const second = cards()[1];
    expect(selectedCard()).not.toBe(second);
    const card = document.querySelectorAll('[role="option"]')[1]?.querySelector('button');
    await click(card as HTMLElement);
    expect(selectedCard()).toBe(second);
    // The detail panel shows the card picked.
    expect(document.querySelector('aside')?.getAttribute('aria-label')).toBe(second);
  });

  it('the_done_button_in_the_bottom_right_corner_closes_the_picker', async () => {
    await opened();
    await click(button('Done'));
    await settled();
    expect(searchField()).toBeNull();
  });

  it('the_grid_has_fewer_columns_as_it_narrows', () => {
    expect(columnsFor(700)).toBe(3);
    expect(columnsFor(512)).toBe(2);
    expect(columnsFor(300)).toBe(1);
  });
});

describe('the picker (ours)', () => {
  it('a card’s plus adds it, as a finger does, and an added one says it is on the chart', async () => {
    await opened();
    await click(button('Add MACD'));
    await settled();
    expect(names()).toEqual(['MACD']);
    await click(button('Indicators'));
    await settled();
    const macd = [...document.querySelectorAll('[role="option"]')].find(
      (card) => card.getAttribute('aria-label') === 'MACD',
    );
    expect(macd?.textContent).toContain('On chart');
  });

  it('the saved scripts are listed under My scripts; libraries are not', async () => {
    await renderIndicators(undefined, (server) => {
      server.scripts = [
        ...server.scripts,
        {
          id: 'l',
          name: 'Helpers',
          kind: 'library',
          source: '//@version=6\nlibrary("Helpers")\n',
          createdAt: 1,
          updatedAt: 1,
          revision: 0,
        },
      ];
    });
    await click(button('Indicators'));
    await settled();
    await click(button('My scripts'));
    await settled();
    expect(cards()).toEqual(['Alpha Script', 'Beta Strategy']);
  });

  it('saved scripts that do not load say so, with Try again', async () => {
    const page = await renderIndicators(undefined, (server) => {
      server.scriptsFail = 'storage_unavailable';
    });
    await click(button('Indicators'));
    await settled();
    await click(button('My scripts'));
    await settled();
    expect(document.body.textContent).toContain('Your saved scripts couldn’t be loaded.');
    page.server.scriptsFail = null;
    await click(button('Try again'));
    await settled();
    expect(cards()).toEqual(['Alpha Script', 'Beta Strategy']);
  });

  it('a search that finds nothing says so', async () => {
    await opened();
    await type(searchField() as HTMLInputElement, 'zzzz');
    expect(document.body.textContent).toContain('No indicators match “zzzz”.');
    await press('Enter');
    expect(names()).toEqual([]);
  });

  it('names the app as the author of its own indicators, never its code name', async () => {
    await opened();
    await type(searchField() as HTMLInputElement, 'rsi');
    const detail = document.querySelector('aside');
    expect(detail?.querySelector('dd')?.textContent).toBe('Market Dashboard');
    expect(detail?.textContent).not.toContain('market_dashboard');
  });

  it('the keys: arrows move, Left and Right stay with a search that holds text', () => {
    const plain = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
    expect(pickerKey({ ...plain, key: 'ArrowLeft' }, true, false)).toBeNull();
    expect(pickerKey({ ...plain, key: 'ArrowLeft' }, true, true)).toBe('left');
    expect(pickerKey({ ...plain, key: 'ArrowRight' }, false, false)).toBe('right');
    expect(pickerKey({ ...plain, key: 'Enter', shiftKey: true }, true, true)).toBe('shift_enter');
    expect(pickerKey({ ...plain, key: 'f' }, true, true)).toBeNull();
    expect(pickerKey({ ...plain, key: 'f' }, false, true)).toBe('favorite');
    expect(pickerKey({ ...plain, key: 'ArrowDown', metaKey: true }, false, true)).toBeNull();
  });
});
