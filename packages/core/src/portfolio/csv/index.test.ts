// Ported from DegenView src/model/portfolio/csv.rs (GPL-3.0-only).
// The tests of the app's own CSV (the CoinMarketCap ones stay with its reader, which this port
// leaves out). Two inputs change with the protocol: a transaction's fee is in the currency of its
// price (`sample` has its fee in dollars, not euros), and a buy without a price is an error of the
// preview, not of the import (DegenView reads it and its ledger refuses it on import).
import type { Portfolio, PortfolioHolding, PortfolioTransaction } from '@md/protocol/portfolio';
import { describe, expect, it } from 'vitest';
import {
  ALL_TYPES,
  escapeField,
  exportHistory,
  exportHoldings,
  exportTransactions,
  formatIso8601,
  HEADER,
  HISTORY_HEADER,
  HOLDINGS_HEADER,
  parseCurrency,
  parseIso8601,
  parseRecords,
  parseSource,
  parseType,
  previewCsv,
  textCell,
  textField,
  typeName,
} from './index.ts';

function portfolioNamed(id: string, name: string): Portfolio {
  return {
    id,
    revision: 0,
    name,
    baseCurrency: 'usd',
    archived: false,
    holdingsSort: 'current_value',
    createdAt: 0,
    updatedAt: 0,
  };
}

function portfolios(): Portfolio[] {
  return [portfolioNamed('1', 'Main'), portfolioNamed('2', 'Long Term')];
}

function sample(): PortfolioTransaction {
  return {
    id: '1',
    revision: 0,
    portfolioId: '1',
    asset: {
      market: { source: 'binance', symbol: 'BTCUSDT' },
      symbol: 'BTCUSDT',
      name: 'Bitcoin, "BTC"',
      quoteCurrency: 'usd',
    },
    type: 'staking_reward',
    quantity: 0.5,
    price: 60_000.25,
    priceCurrency: 'usd',
    fee: 1.5,
    feeCurrency: 'usd',
    time: 1_709_649_000_250,
    notes: 'first\nsecond',
    source: 'manual',
    externalId: 'tx-1',
    createdAt: 0,
    updatedAt: 0,
  };
}

