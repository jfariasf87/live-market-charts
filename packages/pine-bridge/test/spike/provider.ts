// The spike's market data for PineTS: an `IProvider` over the chart's candles, which the spike
// splices and extends as a live chart would, with each `request.security` series served from the
// corpus' synthetic walk of its symbol. A prototype of the adapter's virtual provider (PT-05),
// kept small: it answers exactly the calls PineTS 0.13.1 makes.
import type { Candle } from '@md/protocol/base';
import { CORPUS_START_MS, SyntheticSecurityData } from '@md/testkit/candles';
import type { IProvider, ISymbolInfo, Kline } from 'pinets';

/** The chart's ticker as the spike hands it to PineTS, and its exchange. */
export const SPIKE_TICKER = 'BTCUSDT';
const SPIKE_PREFIX = 'BINANCE';

/** One `getMarketData` call, as PineTS made it. */
export interface MarketDataCall {
  readonly tickerId: string;
  readonly timeframe: string;
  readonly limit: number | undefined;
  readonly sDate: number | undefined;
  readonly eDate: number | undefined;
  readonly returned: number;
}

/** `candle` in PineTS's `Kline` shape; the fields PineTS never reads are zero. */
function toKline(candle: Candle): Kline {
  return {
    openTime: candle.openTime,
    closeTime: candle.closeTime,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
    quoteAssetVolume: 0,
    numberOfTrades: 0,
    takerBuyBaseAssetVolume: 0,
    takerBuyQuoteAssetVolume: 0,
    ignore: 0,
  };
}

/** The symbol facts DegenView's chart runs read (`SymbolInfo` with its defaults), as PineTS's. */
function spikeSymbolInfo(ticker: string): ISymbolInfo {
  return {
    current_contract: '',
    description: ticker,
    isin: '',
    main_tickerid: `${SPIKE_PREFIX}:${ticker}`,
    prefix: SPIKE_PREFIX,
    root: ticker,
    ticker,
    tickerid: `${SPIKE_PREFIX}:${ticker}`,
    type: 'crypto',
    basecurrency: '',
    country: '',
    currency: 'USD',
    timezone: 'Etc/UTC',
    employees: Number.NaN,
    industry: '',
    sector: '',
    shareholders: Number.NaN,
    shares_outstanding_float: Number.NaN,
    shares_outstanding_total: Number.NaN,
    expiration_date: Number.NaN,
    session: '24x7',
    volumetype: 'base',
    mincontract: 0,
    minmove: 1,
    mintick: 0.01,
    pointvalue: 1,
    pricescale: 100,
    recommendations_buy: Number.NaN,
    recommendations_buy_strong: Number.NaN,
    recommendations_date: Number.NaN,
    recommendations_hold: Number.NaN,
    recommendations_sell: Number.NaN,
    recommendations_sell_strong: Number.NaN,
    recommendations_total: Number.NaN,
    target_price_average: Number.NaN,
    target_price_date: Number.NaN,
    target_price_estimates: Number.NaN,
    target_price_high: Number.NaN,
    target_price_low: Number.NaN,
    target_price_median: Number.NaN,
  };
}

/** A PineTS timeframe string's bar length in seconds (minutes, `D`, `W`, `M` of 30 days). */
function intervalSeconds(timeframe: string): number {
  const match = /^(\d*)([a-zA-Z]?)$/.exec(timeframe.trim());
  if (match === null) return Number.NaN;
  const count = match[1] === '' ? 1 : Number(match[1]);
  switch (match[2]) {
    case '':
      return count * 60;
    case 'S':
    case 's':
      return count;
    case 'h':
    case 'H':
      return count * 3600;
    case 'D':
    case 'd':
      return count * 86_400;
    case 'W':
    case 'w':
      return count * 604_800;
    case 'M':
      return count * 30 * 86_400;
    case 'm':
      return match[1] === '' ? 30 * 86_400 : count * 60;
    default:
      return Number.NaN;
  }
}

/** The candles in `[sDate, eDate]` by open time, the newest `limit` of them. */
function window(
  bars: readonly Candle[],
  limit: number | undefined,
  sDate: number | undefined,
  eDate: number | undefined,
): Candle[] {
  let picked = bars.filter(
    (bar) =>
      (sDate === undefined || bar.openTime >= sDate) &&
      (eDate === undefined || bar.openTime <= eDate),
  );
  if (limit !== undefined && limit > 0 && picked.length > limit) {
    picked = picked.slice(picked.length - limit);
  }
  return picked;
}

/**
 * The spike's provider: the chart's own series (ticker `SPIKE_TICKER` at `timeframe`) is `bars`,
 * which the spike edits in place; any other series is the symbol's synthetic walk over the chart's
 * range. Every call is logged, so the spike can report what PineTS asked for.
 */
export class SpikeProvider implements IProvider {
  readonly bars: Candle[];
  readonly timeframe: string;
  readonly calls: MarketDataCall[] = [];
  readonly #security: SyntheticSecurityData;

  constructor(bars: Candle[], timeframe: string) {
    this.bars = bars;
    this.timeframe = timeframe;
    const first = bars[0]?.openTime ?? CORPUS_START_MS;
    this.#security = new SyntheticSecurityData(first, bars.at(-1)?.openTime ?? first);
  }

  async getMarketData(
    tickerId: string,
    timeframe: string,
    limit?: number,
    sDate?: number,
    eDate?: number,
  ): Promise<Kline[]> {
    const own = tickerId === SPIKE_TICKER && timeframe === this.timeframe;
    const series = own
      ? this.bars
      : (this.#security.klines({ symbol: tickerId, interval: intervalSeconds(timeframe) }) ?? []);
    const picked = window(series, limit, sDate, eDate).map(toKline);
    this.calls.push({ tickerId, timeframe, limit, sDate, eDate, returned: picked.length });
    return picked;
  }

  async getSymbolInfo(tickerId: string): Promise<ISymbolInfo> {
    return spikeSymbolInfo(
      tickerId.includes(':') ? (tickerId.split(':')[1] ?? tickerId) : tickerId,
    );
  }

  configure(): void {}
}
