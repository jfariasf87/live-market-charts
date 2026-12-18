// Ported from DegenView src/model/portfolio/mod.rs (GPL-3.0-only).
import {
  type PortfolioAsset,
  type PortfolioHolding,
  ValuationSnapshot,
} from '@md/protocol/portfolio';
import { describe, expect, it } from 'vitest';
import {
  assetDisplayTicker,
  currencyDisplayName,
  currencyFromQuoteSymbol,
  currencyGlyph,
  embeddedAssetName,
  fromProtocolValuationSnapshot,
  holdingDayChangePercent,
  holdingPnlPercent,
  holdingTotalPnl,
  isDuplicateName,
  isValidName,
  MAX_NAME_LENGTH,
  normalizeName,
  portfolioErrorMessage,
  toProtocolValuationSnapshot,
  transactionAddsQuantity,
  transactionRemovesQuantity,
  uniqueCopyName,
} from './index.ts';

describe('portfolio types (DegenView mod.rs)', () => {
  it('copies_get_a_free_name_that_fits', () => {
    expect(uniqueCopyName('Main', ['Main'])).toBe('Main Copy');
    expect(uniqueCopyName('Main', ['Main', 'main copy'])).toBe('Main Copy 2');
    expect(uniqueCopyName('Main', ['Main', 'Main Copy', 'Main Copy 2'])).toBe('Main Copy 3');

    const long = 'x'.repeat(MAX_NAME_LENGTH);
    const copy = uniqueCopyName(long, [long]);
    expect(Array.from(copy).length).toBe(MAX_NAME_LENGTH);
    expect(copy.endsWith(' Copy')).toBe(true);

    const second = uniqueCopyName(long, [long, copy]);
    expect(Array.from(second).length).toBeLessThanOrEqual(MAX_NAME_LENGTH);
    expect(second.endsWith(' Copy 2')).toBe(true);
  });

  it('currency_quote_symbol_mapping', () => {
    expect(currencyFromQuoteSymbol('USDT')).toBe('usd');
    expect(currencyFromQuoteSymbol('usdc')).toBe('usd');
    expect(currencyFromQuoteSymbol('EUR')).toBe('eur');
    expect(currencyFromQuoteSymbol('TRY')).toBe('usd');
    expect(currencyFromQuoteSymbol(undefined)).toBe('usd');
  });

  it('transaction_kinds_partition_quantity', () => {
    expect(transactionAddsQuantity('buy')).toBe(true);
    expect(transactionAddsQuantity('airdrop')).toBe(true);
    expect(transactionAddsQuantity('adjustment')).toBe(false);
    expect(transactionRemovesQuantity('sell')).toBe(true);
    expect(transactionRemovesQuantity('interest')).toBe(false);
  });

  it('asset_display_ticker_and_embedded_name', () => {
    const asset = (symbol: string): PortfolioAsset => ({
      market: { source: 'alpaca', symbol: 'aapl' },
      symbol,
      name: '',
      quoteCurrency: 'usd',
    });
    expect(assetDisplayTicker(asset('BTC/USDT'))).toBe('BTC');
    expect(assetDisplayTicker(asset('AAPL — Apple Inc.'))).toBe('AAPL');
    expect(embeddedAssetName(asset('AAPL — Apple Inc.'))).toBe('Apple Inc.');
    expect(embeddedAssetName(asset('BTCUSDT'))).toBeUndefined();
  });

  it('holding_computed_metrics', () => {
    const holding: PortfolioHolding = {
      asset: {
        market: { source: 'binance', symbol: 'btc' },
        symbol: 'BTC',
        name: 'Bitcoin',
        quoteCurrency: 'usd',
      },
      quantity: 1.0,
      costBasis: 1_000.0,
      averageCost: 1_000.0,
      realizedPnl: 50.0,
      price: 1_200.0,
      previousDayPrice: 1_000.0,
      value: 1_200.0,
      unrealizedPnl: 200.0,
      allocation: 0.5,
      priceStale: false,
    };
    expect(holdingTotalPnl(holding)).toBe(250.0);
    expect(holdingPnlPercent(holding)).toBe(0.2);
    expect(holdingDayChangePercent(holding)).toBe(0.2);
  });

  it('name_rules', () => {
    expect(normalizeName('  My Portfolio ')).toBe('My Portfolio');
    expect(isValidName('  x ')).toBe(true);
    expect(isValidName('   ')).toBe(false);
    expect(isDuplicateName('MY PORTFOLIO', ['my portfolio'])).toBe(true);
    expect(isDuplicateName('  ', ['anything'])).toBe(false);
  });
});

describe('portfolio types protocol conversions and helpers', () => {
  it('a valuation snapshot keeps its portfolio inside the ledger and drops it on the wire', () => {
    const protoSnap = ValuationSnapshot.parse({
      time: 86_400_000,
      value: 32_500,
      netContributions: 30_010,
      realizedPnl: 0,
      unrealizedPnl: 2_490,
      complete: true,
    });
    const internalSnap = fromProtocolValuationSnapshot('pf_1', protoSnap);
    expect(internalSnap.portfolioId).toBe('pf_1');
    expect(ValuationSnapshot.strict().parse(toProtocolValuationSnapshot(internalSnap))).toEqual(
      protoSnap,
    );
  });

  it('exposes glyphs, display names and user-facing error messages', () => {
    expect(currencyGlyph('usd')).toBe('$');
    expect(currencyGlyph('eur')).toBe('€');
    expect(currencyGlyph('gbp')).toBe('£');
    expect(currencyGlyph('jpy')).toBe('¥');
    expect(currencyGlyph('chf')).toBe('Fr');
    expect(currencyGlyph('btc')).toBe('₿');
    expect(currencyDisplayName('chf')).toBe('Swiss Franc');
    expect(portfolioErrorMessage({ kind: 'unsupported_currency', from: 'eur', to: 'usd' })).toBe(
      'Historical conversion from Euro to US Dollar is unavailable.',
    );
    expect(portfolioErrorMessage({ kind: 'insufficient_holdings', available: 0.5 })).toBe(
      'Insufficient holdings at that date (available: 0.5).',
    );
  });

  it('writes the available quantity as Rust does, never in exponent form', () => {
    // What `format!("{available}")` prints for each.
    const message = (available: number) =>
      portfolioErrorMessage({ kind: 'insufficient_holdings', available });
    expect(message(5e-8)).toBe('Insufficient holdings at that date (available: 0.00000005).');
    expect(message(1.5e-7)).toBe('Insufficient holdings at that date (available: 0.00000015).');
    expect(message(0.30000000000000004)).toBe(
      'Insufficient holdings at that date (available: 0.30000000000000004).',
    );
    expect(message(1)).toBe('Insufficient holdings at that date (available: 1).');
    expect(message(1.2345e21)).toBe(
      'Insufficient holdings at that date (available: 1234500000000000000000).',
    );
  });
});
