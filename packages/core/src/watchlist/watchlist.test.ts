// Ported from DegenView src/model/watchlist/mod.rs (GPL-3.0-only).
import type { EntityId } from '@md/protocol/base';
import {
  MAX_WATCHLIST_ENTRIES,
  MAX_WATCHLIST_NAME_CHARS,
  WATCHLIST_DISPLAY_DEFAULTS,
  Watchlist,
  WatchlistMarket,
  WatchlistName,
} from '@md/protocol/watchlist';
import { describe, expect, it } from 'vitest';
import { marketRef } from '../market/instrument/index.ts';
import { type WatchlistResult, watchlistErrorNotice } from './errors.ts';
import {
  addMarket,
  addSection,
  createIdGenerator,
  createPortfolioCardRow,
  createWatchlist,
  createWatchlistMarket,
  createWatchlistSection,
  decodeWatchlistWithDefaults,
  deleteSection,
  duplicateWatchlist,
  type IdGenerator,
  moveEntries,
  moveEntry,
  moveMarketsToSection,
  owningSection,
  type PortfolioCardIdentity,
  portfolioCardMarketRef,
  removeMarket,
  removeMarketEntry,
  renameSection,
  repairWatchlist,
  resolveSection,
  sanitizeWatchlistName,
  setDisplayColumn,
  sortAfterClicking,
  validateWatchlistInvariants,
  validateWatchlistName,
  WATCHLIST_SORT_MANUAL,
  watchlistContains,
  watchlistMarketFromSearch,
  watchlistMarkets,
  watchlistSections,
} from './watchlist.ts';

const NOW = 1_763_700_000_000;

function unwrap<T>(result: WatchlistResult<T>): T {
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(`unexpected error: ${result.error.kind}`);
  }
  return result.value;
}

function item(nextId: IdGenerator, symbol: string): WatchlistMarket {
  return createWatchlistMarket(
    nextId(),
    marketRef('binance', symbol),
    symbol,
    symbol.replace(/USDT$/, ''),
  );
}

/** Titles/labels in stored order; sections in brackets. */
function shape(list: Watchlist): string[] {
  return list.entries.map((entry) =>
    entry.kind === 'section' ? `[${entry.title}]` : (entry.label ?? entry.name),
  );
}

function sample(): {
  readonly list: Watchlist;
  readonly ids: readonly EntityId[];
  readonly nextId: IdGenerator;
} {
  // BTC ETH [Majors] SOL XRP [Watching] DOGE
  const nextId = createIdGenerator();
  let list = createWatchlist(nextId(), 'Crypto', NOW);
  const ids: EntityId[] = [];
  for (const symbol of ['BTCUSDT', 'ETHUSDT']) {
    const entry = item(nextId, symbol);
    ids.push(entry.id);
    list = unwrap(addMarket(list, entry));
  }
  const majors = unwrap(addSection(list, 'Majors', nextId));
  list = majors.watchlist;
  ids.push(majors.section.id);
  for (const symbol of ['SOLUSDT', 'XRPUSDT']) {
    const entry = item(nextId, symbol);
    ids.push(entry.id);
    list = unwrap(addMarket(list, entry));
  }
  const watching = unwrap(addSection(list, 'Watching', nextId));
  list = watching.watchlist;
  ids.push(watching.section.id);
  const doge = item(nextId, 'DOGEUSDT');
  ids.push(doge.id);
  list = unwrap(addMarket(list, doge));
  return { list, ids, nextId };
}