describe('csv', () => {
  it('records_handle_quotes_and_line_breaks', () => {
    const records = parseRecords('a,b\r\n"x,1","he said ""hi"""\n\n"two\nlines",z');
    expect(records).toEqual([
      ['a', 'b'],
      ['x,1', 'he said "hi"'],
      ['two\nlines', 'z'],
    ]);
    expect(parseRecords('')).toEqual([]);
    expect(parseRecords('\n\n')).toEqual([]);
    expect(parseRecords('a,')).toEqual([['a', '']]);
    for (const value of ['plain', 'a,b', 'q"uote', 'line\nbreak', '']) {
      const again = parseRecords(`${escapeField(value)},end`);
      expect(again[0]?.[0], value).toBe(value);
    }
  });

  it('timestamps_read_every_iso_form_and_write_milliseconds', () => {
    expect(parseIso8601('1970-01-01T00:00:00Z')).toBe(0);
    expect(parseIso8601('2024-03-05T14:30:00Z')).toBe(1_709_649_000_000);
    expect(parseIso8601('2024-03-05T14:30:00.250Z')).toBe(1_709_649_000_250);
    expect(parseIso8601('2024-03-05T16:30:00+02:00')).toBe(1_709_649_000_000);
    expect(parseIso8601('2024-03-05T09:00:00-0530')).toBe(1_709_649_000_000);
    expect(parseIso8601('2024-03-05T14:30:00.5Z')).toBe(1_709_649_000_500);
    for (const bad of [
      '',
      '2024-03-05',
      '2024-13-05T00:00:00Z',
      '2024-02-30T00:00:00Z',
      '2024-03-05T25:00:00Z',
      '2024-03-05T14:30:00',
      'yesterday',
    ]) {
      expect(parseIso8601(bad), bad).toBeUndefined();
    }
    expect(parseIso8601('2024-02-29T00:00:00Z'), 'leap day').toBe(1_709_164_800_000);
    expect(formatIso8601(1_709_649_000_250)).toBe('2024-03-05T14:30:00.250Z');
    expect(formatIso8601(0)).toBe('1970-01-01T00:00:00.000Z');
    for (const ms of [0, 1, 1_709_649_000_250, 4_102_444_800_999]) {
      expect(parseIso8601(formatIso8601(ms))).toBe(ms);
    }
  });

  it('exported_transactions_import_back_unchanged', () => {
    const original = sample();
    const csv = exportTransactions([original], portfolios());
    expect(csv.startsWith(HEADER)).toBe(true);
    const preview = previewCsv(csv, portfolios());
    expect(preview.errors).toEqual([]);
    expect(preview.warnings).toEqual([]);
    const imported = preview.transactions[0];
    expect(imported?.line).toBe(2);
    const {
      id: _id,
      revision: _revision,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      ...fields
    } = original;
    expect(imported?.transaction).toEqual({ ...fields, source: 'csv' });
  });

  it('the_preview_names_every_problem_by_line', () => {
    const csv = [
      HEADER,
      'Nowhere,k,SYM,Name,Binance,Buy,1,1,USD,0,USD,2024-03-05T14:30:00Z,,id',
      'main,k,SYM,,Binance,Transfer In,1,,USD,,,2024-03-05T14:30:00Z,,',
      'Main,k,SYM,Name,Nope,Buy,1,1,USD,0,USD,2024-03-05T14:30:00Z,,id',
      'Main,k,SYM,Name,Binance,Buy,0,1,USD,0,USD,2024-03-05T14:30:00Z,,id',
      'Main,k,SYM,Name,Binance,Buy,1,1,USD,0,USD,not a date,,id',
      'Main,k,SYM,,Binance,Buy,1,,USD,,,2024-03-05T14:30:00Z,,id',
    ].join('\n');
    const result = previewCsv(csv, portfolios());
    expect(result.errors[0]?.message).toBe('Line 2: unknown portfolio.');
    expect(result.errors.map((error) => error.line)).toEqual([2, 4, 5, 6, 7]);
    expect(result.errors[1]?.message.startsWith('Line 4: invalid source, type, quantity')).toBe(
      true,
    );
    expect(result.errors[4]?.message).toBe('Line 7: a buy or a sell needs a price.');
    expect(result.transactions.length, 'the one good row is still read').toBe(1);
    const good = result.transactions[0]?.transaction;
    expect(good?.asset.name, 'an empty name falls back to the symbol').toBe('SYM');
    expect([good?.price, good?.fee]).toEqual([undefined, 0]);
    expect(good?.feeCurrency, 'fee currency defaults to the price currency').toBe('usd');
    expect(result.warnings.map((warning) => warning.message)).toEqual([
      'Line 3: no external_id; repeat imports cannot be deduplicated reliably.',
    ]);
  });

  it('rows_with_a_bad_asset_price_or_fee_are_errors_not_silently_fixed', () => {
    const row = (asset: string, price: string, fee: string) =>
      `Main,${asset},SYM,Name,Binance,Buy,1,${price},USD,${fee},USD,2024-03-05T14:30:00Z,,id`;
    const csv = [
      HEADER,
      row('', '1', '0'),
      row('k', '-5', '0'),
      row('k', '1', 'abc'),
      row('k', '1', '-1'),
      row('k', '0', ''),
    ].join('\n');
    const result = previewCsv(csv, portfolios());
    const messages = result.errors.map((error) => error.message);
    expect(messages.length).toBe(4);
    expect(messages[0]?.startsWith('Line 2: missing asset_id')).toBe(true);
    expect(messages[1]?.startsWith('Line 3: the price')).toBe(true);
    expect(messages[2]?.startsWith('Line 4: the fee')).toBe(true);
    expect(messages[3]?.startsWith('Line 5: the fee')).toBe(true);
    // A free asset with no fee is fine.
    expect(result.transactions.map((each) => each.transaction.price)).toEqual([0]);
  });

  it('refuses a fee in another currency than the price', () => {
    const csv = `${HEADER}\nMain,k,SYM,Name,Binance,Buy,1,1,USD,0.5,EUR,2024-03-05T14:30:00Z,,id`;
    const result = previewCsv(csv, portfolios());
    expect(result.errors.map((error) => error.message)).toEqual([
      'Line 2: the fee must be in the currency of the price.',
    ]);
    const free = previewCsv(csv.replace('0.5,EUR', '0,EUR'), portfolios());
    expect(free.transactions.map((each) => each.transaction.feeCurrency)).toEqual(['eur']);
  });

  it('a_name_two_portfolios_share_is_an_error_not_a_guess', () => {
    const twins = [portfolioNamed('1', 'Main'), portfolioNamed('2', ' main ')];
    const csv = `${HEADER}\nMain,k,SYM,Name,Binance,Buy,1,1,USD,0,USD,2024-03-05T14:30:00Z,,id`;
    const result = previewCsv(csv, twins);
    expect(result.transactions).toEqual([]);
    expect(result.errors[0]?.message.startsWith('Line 2: more than one portfolio')).toBe(true);
  });

  it('a_file_with_the_wrong_columns_says_which', () => {
    const result = previewCsv('portfolio,symbol\nMain,X', portfolios());
    expect(result.errors.map((error) => error.message)).toEqual([
      'Missing columns: asset_id, source, type, quantity, currency, date.',
    ]);
    expect(previewCsv('', portfolios()).errors.map((error) => error.message)).toEqual([
      'The CSV is empty.',
    ]);
    expect(
      previewCsv(HEADER.toUpperCase(), portfolios()).errors,
      'headers are case-insensitive',
    ).toEqual([]);
  });

  it('holdings_and_history_export_their_columns', () => {
    const holding: PortfolioHolding = {
      asset: sample().asset,
      quantity: 2,
      costBasis: 100,
      averageCost: 50,
      realizedPnl: 3,
      price: 60,
      value: 120,
      allocation: 1,
      priceStale: false,
    };
    const csv = exportHoldings([holding], 'Main', 1_709_649_000_250);
    const lines = csv.split('\n');
    expect(lines[0]).toBe(HOLDINGS_HEADER);
    expect(lines[1]).toBe('Main,Binance:BTCUSDT,BTCUSDT,2,50,60,120,3,,2024-03-05T14:30:00Z');
    const snapshot = (time: number, value: number) => ({
      time,
      value,
      netContributions: 10,
      realizedPnl: 1,
      unrealizedPnl: 2.5,
      complete: time > 0,
    });
    const history = exportHistory('7', [snapshot(86_400_000, 12), snapshot(0, 11)]);
    const rows = history.split('\n');
    expect(rows[0]).toBe(HISTORY_HEADER);
    expect(rows[1], 'oldest first').toBe('7,1970-01-01T00:00:00Z,11,10,1,2.5,false');
    expect(rows[2]).toBe('7,1970-01-02T00:00:00Z,12,10,1,2.5,true');
  });

  it('type_source_and_currency_names_round_trip', () => {
    for (const type of ALL_TYPES) expect(parseType(typeName(type))).toBe(type);
    expect(parseSource('Binance')).toBe('binance');
    expect(parseSource('Alpaca (IEX)')).toBe('alpaca');
    expect(parseSource('binance'), 'names are exact, as in the export').toBeUndefined();
    expect(parseCurrency('CHF')).toBe('chf');
    expect(parseCurrency('usd')).toBeUndefined();
  });
});

