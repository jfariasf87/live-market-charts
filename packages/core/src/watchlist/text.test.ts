// Ported from DegenView src/model/watchlist/text.rs (GPL-3.0-only).
import { SOURCE_SLUGS } from '@md/protocol/base';
import { isPredictionSource } from '@md/protocol/market';
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_LINES,
  MAX_WATCHLIST_NAME_CHARS,
  SkippedLine,
  type Watchlist,
  WatchlistEntryAdd,
} from '@md/protocol/watchlist';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { marketKey, marketRef } from '../market/instrument/index.ts';
import type { WatchlistResult } from './errors.ts';
import {
  exportFileName,
  formatImportReportSummary,
  formatWatchlistText,
  importWatchlistText,
  type ParsedWatchlistRow,
  type ParsedWatchlistText,
  parseWatchlistText,
  validateMarketSymbol,
} from './text.ts';
import {
  addMarket,
  addSection,
  createIdGenerator,
  createPortfolioCardRow,
  createWatchlist,
  createWatchlistMarket,
  owningSection,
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

function instruments(parsed: ParsedWatchlistText): [string, string][] {
  return parsed.rows
    .filter((row) => row.kind === 'market')
    .map((row) => [SOURCE_SLUGS[row.market.source], row.market.symbol]);
}

describe('watchlist/text', () => {
  it('a_portfolio_card_is_left_out_of_the_text_export', () => {
    const nextId = createIdGenerator();
    let list = createWatchlist(nextId(), 'Mixed', NOW);
    list = unwrap(
      addMarket(
        list,
        createWatchlistMarket(nextId(), marketRef('binance', 'BTCUSDT'), 'BTC', 'BTC'),
      ),
    );
    list = unwrap(addMarket(list, createPortfolioCardRow(nextId(), { kind: 'allocation' }, 'All')));
    const text = formatWatchlistText(list);
    expect(text.split('\n').length, text).toBe(1);
    expect(text.endsWith('BTCUSDT'), text).toBe(true);
  });

  it('parses_each_documented_form', () => {
    const parsed = parseWatchlistText(
      '###Majors\nBINANCE:btcusdt\nCOINBASE:eth-usd\nDEXSCREENER:solana/PairAddr1\n' +
        'COINGECKO:Bitcoin-Cash\nPOLYMARKET:123456|Will it happen?\nNASDAQ:aapl\nALPACA:brk.b',
    );
    expect(parsed.skipped).toEqual([]);
    expect(parsed.rows[0]).toEqual({ kind: 'section', title: 'Majors' });
    expect(instruments(parsed)).toEqual([
      ['BINANCE', 'BTCUSDT'],
      ['COINBASE', 'ETH-USD'],
      ['DEXSCREENER', 'PairAddr1'],
      ['COINGECKO', 'bitcoin-cash'],
      ['POLYMARKET', '123456'],
      ['ALPACA', 'AAPL'],
      ['ALPACA', 'BRK.B'],
    ]);
    const cash = parsed.rows[4];
    expect(cash?.kind).toBe('market');
    if (cash?.kind === 'market') {
      expect(cash.name).toBe('Bitcoin Cash');
      expect(cash.label).toBe('BITCOIN-CASH');
    }
    const market = parsed.rows[5];
    expect(market?.kind).toBe('market');
    if (market?.kind === 'market') {
      expect(market.name).toBe('Will it happen?');
      expect(market.label).toBeUndefined();
    }
  });

  it('a_single_comma_separated_line_is_read_as_tradingview_exports_it', () => {
    const parsed = parseWatchlistText('###Tech,NASDAQ:AAPL,NYSE:KO,BINANCE:BTCUSDT');
    expect(parsed.rows).toHaveLength(4);
    expect(parsed.skipped).toEqual([]);
    // Several lines with a comma inside one are not split.
    const multi = parseWatchlistText('BINANCE:BTCUSDT\nPOLYMARKET:1|Yes, maybe');
    expect(multi.rows).toHaveLength(2);
  });

  it('unsupported_rows_are_reported_with_their_line_and_never_block_good_ones', () => {
    const parsed = parseWatchlistText(
      'BINANCE:BTCUSDT\nCME:ES1!\nBTC\nBINANCE:BTCUSDT.P\nCOINBASE:BTCUSD\nPOLYMARKET:9\n' +
        'CMC:fear\nNASDAQ:TOOLONGX\nBINANCE:\n\nBINANCE:ETHUSDT',
    );
    expect(parsed.rows).toHaveLength(2);
    const reasons = parsed.skipped.map((skipped) => [skipped.line, skipped.reason]);
    expect(reasons).toEqual([
      [2, 'Unsupported exchange CME'],
      [3, 'Missing exchange prefix, expected SOURCE:SYMBOL'],
      [4, "Not a Binance spot symbol (perpetuals and futures aren't supported)"],
      [5, 'Coinbase products are written BASE-QUOTE, like BTC-USD'],
      [6, 'Prediction markets need a title after |; add them from search instead'],
      [7, "CoinMarketCap index charts aren't markets"],
      [8, 'Not a US stock ticker'],
      [9, 'Missing symbol'],
    ]);
  });

  it('okx_rows_are_spot_pairs_written_base_dash_quote', () => {
    const parsed = parseWatchlistText('OKX:btc-usdt\nOKX:BTCUSDT\nOKX:BTC-USDT-SWAP');
    expect(parsed.rows).toHaveLength(1);
    const first = parsed.rows[0];
    expect(first?.kind).toBe('market');
    if (first?.kind === 'market') {
      expect(marketKey(first.market)).toBe('OKX:BTC-USDT');
      expect(first.name).toBe('BTC/USDT');
    }
    expect(parsed.skipped.map((s) => s.reason)).toEqual([
      'OKX spot markets are written BASE-QUOTE, like BTC-USDT',
      'OKX spot markets are written BASE-QUOTE, like BTC-USDT',
    ]);
  });

  it('mexc_rows_are_spot_symbols_written_without_a_separator', () => {
    const parsed = parseWatchlistText('MEXC:btcusdt\nMEXC:BTCUSDT.P\nMEXC:BTC_USDT');
    expect(parsed.rows).toHaveLength(1);
    const first = parsed.rows[0];
    expect(first?.kind).toBe('market');
    if (first?.kind === 'market') {
      expect(marketKey(first.market)).toBe('MEXC:BTCUSDT');
    }
    expect(parsed.skipped.map((s) => s.reason)).toEqual([
      "Not a MEXC spot symbol (perpetuals and futures aren't supported)",
      "Not a MEXC spot symbol (perpetuals and futures aren't supported)",
    ]);
  });

  it('gate_rows_are_spot_pairs_written_base_underscore_quote', () => {
    const parsed = parseWatchlistText(
      'GATEIO:btc_usdt\nGATEIO:BTCUSDT\nGATEIO:BTC_USDT_PERP\nGATEIO:BTC-USDT',
    );
    expect(parsed.rows).toHaveLength(1);
    const first = parsed.rows[0];
    expect(first?.kind).toBe('market');
    if (first?.kind === 'market') {
      expect(marketKey(first.market)).toBe('GATEIO:BTC_USDT');
      expect(first.name).toBe('BTC/USDT');
    }
    expect(parsed.skipped.map((s) => s.reason)).toEqual([
      'Gate.io markets are written BASE_QUOTE, like BTC_USDT',
      'Gate.io markets are written BASE_QUOTE, like BTC_USDT',
      'Gate.io markets are written BASE_QUOTE, like BTC_USDT',
    ]);
  });

  it('bybit_rows_are_spot_symbols_written_without_a_separator', () => {
    const parsed = parseWatchlistText('BYBIT:btcusdt\nBYBIT:BTCUSDT.P\nBYBIT:BTC-USDT');
    expect(parsed.rows).toHaveLength(1);
    const first = parsed.rows[0];
    expect(first?.kind).toBe('market');
    if (first?.kind === 'market') {
      expect(marketKey(first.market)).toBe('BYBIT:BTCUSDT');
    }
    expect(parsed.skipped.map((s) => s.reason)).toEqual([
      "Not a Bybit spot symbol (perpetuals and futures aren't supported)",
      "Not a Bybit spot symbol (perpetuals and futures aren't supported)",
    ]);
  });

  it('kraken_rows_are_spot_pairs_written_base_slash_quote', () => {
    const parsed = parseWatchlistText(
      'KRAKEN:xbt/usd\nKRAKEN:ETH/EUR\nKRAKEN:BTCUSD\nKRAKEN:BTC-USD',
    );
    const keys = parsed.rows
      .filter((row) => row.kind === 'market')
      .map((row) => marketKey(row.market));
    expect(keys).toEqual(['KRAKEN:BTC/USD', 'KRAKEN:ETH/EUR']);
    expect(parsed.skipped.map((s) => s.reason)).toEqual([
      'Kraken markets are written BASE/QUOTE, like BTC/USD',
      'Kraken markets are written BASE/QUOTE, like BTC/USD',
    ]);
  });

  it('an_empty_section_title_gets_a_default', () => {
    expect(parseWatchlistText('###  ').rows).toEqual([{ kind: 'section', title: 'Section' }]);
  });

  it('export_then_parse_round_trips_order_and_sections', () => {
    const nextId = createIdGenerator();
    const expected =
      'BINANCE:BTCUSDT\n###Majors\nCOINBASE:ETH-USD\nPOLYMARKET:42|Rain tomorrow?\nALPACA:AAPL';
    const list0 = createWatchlist(nextId(), 'L', NOW);
    const imported = unwrap(importWatchlistText(list0, parseWatchlistText(expected), nextId));
    expect([imported.report.added, imported.report.sectionsAdded]).toEqual([4, 1]);
    const text = formatWatchlistText(imported.watchlist);
    expect(text).toBe(expected);
    const copy0 = createWatchlist(nextId(), 'Copy', NOW);
    const copy = unwrap(importWatchlistText(copy0, parseWatchlistText(text), nextId)).watchlist;
    expect(formatWatchlistText(copy)).toBe(text);
  });

  it('import_reuses_sections_by_title_and_counts_duplicates', () => {
    const nextId = createIdGenerator();
    let list = createWatchlist(nextId(), 'L', NOW);
    list = unwrap(
      importWatchlistText(list, parseWatchlistText('###Majors\nBINANCE:BTCUSDT'), nextId),
    ).watchlist;
    const result = unwrap(
      importWatchlistText(
        list,
        parseWatchlistText('###majors\nBINANCE:btcusdt\nBINANCE:ETHUSDT\nXX:Y'),
        nextId,
      ),
    );
    list = result.watchlist;
    const { report } = result;
    expect([report.added, report.duplicates, report.sectionsAdded, report.skipped.length]).toEqual([
      1, 1, 0, 1,
    ]);
    expect(watchlistSections(list)).toHaveLength(1);
    expect(formatImportReportSummary(report)).toBe(
      'Added 1 symbol, 1 already in the list, 1 skipped',
    );
    // The new market landed inside the reused section.
    const eth = watchlistMarkets(list).find((item) => item.market.symbol === 'ETHUSDT');
    expect(eth).toBeDefined();
    if (eth) {
      expect(owningSection(list, eth.id)?.title).toBe('Majors');
    }
  });

  it('summary_pluralises', () => {
    expect(
      formatImportReportSummary({
        added: 2,
        duplicates: 0,
        sectionsAdded: 2,
        skipped: [],
        skippedNotShown: 0,
        truncated: false,
      }),
    ).toBe('Added 2 symbols, 2 sections');
    expect(
      formatImportReportSummary({
        added: 1,
        duplicates: 0,
        sectionsAdded: 1,
        skipped: [],
        skippedNotShown: 0,
        truncated: false,
      }),
    ).toBe('Added 1 symbol, 1 section');
  });

  it('validate_market_normalises_and_rejects_by_source', () => {
    const binance = validateMarketSymbol('binance', ' btcusdt ');
    expect(binance).toEqual({ ok: true, market: marketRef('binance', 'BTCUSDT') });
    const coinbase = validateMarketSymbol('coinbase', 'btc-usd');
    expect(coinbase.ok).toBe(true);
    if (coinbase.ok) expect(coinbase.market.symbol).toBe('BTC-USD');
    const alpaca = validateMarketSymbol('alpaca', 'aapl');
    expect(alpaca.ok).toBe(true);
    if (alpaca.ok) expect(alpaca.market.symbol).toBe('AAPL');
    expect(validateMarketSymbol('binance', 'BTC-USD').ok).toBe(false);
    expect(validateMarketSymbol('coinbase', 'BTCUSD').ok).toBe(false);
    expect(validateMarketSymbol('binance', '').ok).toBe(false);
  });

  it('validate_market_refuses_what_symbols_alone_cannot_chart', () => {
    expect(validateMarketSymbol('polymarket', '0xabc').ok).toBe(false);
    expect(validateMarketSymbol('kalshi', 'SERIES/MARKET').ok).toBe(false);
    expect(validateMarketSymbol('coin_market_cap', 'total').ok).toBe(false);
    // The text format's own separators must not smuggle in a title or another source.
    expect(validateMarketSymbol('binance', 'BTCUSDT|x').ok).toBe(false);
    expect(validateMarketSymbol('binance', 'COINBASE:BTC-USD').ok).toBe(false);
    expect(validateMarketSymbol('binance', 'BTC\nUSDT').ok).toBe(false);
  });

  it('an_oversize_import_reads_what_it_may_and_says_so', () => {
    const many = Array.from(
      { length: MAX_IMPORT_LINES + 5 },
      (_, index) => `BINANCE:S${index}USDT\n`,
    ).join('');
    const parsedMany = parseWatchlistText(many);
    expect(parsedMany.truncated).toBe(true);
    expect(parsedMany.rows).toHaveLength(MAX_IMPORT_LINES);

    const huge = `BINANCE:BTCUSDT\n${'é'.repeat(MAX_IMPORT_BYTES)}`;
    const parsedHuge = parseWatchlistText(huge);
    expect(parsedHuge.truncated).toBe(true);
    expect(parsedHuge.rows, 'cut on a character boundary, no panic').toHaveLength(1);

    const fine = parseWatchlistText('BINANCE:BTCUSDT\nBINANCE:ETHUSDT');
    expect(fine.truncated).toBe(false);
    const commas = parseWatchlistText('BINANCE:BTCUSDT,BINANCE:ETHUSDT');
    expect(commas.rows).toHaveLength(2);
  });

  it('imported_titles_are_made_fit_for_a_name', () => {
    const long = 't'.repeat(MAX_WATCHLIST_NAME_CHARS + 50);
    const parsed = parseWatchlistText(`###\u0007Ma\tjors\nPOLYMARKET:abc|${long}`);
    expect(parsed.rows[0]).toEqual({ kind: 'section', title: 'Ma jors' });
    const row = parsed.rows[1];
    expect(row?.kind).toBe('market');
    if (row?.kind === 'market') {
      expect(row.name.length).toBe(MAX_WATCHLIST_NAME_CHARS);
    }
  });

  it('the_suggested_export_name_is_a_safe_file_name', () => {
    expect(exportFileName('Swing')).toBe('Swing.txt');
    expect(exportFileName('a/b\\c:d')).toBe('a b c d.txt');
    expect(exportFileName('  ..hidden ')).toBe('hidden.txt');
    expect(exportFileName('///')).toBe('Watchlist.txt');
    expect(exportFileName('bell\u0007')).toBe('bell.txt');
    expect(Array.from(exportFileName('x'.repeat(500))).length).toBe(104);
  });

  // Property test: parseWatchlistText(formatWatchlistText(l)) round-trips.
  it('property: parseWatchlistText(formatWatchlistText(l)) round-trips', () => {
    const upperToken = fc.stringMatching(/^[A-Z]{2,5}$/);
    const lowerSlug = fc.stringMatching(/^[a-z]{2,8}(?:-[a-z]{2,6})?$/);
    const dexAddress = fc.stringMatching(/^[A-Za-z0-9]{6,20}$/);
    const safeTitle = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 ?._-]{0,30}[A-Za-z0-9?]$/);

    const entrySpec = fc.oneof(
      safeTitle.map((title) => ({ kind: 'section' as const, title: title.replace(/\s+/g, ' ') })),
      fc
        .tuple(
          fc.constantFrom('binance' as const, 'bybit' as const, 'mexc' as const),
          upperToken,
          fc.constantFrom('USDT', 'USDC', 'BTC', 'EUR'),
        )
        .map(([source, base, quote]) => ({
          kind: 'market' as const,
          source,
          symbol: `${base}${quote}`,
          name: `${base}${quote}`,
          label: `${base}${quote}`,
        })),
      fc
        .tuple(
          fc.constantFrom('coinbase' as const, 'okx' as const),
          upperToken,
          fc.constantFrom('USD', 'USDT', 'EUR'),
        )
        .map(([source, base, quote]) => ({
          kind: 'market' as const,
          source,
          symbol: `${base}-${quote}`,
          name: `${base}/${quote}`,
          label: `${base}-${quote}`,
        })),
      fc.tuple(upperToken, fc.constantFrom('USDT', 'USD', 'BTC')).map(([base, quote]) => ({
        kind: 'market' as const,
        source: 'gate' as const,
        symbol: `${base}_${quote}`,
        name: `${base}/${quote}`,
        label: `${base}_${quote}`,
      })),
      fc
        .tuple(
          upperToken.filter((s) => s !== 'XBT' && s !== 'XDG'),
          fc.constantFrom('USD', 'EUR', 'USDT'),
        )
        .map(([base, quote]) => ({
          kind: 'market' as const,
          source: 'kraken' as const,
          symbol: `${base}/${quote}`,
          name: `${base}/${quote}`,
          label: `${base}/${quote}`,
        })),
      fc
        .tuple(fc.stringMatching(/^[A-Z]{1,5}$/), fc.option(fc.stringMatching(/^[A-Z]$/)))
        .map(([head, cls]) => {
          const symbol = cls ? `${head}.${cls}` : head;
          return {
            kind: 'market' as const,
            source: 'alpaca' as const,
            symbol,
            name: symbol,
            label: symbol,
          };
        }),
      lowerSlug.map((id) => ({
        kind: 'market' as const,
        source: 'coin_gecko' as const,
        symbol: id,
        name: id,
        label: id.toUpperCase(),
      })),
      dexAddress.map((addr) => ({
        kind: 'market' as const,
        source: 'dex_screener' as const,
        symbol: addr,
        name: addr,
        label: addr,
      })),
      fc
        .tuple(fc.constantFrom('polymarket' as const, 'kalshi' as const), dexAddress, safeTitle)
        .map(([source, id, title]) => ({
          kind: 'market' as const,
          source,
          symbol: id,
          name: title.replace(/\s+/g, ' '),
          label: undefined,
        })),
    );

    fc.assert(
      fc.property(fc.array(entrySpec, { minLength: 0, maxLength: 25 }), (specs) => {
        const nextId = createIdGenerator();
        let list: Watchlist = createWatchlist(nextId(), 'RoundTrip', NOW);
        const seenSections = new Set<string>();
        for (const spec of specs) {
          if (spec.kind === 'section') {
            const lower = spec.title.toLowerCase();
            if (seenSections.has(lower)) continue;
            seenSections.add(lower);
            const added = addSection(list, spec.title, nextId);
            if (added.ok) list = added.value.watchlist;
          } else {
            const added = addMarket(
              list,
              createWatchlistMarket(
                nextId(),
                marketRef(spec.source, spec.symbol),
                spec.name,
                spec.label,
              ),
            );
            if (added.ok) list = added.value;
          }
        }

        const exported = formatWatchlistText(list);
        const parsed = parseWatchlistText(exported);
        expect(parsed.truncated).toBe(false);
        expect(parsed.skipped).toEqual([]);
        // What the text carries: each section's title, each market, a prediction market's title.
        const carried = (row: ParsedWatchlistRow) =>
          row.kind === 'section'
            ? `[${row.title}]`
            : `${marketKey(row.market)} ${row.market.symbol}${isPredictionSource(row.market.source) ? ` ${row.name}` : ''}`;
        expect(parsed.rows.map(carried)).toEqual(list.entries.map(carried));

        const copy = unwrap(
          importWatchlistText(createWatchlist(nextId(), 'Copy', NOW), parsed, nextId),
        ).watchlist;
        expect(formatWatchlistText(copy)).toBe(exported);
        expect(
          copy.entries.map((e) => (e.kind === 'section' ? e.title : marketKey(e.market))),
        ).toEqual(list.entries.map((e) => (e.kind === 'section' ? e.title : marketKey(e.market))));
      }),
    );
  });
});

