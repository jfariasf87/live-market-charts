// Runs a Pine strategy over the active chart's market and timeframe using `GET /market/candles`
// and the page's Pine engine (`createFeed`, `createInstance`, `run`, `dropInstance`, `dropFeed`).
// Nothing here talks to PineTS directly.
import { isLineChartSource, isSyntheticChartType } from '@md/core/chart/kind';
import { PineOutputStore } from '@md/pine-bridge/output-store';
import type { MarketRef, Timeframe } from '@md/protocol/base';
import type { ChartType } from '@md/protocol/layout';
import type { Diagnostic, StrategyReport } from '@md/protocol/pine';
import { API_ROUTES } from '@md/protocol/rest';
import type { ApiClient } from '../../api/client.ts';
import type { ResolvedTheme } from '../../app/theme.ts';
import { en, type Messages } from '../../i18n/en.ts';
import { barBlock } from '../chart/bars.ts';
import { constructedBars } from '../pine-runtime/bars.ts';
import type { RuntimeEngine } from '../pine-runtime/engine.ts';
import { chartThemeOf, sourceBarSeconds, symbolInfo } from '../pine-runtime/rules.ts';
import { classifyCandlesError, classifyRunFailure, type PineEditorError } from './errors.ts';

/** How many newest bars to fetch from `GET /market/candles` for a strategy report run. */
export const STRATEGY_BAR_LIMIT = 500;

let runCounter = 0;

export interface StrategyRunInput {
  readonly api: ApiClient;
  readonly engine: RuntimeEngine;
  readonly source: string;
  readonly market: MarketRef;
  readonly timeframe: Timeframe;
  readonly chartType: ChartType;
  readonly theme: ResolvedTheme;
  readonly nowMs: number;
  readonly signal?: AbortSignal;
  readonly messages?: Messages;
}

export type StrategyRunOutcome =
  | {
      readonly kind: 'ok';
      readonly report: StrategyReport;
      readonly bars: number;
      readonly error: Diagnostic | null;
    }
  | {
      readonly kind: 'no_report';
      readonly bars: number;
      readonly error: PineEditorError;
    }
  | {
      readonly kind: 'error';
      readonly error: PineEditorError;
    };

/**
 * Fetches the newest candles for the active chart's market and timeframe, creates a temporary
 * engine feed and instance, runs the strategy once, and always drops the temporary resources.
 */
export async function runStrategyReport(input: StrategyRunInput): Promise<StrategyRunOutcome> {
  const m = input.messages ?? en;
  const e = m.pineEditor.errors;
  if (isLineChartSource(input.market.source)) {
    return {
      kind: 'error',
      error: { kind: 'candles_failed', message: e.lineSourceUnsupported },
    };
  }

  let candles: readonly {
    readonly openTime: number;
    readonly closeTime: number;
    readonly open: number;
    readonly high: number;
    readonly low: number;
    readonly close: number;
    readonly volume: number;
  }[];

  try {
    const response = await input.api.call(
      API_ROUTES.market.candles,
      {
        query: {
          source: input.market.source,
          symbol: input.market.symbol,
          timeframe: input.timeframe,
          limit: STRATEGY_BAR_LIMIT,
        },
      },
      input.signal === undefined ? {} : { signal: input.signal },
    );
    candles = response.candles;
  } catch (error) {
    return { kind: 'error', error: classifyCandlesError(error, m) };
  }

  if (candles.length === 0) {
    return {
      kind: 'error',
      error: { kind: 'candles_failed', message: e.noCandlesReturned },
    };
  }

  const rawBlock = barBlock(candles);
  const isSynthetic = isSyntheticChartType(input.chartType);
  const bars = isSynthetic
    ? (constructedBars(rawBlock, input.chartType, input.nowMs) ?? rawBlock)
    : rawBlock;
  const barSeconds = sourceBarSeconds(rawBlock, isSynthetic);
  const symbol = symbolInfo(input.market, input.chartType);

  runCounter += 1;
  const feedId = `editor-feed-${runCounter}`;
  const instanceId = `editor-inst-${runCounter}`;
  let feedCreated = false;
  let instanceCreated = false;

  try {
    await input.engine.createFeed(feedId, symbol, bars, barSeconds === null ? {} : { barSeconds });
    feedCreated = true;

    const created = await input.engine.createInstance(instanceId, {
      feed: feedId,
      source: input.source,
      inputs: {},
      theme: chartThemeOf(input.theme),
      alertMode: false,
      logs: false,
      styleOverrides: {},
      visibleRange: null,
    });
    if (created.kind === 'invalid') {
      return {
        kind: 'error',
        error: {
          kind: 'compile',
          message: created.diagnostic.message,
          diagnostic: created.diagnostic,
        },
      };
    }
    instanceCreated = true;

    const result = await input.engine.run(instanceId, {
      nowMs: input.nowMs,
      visibleRange: null,
    });
    if (result.kind === 'failed') {
      return { kind: 'error', error: classifyRunFailure(result.failure.code, m) };
    }

    const store = new PineOutputStore();
    store.applyDecoded(result.delta);
    const decodedReport = store.output?.strategy ?? null;
    if (decodedReport === null) {
      return {
        kind: 'no_report',
        bars: candles.length,
        error: {
          kind: 'runtime',
          message: result.error !== null ? result.error.message : e.noStrategyReport,
          ...(result.error === null ? {} : { diagnostic: result.error }),
        },
      };
    }

    const report: StrategyReport = {
      ...decodedReport,
      equity: Array.from(decodedReport.equity, (value) => (Number.isNaN(value) ? null : value)),
    };

    return {
      kind: 'ok',
      report,
      bars: candles.length,
      error: result.error,
    };
  } catch (error) {
    return {
      kind: 'error',
      error: {
        kind: 'engine',
        message:
          error instanceof Error && error.message !== '' ? error.message : e.engineCouldNotRun,
      },
    };
  } finally {
    if (instanceCreated) {
      await input.engine.dropInstance(instanceId).catch(() => {});
    }
    if (feedCreated) {
      await input.engine.dropFeed(feedId).catch(() => {});
    }
  }
}
