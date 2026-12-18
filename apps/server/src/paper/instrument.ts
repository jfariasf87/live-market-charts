// Ported from DegenView src/model/paper/mod.rs (`PaperInstrument::chart`) (GPL-3.0-only).
// Which markets paper trading takes, and the rules orders on them follow. Ticks, minimum sizes and
// the asset class are core's `createChartInstrument`; the quote currency is read from the pair the
// exchange spells out, so a euro pair is never traded as if it were priced in dollars.
import { displaySymbol, quoteAsset } from '@md/core/market/instrument';
import { createChartInstrument } from '@md/core/paper/types';
import type { MarketRef } from '@md/protocol/base';
import type { PaperCurrency, PaperInstrument } from '@md/protocol/paper';

/** The quote assets an account's currency can settle (`PaperCurrency`), by ticker. */
const QUOTE_CURRENCIES: Readonly<Record<string, PaperCurrency>> = {
  USD: 'usd',
  USDT: 'usdt',
  USDC: 'usdc',
  EUR: 'eur',
  GBP: 'gbp',
  JPY: 'jpy',
};

/**
 * The instrument an order on `market` trades, or `undefined` when paper trading cannot take it: a
 * CoinMarketCap index has no market to trade, and a pair quoted in an asset no account is kept in
 * (`ETHBTC`, `BTCTRY`) has no currency to settle in. A market whose symbol names no pair (a stock,
 * a prediction market, an aggregator's coin) is priced in dollars, as DegenView prices it.
 */
export function paperInstrument(market: MarketRef): PaperInstrument | undefined {
  if (market.source === 'coin_market_cap') return undefined;
  const instrument = createChartInstrument(
    market.symbol,
    displaySymbol(market.source, market.symbol),
    market.source,
  );
  const quote = quoteAsset(market.source, market.symbol);
  if (quote === undefined) return instrument;
  const currency = QUOTE_CURRENCIES[quote];
  return currency === undefined ? undefined : { ...instrument, quoteCurrency: currency };
}
