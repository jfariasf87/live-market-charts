// What the chart page shows, read from its link: the market, the timeframe, the chart type and the
// price scale, as `/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles`. Until the
// symbol picker (W-03) chooses markets the link is the only way to name one; without one the page
// opens Bitcoin on Binance. The timeframe and the type default to the person's settings, and the
// page writes them into the link, so a reload or a shared link opens the same chart.
import { parseTimeframe } from '@md/core/market/timeframe';
import { MarketRef, type Timeframe } from '@md/protocol/base';
import { ChartType, PriceScaleMode, V1_CHART_TYPES } from '@md/protocol/layout';

/** The market a link without one opens. */
export const DEFAULT_MARKET: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };

/** A chart type this version draws. */
export type V1ChartType = (typeof V1_CHART_TYPES)[number];

/** One chart, as its link names it. */
export interface ChartRequest {
  readonly market: MarketRef;
  readonly timeframe: Timeframe;
  readonly chartType: V1ChartType;
  readonly scaleMode: PriceScaleMode;
}

/** What a link leaves out takes these: the person's settings. */
export interface ChartDefaults {
  readonly timeframe: Timeframe;
  readonly chartType: ChartType;
}

/** A link read: the chart it names, or none when it names a market wrongly. */
export type ChartLink =
  | { readonly ok: true; readonly request: ChartRequest }
  | { readonly ok: false };

/** Whether `type` is one this version draws. */
export function isV1ChartType(type: ChartType): type is V1ChartType {
  return (V1_CHART_TYPES as readonly ChartType[]).includes(type);
}

/** The chart type a default setting opens with: a type not drawn yet opens as candles. */
function drawnType(type: ChartType): V1ChartType {
  return isV1ChartType(type) ? type : 'candles';
}

/**
 * The chart `search` names. A market must be named whole (a source the app knows and a symbol);
 * naming none opens `DEFAULT_MARKET`. A timeframe, type or scale that cannot be read takes its
 * default, as one left out does.
 */
export function readChartLink(search: URLSearchParams, defaults: ChartDefaults): ChartLink {
  const source = search.get('source');
  const symbol = search.get('symbol');
  let market = DEFAULT_MARKET;
  if (source !== null || symbol !== null) {
    const named = MarketRef.safeParse({ source, symbol });
    if (!named.success) return { ok: false };
    market = named.data;
  }
  const timeframe = parseTimeframe(search.get('timeframe') ?? '');
  const type = ChartType.safeParse(search.get('type'));
  const scale = PriceScaleMode.safeParse(search.get('scale'));
  return {
    ok: true,
    request: {
      market,
      timeframe: timeframe.ok ? timeframe.value : defaults.timeframe,
      chartType: type.success ? drawnType(type.data) : drawnType(defaults.chartType),
      scaleMode: scale.success ? scale.data : 'regular',
    },
  };
}

/**
 * The link's query for `request`, in one spelling: the market, the timeframe and the type always
 * (their defaults are the person's, which another reader may not share), the scale unless it is
 * Regular.
 */
export function chartSearch(request: ChartRequest): string {
  const search = new URLSearchParams({
    source: request.market.source,
    symbol: request.market.symbol,
    timeframe: request.timeframe,
    type: request.chartType,
  });
  if (request.scaleMode !== 'regular') search.set('scale', request.scaleMode);
  return search.toString();
}