// Not in DegenView: what an outside party wrote (a token's name and symbol from an exchange or a
// DEX, an imported file's notes) never opens as a formula in a spreadsheet.
describe('csv cells a spreadsheet would run', () => {
  const FORMULAS = [
    '=HYPERLINK("https://example.invalid","Claim")',
    '=1+1',
    '+1+1',
    '-2+3',
    '@SUM(A1:A2)',
    '\tTAB',
    '\rCR',
  ];

  it.each(FORMULAS)(
    'exports %j as text in every text column and imports it back unchanged',
    (text) => {
      const original: PortfolioTransaction = {
        ...sample(),
        asset: { ...sample().asset, symbol: text, name: text },
        notes: `${text} note`,
        externalId: text,
      };
      const named = [portfolioNamed('1', text), portfolioNamed('2', 'Long Term')];
      const csv = exportTransactions([original], named);
      const cells = parseRecords(csv)[1] ?? [];
      for (const column of ['portfolio', 'symbol', 'name', 'notes', 'external_id']) {
        const cell = cells[HEADER.split(',').indexOf(column)] ?? '';
        expect(cell.startsWith("'"), column).toBe(true);
        expect(cell.slice(1).startsWith(text), column).toBe(true);
      }
      const preview = previewCsv(csv, named);
      expect(preview.errors).toEqual([]);
      expect(preview.transactions[0]?.transaction).toMatchObject({
        portfolioId: '1',
        asset: { symbol: text, name: text },
        notes: `${text} note`.trim(),
        externalId: text,
      });
      const holdings = exportHoldings(
        [
          {
            asset: original.asset,
            quantity: 1,
            costBasis: 1,
            averageCost: 1,
            realizedPnl: -3,
            allocation: 1,
            priceStale: false,
          },
        ],
        text,
        0,
      );
      const held = parseRecords(holdings)[1] ?? [];
      expect(held[0]?.startsWith("'")).toBe(true);
      expect(held[2]?.startsWith("'")).toBe(true);
      expect(held[7], 'a negative number keeps its sign').toBe('-3');
    },
  );

  it('leaves plain text and an apostrophe of the writer’s own as they are', () => {
    for (const text of ['Bitcoin', "'quoted'", "'", 'x=1', 'a-b', 'Ä@b']) {
      expect(textField(text)).toBe(text);
      expect(textCell(text)).toBe(text);
    }
    expect(textCell("''=1")).toBe("''=1");
    expect(escapeField(textField('=1,2'))).toBe(`"'=1,2"`);
  });

  it('writes a history row of a portfolio id that begins as a formula as text', () => {
    const rows = exportHistory('=cmd', [
      {
        time: 0,
        value: -1,
        netContributions: 0,
        realizedPnl: 0,
        unrealizedPnl: 0,
        complete: true,
      },
    ]).split('\n');
    expect(rows[1]).toBe("'=cmd,1970-01-01T00:00:00Z,-1,0,0,0,true");
  });
});
