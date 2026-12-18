// Ported from DegenView src/ui/chart/symbol_picker/tests.rs, search.rs and
// src/workspace/chart/symbol_picker.rs (GPL-3.0-only).
// The picker in the app, over the fake server: opening it (⌘K / Ctrl+K anywhere, the chart's
// market button), the server’s ranking kept, the keys, a pick charting the market, the row of
// connectors and typed prefixes, recents and popular markets, the Watchlists tab, the add mode a
// watchlist opens, the detail panel, the debounce and cancelled searches, and every state.
//
// Not ported, with why:
// - shift_return_adds_instead_of_replacing, the three comparing_* tests,
//   option_return_draws_the_market_over_the_chart_and_closes,
//   a_market_already_on_the_chart_is_not_picked_again_while_comparing,
//   comparing_offers_only_the_tabs_whose_markets_can_be_drawn_over_a_chart,
//   the_add_mode_adds_a_chart_and_says_so, the_add_button_opens_the_picker_to_add_not_to_replace,
//   right_clicking_a_row_offers_replace_and_add_as_new_chart,
//   a_chart_that_takes_overlays_adds_compare_to_the_row_menu,
//   with_no_chart_to_replace_the_menu_only_adds: the chart page holds one chart and draws no
//   overlays yet, so a pick has one thing to do and a row needs no menu.
// - tab_walks_the_market_tabs_and_each_narrows_the_list,
//   the_watchlists_tab_is_the_last_tab_and_tab_wraps_to_all: Tab moves the keyboard here, as
//   everywhere on the web; the two tabs are pressed.
// - a_stock_needs_an_alpaca_key_before_it_opens,
//   a_missing_alpaca_key_is_a_card_with_a_settings_button_not_a_hint,
//   a_venue_the_tab_does_not_list_says_so: no shares here, and every tab lists every venue.
// - The Predictions tests (the_predictions_tab_groups_choices_under_their_event_and_folds_them,
//   a_venue_narrows_the_predictions_to_one_provider,
//   return_on_a_lone_prediction_choice_uses_it_like_any_market,
//   ticked_choices_are_charted_together_led_by_the_first_in_event_order,
//   one_ticked_choice_gets_its_own_button_and_is_what_return_takes,
//   a_watchlist_names_the_button_for_ticked_choices_as_an_add,
//   ticks_do_not_follow_the_user_to_another_event_or_tab,
//   an_empty_predictions_box_lists_the_trending_events) and the Dashboards tests
//   (the_dashboards_tab_lists_the_indices_then_the_portfolio_views,
//   an_index_replaces_the_chart_like_a_market_and_a_view_adds_a_card,
//   the_portfolio_filter_scopes_the_cards,
//   without_a_portfolio_the_tab_offers_the_indices_and_says_where_views_come_from,
//   a_portfolio_view_the_list_holds_is_checked_and_not_added_again): no prediction markets,
//   indices or portfolio cards here.
// - the_tab_row_gives_up_room_in_order_and_never_asks_for_more_than_it_has: two tabs and the
//   pull-down are laid out by CSS, which drops the pull-down's label on a phone; nothing is
//   measured.
// - The workspace's a_dex_pick_keeps_its_pair_name_as_the_title,
//   replacing_with_a_prediction_market_keeps_the_events_title_and_artwork,
//   replacing_with_ticked_choices_draws_them_as_the_lines_of_the_chart,
//   a_new_prediction_chart_is_titled_on_the_chart_it_made_not_the_last_one and
//   a_picked_portfolio_view_is_added_once_and_never_replaces_a_chart: the chart's link names a
//   market by its id only, so the chart has no title to keep, and there are no prediction
//   markets or cards.
// - gallery_of_the_symbol_picker: pictures for a person, taken in the browser instead.
import type { SearchResult } from '@md/protocol/market';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineFeature } from '../../app/feature.ts';
import { useAppStore } from '../../app/store.ts';
import {
  button,
  byText,
  cleanup,
  FakeTimers,
  FakeWebSocket,
  hasText,
  renderApp,
  settle,
  type,
  viewport,
} from '../../app/testing.tsx';
import { openMenu } from '../chart/testing.tsx';
import { type SymbolPickerRequest, useSymbolPicker } from './api.ts';
import { symbolSearchFeature } from './feature.tsx';
import { RECENTS_KEY } from './recents.ts';
import { usePickerStore } from './store.ts';
import {
  field,
  heads,
  highlighted,
  isOpen,
  marketButton,
  names,
  openWithShortcut,
  PickerServer,
  pair,
  pointerClick,
  press,
  renderPicker,
  row,
  tap,
  typeText,
  until,
  watchlist,
} from './testing.tsx';

const ETH_CHART = '/chart?source=binance&symbol=ETHUSDT&timeframe=4h&type=bars&scale=percent';
const BTC_DOLLARS = ['BTCUSDT', 'BTCUSDC', 'BTCFDUSD', 'BTC-USD', 'BTC-USDT', 'BTC/USDC', 'BTC'];

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  localStorage.clear();
  useAppStore.getState().setTheme('dark');
});
afterEach(cleanup);

/** The picker opened with Ctrl+K at `path`. */
async function opened(path = '/elsewhere', setup?: (server: PickerServer) => void) {
  const page = await renderPicker(path, setup);
  await openWithShortcut();
  return page;
}

