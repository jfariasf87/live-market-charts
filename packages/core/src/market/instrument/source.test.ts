// Ported from DegenView src/model/market/source.rs (GPL-3.0-only).
import type { SourceId } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import { baseAsset, displaySymbol, providesVolume, quoteAsset } from './source.ts';

describe('market/instrument/source', () => {
  it('a_pair_the_exchange_spells_out_has_a_quote_and_nothing_else_does', () => {
    expect(quoteAsset('coinbase', 'ADA-EUR')).toBe('EUR');
    expect(quoteAsset('okx', 'sol-usdt')).toBe('USDT');
    expect(quoteAsset('kraken', 'eth/eur')).toBe('EUR');
    expect(quoteAsset('gate', 'sol_usdt')).toBe('USDT');
    expect(quoteAsset('gate', 'SOLUSDT')).toBeUndefined();
    expect(quoteAsset('kraken', 'ETHEUR')).toBeUndefined();
    // A perpetual swap's id has three parts: not a spot pair.
    expect(quoteAsset('okx', 'BTC-USDT-SWAP')).toBeUndefined();
    expect(quoteAsset('binance', 'adaeur')).toBe('EUR');
    expect(quoteAsset('bybit', 'adaeur')).toBe('EUR');
    expect(quoteAsset('mexc', 'adausdc')).toBe('USDC');
    expect(quoteAsset('mexc', 'BTCUSD1')).toBe('USD1');
    expect(quoteAsset('mexc', 'SUSDT')).toBe('USDT');
    expect(quoteAsset('mexc', 'WBTC')).toBeUndefined();
    expect(quoteAsset('bybit', 'SOL')).toBeUndefined();
    expect(quoteAsset('binance', 'SOL')).toBeUndefined();
    expect(quoteAsset('coinbase', 'BTC')).toBeUndefined();
    expect(quoteAsset('alpaca', 'BRK-B')).toBeUndefined();
    expect(quoteAsset('kalshi', 'KXFED-23DEC')).toBeUndefined();
  });

  it('markets_are_named_as_their_exchange_names_them', () => {
    expect(displaySymbol('binance', 'btcusdt')).toBe('BTCUSDT');
    expect(displaySymbol('bybit', 'btcusdt')).toBe('BTCUSDT');
    expect(displaySymbol('binance', 'BTC')).toBe('BTC');
    expect(displaySymbol('coinbase', 'btc-usd')).toBe('BTC-USD');
    expect(displaySymbol('okx', 'btc-usdt')).toBe('BTC-USDT');
    expect(displaySymbol('kraken', 'btc/usd')).toBe('BTC/USD');
    expect(displaySymbol('gate', 'btc_usdt')).toBe('BTC_USDT');
    expect(displaySymbol('mexc', 'btcusdt')).toBe('BTCUSDT');
    expect(displaySymbol('alpaca', ' aapl ')).toBe('AAPL');
    // A DEX pair address is an id, not a name: it is left alone.
    expect(displaySymbol('dex_screener', '0xAbC')).toBe('0xAbC');
  });

  it('the_base_asset_comes_out_of_any_spelling_of_a_market', () => {
    const base = (source: SourceId, symbol: string) => baseAsset(source, symbol);
    expect(base('binance', 'BTCUSDT')).toBe('BTC');
    expect(base('binance', 'BTCFDUSD')).toBe('BTC');
    expect(base('bybit', 'ethusdc')).toBe('ETH');
    expect(base('bybit', 'WBTC')).toBe('WBTC');
    expect(base('binance', 'ETHBTC')).toBe('ETH');
    expect(base('binance', 'BTC')).toBe('BTC');
    expect(base('binance', 'WBTC')).toBe('WBTC');
    expect(base('binance', 'BTC/USDT')).toBe('BTC');
    expect(base('coinbase', 'btc-usd')).toBe('BTC');
    expect(base('okx', 'eth-usdt')).toBe('ETH');
    expect(base('kraken', 'sol/usd')).toBe('SOL');
    expect(base('gate', 'eth_usdt')).toBe('ETH');
    expect(base('mexc', 'solusdt')).toBe('SOL');
    expect(base('mexc', 'BTCUSD1')).toBe('BTC');
    expect(base('mexc', 'susdt')).toBe('S');
    expect(base('mexc', 'WBTC')).toBe('WBTC');
    expect(base('gate', 'BTC3L_USDT')).toBe('BTC3L');
    expect(base('alpaca', 'AAPL — Apple Inc.')).toBe('AAPL');
    expect(base('dex_screener', 'PEPE/WETH')).toBe('PEPE');
  });

  it('only_sources_with_per_candle_turnover_provide_volume', () => {
    expect(providesVolume('binance')).toBe(true);
    expect(providesVolume('alpaca')).toBe(true);
    expect(providesVolume('okx')).toBe(true);
    expect(providesVolume('kraken')).toBe(true);
    expect(providesVolume('bybit')).toBe(true);
    expect(providesVolume('gate')).toBe(true);
    expect(providesVolume('mexc')).toBe(true);
    expect(providesVolume('coin_gecko')).toBe(false);
    expect(providesVolume('polymarket')).toBe(false);
    expect(providesVolume('coin_market_cap')).toBe(false);
  });
});
