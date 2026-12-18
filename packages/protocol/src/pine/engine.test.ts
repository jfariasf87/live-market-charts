import { describe, expect, it } from 'vitest';
import { BAR_STRIDE, UNCONFIRMED_CLOSE_TIME } from '../base/index.ts';
import {
  BarBlock,
  CHART_THEME_DARK,
  ChartSpan,
  CompileRequest,
  CreateResult,
  ENGINE_OPS,
  EngineFault,
  EngineVersion,
  FeedCreateRequest,
  InstanceCreateRequest,
  InstanceRunRequest,
  InstanceRunResponse,
  ListImportsResponse,
  LogBatch,
  type LogEvent,
  PINE_ABI_VERSION,
  RunResult,
  SecurityProvideRequest,
  type SecurityRequest,
  StyleRowsResponse,
  SymbolInfo,
  VisibleRange,
} from './index.ts';

const btc: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: null,
  chart: 'standard',
};

const CHART_START = 1_700_000_000_000;

// `request.security(sym, "240", …)`, a lower-timeframe request over the chart's span, a
// `ticker.renko()` series and a 30-second one (no timeframe the host can fetch).
const requests: SecurityRequest[] = [
  {
    symbol: 'BINANCE:ETHUSDT',
    intervalSeconds: 14_400,
    timeframe: '240m',
    recentBars: 0,
    span: null,
  },
  {
    symbol: 'BTCUSDT',
    intervalSeconds: 60,
    timeframe: '1m',
    recentBars: 500,
    span: { startMs: CHART_START, endMs: CHART_START + 3_600_000 * 300, spacingMs: 3_600_000 },
  },
  {
    symbol: 'BINANCE:BTCUSDT@renko(atr,14,false,close)',
    intervalSeconds: 86_400,
    timeframe: '1D',
    recentBars: 0,
    span: null,
  },
  { symbol: 'COINBASE:BTC-USD', intervalSeconds: 30, timeframe: null, recentBars: 0, span: null },
];

function roundTrip<T>(schema: { parse(value: unknown): T }, value: T): T {
  return schema.parse(JSON.parse(JSON.stringify(value)));
}

describe('needs_data', () => {
  it('round-trips the series a run asks for', () => {
    const response = { kind: 'needs_data' as const, requests };
    expect(roundTrip(InstanceRunResponse, response)).toEqual(response);
  });

  it('round-trips the answer, every request echoed with its place in the bar block', () => {
    const provide: SecurityProvideRequest = {
      instance: 'chart-1/rsi',
      series: [
        { ...requests[0], offset: 0, len: 300 },
        { ...requests[1], offset: 300, len: 18_000 },
        { ...requests[2], offset: 18_300, len: 41 },
        { ...requests[3], offset: 18_341, len: 0 },
      ] as SecurityProvideRequest['series'],
    };
    expect(roundTrip(SecurityProvideRequest, provide)).toEqual(provide);
  });

  it('refuses a request with no series, a bad timeframe or a reversed span', () => {
    expect(InstanceRunResponse.safeParse({ kind: 'needs_data', requests: [] }).success).toBe(false);
    const [first, second] = requests;
    const bad = [
      { ...first, timeframe: '240' },
      { ...first, intervalSeconds: 0 },
      { ...first, recentBars: -1 },
      { ...second, span: { startMs: 10, endMs: 5, spacingMs: 1 } },
    ];
    for (const request of bad) {
      const response = { kind: 'needs_data', requests: [request] };
      expect(InstanceRunResponse.safeParse(response).success, JSON.stringify(request)).toBe(false);
    }
    expect(ChartSpan.safeParse({ startMs: 10, endMs: 5, spacingMs: 1 }).success).toBe(false);
  });
});

const event: LogEvent = {
  sequence: 7,
  level: 'warning',
  message: 'Close: 101.5',
  timeMs: CHART_START + 61_000,
  barTimeMs: CHART_START + 60_000,
  barIndex: 1,
  realtime: true,
  confirmed: false,
  library: null,
  range: { start: { line: 5, column: 1, offset: 80 }, end: { line: 5, column: 30, offset: 109 } },
  request: null,
};