/** The picker opened off the chart with `query` typed and answered. */
async function searching(query: string, path = '/elsewhere') {
  const page = await opened(path);
  await typeText(page.timers, query);
  return page;
}

/** An app rendered on its router. */
interface Routed {
  readonly router: {
    readonly state: { readonly location: { readonly pathname: string; readonly search: string } };
  };
}

/** Where the app is, as a link. */
function where(page: Routed): string {
  const { pathname, search } = page.router.state.location;
  return `${pathname}${search}`;
}

/**
 * The market the chart page is on, as `source:symbol`, or `null` off it. The page then writes the
 * person's default timeframe and type into its link.
 */
function chartOf(page: Routed): string | null {
  const { pathname, search } = page.router.state.location;
  if (pathname !== '/chart') return null;
  const link = new URLSearchParams(search);
  return `${link.get('source')}:${link.get('symbol')}`;
}

/** The row of connectors under the tabs. */
function connectorRow(): HTMLElement | null {
  return document.querySelector<HTMLElement>('fieldset[aria-label="Search one connector"]');
}

/** The chips of the connector row, by name. */
function connectorChips(): string[] {
  return [...(connectorRow()?.querySelectorAll('button') ?? [])].map(
    (chip) => chip.textContent ?? '',
  );
}

/** Presses the connector chip that reads `label`. */
async function chooseVenue(label: string): Promise<void> {
  const chip = [...(connectorRow()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
    (each) => each.textContent === label,
  );
  if (chip === undefined) throw new Error(`No connector chip reads ${label}.`);
  await tap(chip);
}

/** The pressed connector chip's name. */
function venueLabel(): string {
  return connectorRow()?.querySelector('button[aria-pressed="true"]')?.textContent ?? '';
}

/** What the recents hold, by name. */
function storedRecents(): string[] {
  const stored = localStorage.getItem(RECENTS_KEY);
  return stored === null ? [] : (JSON.parse(stored) as SearchResult[]).map((each) => each.symbol);
}

/** A page of a test feature with a button that opens the picker for `request`. */
function listFeature(request: () => SymbolPickerRequest) {
  function ListPage() {
    const picker = useSymbolPicker();
    return (
      <button type="button" onClick={() => picker.open(request())}>
        Add markets
      </button>
    );
  }
  return defineFeature({ id: 'list', routes: [{ path: 'list', element: <ListPage /> }] });
}

/** A picker opened by a list's plus, adding to "Favorites", which holds `held`. */
async function adding(held: readonly string[] = [], onPick?: (result: SearchResult) => unknown) {
  const picks: SearchResult[] = [];
  const server = new PickerServer();
  const timers = new FakeTimers();
  const request = (): SymbolPickerRequest => ({
    purpose: 'add',
    target: 'Favorites',
    onPick: (result) => {
      picks.push(result);
      return onPick?.(result);
    },
    isAdded: (market) => held.includes(market.symbol),
  });
  const app = renderApp({
    server,
    path: '/list',
    features: [
      listFeature(request),
      symbolSearchFeature({ timer: timers.timer, storage: () => localStorage }),
    ],
    timers,
  });
  await until(() => FakeWebSocket.made.length > 0 && hasText('Add markets'));
  await act(async () => FakeWebSocket.last().open());
  const plus = button('Add markets');
  plus.focus();
  await tap(plus);
  return { ...app, server, timers, picks, plus };
}

describe('opening', () => {
  it('it_opens_searching_for_the_current_market_with_the_text_selected', async () => {
    const page = await renderPicker(
      '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles',
    );
    const market = marketButton();
    expect(market?.textContent).toContain('BTCUSDT');
    await tap(market as HTMLButtonElement);
    expect(isOpen()).toBe(true);
    expect(field().value).toBe('BTCUSDT');
    expect(names()).toEqual(['BTCUSDT']);
    expect(document.activeElement).toBe(field());
    // The whole ticker is selected, so the first thing typed replaces it.
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 7]);
    await typeText(page.timers, 'btc');
    expect(field().value).toBe('btc');
  });

  it('the_picker_opens_searching_for_the_focused_charts_market', async () => {
    const page = await opened();
    expect(field().value).toBe('');
    await press('Escape');
    await act(async () => {
      await page.router.navigate('/chart?source=binance&symbol=btcusdt&timeframe=1h&type=candles');
    });
    await until(() => marketButton() !== null);
    await openWithShortcut();
    expect(field().value).toBe('BTCUSDT');
    await press('Escape');
    await act(async () => {
      await page.router.navigate('/chart?source=binance&symbol=ETHUSDT&timeframe=1h&type=candles');
    });
    await settle();
    await openWithShortcut();
    expect(field().value).toBe('ETHUSDT');
  });

  it('opens with Ctrl+K anywhere in the app, once, and not with another chord', async () => {
    await renderPicker('/elsewhere');
    await press('k', { metaKey: true, code: 'KeyK' }, document.body);
    await press('k', { ctrlKey: true, shiftKey: true, code: 'KeyK' }, document.body);
    expect(isOpen()).toBe(false);
    await openWithShortcut();
    expect(isOpen()).toBe(true);
    // Pressed again while open, it neither opens a second picker nor starts this one again.
    await type(field(), 'btc');
    await press('k', { ctrlKey: true, code: 'KeyK' }, field());
    expect(document.querySelectorAll('input[role="combobox"]')).toHaveLength(1);
    expect(field().value).toBe('btc');
  });

  it('gives the keyboard back to the market button when it closes', async () => {
    await renderPicker(ETH_CHART);
    const market = marketButton() as HTMLButtonElement;
    market.focus();
    await tap(market);
    expect(market.getAttribute('aria-expanded')).toBe('true');
    await press('Escape');
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(market);
    expect(market.getAttribute('aria-expanded')).toBe('false');
  });

  it('escape_closes', async () => {
    await searching('btc');
    await press('Escape', {}, field());
    expect(isOpen()).toBe(false);
    expect(usePickerStore.getState().current).toBeNull();
  });

  it('a_click_outside_the_sheet_closes_it_and_a_click_inside_does_not', async () => {
    await searching('btc');
    // The footer is inside the sheet; the dimmed page around it is not.
    await pointerClick(byText('Navigate'));
    expect(isOpen()).toBe(true);
    const backdrop = document.querySelector('.bg-black\\/40');
    if (backdrop === null) throw new Error('No backdrop.');
    await pointerClick(backdrop);
    expect(isOpen()).toBe(false);
  });
});

