// Primitives every other protocol module builds on: providers, markets, timeframes, candles, ids.
// Shapes only. Parsing, normalising and identity rules live in @md/core.
// Ported from DegenView src/model/market/{source,instrument,kline,timeframe/mod}.rs (GPL-3.0-only).
import { z } from 'zod';

export {
  HIDDEN_CONTROL,
  HIDDEN_CONTROL_IN_LINES,
  hasHiddenControls,
  isPlainSymbol,
} from './text.ts';

/**
 * A market data provider, spelled as DegenView serialises `DataSource` (snake_case), so values
 * pass unchanged to and from the Pine engine. `dex_screener` markets are served by GeckoTerminal.
 */
export const SOURCE_IDS = [
  'binance',
  'coinbase',
  'okx',
  'kraken',
  'bybit',
  'gate',
  'mexc',
  'coin_gecko',
  'dex_screener',
  'binance_futures',
  'bybit_perp',
  'hyperliquid',
  'frankfurter',
  'alpaca',
  'polymarket',
  'kalshi',
  'coin_market_cap',
] as const;
export const SourceId = z.enum(SOURCE_IDS);
export type SourceId = z.infer<typeof SourceId>;

/** Name shown to the user. */
export const SOURCE_DISPLAY_NAMES: Readonly<Record<SourceId, string>> = {
  binance: 'Binance',
  coinbase: 'Coinbase',
  okx: 'OKX',
  kraken: 'Kraken',
  bybit: 'Bybit',
  gate: 'Gate.io',
  mexc: 'MEXC',
  coin_gecko: 'CoinGecko',
  dex_screener: 'DEXScreener',
  binance_futures: 'Binance Futures',
  bybit_perp: 'Bybit Perps',
  hyperliquid: 'Hyperliquid',
  frankfurter: 'Frankfurter',
  alpaca: 'Alpaca (IEX)',
  polymarket: 'Polymarket',
  kalshi: 'Kalshi',
  coin_market_cap: 'CoinMarketCap',
};

/** Upper-case provider prefix of the `SLUG:SYMBOL` text form (watchlist import/export, Pine tickers). */
export const SOURCE_SLUGS: Readonly<Record<SourceId, string>> = {
  binance: 'BINANCE',
  coinbase: 'COINBASE',
  okx: 'OKX',
  kraken: 'KRAKEN',
  bybit: 'BYBIT',
  gate: 'GATEIO',
  mexc: 'MEXC',
  coin_gecko: 'COINGECKO',
  dex_screener: 'DEXSCREENER',
  binance_futures: 'BINANCEF',
  bybit_perp: 'BYBITP',
  hyperliquid: 'HYPERLIQUID',
  frankfurter: 'FRANKFURTER',
  alpaca: 'ALPACA',
  polymarket: 'POLYMARKET',
  kalshi: 'KALSHI',
  coin_market_cap: 'CMC',
};

/**
 * One market on one provider (DegenView's `InstrumentId`). The symbol alone never identifies a
 * market: `BTCUSDT` on Binance and on Bybit are two markets. The canonical key (`SLUG:SYMBOL`,
 * built from the provider's API spelling) is computed by `@md/core/market`.
 */
export const MarketRef = z.object({
  source: SourceId,
  symbol: z.string().trim().min(1).max(200),
});
export type MarketRef = z.infer<typeof MarketRef>;

/**
 * A candle length in its canonical text: a count and a unit, `m` minutes (1–1440), `h` hours
 * (1–24), `D` days (1–365), `W` weeks (1–52), `M` months (1–11), or `1Y`. Any length is valid,
 * not only presets (`22m`, `3h`, `2D`). `60m` and `1h` are the same length; canonical text is
 * produced by `@md/core/market`, which also parses user input.
 */
export const TIMEFRAME_PATTERN =
  /^(?:(?:[1-9]\d{0,2}|1[0-3]\d\d|14[0-3]\d|1440)m|(?:[1-9]|1\d|2[0-4])h|(?:[1-9]\d?|[12]\d\d|3[0-5]\d|36[0-5])D|(?:[1-9]|[1-4]\d|5[0-2])W|(?:[1-9]|1[01])M|1Y)$/;
export const Timeframe = z.string().regex(TIMEFRAME_PATTERN, 'not a timeframe');
export type Timeframe = z.infer<typeof Timeframe>;

/** Milliseconds since the Unix epoch, UTC. */
export const EpochMs = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export type EpochMs = z.infer<typeof EpochMs>;

/**
 * Close time of a bar that has not closed yet. DegenView marks it `i64::MAX / 4`, which a
 * double cannot hold exactly, so the wire and the engine boundary use the largest safe integer.
 */
export const UNCONFIRMED_CLOSE_TIME = Number.MAX_SAFE_INTEGER;

/** One OHLCV candle (DegenView's `Kline`). Times are the bar's own open and close in ms. */
export const Candle = z.object({
  openTime: EpochMs,
  closeTime: EpochMs,
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  volume: z.number().min(0),
});
export type Candle = z.infer<typeof Candle>;

/**
 * The binary layout candles travel in between the server, the browser and the Pine engine: a
 * little-endian Float64Array of `BAR_STRIDE` values per bar, in this field order.
 */
export const BAR_FIELDS = [
  'openTime',
  'closeTime',
  'open',
  'high',
  'low',
  'close',
  'volume',
] as const satisfies readonly (keyof Candle)[];
export const BAR_STRIDE = BAR_FIELDS.length;

/** A colour as Pine packs it: `0xRRGGBBAA` in an unsigned 32-bit integer; alpha `0xFF` is opaque. */
export const PackedColor = z.number().int().min(0).max(0xffff_ffff);
export type PackedColor = z.infer<typeof PackedColor>;

/**
 * A Pine input value as persisted, DegenView's `StoredInput` (serde `tag = "kind", content =
 * "value"`, camelCase), so saved inputs pass unchanged to the engine.
 */
export const StoredInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('int'), value: z.number().int() }),
  z.object({ kind: z.literal('float'), value: z.number() }),
  z.object({ kind: z.literal('bool'), value: z.boolean() }),
  z.object({ kind: z.literal('string'), value: z.string() }),
  z.object({ kind: z.literal('color'), value: PackedColor }),
  z.object({ kind: z.literal('source'), value: z.string() }),
]);
export type StoredInput = z.infer<typeof StoredInput>;

/** A stored entity's id: opaque, assigned by the server. */
export const EntityId = z.string().min(1).max(64);
export type EntityId = z.infer<typeof EntityId>;

/** Optimistic-concurrency revision of a stored document; the server increments it on every write. */
export const Revision = z.number().int().min(0);
export type Revision = z.infer<typeof Revision>;