describe('instance_run', () => {
  it('round-trips a run with alerts, logs and a standing error', () => {
    const output = {
      kind: 'output' as const,
      delta: {
        rev: 3,
        base: 2,
        barCount: 2,
        series: [],
        drawings: [],
        removed: [],
        strategy: null,
      },
      alerts: [
        {
          id: 18,
          site: 3,
          bar: 1,
          time: CHART_START + 60_000,
          message: 'BTCUSDT crossed 100',
          frequency: 'once_per_bar' as const,
          isRealtime: true,
          isConfirmed: false,
        },
      ],
      logs: {
        reset: false,
        from: 5,
        to: 9,
        events: [
          event,
          {
            ...event,
            sequence: 8,
            level: 'info' as const,
            barIndex: null,
            library: 'me/Math/1',
            request: { symbol: 'BINANCE:ETHUSDT', intervalSeconds: 14_400 },
          },
        ],
        dropped: 1,
      },
      error: {
        code: 'PINE4001',
        severity: 'error' as const,
        category: 'runtime' as const,
        message: 'boom',
        range: event.range,
      },
      rebuilt: false,
    };
    expect(roundTrip(InstanceRunResponse, output)).toEqual(output);
    expect(roundTrip(RunResult, output)).toEqual(output);
  });

  it('sends the visible range with every run', () => {
    const run = { instance: 'chart-1/rsi', nowMs: CHART_START, visibleRange: null };
    expect(InstanceRunRequest.parse(run)).toEqual(run);
    expect(InstanceRunRequest.safeParse({ instance: 'chart-1/rsi', nowMs: 0 }).success).toBe(false);
    expect(VisibleRange.safeParse([CHART_START, CHART_START + 60_000]).success).toBe(true);
    expect(VisibleRange.safeParse([CHART_START + 60_000, CHART_START]).success).toBe(false);
  });

  it('reports why the bridge could not run an instance', () => {
    const failed = { kind: 'failed', failure: { code: 'data-exhausted', message: 'gave up' } };
    expect(RunResult.parse(failed)).toEqual(failed);
    const unknown = { kind: 'failed', failure: { code: 'oom', message: '' } };
    expect(RunResult.safeParse(unknown).success).toBe(false);
    expect(InstanceRunResponse.safeParse(failed).success).toBe(false);
  });
});

describe('LogBatch', () => {
  const batch: LogBatch = { reset: true, from: 7, to: 8, events: [event], dropped: 0 };

  it('round-trips a batch', () => {
    expect(roundTrip(LogBatch, batch)).toEqual(batch);
  });

  it('refuses a batch that ends before it starts', () => {
    expect(LogBatch.safeParse({ ...batch, from: 9 }).success).toBe(false);
  });

  it('refuses more messages than the batch covers', () => {
    expect(LogBatch.safeParse({ ...batch, dropped: 1 }).success).toBe(false);
  });

  it('refuses messages out of order or outside the batch', () => {
    expect(LogBatch.safeParse({ ...batch, to: 9, events: [event, event] }).success).toBe(false);
    expect(LogBatch.safeParse({ ...batch, from: 8, to: 9 }).success).toBe(false);
  });
});