describe('the list and the keys', () => {
  it('every_exchanges_dollar_markets_of_the_asset_come_before_the_rest', async () => {
    await searching('btc');
    const listed = names();
    const at = (name: string) => {
      const index = listed.indexOf(name);
      if (index === -1) throw new Error(`${name} is listed`);
      return index;
    };
    expect(listed.slice(0, BTC_DOLLARS.length)).toEqual(BTC_DOLLARS);
    for (const odd of ['BTCTRY', 'BTC-EUR', 'ETHBTC', 'WBTC/WETH']) {
      expect(at(odd), `${odd} comes after the dollar markets`).toBeGreaterThanOrEqual(
        BTC_DOLLARS.length,
      );
    }
    // Other quotes of the asset itself come before lookalikes that merely contain it.
    expect(at('BTCTRY')).toBeLessThan(at('ETHBTC'));
    expect(at('BTC-EUR')).toBeLessThan(at('WBTC/WETH'));
  });

  it('the_arrows_move_the_highlight_and_wrap', async () => {
    await searching('btc');
    expect(highlighted()).toBe(0);
    await press('ArrowDown', {}, field());
    expect(highlighted()).toBe(1);
    await press('ArrowUp', {}, field());
    await press('ArrowUp', {}, field());
    expect(highlighted()).toBe(names().length - 1);
    await press('ArrowDown', {}, field());
    expect(highlighted()).toBe(0);
    // The box names the highlighted row for assistive technology.
    expect(field().getAttribute('aria-activedescendant')).toBe(row(0).id);
  });

  it('return_replaces_with_the_highlighted_market_and_closes', async () => {
    const page = await renderPicker(ETH_CHART);
    await openWithShortcut();
    await typeText(page.timers, 'btc');
    await press('ArrowDown', {}, field());
    await press('Enter', {}, field());
    expect(where(page)).toBe(
      '/chart?source=binance&symbol=BTCUSDC&timeframe=4h&type=bars&scale=percent',
    );
    expect(isOpen()).toBe(false);
    expect(storedRecents()[0]).toBe('BTCUSDC');
    expect(marketButton()?.textContent).toContain('BTCUSDC');
  });

  it('a_chart_that_takes_no_overlay_ignores_option_return', async () => {
    const page = await searching('btc');
    // ⌥Return still uses the market: no chart here takes another market over its own.
    await press('Enter', { altKey: true }, field());
    expect(chartOf(page)).toBe('binance:BTCUSDT');
    expect(isOpen()).toBe(false);
  });

  it('a click on a row picks it, and the pointer moves the highlight', async () => {
    const page = await searching('btc');
    await act(async () => {
      row(2).dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }),
      );
    });
    expect(highlighted()).toBe(2);
    await tap(row(3));
    expect(chartOf(page)).toBe('coinbase:BTC-USD');
  });

  it('the_footer_names_what_return_will_do_in_each_mode', async () => {
    await renderPicker(ETH_CHART);
    await openWithShortcut();
    expect(hasText('Replace ETHUSDT')).toBe(true);
    cleanup();
    await opened();
    expect(hasText('Open chart')).toBe(true);
    expect(hasText(/^Replace/)).toBe(false);
  });

  it('a check marks the chart’s own market', async () => {
    const page = await renderPicker(ETH_CHART);
    await openWithShortcut();
    await typeText(page.timers, 'eth');
    expect(names()).toEqual(['ETHUSDT', 'ETH-USD', 'ETHBTC']);
    expect(row(0).querySelector('.lucide-check')).not.toBeNull();
    expect(row(1).querySelector('.lucide-check')).toBeNull();
  });
});

