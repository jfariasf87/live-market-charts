// Ported from DegenView src/pine/compiler/program.rs (`SymbolInfo`, `ChartTheme`),
// src/model/chart/kind.rs (`ChartKind`) and src/ui/chart/card/body.rs (`symbol_info`)
// (GPL-3.0-only).
// What a script reads about the market and the chart it runs on.
import { z } from 'zod';
import { PackedColor, SOURCE_SLUGS } from '../base/index.ts';

/**
 * `ChartKind`: what `chart.is_*` reports. Every standard chart type (candles, bars, line, …) is
 * `standard`, since scripts see the real OHLC however it is drawn; the price-based types feed the
 * script their own constructed bars.
 */
export const CHART_KINDS = [
  'standard',
  'heikin_ashi',
  'renko',
  'kagi',
  'line_break',
  'point_and_figure',
  'range',
] as const;
export const ChartKind = z.enum(CHART_KINDS);
export type ChartKind = z.infer<typeof ChartKind>;

/**
 * `syminfo.type` as DegenView sets it: `stock` for Alpaca markets, `crypto` for every other
 * provider. The engine reads `stock` as New York's 09:30–16:00 session in `America/New_York` and
 * anything else as a 24x7 session in UTC (`MarketSessions::for_kind`).
 */
export const SYMBOL_KINDS = ['crypto', 'stock'] as const;
export const SymbolKind = z.enum(SYMBOL_KINDS);
export type SymbolKind = z.infer<typeof SymbolKind>;

const SLUGS: ReadonlySet<string> = new Set(Object.values(SOURCE_SLUGS));

/**
 * The market facts a script reads through `syminfo.*` and `chart.is_*` (`SymbolInfo`). The engine
 * derives the rest itself: `syminfo.timezone` and `syminfo.session` from `kind`,
 * `syminfo.prefix` from `tickerId`, and the timeframe from the bars (or a feed's `barSeconds`).
 * `syminfo.mintick` is the engine's default 0.01: DegenView's chart runs supply none.
 */
export const SymbolInfo = z
  .object({
    /** `SymbolInfo::ticker`: the provider's symbol, `BTCUSDT` (`syminfo.ticker` and `.root`). */
    ticker: z.string().min(1).max(200),
    /** `SymbolInfo::ticker_id`: `SLUG:ticker`, `BINANCE:BTCUSDT` (`syminfo.tickerid`). */
    tickerId: z.string().min(3).max(220),
    /** `SymbolInfo::currency`: the quote currency (`syminfo.currency`); DegenView passes `USD`. */
    currency: z.string().min(1).max(16),
    /** `SymbolInfo::kind` (`syminfo.type`). */
    kind: SymbolKind,
    /** `SymbolInfo::base_currency`: `BTC` of `BTCUSDT`; `null` when the market is not a pair. */
    baseCurrency: z.string().min(1).max(16).nullable(),
    /** `SymbolInfo::chart`: how the chart the script runs on is drawn. */
    chart: ChartKind,
  })
  .superRefine((symbol, ctx) => {
    const colon = symbol.tickerId.indexOf(':');
    const slug = symbol.tickerId.slice(0, colon);
    if (colon < 0 || !SLUGS.has(slug) || symbol.tickerId.slice(colon + 1) !== symbol.ticker) {
      ctx.addIssue({
        code: 'custom',
        path: ['tickerId'],
        message: 'tickerId must be a provider slug, a colon and the ticker',
      });
    }
  });
export type SymbolInfo = z.infer<typeof SymbolInfo>;

/** The chart's colours a script reads as `chart.fg_color` and `chart.bg_color` (`ChartTheme`). */
export const ChartTheme = z.object({
  /** `ChartTheme::foreground`. */
  foreground: PackedColor,
  /** `ChartTheme::background`. */
  background: PackedColor,
});
export type ChartTheme = z.infer<typeof ChartTheme>;

/** `ChartTheme::DARK`, the engine's default (and what a run with no chart, an alert's, uses). */
export const CHART_THEME_DARK: ChartTheme = { foreground: 0xd1d4dcff, background: 0x131722ff };

/** `ChartTheme::LIGHT`. */
export const CHART_THEME_LIGHT: ChartTheme = { foreground: 0x131722ff, background: 0xffffffff };