describe('instances and feeds', () => {
  it('round-trips a feed and an instance', () => {
    const feed: FeedCreateRequest = { feed: 'chart-1', symbol: btc, barSeconds: null };
    expect(roundTrip(FeedCreateRequest, feed)).toEqual(feed);
    const renko = { ...feed, symbol: { ...btc, chart: 'renko' as const }, barSeconds: 3_600 };
    expect(roundTrip(FeedCreateRequest, renko)).toEqual(renko);
    const create: InstanceCreateRequest = {
      instance: 'chart-1/rsi',
      feed: 'chart-1',
      source: '//@version=6\nindicator("RSI")\nimport me/Math/1\nplot(Math.rsi(close))',
      libraries: { 'me/Math/1': '//@version=6\nlibrary("Math")' },
      inputs: { length: { kind: 'int', value: 21 }, src: { kind: 'source', value: 'hl2' } },
      theme: CHART_THEME_DARK,
      alertMode: false,
      logs: true,
      styleOverrides: { 'plot.0.visible': 'false', 'plot.1.color': '0000FFFF' },
      visibleRange: [CHART_START, CHART_START + 600_000],
    };
    expect(roundTrip(InstanceCreateRequest, create)).toEqual(create);
  });

  it('refuses a ticker id that is not the slug and the ticker', () => {
    expect(SymbolInfo.safeParse({ ...btc, tickerId: 'BTCUSDT' }).success).toBe(false);
    expect(SymbolInfo.safeParse({ ...btc, tickerId: 'NYSE:BTCUSDT' }).success).toBe(false);
    expect(SymbolInfo.safeParse({ ...btc, tickerId: 'BINANCE:ETHUSDT' }).success).toBe(false);
    const stock = { ...btc, ticker: 'AAPL', tickerId: 'ALPACA:AAPL', kind: 'stock' };
    expect(SymbolInfo.safeParse(stock).success).toBe(true);
    expect(SymbolInfo.safeParse({ ...stock, kind: 'futures' }).success).toBe(false);
  });

  it('refuses library sources under a path that is not user/Name/version', () => {
    const compile = { source: 'import me/Math/1', libraries: { 'me/Math': '' } };
    expect(CompileRequest.safeParse(compile).success).toBe(false);
    expect(ListImportsResponse.safeParse({ imports: ['me/Math/1', 'a b/c/2'] }).success).toBe(
      false,
    );
  });

  it('answers a create with the declaration or the reason', () => {
    const invalid = {
      kind: 'invalid',
      diagnostic: {
        code: 'PINE3001',
        severity: 'error',
        category: 'semantic',
        message: 'A script must contain an executable declaration.',
        range: { start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 1, offset: 0 } },
      },
    };
    expect(CreateResult.parse(invalid)).toEqual(invalid);
  });

  it('round-trips style rows', () => {
    const rows: StyleRowsResponse = {
      rows: [
        { kind: 'plot', outputId: 0, title: 'Plot 1', defaultColor: 0x2196f3ff, defaultWidth: 1 },
        {
          kind: 'candlewick',
          outputId: 3,
          title: 'Smoothed wick',
          defaultColor: null,
          defaultWidth: null,
        },
      ],
    };
    expect(roundTrip(StyleRowsResponse, rows)).toEqual(rows);
    const snake = { rows: [{ ...rows.rows[1], kind: 'candle_wick' }] };
    expect(StyleRowsResponse.safeParse(snake).success).toBe(false);
  });
});

describe('the wire', () => {
  it('names every operation once, in snake_case, with its schemas', () => {
    const names = Object.keys(ENGINE_OPS);
    expect(names).toEqual([
      'version',
      'catalog',
      'list_imports',
      'compile',
      'input_activity',
      'feed_create',
      'feed_splice',
      'feed_prepend',
      'feed_drop',
      'instance_create',
      'instance_run',
      'security_provide',
      'instance_snapshot',
      'instance_style',
      'instance_style_rows',
      'instance_drop',
      'stats',
    ]);
    const withBars = names.filter((name) => ENGINE_OPS[name as keyof typeof ENGINE_OPS].bars);
    expect(withBars).toEqual(['feed_create', 'feed_splice', 'feed_prepend', 'security_provide']);
  });

  it('checks the engine version against this contract', () => {
    const version = { abi: PINE_ABI_VERSION, engineCommit: 'f3b55525' };
    expect(EngineVersion.parse(version)).toEqual(version);
    expect(EngineVersion.safeParse({ ...version, engineCommit: 'main' }).success).toBe(false);
  });

  it('reads faults by kind', () => {
    const fault = { kind: 'unknown_instance', message: 'no instance chart-9/rsi' };
    expect(EngineFault.parse(fault)).toEqual(fault);
    expect(EngineFault.safeParse({ kind: 'panic', message: '' }).success).toBe(false);
  });

  it('takes bars as whole blocks of seven values', () => {
    const bar = [CHART_START, UNCONFIRMED_CLOSE_TIME, 1, 2, 0.5, 1.5, 10];
    expect(bar).toHaveLength(BAR_STRIDE);
    expect(BarBlock.safeParse(new Float64Array([...bar, ...bar])).success).toBe(true);
    expect(BarBlock.safeParse(new Float64Array(bar.slice(1))).success).toBe(false);
    expect(BarBlock.safeParse(bar).success).toBe(false);
  });
});