describe('venues and prefixes', () => {
  it('a_venue_narrows_the_list_to_one_exchange', async () => {
    const page = await searching('btc');
    await chooseVenue('Coinbase');
    expect(names()).toEqual(['BTC-USD', 'BTC-USDT', 'BTC-EUR']);
    expect(venueLabel()).toBe('Coinbase');
    expect(page.server.searches.at(-1)?.query).toEqual({
      scope: 'all',
      q: 'btc',
      source: 'coinbase',
    });
  });

  it('answers_are_listed_best_first_and_kept_per_scope', async () => {
    const page = await searching('btc');
    expect(names().slice(0, 3)).toEqual(['BTCUSDT', 'BTCUSDC', 'BTCFDUSD']);
    await chooseVenue('Coinbase');
    expect(names()).toHaveLength(3);
    await chooseVenue('All');
    // Every venue's answer was kept: going back re-reads it instead of asking again.
    expect(names().slice(0, 3)).toEqual(['BTCUSDT', 'BTCUSDC', 'BTCFDUSD']);
    const everywhere = page.server
      .searchesFor('btc')
      .filter((call) => call.query.source === undefined);
    expect(everywhere).toHaveLength(1);
  });

  it('a_prefixed_query_searches_the_symbol_on_that_venue_alone', async () => {
    const page = await opened();
    await typeText(page.timers, 'coinbase:btc');
    expect(names()).toEqual(['BTC-USD', 'BTC-USDT', 'BTC-EUR']);
    expect(venueLabel()).toBe('Coinbase');
    cleanup();
    const list = await adding();
    await typeText(list.timers, 'coinbase:btc');
    expect(names()).toEqual(['BTC-USD', 'BTC-USDT', 'BTC-EUR']);
    cleanup();
    // The prefix wins over the chosen chip, in any case and with spaces.
    const prefixed = await opened();
    await chooseVenue('Coinbase');
    await typeText(prefixed.timers, ' BINANCE : BTCUSDT');
    expect(names()).toEqual(['BTCUSDT']);
    expect(venueLabel()).toBe('Binance');
  });

  it('a_prefix_with_no_symbol_yet_lists_the_venues_own_markets', async () => {
    const page = await opened();
    await type(field(), 'binance:');
    await settle();
    const listed = names();
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((name) => name.endsWith('USDT'))).toBe(true);
    expect(heads()).toEqual(['Popular']);
    expect(page.server.searchesFor('').at(-1)?.query).toEqual({
      scope: 'all',
      source: 'binance',
    });
  });

  it('a_venue_nothing_serves_is_named_and_the_symbol_searched_everywhere', async () => {
    const page = await searching('kucoin:btc');
    expect(names()).toContain('BTCUSDT');
    expect(heads()).toEqual(["KUCOIN isn't supported · matches from other venues"]);
    await typeText(page.timers, 'kucoin:zzz');
    expect(
      hasText(
        "KUCOIN isn't supported. Searched: Binance, Binance Futures, Coinbase, OKX, Kraken, Bybit, Bybit Perps, Hyperliquid, Gate.io, MEXC, DEXScreener, CoinGecko, Frankfurter.",
      ),
    ).toBe(true);
    await press('Enter', {}, field());
    expect(isOpen()).toBe(true);
    expect(where(page)).toBe('/elsewhere');
  });

  it('a_plain_miss_lists_the_venues_that_were_searched', async () => {
    const page = await searching('zzz');
    expect(
      hasText(
        'Nothing matches “zzz”. Searched: Binance, Binance Futures, Coinbase, OKX, Kraken, Bybit, Bybit Perps, Hyperliquid, Gate.io, MEXC, DEXScreener, CoinGecko, Frankfurter.',
      ),
    ).toBe(true);
    await chooseVenue('Coinbase');
    expect(hasText('Nothing matches “zzz”. Searched: Coinbase.')).toBe(true);
    await press('Enter', {}, field());
    expect(isOpen()).toBe(true);
    expect(where(page)).toBe('/elsewhere');
  });
});

describe('the empty box', () => {
  it('before_anything_is_picked_the_popular_markets_are_listed', async () => {
    const page = await opened();
    expect(heads()).toEqual(['Popular']);
    const listed = names();
    expect(listed[0]).toBe('BTCUSDT');
    expect(listed.every((name) => name.endsWith('USDT'))).toBe(true);
    // Return opens the first of them.
    await press('Enter', {}, field());
    expect(chartOf(page)).toBe('binance:BTCUSDT');
  });

  it('an_empty_box_lists_the_recent_picks_in_scope', async () => {
    // DegenView's stand-in is the popular shares of the Stocks tab; here it is another venue's
    // popular markets, the recent pick being on Coinbase.
    const page = await searching('btc');
    await press('ArrowDown', {}, field());
    await press('ArrowDown', {}, field());
    await press('ArrowDown', {}, field());
    await press('Enter', {}, field());
    expect(chartOf(page)).toBe('coinbase:BTC-USD');
    await until(() => marketButton() !== null);
    await openWithShortcut();
    await tap(button('Clear'));
    expect(names()).toEqual(['BTC-USD']);
    expect(heads()).toEqual(['Recent']);
    // Nothing recent on Binance: its popular markets stand in.
    await chooseVenue('Binance');
    expect(heads()).toEqual(['Popular']);
    expect(names()[0]).toBe('BTCUSDT');
  });

  it('says what to type when there is nothing to offer', async () => {
    await opened();
    await chooseVenue('Kraken');
    expect(hasText('Search all markets')).toBe(true);
  });
});

