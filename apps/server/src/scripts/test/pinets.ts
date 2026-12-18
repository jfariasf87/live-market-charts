// Runs a demo script straight on PineTS, the engine the app is moving to (docs/pine-ts.md), for
// the demos' tests. A copy of `packages/indicators/src/bundled/test/pinets.ts`: when the adapter
// gives a `PineEngine` on PineTS (PT-09), these tests move to it and both copies go.
import type { Candle } from '@md/protocol/base';
import { type Context, Indicator, type IPineInput, type Kline, PineTS } from 'pinets';
import { expect } from 'vitest';

/** One per-bar output of a PineTS run, as PineTS keeps it in `ctx.plots`. */
interface PineTsPlot {
  readonly title?: string;
  readonly _callsiteId?: string;
  readonly options?: { readonly style?: unknown };
  readonly data?: readonly { readonly value?: unknown }[];
}

/** What a script shows its user and saves on a chart: kept by any rewrite of it. */
export interface ScriptInterface {
  readonly title: string;
  readonly shorttitle: string;
  readonly overlay: boolean;
  /** In the settings dialog's order. Only the fields the script sets are present. */
  readonly inputs: readonly Record<string, unknown>[];
  /** Every series output as `<kind>:<title>`, sorted. */
  readonly outputs: readonly string[];
}

export interface PineTsRun {
  /** Each per-bar plot's values by title, one per bar, `null` where the plot has no value. */
  readonly plots: ReadonlyMap<string, readonly (number | null)[]>;
  readonly interface: ScriptInterface;
  /** The whole PineTS context, for drawings, alerts and the strategy. */
  readonly context: Context;
}

function klineOf(candle: Candle): Kline {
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

/** The protocol's kind of a PineTS output, from its call site (`#3`, `plotshape#0`) and style. */
function kindOf(plot: PineTsPlot): string | null {
  const site = plot._callsiteId ?? '';
  const callee = site.slice(0, site.indexOf('#'));
  if (callee === 'plotshape' || callee === 'plotchar') return 'marker';
  if (callee === 'plotarrow') return 'arrow';
  if (callee === 'plotcandle' || callee === 'plotbar') return 'candle';
  if (callee === 'bgcolor') return 'background';
  if (callee === 'barcolor') return 'bar_color';
  if (callee !== '' || !site.startsWith('#')) return null;
  if (plot.options?.style === 'hline') return 'hline';
  if (plot.options?.style === 'fill') return 'fill';
  return 'plot';
}

/** A plot's value as a number: a marker's `true`/`false` is 1/0, `na` and `NaN` are `null`. */
function numberOf(value: unknown): number | null {
  if (typeof value === 'boolean') return value ? 1 : 0;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const INPUT_FIELDS = ['group', 'options', 'minval', 'maxval', 'step'] as const;

/**
 * Runs `source` over `candles` on PineTS, with `inputs` overriding defaults by input id (the
 * variable's name). Throws what PineTS throws.
 */
export async function runOnPineTs(
  source: string,
  candles: readonly Candle[],
  inputs: Readonly<Record<string, unknown>> = {},
): Promise<PineTsRun> {
  const indicator = new Indicator(source, { ...inputs });
  const pine = new PineTS(candles.map(klineOf), 'BTCUSDT', '60');
  pine.setMaxLoops(100_000);
  const ctx = await pine.run(indicator);
  const plots = new Map<string, readonly (number | null)[]>();
  const outputs: string[] = [];
  for (const plot of Object.values(ctx.plots as Record<string, PineTsPlot>)) {
    const kind = kindOf(plot);
    if (kind === null) continue;
    const title = plot.title ?? '';
    outputs.push(`${kind}:${title}`);
    plots.set(
      title,
      (plot.data ?? []).map((point) => numberOf(point.value)),
    );
  }
  // A strategy's declaration is its configuration; an indicator's is `ctx.indicator`.
  const declared: { title?: unknown; shorttitle?: unknown; overlay?: unknown } =
    ctx.indicator ?? ctx.strategy?.config ?? {};
  return {
    plots,
    context: ctx,
    interface: {
      title: String(declared.title ?? ''),
      shorttitle: String(declared.shorttitle ?? ''),
      overlay: declared.overlay === true,
      inputs: indicator.getInputsMeta().map((input: IPineInput) => {
        const entry: Record<string, unknown> = {
          id: input.varId,
          type: input.type,
          default: input.defval,
          title: input.title,
        };
        for (const field of INPUT_FIELDS) {
          const value = input[field];
          if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
            continue;
          }
          entry[field] = value;
        }
        return entry;
      }),
      outputs: outputs.sort(),
    },
  };
}

/**
 * Whether `actual` is `expected` to within what PineTS keeps (docs/pine-ts.md §5). It rounds every
 * intermediate value to 10 decimals and the roundings add up along a calculation (a difference of
 * two EMAs near zero carries both of theirs), so the bound is relative for large values and 1e-8
 * for small ones: far below a formula mistake, which moves a value by 1e-4 or more.
 */
export function expectNear(actual: number | null, expected: number | null, what: string): void {
  if (expected === null || actual === null) {
    expect(actual, what).toBe(expected);
    return;
  }
  const bound = Math.max(1e-9 * Math.abs(expected), 1e-8);
  expect(Math.abs(actual - expected), `${what}: ${actual} against ${expected}`).toBeLessThanOrEqual(
    bound,
  );
}
