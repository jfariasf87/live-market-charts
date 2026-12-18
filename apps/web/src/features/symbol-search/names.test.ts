// Ported from DegenView src/ui/chart/symbol_picker/list.rs and tests.rs
// (`a_long_event_title_is_cut_in_the_footer_hint`) (GPL-3.0-only).
// How rows and the footer name a market, and what the picker searches for on a chart.
import { describe, expect, it } from 'vitest';
import { marketLabel, pickerQuery, subtitle, titleCase } from './names.ts';
import { hit, pair } from './testing.tsx';

describe('names', () => {
  it('a_row_names_the_pair_the_company_or_the_coin', () => {
    expect(subtitle(pair('binance', 'BTCUSDT', 'BTC', 'USDT'))).toBe('BTC / USDT');
    expect(subtitle(hit('alpaca', 'AAPL — Apple Inc.', 'AAPL'))).toBe('Apple Inc.');
    expect(subtitle(hit('coin_gecko', 'WBTC', 'wrapped-bitcoin'))).toBe('Wrapped Bitcoin');
    expect(subtitle(hit('binance', 'BTC', 'BTC'))).toBe('');
  });

  it('a_long_event_title_is_cut_in_the_footer_hint', () => {
    // DegenView cuts a prediction event's title; this app has none, so a long name stands in.
    const long = pair(
      'dex_screener',
      'WILL/THE-FEDERAL-RESERVE-CUT-RATES',
      'WILL',
      'THE-FEDERAL-RESERVE-CUT-RATES',
    );
    expect(marketLabel(long)).toBe('DEXScreener · WILL/THE-FEDERAL-RESERVE-CU…');
    expect(marketLabel(pair('binance', 'BTCUSDT', 'BTC', 'USDT'))).toBe('Binance · BTCUSDT');
  });

  it('title-cases a coin id word by word', () => {
    expect(titleCase('wrapped--bitcoin')).toBe('Wrapped Bitcoin');
    expect(titleCase('éther')).toBe('Éther');
  });

  it('searches for the chart’s market as its exchange names it, and for no DEX address', () => {
    expect(pickerQuery({ source: 'binance', symbol: 'btcusdt' })).toBe('BTCUSDT');
    expect(pickerQuery({ source: 'coinbase', symbol: 'eth-usd' })).toBe('ETH-USD');
    expect(pickerQuery({ source: 'coin_gecko', symbol: 'bitcoin' })).toBe('BITCOIN');
    expect(pickerQuery({ source: 'dex_screener', symbol: 'eth_0xabc' })).toBe('');
  });
});