describe('searching', () => {
  it('waits for the box to be still, then asks once, and drops an older search', async () => {
    viewport(700);
    const page = await opened('/elsewhere', (server) => {
      server.hold = true;
    });
    for (const popular of page.server.searchesFor('')) popular.answer();
    await settle();
    expect(heads()).toEqual(['Popular']);
    await type(field(), 'e');
    // What the box held before is gone at once: the list waits for the answer to what it holds.
    expect(names()).toEqual([]);
    expect(document.querySelector('[aria-label="Searching"]')).not.toBeNull();
    await act(async () => page.timers.advance(100));
    await type(field(), 'et');
    // DegenView's 220 ms pause, from the last keystroke.
    await act(async () => page.timers.advance(219));
    expect(page.server.searchesFor('e')).toHaveLength(0);
    expect(page.server.searchesFor('et')).toHaveLength(0);
    await act(async () => page.timers.advance(1));
    await settle();
    expect(page.server.searchesFor('e')).toHaveLength(0);
    const first = page.server.searchesFor('et');
    expect(first).toHaveLength(1);
    // While it is out, the list waits for it.
    expect(document.querySelector('[aria-label="Searching"]')).not.toBeNull();
    await typeText(page.timers, 'eth');
    expect(first[0]?.aborted()).toBe(true);
    const second = page.server.searchesFor('eth');
    expect(second).toHaveLength(1);
    second[0]?.answer();
    await settle();
    expect(names()).toEqual(['ETHUSDT', 'ETH-USD', 'ETHBTC']);
  });

  it('a_provider_that_has_not_answered_keeps_the_list_searching', async () => {
    viewport(700);
    const page = await opened('/elsewhere', (server) => {
      server.hold = true;
    });
    await typeText(page.timers, 'eth');
    expect(document.querySelector('[aria-label="Searching"]')).not.toBeNull();
    expect(names()).toEqual([]);
    page.server.searchesFor('eth')[0]?.answer();
    await settle();
    expect(document.querySelector('[aria-label="Searching"]')).toBeNull();
    expect(names()).toHaveLength(3);
  });

  it('a_failing_provider_is_reported_while_the_others_answer', async () => {
    const page = await opened('/elsewhere', (server) => {
      server.answers = {
        ...server.answers,
        binance: { ...server.answers.binance, boom: [pair('binance', 'BOOMUSDT', 'BOOM', 'USDT')] },
      };
    });
    await typeText(page.timers, 'boom');
    expect(names()).toEqual(['BOOMUSDT']);
    expect(hasText('Kraken could not be searched: Something went wrong. Try again.')).toBe(true);
  });

  it('a_provider_that_fails_is_named_and_the_others_still_answer', async () => {
    // DegenView's is Kalshi failing on the Predictions tab; here Kraken fails on All.
    const page = await searching('boom');
    expect(names()).toEqual([]);
    expect(hasText('Kraken could not be searched')).toBe(true);
    expect(hasText('Something went wrong. Try again.')).toBe(true);
    expect(page.server.searchesFor('boom')).toHaveLength(1);
  });

  it('names every venue that could not be searched under the answers', async () => {
    const page = await opened('/elsewhere', (server) => {
      server.answers = {
        ...server.answers,
        binance: { boom: [pair('binance', 'BOOMUSDT', 'BOOM', 'USDT')] },
        bybit: { boom: { failure: 'Bybit refuses this country' } },
      };
    });
    await typeText(page.timers, 'boom');
    expect(names()).toEqual(['BOOMUSDT']);
    expect(hasText('Kraken and Bybit could not be searched.')).toBe(true);
  });

  it('says the search failed, and asks again on Try again', async () => {
    const page = await opened('/elsewhere', (server) => {
      server.hold = true;
    });
    await typeText(page.timers, 'btc');
    page.server
      .searchesFor('btc')[0]
      ?.fail('provider_unavailable', 'Market search is not available.');
    await settle();
    expect(hasText('The search didn’t work')).toBe(true);
    expect(hasText('The data provider isn’t answering')).toBe(true);
    page.server.hold = false;
    await tap(button('Try again'));
    await settle();
    expect(names().slice(0, 2)).toEqual(['BTCUSDT', 'BTCUSDC']);
  });
});