describe('watchlist/text beyond the DegenView tests', () => {
  it('a skipped line always fits the protocol report', () => {
    const prefix = 'X'.repeat(5_000);
    const parsed = parseWatchlistText(`${prefix}:BTC\nDEXSCREENER:solana/${'a'.repeat(201)}`);
    expect(parsed.rows).toEqual([]);
    expect(parsed.skipped.map((skipped) => skipped.reason)).toEqual([
      `Unsupported exchange ${'X'.repeat(50)}…`,
      'Symbol is too long',
    ]);
    for (const skipped of parsed.skipped) {
      expect(SkippedLine.safeParse(skipped).success).toBe(true);
    }
  });

  it('every row an import makes is a valid protocol entry', () => {
    const parsed = parseWatchlistText(
      '###Majors\nBINANCE:btcusdt\nCOINBASE:eth-usd\nDEXSCREENER:solana/PairAddr1\n' +
        'COINGECKO:Bitcoin-Cash\nPOLYMARKET:123456|Will it happen?\nNASDAQ:aapl\nKRAKEN:xbt/usd',
    );
    for (const row of parsed.rows) {
      expect(WatchlistEntryAdd.shape.entry.safeParse(row).success, JSON.stringify(row)).toBe(true);
    }
  });

  it('a line starting a section with commas is read as one list of comma-separated items', () => {
    // DegenView's rule, kept: one non-empty line holding a comma is a TradingView export.
    const parsed = parseWatchlistText('###Rates, bonds');
    expect(parsed.rows).toEqual([{ kind: 'section', title: 'Rates' }]);
    expect(parsed.skipped.map((skipped) => skipped.line)).toEqual([2]);
  });
});