describe('watchlist/mod', () => {
  it('a_refusal_reads_as_a_titled_sentence', () => {
    const notice = watchlistErrorNotice({ kind: 'duplicate', name: 'BTC' });
    expect(notice.title).toBe('Already in Watchlist');
    expect(notice.message).toBe('\u201cBTC\u201d is already in this watchlist.');
    const full = watchlistErrorNotice({ kind: 'list_full' });
    expect(full.title).toBe('Watchlist Full');
    expect(full.message.endsWith('items.'), full.message).toBe(true);
  });

  it('a_portfolio_card_is_a_favorite_by_its_kind_and_portfolio_not_its_range', () => {
    const nextId = createIdGenerator();
    let list = createWatchlist(nextId(), 'Favorites', NOW);
    const card: PortfolioCardIdentity = { kind: 'top_performers', portfolioId: '4', range: '1m' };
    list = unwrap(addMarket(list, createPortfolioCardRow(nextId(), card, 'Swing')));
    expect(watchlistContains(list, portfolioCardMarketRef(card))).toBe(true);

    // Another range of the same card is the same favorite; another portfolio is not.
    const sameCardOtherRange: PortfolioCardIdentity = { ...card, range: '1y' };
    expect(watchlistContains(list, portfolioCardMarketRef(sameCardOtherRange))).toBe(true);
    expect(addMarket(list, createPortfolioCardRow(nextId(), sameCardOtherRange, 'Swing')).ok).toBe(
      false,
    );
    const other: PortfolioCardIdentity = { kind: 'top_performers' };
    expect(watchlistContains(list, portfolioCardMarketRef(other))).toBe(false);

    const row = watchlistMarkets(list)[0];
    expect(row?.name).toBe('Top Performers');
    expect(row?.label).toBe('Swing');
    const stored = JSON.stringify(list);
    const decoded = Watchlist.parse(JSON.parse(stored));
    expect(decoded).toEqual(list);
  });

  it('a_market_row_saved_before_cards_decodes_without_one', () => {
    const nextId = createIdGenerator();
    const row = JSON.parse(JSON.stringify(item(nextId, 'BTCUSDT'))) as Record<string, unknown>;
    delete row.card;
    const decoded = WatchlistMarket.parse(row);
    expect('card' in decoded).toBe(false);
    expect(decoded.market.symbol).toBe('BTCUSDT');
  });

  it('ids_are_unique_and_increasing', () => {
    const nextId = createIdGenerator();
    const ids = Array.from({ length: 1_000 }, () => nextId());
    for (let i = 0; i < ids.length - 1; i += 1) {
      const left = ids[i];
      const right = ids[i + 1];
      expect(left !== undefined && right !== undefined && left < right).toBe(true);
    }
    expect(new Set(ids).size).toBe(1_000);
  });

  it('add_rejects_duplicates_case_insensitively', () => {
    const nextId = createIdGenerator();
    let list = createWatchlist(nextId(), 'A', NOW);
    list = unwrap(addMarket(list, item(nextId, 'BTCUSDT')));
    const again = createWatchlistMarket(nextId(), marketRef('binance', 'btcusdt'), 'BTC', 'BTC');
    const dup = addMarket(list, again);
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.kind).toBe('duplicate');
    // The same symbol on another provider is a different market.
    const coinbase = createWatchlistMarket(
      nextId(),
      marketRef('coinbase', 'BTC-USD'),
      'BTC/USD',
      'BTC',
    );
    expect(addMarket(list, coinbase).ok).toBe(true);
  });

  it('add_to_section_lands_at_the_end_of_its_block', () => {
    const { list: initial, ids, nextId } = sample();
    const list = unwrap(addMarket(initial, item(nextId, 'ADAUSDT'), ids[2]));
    expect(shape(list)).toEqual([
      'BTC',
      'ETH',
      '[Majors]',
      'SOL',
      'XRP',
      'ADA',
      '[Watching]',
      'DOGE',
    ]);
    const bad = addMarket(list, item(nextId, 'LTCUSDT'), ids[0]);
    expect(bad).toEqual({ ok: false, error: { kind: 'not_found' } });
  });

  it('spellings_of_one_market_are_one_row', () => {
    const nextId = createIdGenerator();
    let list = createWatchlist(nextId(), 'L', NOW);
    list = unwrap(addMarket(list, item(nextId, 'BTCUSDT')));
    const dup = addMarket(list, item(nextId, 'btc'));
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.kind).toBe('duplicate');
    expect(watchlistContains(list, marketRef('binance', 'BTC/USDT'))).toBe(true);
    const removed = removeMarket(list, marketRef('binance', 'BTC'));
    expect(removed.removed).toBe(true);
    expect(watchlistMarkets(removed.watchlist)).toHaveLength(0);
  });

  it('collapsing_keeps_the_first_row_of_a_market_and_every_section', () => {
    const nextId = createIdGenerator();
    let list = createWatchlist(nextId(), 'L', NOW);
    // Rows saved before aliases shared a key can sit side by side.
    const btcBare = item(nextId, 'BTC');
    const alts = createWatchlistSection(nextId(), 'Alts');
    const btcFull = item(nextId, 'BTCUSDT');
    const eth = item(nextId, 'ETHUSDT');
    list = { ...list, entries: [btcBare, alts, btcFull, eth] };

    const first = repairWatchlist(list, nextId);
    expect(first.changed).toBe(true);
    expect(watchlistMarkets(first.watchlist).map((m) => m.label)).toEqual(['BTC', 'ETH']);
    expect(watchlistSections(first.watchlist)).toHaveLength(1);
    const second = repairWatchlist(first.watchlist, nextId);
    expect(second.changed, 'nothing left to drop').toBe(false);
  });

  it('names_are_cleaned_then_checked', () => {
    expect(validateWatchlistName('  a \n b\t')).toEqual({ ok: true, value: 'a b' });
    expect(validateWatchlistName(' \n ')).toEqual({ ok: false, error: { kind: 'empty_name' } });
    expect(validateWatchlistName('a\u001bb')).toEqual({
      ok: false,
      error: { kind: 'invalid_name' },
    });
    const atLimit = 'é'.repeat(MAX_WATCHLIST_NAME_CHARS);
    expect(validateWatchlistName(atLimit).ok).toBe(true);
    expect(validateWatchlistName(`${atLimit}é`)).toEqual({
      ok: false,
      error: { kind: 'name_too_long' },
    });
    expect(sanitizeWatchlistName('a\u0007 b\n c')).toBe('a b c');
    expect(Array.from(sanitizeWatchlistName('x'.repeat(MAX_WATCHLIST_NAME_CHARS + 9))).length).toBe(
      MAX_WATCHLIST_NAME_CHARS,
    );
  });

  it('a_list_stops_at_its_entry_limit', () => {
    const nextId = createIdGenerator();
    const entries = Array.from({ length: MAX_WATCHLIST_ENTRIES }, (_, index) =>
      item(nextId, `S${String(index).padStart(4, '0')}USDT`),
    );
    let list: Watchlist = { ...createWatchlist(nextId(), 'Big', NOW), entries };

    expect(addMarket(list, item(nextId, 'LASTUSDT'))).toEqual({
      ok: false,
      error: { kind: 'list_full' },
    });
    expect(addSection(list, 'More', nextId)).toEqual({
      ok: false,
      error: { kind: 'list_full' },
    });
    list = removeMarket(list, marketRef('binance', 'S0000USDT')).watchlist;
    expect(addMarket(list, item(nextId, 'LASTUSDT')).ok).toBe(true);
  });

  it('a_repeated_row_id_gets_a_fresh_one_and_no_row_is_lost', () => {
    const nextId = createIdGenerator();
    const a = item(nextId, 'BTCUSDT');
    const b: WatchlistMarket = { ...item(nextId, 'ETHUSDT'), id: a.id };
    const section = createWatchlistSection(nextId(), 'S');
    const list: Watchlist = {
      ...createWatchlist(nextId(), 'L', NOW),
      entries: [a, b, { ...section }, section],
    };
    expect(validateWatchlistInvariants(list)).toHaveLength(2);
    const repaired = repairWatchlist(list, nextId);
    expect(repaired.changed).toBe(true);
    expect(validateWatchlistInvariants(repaired.watchlist)).toEqual([]);
    expect(repaired.watchlist.entries).toHaveLength(4);
    expect(repairWatchlist(repaired.watchlist, nextId).changed).toBe(false);
  });

  it('owning_section_of_an_entry', () => {
    const { list, ids } = sample();
    const firstId = ids[0];
    const thirdId = ids[3];
    expect(firstId).toBeDefined();
    expect(thirdId).toBeDefined();
    if (firstId !== undefined && thirdId !== undefined) {
      expect(owningSection(list, firstId)).toBeUndefined();
      expect(owningSection(list, thirdId)?.title).toBe('Majors');
    }
  });

  it('deleting_a_section_keeps_its_instruments', () => {
    const { list: initial, ids } = sample();
    const secId = ids[2];
    const marketId = ids[0];
    expect(secId).toBeDefined();
    expect(marketId).toBeDefined();
    if (secId !== undefined && marketId !== undefined) {
      const list = unwrap(deleteSection(initial, secId));
      expect(shape(list)).toEqual(['BTC', 'ETH', 'SOL', 'XRP', '[Watching]', 'DOGE']);
      expect(deleteSection(list, marketId)).toEqual({ ok: false, error: { kind: 'not_found' } });
    }
  });

  it('move_instrument_before_target_and_to_end', () => {
    const { list: initial, ids } = sample();
    const btcId = ids[0];
    const xrpId = ids[4];
    expect(btcId).toBeDefined();
    expect(xrpId).toBeDefined();
    if (btcId !== undefined && xrpId !== undefined) {
      let list = unwrap(moveEntry(initial, btcId, xrpId)); // BTC before XRP
      expect(shape(list)).toEqual(['ETH', '[Majors]', 'SOL', 'BTC', 'XRP', '[Watching]', 'DOGE']);
      list = unwrap(moveEntry(list, btcId));
      expect(shape(list).at(-1)).toBe('BTC');
      expect(moveEntry(list, '999')).toEqual({ ok: false, error: { kind: 'not_found' } });
    }
  });

  it('moving_a_section_carries_its_block_and_never_splits_one', () => {
    const { list: initial, ids } = sample();
    const majorsId = ids[2];
    const xrpId = ids[4];
    const watchingId = ids[5];
    const dogeId = ids[6];
    expect(majorsId && xrpId && watchingId && dogeId).toBeTruthy();
    if (majorsId && xrpId && watchingId && dogeId) {
      // Majors block (+SOL, XRP) to the end.
      let list = unwrap(moveEntry(initial, majorsId));
      expect(shape(list)).toEqual(['BTC', 'ETH', '[Watching]', 'DOGE', '[Majors]', 'SOL', 'XRP']);
      // Drop Watching "before XRP": lands before the Majors header, not inside it.
      list = unwrap(moveEntry(list, watchingId, xrpId));
      expect(shape(list), 'dropping a section inside the block that follows it is a no-op').toEqual(
        ['BTC', 'ETH', '[Watching]', 'DOGE', '[Majors]', 'SOL', 'XRP'],
      );
      // Majors into the middle of Watching's block lands before the Watching header.
      list = unwrap(moveEntry(list, majorsId, dogeId));
      expect(shape(list)).toEqual(['BTC', 'ETH', '[Majors]', 'SOL', 'XRP', '[Watching]', 'DOGE']);
    }
  });

  it('move_instruments_to_section_and_root', () => {
    const { list: initial, ids } = sample();
    const [btcId, ethId, majorsId, , , watchingId] = ids;
    expect(btcId && ethId && majorsId && watchingId).toBeTruthy();
    if (btcId && ethId && majorsId && watchingId) {
      let list = unwrap(moveMarketsToSection(initial, [btcId, ethId], watchingId));
      expect(shape(list)).toEqual(['[Majors]', 'SOL', 'XRP', '[Watching]', 'DOGE', 'BTC', 'ETH']);
      list = unwrap(moveMarketsToSection(list, [ethId]));
      expect(shape(list)).toEqual(['ETH', '[Majors]', 'SOL', 'XRP', '[Watching]', 'DOGE', 'BTC']);
      expect(moveMarketsToSection(list, [majorsId]), 'a section is not an instrument').toEqual({
        ok: false,
        error: { kind: 'not_found' },
      });
      expect(moveMarketsToSection(list, [ethId], ethId)).toEqual({
        ok: false,
        error: { kind: 'not_found' },
      });
    }
  });

  it('move_entries_keeps_relative_order_and_is_atomic_on_unknown_ids', () => {
    const { list: initial, ids } = sample();
    const [btcId, ethId, , , , watchingId, dogeId] = ids;
    expect(btcId && ethId && watchingId && dogeId).toBeTruthy();
    if (btcId && ethId && watchingId && dogeId) {
      const before = shape(initial);
      expect(moveEntries(initial, [btcId, '12345'])).toEqual({
        ok: false,
        error: { kind: 'not_found' },
      });
      expect(shape(initial)).toEqual(before);
      // Before the Watching header: the end of the Majors block, order kept.
      let list = unwrap(moveEntries(initial, [btcId, ethId], watchingId));
      expect(shape(list)).toEqual(['[Majors]', 'SOL', 'XRP', 'BTC', 'ETH', '[Watching]', 'DOGE']);
      // Before DOGE: inside the Watching block.
      list = unwrap(moveEntries(list, [btcId], dogeId));
      expect(shape(list)).toEqual(['[Majors]', 'SOL', 'XRP', 'ETH', '[Watching]', 'BTC', 'DOGE']);
    }
  });

  it('sections_validate_and_rename', () => {
    const { list: initial, ids, nextId } = sample();
    const [btcId, , majorsId, solId] = ids;
    expect(btcId && majorsId && solId).toBeTruthy();
    if (btcId && majorsId && solId) {
      expect(addSection(initial, '  ', nextId)).toEqual({
        ok: false,
        error: { kind: 'empty_name' },
      });
      const list = unwrap(renameSection(initial, majorsId, '  Core '));
      expect(owningSection(list, solId)?.title).toBe('Core');
      expect(renameSection(list, btcId, 'x')).toEqual({
        ok: false,
        error: { kind: 'not_found' },
      });
    }
  });

  it('duplicate_shares_no_ids_and_is_not_favorites', () => {
    const { list: initial, nextId } = sample();
    const fav: Watchlist = { ...initial, isFavorites: true };
    const copy = duplicateWatchlist(fav, 'Copy', nextId, NOW + 1_000);
    expect(copy.isFavorites).toBe(false);
    expect(shape(copy)).toEqual(shape(fav));
    const originalIds = new Set(fav.entries.map((entry) => entry.id));
    expect(copy.entries.every((entry) => !originalIds.has(entry.id))).toBe(true);
    expect(validateWatchlistInvariants(copy)).toEqual([]);
  });

  it('validate_reports_broken_invariants', () => {
    const { list: initial } = sample();
    const first = initial.entries[0];
    expect(first).toBeDefined();
    if (first !== undefined) {
      const broken: Watchlist = { ...initial, entries: [...initial.entries, { ...first }] };
      expect(validateWatchlistInvariants(broken)).toHaveLength(2);
    }
  });

  it('remove_by_market_or_row', () => {
    const { list: initial, ids } = sample();
    const [btcId, , majorsId] = ids;
    expect(btcId && majorsId).toBeTruthy();
    if (btcId && majorsId) {
      const first = removeMarket(initial, marketRef('binance', 'ethusdt'));
      expect(first.removed).toBe(true);
      const second = removeMarket(first.watchlist, marketRef('binance', 'ethusdt'));
      expect(second.removed).toBe(false);
      const afterEntry = unwrap(removeMarketEntry(second.watchlist, btcId));
      expect(removeMarketEntry(afterEntry, majorsId)).toEqual({
        ok: false,
        error: { kind: 'not_found' },
      });
    }
  });

  it('sort_click_cycles_number_columns_and_symbol_differently', () => {
    let sort = { ...WATCHLIST_SORT_MANUAL };
    sort = sortAfterClicking(sort, 'change_percent');
    expect([sort.key, sort.ascending]).toEqual(['change_percent', false]);
    sort = sortAfterClicking(sort, 'change_percent');
    expect(sort.ascending).toBe(true);
    sort = sortAfterClicking(sort, 'change_percent');
    expect(sort).toEqual(WATCHLIST_SORT_MANUAL);

    sort = sortAfterClicking(sort, 'symbol');
    expect([sort.key, sort.ascending]).toEqual(['symbol', true]);
    sort = sortAfterClicking(sort, 'symbol');
    expect(sort.ascending).toBe(false);
    sort = sortAfterClicking(sort, 'symbol');
    expect(sort).toEqual(WATCHLIST_SORT_MANUAL);
  });

  it('rows_from_markets_follow_each_providers_labelling', () => {
    const nextId = createIdGenerator();
    const btc = watchlistMarketFromSearch(nextId(), 'binance', 'BTCUSDT', 'BTCUSDT');
    expect([btc.name, btc.label]).toEqual(['BTCUSDT', 'BTCUSDT']);

    const gecko = watchlistMarketFromSearch(nextId(), 'coin_gecko', 'btc', 'bitcoin-cash');
    expect([gecko.name, gecko.label]).toEqual(['Bitcoin Cash', 'BTC']);
    expect(gecko.market.symbol).toBe('bitcoin-cash');

    const stock = watchlistMarketFromSearch(nextId(), 'alpaca', 'AAPL — Apple Inc.', 'aapl');
    expect([stock.name, stock.label]).toEqual(['Apple Inc.', 'AAPL']);
    expect(stock.market.symbol).toBe('aapl');

    const market = watchlistMarketFromSearch(nextId(), 'polymarket', 'Will it rain?', '9876');
    expect(market.name).toBe('Will it rain?');
    expect(market.label).toBeUndefined();
    expect(market.market.symbol).toBe('9876');
  });

  it('watchlist_artwork_round_trips_and_old_rows_default_to_none', () => {
    const nextId = createIdGenerator();
    // Protocol `WatchlistMarket.imageUrl` uses `z.httpUrl()`, which requires a dotted hostname.
    const market: WatchlistMarket = {
      ...watchlistMarketFromSearch(nextId(), 'polymarket', 'Will it rain?', '9876'),
      imageUrl: 'https://img.example.com/rain.png',
    };
    const encoded = JSON.parse(JSON.stringify(market)) as Record<string, unknown>;
    const decoded = WatchlistMarket.parse(encoded);
    expect(decoded.imageUrl).toBe(market.imageUrl);

    const old = { ...encoded };
    delete old.imageUrl;
    const oldDecoded = WatchlistMarket.parse(old);
    expect(oldDecoded.imageUrl).toBeUndefined();
  });

  it('columns_toggle_in_canonical_order', () => {
    let display = {
      ...WATCHLIST_DISPLAY_DEFAULTS,
      columns: [...WATCHLIST_DISPLAY_DEFAULTS.columns],
    };
    display = setDisplayColumn(display, 'volume', true);
    display = setDisplayColumn(display, 'change', true);
    expect(display.columns).toEqual(['last', 'change', 'change_percent', 'volume']);
    display = setDisplayColumn(display, 'last', false);
    display = setDisplayColumn(display, 'last', false);
    expect(display.columns).toHaveLength(3);
    expect(display.columns).not.toContain('last');
  });

  it('serde_round_trip_and_old_rows_decode', () => {
    const { list } = sample();
    const json = JSON.stringify(list);
    expect(Watchlist.parse(JSON.parse(json))).toEqual(list);
    // Older rows lack everything but id and name.
    const minimal = decodeWatchlistWithDefaults(JSON.parse('{"id":"1","name":"Old"}'));
    expect(minimal.entries).toEqual([]);
    expect(minimal.display).toEqual(WATCHLIST_DISPLAY_DEFAULTS);
    // A list saved before the chart setting existed shows the chart.
    const olderDisplay = decodeWatchlistWithDefaults({
      id: '2',
      name: 'Older',
      display: { columns: ['last'], showsDescription: false },
    });
    expect(olderDisplay.display.showsChart).toBe(true);
    expect(minimal.isFavorites).toBe(false);
  });
});