describe('the Watchlists tab', () => {
  function lists(server: PickerServer): void {
    server.watchlists = [
      watchlist(
        'Favorites',
        [
          { source: 'binance', symbol: 'BTCUSDT', name: 'BTCUSDT' },
          { source: 'coinbase', symbol: 'ETH-USD', name: 'ETH-USD' },
        ],
        true,
      ),
      watchlist('Stocks', [{ source: 'alpaca', symbol: 'AAPL', name: 'Apple Inc.' }]),
      watchlist('Kraken', [{ source: 'kraken', symbol: 'BTC/USD', name: 'BTC/USD' }]),
    ];
  }

  it('the_watchlists_tab_lists_each_list_in_order_and_filters_without_searching', async () => {
    // DegenView's second list holds a share; here that list is left out, and a third list holds a
    // Kraken market in its place. The window has no detail panel, whose "Also trades as" would
    // search for the highlighted market's asset.
    viewport(700);
    const page = await opened('/elsewhere', lists);
    await tap(button('Watchlists'));
    expect(names()).toEqual(['BTCUSDT', 'ETH-USD', 'BTC/USD']);
    expect(heads()).toEqual(['Favorites', 'Kraken']);
    // The box filters what the lists hold; a list with no match loses its caption.
    await typeText(page.timers, 'eth');
    expect(names()).toEqual(['ETH-USD']);
    expect(heads()).toEqual(['Favorites']);
    expect(page.server.searchesFor('eth')).toHaveLength(0);
    // A venue narrows it too.
    await typeText(page.timers, '');
    await chooseVenue('Kraken');
    expect(names()).toEqual(['BTC/USD']);
    // Return opens the highlighted market.
    await chooseVenue('All');
    await press('ArrowDown', {}, field());
    await press('Enter', {}, field());
    expect(chartOf(page)).toBe('coinbase:ETH-USD');
  });

  it('says when no list holds a market, and when nothing matches', async () => {
    const page = await opened('/elsewhere', (server) => {
      server.watchlists = [
        watchlist('Favorites', [], true),
        watchlist('Stocks', [{ source: 'alpaca', symbol: 'AAPL', name: 'Apple Inc.' }]),
      ];
    });
    await tap(button('Watchlists'));
    expect(hasText('No watchlist markets yet')).toBe(true);
    cleanup();
    const listed = await opened('/elsewhere', lists);
    await tap(button('Watchlists'));
    await typeText(listed.timers, 'zzz');
    expect(hasText('Nothing in your watchlists matches “zzz”.')).toBe(true);
    expect(page.server.calls).toContain('GET /api/watchlists');
  });

  it('says when the lists did not load', async () => {
    await opened('/elsewhere', (server) => {
      server.watchlistsFail = 'internal_error';
    });
    await tap(button('Watchlists'));
    expect(hasText('Your watchlists didn’t load')).toBe(true);
    expect(button('Try again')).not.toBeNull();
  });
});

