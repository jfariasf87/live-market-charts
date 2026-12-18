// Ported from DegenView src/service/net/ws.rs (`Session`, `Keepalive`, `Frame`, `Health`) and the
// sessions and parsers of src/service/market/live/*.rs and src/service/watchlist_quotes/
// quote_stream/*.rs (GPL-3.0-only).
// How a provider's WebSocket is spoken: what one connection opens, sends and reads. The stream
// manager (D-11) owns the sockets, the reconnects and the health checks; a spec only describes.
import type { Candle, Timeframe } from '@md/protocol/base';
import type { SourceQuote } from './quote.ts';

/** One message of a socket: text, or binary (MEXC speaks Protocol Buffers only). */
export type StreamFrame = string | Uint8Array;

/** A reply to an exchange subscription command. */
export type StreamControl =
  | { readonly kind: 'ack' }
  | {
      readonly kind: 'error';
      readonly id: number;
      readonly code: number;
      readonly message: string;
    };

/**
 * How a quiet socket is probed (DegenView's `Keepalive`). A probe goes out once the socket has
 * been quiet for `PING_AFTER_QUIET_MS`, and an answer must come within `PONG_TIMEOUT_MS`.
 *
 * - `protocol-ping`: a WebSocket ping frame, answered by a pong frame (`Keepalive::Frame`: Binance,
 *   Coinbase, Kraken, Gate.io).
 * - `text`: a text message answered by a text message, for servers with a heartbeat of their own
 *   (`Keepalive::Text`): OKX `ping`/`pong`, Bybit `{"op":"ping"}`, MEXC `{"method":"PING"}`. An
 *   answer is a message that begins with `pongPrefix` (Bybit's carries its connection id after a
 *   fixed start); it is not data, so it reaches no parser and does not count as data.
 * - `none`: no probe; only `maxSilenceMs` tells a dead socket (a feed whose server sends data or
 *   heartbeats often enough on its own, such as a fixture).
 */
export type Keepalive =
  | { readonly kind: 'none' }
  | { readonly kind: 'protocol-ping' }
  | { readonly kind: 'text'; readonly frame: string; readonly pongPrefix: string };

/** How long a socket may be quiet before a keepalive probe goes out (`ws::PING_AFTER`). */
export const PING_AFTER_QUIET_MS = 15_000;
/** How long a probe may go unanswered before the socket is taken for dead (`ws::PONG_TIMEOUT`). */
export const PONG_TIMEOUT_MS = 10_000;

/**
 * One kind of feed on one provider's socket (DegenView's `net::ws::Session` plus the parser that
 * goes with it). `Sub` names one topic; `Msg` is what a data message becomes.
 */
export interface StreamSpec<Sub, Msg> {
  /** The address one connection opens for `subs`. Some providers put topics in the URL. */
  url(subs: readonly Sub[]): string;
  /**
   * Optional HTTP headers sent with the WebSocket upgrade handshake (for example Kalshi's signed
   * `KALSHI-ACCESS-*` headers, generated fresh on every connect and reconnect).
   */
  headers?(): Readonly<Record<string, string>>;
  /**
   * The most topics one connection carries (MEXC 30); the stream manager opens as many
   * connections as the topics need (`mexc::sessions`).
   */
  readonly maxTopicsPerConnection: number;
  /**
   * Sent in order, one message each, after every connect and reconnect; empty for a feed that
   * subscribes through its URL. Bybit, Gate.io and MEXC get one request per topic, since a request
   * naming a market they do not list is refused whole.
   */
  subscribeFrames(subs: readonly Sub[]): StreamFrame[];
  /**
   * Sent to drop topics from an open connection. Absent: the connection is reopened with the
   * topics that remain, as DegenView reopens a feed whose topics changed (`LiveFeed::signature`).
   */
  unsubscribeFrames?(subs: readonly Sub[]): StreamFrame[];
  /** Minimum time between outgoing frames on one connection, in milliseconds. */
  readonly minFrameIntervalMs?: number;
  /** Finds the topic a message belongs to so the pool can discard late messages after removal. */
  topicOf?(message: Msg): Sub;
  readonly keepalive: Keepalive;
  /**
   * The longest the socket may go without a data message before it is reconnected
   * (`max_data_silence`): Coinbase 15 s, Kraken 30 s, Binance 60 s, OKX 120 s, and 600 s for
   * Bybit, Gate.io and MEXC, whose thin markets are quiet for minutes.
   */
  readonly maxSilenceMs: number;
  /**
   * The data one message carries; none for a subscription answer, a refusal, a heartbeat or
   * anything unreadable. Specs can report subscription answers separately through `onControl`.
   */
  parse(frame: StreamFrame, onControl?: (control: StreamControl) => void): Msg[];
}

/**
 * One market's candles of one base timeframe, a timeframe from the provider's `natives`: one topic
 * of DegenView's kline sessions (`btcusdt@kline_1m`, `kline.1.BTCUSDT`, `candle1m` of `BTC-USDT`).
 */
export interface CandleSubscription {
  /** The provider's own spelling (`MarketRef.symbol`). */
  readonly symbol: string;
  readonly base: Timeframe;
}

/** One market's ticker: one product of DegenView's `QuoteSocket` (`tickers.BTCUSDT`). */
export interface QuoteSubscription {
  readonly symbol: string;
}

/**
 * A kline as the socket sent it (the `(symbol, Kline)` DegenView's parsers hand the inbox): the
 * running state of the bar that opens at `candle.openTime`, resent until it closes (so folding
 * replaces, never adds), then its last state. `symbol` and `base` are spelled as the subscription
 * that asked for it, so the stream manager can route it. `candle.closeTime` is the bar's real last
 * millisecond, also while it forms.
 */
export interface StreamKline {
  readonly symbol: string;
  readonly base: Timeframe;
  readonly candle: Candle;
}

/** A ticker update (DegenView's `StreamTick`), `symbol` spelled as subscribed. */
export interface StreamQuote {
  readonly symbol: string;
  readonly quote: SourceQuote;
}