/** U+FEFF, the byte order mark. */
const BOM = String.fromCharCode(0xfeff);

describe('watchlist/mod beyond the DegenView tests', () => {
  it('a section is found by its id, or by its title in any case, never by a shared title', () => {
    const { list: initial, ids, nextId } = sample();
    const majorsId = ids[2];
    expect(majorsId).toBeDefined();
    if (majorsId !== undefined) {
      expect(resolveSection(initial, ` ${majorsId} `)).toEqual({ ok: true, value: majorsId });
      expect(resolveSection(initial, 'MAJORS')).toEqual({ ok: true, value: majorsId });
      expect(resolveSection(initial, 'Nope')).toEqual({ ok: false, error: { kind: 'not_found' } });
      const twice = unwrap(addSection(initial, 'majors', nextId)).watchlist;
      expect(resolveSection(twice, 'Majors')).toEqual({
        ok: false,
        error: { kind: 'ambiguous_section', title: 'Majors' },
      });
    }
  });

  it('names collapse whitespace as Rust reads it, and fit the protocol name', () => {
    // U+0085 (next line) is whitespace to Rust, not to JavaScript's \s; U+FEFF is the reverse.
    expect(validateWatchlistName('a\u0085b')).toEqual({ ok: true, value: 'a b' });
    expect(sanitizeWatchlistName('a\u0085\u0085b')).toBe('a b');
    expect(validateWatchlistName(`${BOM}a`)).toEqual({ ok: true, value: `${BOM}a` });
    // A name the protocol would refuse is refused here: it counts UTF-16 code units.
    expect(validateWatchlistName('😀'.repeat(101))).toEqual({
      ok: false,
      error: { kind: 'name_too_long' },
    });
    const cut = sanitizeWatchlistName('😀'.repeat(150));
    expect(cut).toBe('😀'.repeat(100));
    expect(WatchlistName.safeParse(cut).success).toBe(true);
  });

  it('a market row stores its name and label trimmed, and never an empty name', () => {
    const nextId = createIdGenerator();
    const row = createWatchlistMarket(nextId(), marketRef('binance', ' ethusdt '), '  ', ' ETH ');
    expect(row).toEqual({
      kind: 'market',
      id: row.id,
      market: { source: 'binance', symbol: 'ethusdt' },
      name: 'ethusdt',
      label: 'ETH',
    });
    expect(WatchlistMarket.parse(row)).toEqual(row);
  });
});