describe('adding to a list', () => {
  it('the_watchlist_mode_follows_markets_and_stays_open_for_the_next', async () => {
    const list = await adding();
    expect(field().placeholder).toBe('Search to add to Favorites…');
    await typeText(list.timers, 'btc');
    expect(hasText('Add Binance · BTCUSDT to Favorites')).toBe(true);
    await press('Enter', {}, field());
    expect(list.picks.map((each) => each.symbol)).toEqual(['BTCUSDT']);
    expect(isOpen()).toBe(true);
    expect(hasText('Added BTCUSDT')).toBe(true);
    // ⇧Return does the same: a list has nothing to replace.
    await press('ArrowDown', {}, field());
    await press('Enter', { shiftKey: true }, field());
    expect(list.picks.map((each) => each.symbol)).toEqual(['BTCUSDT', 'BTCUSDC']);
    // What a list follows is not a recent chart.
    expect(storedRecents()).toEqual([]);
    expect(where(list)).toBe('/list');
  });

  it('the_watchlist_footer_names_the_market_the_return_key_adds', async () => {
    const list = await adding();
    await typeText(list.timers, 'btc');
    await press('ArrowDown', {}, field());
    expect(hasText('Add Binance · BTCUSDC to Favorites')).toBe(true);
  });

  it('a_pick_for_a_watchlist_lands_in_that_list_and_not_on_the_grid', async () => {
    const list = await adding();
    await typeText(list.timers, 'btc');
    // The highlighted row offers to add; a click on any row adds it.
    expect(row(0).querySelector('.lucide-plus')).not.toBeNull();
    expect(row(1).querySelector('.lucide-plus')).toBeNull();
    await tap(row(3));
    expect(list.picks.map((each) => each.market)).toEqual([
      { source: 'coinbase', symbol: 'BTC-USD' },
    ]);
    expect(where(list)).toBe('/list');
    expect(isOpen()).toBe(true);
  });

  it('adds a market once while its adding is under way', async () => {
    let finish: () => void = () => {};
    const list = await adding(
      [],
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await typeText(list.timers, 'btc');
    await press('Enter', {}, field());
    expect(row(0).querySelector('[data-candle]')).not.toBeNull();
    await press('Enter', {}, field());
    expect(list.picks).toHaveLength(1);
    expect(hasText(/^Added/)).toBe(false);
    await act(async () => finish());
    await settle();
    expect(hasText('Added BTCUSDT')).toBe(true);
    expect(row(0).querySelector('.lucide-check')).not.toBeNull();
  });

  it('a_market_the_list_already_holds_is_checked_and_never_added_twice', async () => {
    const list = await adding(['BTCUSDT']);
    await typeText(list.timers, 'btc');
    expect(hasText('Already in Favorites')).toBe(true);
    expect(hasText(/^Add Binance/)).toBe(false);
    expect(row(0).querySelector('.lucide-check')).not.toBeNull();
    expect(row(1).querySelector('.lucide-check')).toBeNull();
    // Return, ⇧Return and a click do nothing, and nothing is acknowledged.
    await press('Enter', {}, field());
    await press('Enter', { shiftKey: true }, field());
    await tap(row(0));
    expect(list.picks).toEqual([]);
    expect(isOpen()).toBe(true);
    expect(hasText(/^Added/)).toBe(false);
    // The next market adds as usual, and is then held.
    await press('ArrowDown', {}, field());
    await press('Enter', {}, field());
    expect(list.picks.map((each) => each.symbol)).toEqual(['BTCUSDC']);
    expect(hasText('Added BTCUSDC')).toBe(true);
    expect(row(1).querySelector('.lucide-check')).not.toBeNull();
    await press('Enter', {}, field());
    expect(list.picks).toHaveLength(1);
  });

  it('what_the_list_holds_is_ignored_outside_a_watchlists_picker', async () => {
    const list = await adding(['BTCUSDT']);
    await press('Escape', {}, field());
    await openWithShortcut();
    await typeText(list.timers, 'btc');
    expect(hasText(/^Already/)).toBe(false);
    await press('Enter', {}, field());
    expect(chartOf(list)).toBe('binance:BTCUSDT');
    expect(list.picks).toEqual([]);
  });

  it('says why a market was not added, and lets it be tried again', async () => {
    let fail = true;
    const list = await adding([], async () => {
      if (fail) throw new Error('Favorites is full.');
    });
    await typeText(list.timers, 'btc');
    await press('Enter', {}, field());
    expect(hasText('Favorites is full.')).toBe(true);
    expect(hasText(/^Added/)).toBe(false);
    fail = false;
    await press('Enter', {}, field());
    expect(hasText('Added BTCUSDT')).toBe(true);
    expect(list.picks).toHaveLength(2);
  });

  it('the_watchlist_mode_adds_views_and_predictions_and_skips_its_own_tab', async () => {
    // The views and predictions halves have no such markets here.
    await adding();
    expect(() => button('Watchlists')).toThrow();
  });

  it('the_watchlist_target_lasts_only_while_the_picker_is_open', async () => {
    const list = await adding();
    expect(usePickerStore.getState().current?.request.purpose).toBe('add');
    await press('Escape', {}, field());
    expect(usePickerStore.getState().current).toBeNull();
    expect(isOpen()).toBe(false);
    // The keyboard goes back to the list's plus.
    expect(document.activeElement).toBe(list.plus);
  });
});

describe('the detail panel', () => {
  it('the_highlighted_market_is_the_one_the_workspace_prices', async () => {
    await searching('btc');
    const subscribed = () =>
      FakeWebSocket.last().sent.filter(
        (message): message is { type: string; markets: unknown } =>
          (message as { type: string }).type === 'subscribe_quotes',
      );
    expect(subscribed().at(-1)?.markets).toEqual([{ source: 'binance', symbol: 'BTCUSDT' }]);
    await press('ArrowDown', {}, field());
    expect(subscribed().at(-1)?.markets).toEqual([{ source: 'binance', symbol: 'BTCUSDC' }]);
  });

  it('shows the price and its move, and the asset’s other dollar markets', async () => {
    const page = await searching('btc');
    expect(hasText('Loading price…')).toBe(true);
    const subscription = FakeWebSocket.last().sent.filter(
      (message) => (message as { type: string }).type === 'subscribe_quotes',
    );
    const id = (subscription.at(-1) as { id: string }).id;
    await act(async () =>
      FakeWebSocket.last().receive({
        type: 'quotes',
        id,
        quotes: [
          {
            market: { source: 'binance', symbol: 'BTCUSDT' },
            freshness: 'live',
            last: 76_075.7,
            change: 208.124,
            changePercent: 0.2749,
            reference: { kind: 'rolling_24h', price: 75_867.576 },
          },
        ],
      }),
    );
    await settle();
    expect(hasText('76,075.70')).toBe(true);
    expect(hasText('+208.12 (+0.27%)')).toBe(true);
    expect(hasText('Open 24/7')).toBe(true);
    expect(hasText('Binance · Spot')).toBe(true);
    const related = document.querySelectorAll('[aria-label="Also trades as"] button');
    expect([...related].map((each) => each.getAttribute('aria-label'))).toEqual([
      'BTCUSDC on Binance',
      'BTCFDUSD on Binance',
      'BTC-USD on Coinbase',
      'BTC-USDT on Coinbase',
    ]);
    await tap(related[2] as HTMLElement);
    expect(chartOf(page)).toBe('coinbase:BTC-USD');
  });

  it('it_draws_at_every_size_with_and_without_the_detail_panel', async () => {
    for (const width of [480, 568, 700, 780, 1100]) {
      viewport(width);
      await searching('btc');
      expect(names().slice(0, 2)).toEqual(['BTCUSDT', 'BTCUSDC']);
      const panel = document.querySelector('[aria-label="Market details"]') !== null;
      expect(panel, `${width}`).toBe(width >= 808);
      // A phone's sheet fills the screen and closes with Cancel.
      const cancel = [...document.querySelectorAll('button')].some(
        (each) => each.textContent === 'Cancel',
      );
      expect(cancel, `${width}`).toBe(width < 640);
      cleanup();
    }
  });
});

describe('on a phone', () => {
  it('fills the screen and closes with Cancel', async () => {
    viewport(390);
    await searching('btc');
    await tap(button('Cancel'));
    expect(isOpen()).toBe(false);
  });
});

describe('grouped search, filters, perp badge, and disabled connectors', () => {
  it('filters by tab, country, and spot/perp kind, and renders Perp badge and Trades 24/7', async () => {
    const page = await opened('/elsewhere', (server) => {
      server.answers = {
        ...server.answers,
        binance_futures: {
          nvda: [
            {
              market: { source: 'binance_futures', symbol: 'NVDAUSDT' },
              symbol: 'NVDAUSDT',
              base: 'NVDA',
              quote: 'USDT',
              kind: 'perp',
              assetClass: 'stock',
              country: 'US',
              name: 'NVIDIA TradFi Perpetual',
            },
          ],
          samsung: [
            {
              market: { source: 'binance_futures', symbol: '005930USDT' },
              symbol: '005930USDT',
              base: '005930',
              quote: 'USDT',
              kind: 'perp',
              assetClass: 'stock',
              country: 'KR',
              name: 'Samsung Electronics',
            },
          ],
        },
        frankfurter: {
          eur: [
            {
              market: { source: 'frankfurter', symbol: 'EUR/USD' },
              symbol: 'EUR/USD',
              base: 'EUR',
              quote: 'USD',
              kind: 'reference',
              assetClass: 'forex',
              name: 'Euro / US Dollar (ECB reference)',
            },
          ],
        },
        polymarket: {
          fed: [
            {
              market: { source: 'polymarket', symbol: 'tok-yes' },
              symbol: 'Yes',
              kind: 'prediction',
              assetClass: 'prediction',
              price: 0.62,
              event: {
                title: 'Fed cuts in June?',
                stats: { liquidity: 500_000, volume: 1_200_000 },
              },
            },
          ],
        },
      };
    });

    await tap(button('Stocks'));
    await typeText(page.timers, 'nvda');
    expect(page.server.searches.map((s) => s.query)).toContainEqual({
      scope: 'stocks',
      q: 'nvda',
    });
    expect(names()).toEqual(['NVDAUSDT']);
    expect(row(0).textContent).toContain('Perp');
    expect(hasText('Trades 24/7')).toBe(true);

    // Kind filter (Perps)
    const kindBtn = document.querySelector<HTMLButtonElement>(
      '[aria-label^="Filter by instrument"]',
    );
    if (kindBtn === null) throw new Error('No kind filter.');
    await openMenu(kindBtn);
    const perpsOption = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (item) => item.textContent === 'Perps',
    );
    if (perpsOption === undefined) throw new Error('No Perps option.');
    await tap(perpsOption);
    expect(page.server.searches.map((s) => s.query)).toContainEqual({
      scope: 'stocks',
      q: 'nvda',
      kind: 'perp',
    });

    // Country filter (KR)
    const countryBtn = document.querySelector<HTMLButtonElement>(
      '[aria-label^="Filter by country"]',
    );
    if (countryBtn === null) throw new Error('No country filter.');
    await openMenu(countryBtn);
    const krOption = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (item) => item.textContent?.startsWith('KR'),
    );
    if (krOption === undefined) throw new Error('No KR option.');
    await tap(krOption);
    await typeText(page.timers, 'samsung');
    expect(page.server.searches.map((s) => s.query)).toContainEqual({
      scope: 'stocks',
      q: 'samsung',
      country: 'KR',
      kind: 'perp',
    });
    expect(names()).toEqual(['005930USDT']);

    // Forex tab shows Daily reference rate for Frankfurter
    await tap(button('Forex'));
    await typeText(page.timers, 'eur');
    expect(names()).toEqual(['EUR/USD']);
    expect(hasText('Daily reference rate')).toBe(true);

    // Predictions tab groups outcomes under event header
    await tap(button('Predictions'));
    await typeText(page.timers, 'fed');
    expect(heads()).toEqual(['Fed cuts in June?']);
    expect(names()).toEqual(['Yes']);
  });

  it('shows the disabled-connectors state with a link to Settings when every connector of a tab is off', async () => {
    const page = await opened('/elsewhere', (server) => {
      server.providers = server.providers.map((p) =>
        p.source === 'polymarket' || p.source === 'kalshi'
          ? { source: p.source, state: 'disabled' }
          : p,
      );
    });
    await tap(button('Predictions'));
    await settle();
    expect(hasText('Predictions connectors are turned off')).toBe(true);
    const link = document.querySelector<HTMLAnchorElement>('a[href="/settings/connectors"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toBe('Open Connectors in Settings');
    await tap(link as HTMLElement);
    expect(isOpen()).toBe(false);
    expect(where(page)).toBe('/settings/connectors');
  });

  it('lists the tab’s connectors as chips under the tabs, without the ones turned off', async () => {
    const page = await opened('/elsewhere', (server) => {
      server.providers = server.providers.map((p) =>
        p.source === 'kalshi' ? { source: p.source, state: 'disabled' } : p,
      );
    });
    await settle();
    const everyChip = connectorChips();
    expect(everyChip[0]).toBe('All');
    expect(everyChip).toContain('Coinbase');
    expect(venueLabel()).toBe('All');

    await tap(button('Predictions'));
    await settle();
    // Kalshi is off in Settings: one connector left is no row to choose from.
    expect(connectorRow()).toBeNull();

    await tap(button('Forex'));
    await typeText(page.timers, 'eur');
    expect(connectorChips().slice(0, 3)).toEqual(['All', 'Kraken', 'Frankfurter']);
    await chooseVenue('Frankfurter');
    expect(venueLabel()).toBe('Frankfurter');
    expect(page.server.searches.at(-1)?.query).toMatchObject({
      scope: 'forex',
      q: 'eur',
      source: 'frankfurter',
    });

    // On the Watchlists tab the chips filter the lists, so every connector is there.
    await tap(button('Watchlists'));
    await settle();
    expect(connectorChips()).toContain('Coinbase');
  });
});
