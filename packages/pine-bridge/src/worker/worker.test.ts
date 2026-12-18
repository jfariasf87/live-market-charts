import type {
  BuiltinCatalog,
  CompileResult,
  CreateResult,
  InstanceId,
  InstanceSpec,
  LibrarySource,
  OutputDelta,
  PineEngine,
  RunResult,
  SecurityDataSource,
  SecurityRequest,
  StyleRow,
  SymbolInfo,
} from '@md/protocol/pine';
import { CHART_THEME_DARK } from '@md/protocol/pine';
import { SyntheticSecurityData, syntheticBars, toBarBlock } from '@md/testkit/candles';
import { DEFAULT_DECLARATION, EMPTY_OUTPUT_SNAPSHOT } from '@md/testkit/pine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkerEngine } from '../client/index.ts';
import type { DecodedOutputDelta } from '../decode/index.ts';
import { attachPineWorker } from '../host/index.ts';
import { PineOutputStore } from '../output-store/index.ts';
import {
  COARSE_COALESCE_MS,
  collectTransferables,
  DESKTOP_COALESCE_MS,
  type DecodedRunResult,
  type MessagePortLike,
  type WorkerResponseMessage,
} from './index.ts';

const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: 'BTC',
  chart: 'standard',
};

function makeSpec(feed: string, source: string): InstanceSpec {
  return {
    feed,
    source,
    inputs: {},
    theme: CHART_THEME_DARK,
    alertMode: false,
    logs: false,
    styleOverrides: {},
    visibleRange: null,
  };
}

function makeRichFullDelta(rev: number, seed: number): OutputDelta {
  return {
    rev,
    base: null,
    full: {
      ...EMPTY_OUTPUT_SNAPSHOT,
      barCount: 3,
      plots: [
        {
          id: 1,
          title: 'Close',
          color: 0x00ff00ff,
          lineWidth: 2,
          style: 'line',
          display: 15,
          histBase: null,
          forceOverlay: false,
          values: [seed, null, seed + 2],
          colors: [0x00ff00ff, null, 0x00ff00ff],
        },
      ],
      markers: [
        {
          id: 2,
          markerKind: 'shape',
          title: 'Buy',
          character: null,
          color: 0xff0000ff,
          location: 'below_bar',
          style: 'triangle_up',
          size: 'small',
          display: 15,
          forceOverlay: false,
          values: [true, false, true],
          prices: [seed, null, seed + 2],
          colors: [0xff0000ff, null, 0xff0000ff],
          texts: ['L', null, 'L'],
          textColors: [0xffffffff, null, 0xffffffff],
        },
      ],
    },
  };
}

function makeChangeDelta(base: number, rev: number, value: number): OutputDelta {
  return {
    rev,
    base,
    barCount: 3,
    series: [
      {
        kind: 'plot',
        from: 2,
        id: 1,
        title: 'Close',
        color: 0x00ff00ff,
        lineWidth: 2,
        style: 'line',
        display: 15,
        histBase: null,
        forceOverlay: false,
        values: [value],
        colors: [0x00ff00ff],
      },
    ],
    drawings: [],
    removed: [],
    strategy: null,
  };
}

function createFakeEngine(overrides: Partial<PineEngine> = {}): PineEngine {
  return {
    async catalog(): Promise<BuiltinCatalog> {
      return {
        functions: ['ta.sma'],
        variables: ['close'],
        constants: ['color.red'],
        types: [],
        namespaces: [],
      };
    },
    async compile(): Promise<CompileResult> {
      return { diagnostics: [], declaration: DEFAULT_DECLARATION, inputs: [], alertSites: [] };
    },
    async inputActivity(): Promise<Record<string, boolean>> {
      return {};
    },
    async createFeed(): Promise<void> {},
    async spliceFeed(): Promise<void> {},
    async prependFeed(): Promise<void> {},
    async dropFeed(): Promise<void> {},
    async createInstance(): Promise<CreateResult> {
      return { kind: 'created', declaration: DEFAULT_DECLARATION };
    },
    async run(): Promise<RunResult> {
      return {
        kind: 'output',
        delta: makeRichFullDelta(1, 100),
        alerts: [],
        logs: null,
        error: null,
        rebuilt: true,
      };
    },
    async setStyle(): Promise<OutputDelta> {
      return makeRichFullDelta(2, 200);
    },
    async styleRows(): Promise<StyleRow[]> {
      return [];
    },
    async dropInstance(): Promise<void> {},
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('worker over MessageChannel', () => {
  it('transfers decoded Float64Array and Uint8Array buffers so source buffers are detached afterwards', async () => {
    const channel = new MessageChannel();
    const observedTransfers: {
      beforeSizes: number[];
      afterSizes: number[];
      afterDetached: boolean[];
    } = {
      beforeSizes: [],
      afterSizes: [],
      afterDetached: [],
    };

    const spyPort: MessagePortLike = {
      postMessage(message: unknown, transfer?: ArrayBuffer[]): void {
        const msg = message as WorkerResponseMessage;
        if (msg.kind === 'response' && msg.ok && transfer !== undefined && transfer.length > 0) {
          for (const buf of transfer) {
            observedTransfers.beforeSizes.push(buf.byteLength);
          }
          channel.port2.postMessage(message, transfer);
          for (const buf of transfer) {
            observedTransfers.afterSizes.push(buf.byteLength);
            observedTransfers.afterDetached.push(buf.detached);
          }
          return;
        }
        channel.port2.postMessage(message);
      },
      addEventListener(type, listener): void {
        channel.port2.addEventListener(type, listener as unknown as EventListener);
      },
      removeEventListener(type, listener): void {
        channel.port2.removeEventListener(type, listener as unknown as EventListener);
      },
      start(): void {
        channel.port2.start();
      },
      close(): void {
        channel.port2.close();
      },
    };

    let runCount = 0;
    const fake = createFakeEngine({
      async run(): Promise<RunResult> {
        runCount += 1;
        return {
          kind: 'output',
          delta: runCount === 1 ? makeRichFullDelta(1, 10) : makeChangeDelta(1, 2, 42),
          alerts: [],
          logs: null,
          error: null,
          rebuilt: runCount === 1,
        };
      },
    });

    const host = attachPineWorker(spyPort, { engine: fake, coalesceMs: 0 });
    const client = createWorkerEngine(channel.port1);

    try {
      const res1 = await client.runDecoded('inst', { nowMs: 1000 });
      expect(res1.kind).toBe('output');
      if (res1.kind !== 'output' || res1.delta.base !== null) {
        throw new Error('expected full decoded output');
      }

      // Every Float64Array and Uint8Array buffer was non-empty before postMessage and detached after.
      expect(observedTransfers.beforeSizes.length).toBeGreaterThanOrEqual(6);
      expect(observedTransfers.beforeSizes.every((size) => size > 0)).toBe(true);
      expect(observedTransfers.afterSizes.every((size) => size === 0)).toBe(true);
      expect(observedTransfers.afterDetached.every((detached) => detached)).toBe(true);

      // Client side received intact typed arrays.
      const plot = res1.delta.full.plots[0];
      const marker = res1.delta.full.markers[0];
      expect(plot?.values).toBeInstanceOf(Float64Array);
      expect(Array.from(plot?.values ?? [])).toEqual([10, Number.NaN, 12]);
      expect(marker?.values).toBeInstanceOf(Uint8Array);
      expect(Array.from(marker?.values ?? [])).toEqual([1, 0, 1]);

      // Incremental change delta also transfers and detaches its typed array buffers.
      const countBefore = observedTransfers.afterDetached.length;
      const res2 = await client.runDecoded('inst', { nowMs: 2000 });
      expect(res2.kind).toBe('output');
      expect(observedTransfers.afterDetached.length).toBeGreaterThan(countBefore);
      expect(observedTransfers.afterDetached.every((detached) => detached)).toBe(true);

      // setStyle also transfers and detaches its typed array buffers.
      const countBeforeStyle = observedTransfers.afterDetached.length;
      const styled: DecodedOutputDelta = await client.setStyleDecoded('inst', {
        'plot.1.width': '4',
      });
      expect(styled.base).toBeNull();
      expect(observedTransfers.afterDetached.length).toBeGreaterThan(countBeforeStyle);
      expect(observedTransfers.afterDetached.every((detached) => detached)).toBe(true);
      expect(collectTransferables(styled).length).toBeGreaterThan(0);
    } finally {
      client.dispose();
      host.dispose();
      channel.port2.close();
    }
  });

  it('keeps a per-instance newest-wins queue so superseded runs are skipped without losing store sync', async () => {
    const channel = new MessageChannel();

    interface DeferredRun {
      readonly id: InstanceId;
      readonly nowMs: number;
      resolve: (result: RunResult) => void;
    }

    const executed: Array<{ id: InstanceId; nowMs: number }> = [];
    const deferreds: DeferredRun[] = [];
    const revs = new Map<InstanceId, number>();

    const fake = createFakeEngine({
      run(id, opts): Promise<RunResult> {
        executed.push({ id, nowMs: opts.nowMs });
        const nextRev = (revs.get(id) ?? 0) + 1;
        revs.set(id, nextRev);
        const delta =
          nextRev === 1
            ? makeRichFullDelta(1, opts.nowMs)
            : makeChangeDelta(nextRev - 1, nextRev, opts.nowMs);
        const result: RunResult = {
          kind: 'output',
          delta,
          alerts: [
            {
              id: nextRev,
              site: 1,
              bar: 2,
              time: opts.nowMs,
              message: `run@${opts.nowMs}`,
              frequency: 'all',
              isRealtime: true,
              isConfirmed: false,
            },
          ],
          logs: null,
          error: null,
          rebuilt: nextRev === 1,
        };
        if (executed.length === 1) {
          // Pause the first run so subsequent runs queue up behind it.
          return new Promise<RunResult>((resolve) => {
            deferreds.push({ id, nowMs: opts.nowMs, resolve });
          });
        }
        return Promise.resolve(result);
      },
    });

    const host = attachPineWorker(channel.port2, { engine: fake, coalesceMs: 0 });
    const client = createWorkerEngine(channel.port1);

    try {
      const p1 = client.runDecoded('inst-a', { nowMs: 1000 });
      // Wait until the first run has actually entered `fake.run` and paused.
      while (deferreds.length === 0) {
        await new Promise((r) => setTimeout(r, 1));
      }

      // Queue three newer runs for inst-a and one independent run for inst-b.
      const p2 = client.runDecoded('inst-a', { nowMs: 2000 });
      const p3 = client.runDecoded('inst-a', { nowMs: 3000 });
      const p4 = client.runDecoded('inst-a', { nowMs: 4000 });
      const pb = client.runDecoded('inst-b', { nowMs: 1500 });

      // Give MessageChannel time to deliver all four messages before releasing p1.
      await new Promise((r) => setTimeout(r, 10));

      const first = deferreds[0];
      if (first === undefined) throw new Error('expected first deferred');
      first.resolve({
        kind: 'output',
        delta: makeRichFullDelta(1, 1000),
        alerts: [
          {
            id: 1,
            site: 1,
            bar: 2,
            time: 1000,
            message: 'run@1000',
            frequency: 'all',
            isRealtime: true,
            isConfirmed: false,
          },
        ],
        logs: null,
        error: null,
        rebuilt: true,
      });

      const [r1, r2, r3, r4, rb] = await Promise.all([p1, p2, p3, p4, pb]);

      // inst-a ran only 1000 and 4000 (2000 and 3000 were superseded); inst-b ran independently.
      expect(executed).toEqual([
        { id: 'inst-a', nowMs: 1000 },
        { id: 'inst-b', nowMs: 1500 },
        { id: 'inst-a', nowMs: 4000 },
      ]);

      // Superseded runs carry no duplicate alerts and apply cleanly to PineOutputStore.
      const storeA = new PineOutputStore();
      for (const res of [r1, r2, r3, r4] as DecodedRunResult[]) {
        expect(res.kind).toBe('output');
        if (res.kind === 'output') {
          expect(storeA.applyDecoded(res.delta).kind).toBe('applied');
        }
      }
      if (r2.kind === 'output') expect(r2.alerts).toEqual([]);
      if (r3.kind === 'output') expect(r3.alerts).toEqual([]);
      if (r4.kind === 'output') expect(r4.alerts.map((a) => a.message)).toEqual(['run@4000']);
      expect(storeA.output?.plots[0]?.values[2]).toBe(4000);

      // inst-b also produced its own output intact.
      expect(rb.kind).toBe('output');
      if (rb.kind === 'output' && rb.delta.base === null) {
        expect(rb.delta.full.plots[0]?.values[0]).toBe(1500);
      }
    } finally {
      client.dispose();
      host.dispose();
      channel.port2.close();
    }
  });

  it('coalesces output every 100 ms on desktop and 250 ms on coarse touch with fake timers', async () => {
    vi.useFakeTimers();

    const runScenario = async (coarsePointer: boolean, expectedWindowMs: number): Promise<void> => {
      const channel = new MessageChannel();
      const executedNowMs: number[] = [];
      let rev = 0;

      const fake = createFakeEngine({
        async run(_id, opts): Promise<RunResult> {
          executedNowMs.push(opts.nowMs);
          rev += 1;
          return {
            kind: 'output',
            delta:
              rev === 1
                ? makeRichFullDelta(1, opts.nowMs)
                : makeChangeDelta(rev - 1, rev, opts.nowMs),
            alerts: [],
            logs: null,
            error: null,
            rebuilt: rev === 1,
          };
        },
      });

      const host = attachPineWorker(channel.port2, { engine: fake, coarsePointer });
      const client = createWorkerEngine(channel.port1);

      try {
        // Leading edge emits immediately at t = 0.
        const r1 = await client.runDecoded('inst', { nowMs: 1000 });
        expect(r1.kind).toBe('output');
        expect(executedNowMs).toEqual([1000]);

        // Rapid burst within the coalescing window.
        await vi.advanceTimersByTimeAsync(10);
        const p2 = client.runDecoded('inst', { nowMs: 2000 });
        await vi.advanceTimersByTimeAsync(20);
        const p3 = client.runDecoded('inst', { nowMs: 3000 });
        await vi.advanceTimersByTimeAsync(20);
        const p4 = client.runDecoded('inst', { nowMs: 4000 });

        // At 1 ms before the window closes, none of the burst has executed yet.
        await vi.advanceTimersByTimeAsync(expectedWindowMs - 51);
        expect(executedNowMs).toEqual([1000]);

        // Crossing the window boundary executes ONLY the newest run (4000).
        await vi.advanceTimersByTimeAsync(1);
        const [r2, r3, r4] = await Promise.all([p2, p3, p4]);
        expect(executedNowMs).toEqual([1000, 4000]);
        expect(r2.kind).toBe('output');
        expect(r3.kind).toBe('output');
        expect(r4.kind).toBe('output');
        if (r4.kind === 'output' && r4.delta.base !== null) {
          const tail = r4.delta.series[0];
          expect(tail?.kind === 'plot' ? tail.values[0] : null).toBe(4000);
        }
      } finally {
        client.dispose();
        host.dispose();
        channel.port2.close();
      }
    };

    await runScenario(false, DESKTOP_COALESCE_MS);
    await runScenario(true, COARSE_COALESCE_MS);
  });

  it('switches coalescing cadence dynamically via configure()', async () => {
    vi.useFakeTimers();
    const channel = new MessageChannel();
    const executedNowMs: number[] = [];
    let rev = 0;

    const fake = createFakeEngine({
      async run(_id, opts): Promise<RunResult> {
        executedNowMs.push(opts.nowMs);
        rev += 1;
        return {
          kind: 'output',
          delta:
            rev === 1
              ? makeRichFullDelta(1, opts.nowMs)
              : makeChangeDelta(rev - 1, rev, opts.nowMs),
          alerts: [],
          logs: null,
          error: null,
          rebuilt: rev === 1,
        };
      },
    });

    const host = attachPineWorker(channel.port2, { engine: fake, coarsePointer: false });
    const client = createWorkerEngine(channel.port1);

    try {
      await client.configure({ coarsePointer: true });
      await client.runDecoded('inst', { nowMs: 1 });
      expect(executedNowMs).toEqual([1]);

      const p2 = client.runDecoded('inst', { nowMs: 2 });
      // Desktop 100 ms has passed, but coarse mode waits 250 ms.
      await vi.advanceTimersByTimeAsync(100);
      expect(executedNowMs).toEqual([1]);

      await vi.advanceTimersByTimeAsync(150);
      await p2;
      expect(executedNowMs).toEqual([1, 2]);
    } finally {
      client.dispose();
      host.dispose();
      channel.port2.close();
    }
  });

  it('bridges SecurityDataSource and LibrarySource callbacks over MessageChannel with the real engine', async () => {
    const channel = new MessageChannel();
    const bars = syntheticBars(60, { spacingMs: 3_600_000 });
    const synthetic = SyntheticSecurityData.over(bars);
    const requestedSymbols: SecurityRequest[] = [];

    const security: SecurityDataSource = {
      async candles(req) {
        requestedSymbols.push(req);
        return synthetic.candles(req);
      },
    };
    const libraries: LibrarySource = {
      async source(path) {
        if (path === 'alice/Scale/1') {
          return '//@version=6\nlibrary("Scale")\nexport twice(float x) => x * 2.0\n';
        }
        return null;
      },
    };

    const host = attachPineWorker(channel.port2);
    const client = createWorkerEngine(channel.port1, {
      init: { coalesceMs: 0 },
      security,
      libraries,
    });

    try {
      const source = [
        '//@version=6',
        'indicator("SecLib")',
        'import alice/Scale/1 as s',
        'eth = request.security("BINANCE:ETHUSDT", "240", close)',
        'plot(s.twice(eth), "ETHx2")',
      ].join('\n');

      await client.createFeed('btc-1h', SYMBOL, toBarBlock(bars));
      const created = await client.createInstance('sec', makeSpec('btc-1h', source));
      expect(created.kind).toBe('created');

      const res = await client.runDecoded('sec', { nowMs: bars[59]?.closeTime ?? 0 });
      expect(res.kind).toBe('output');
      if (res.kind !== 'output') return;
      expect(res.error).toBeNull();
      expect(requestedSymbols.map((r) => r.symbol)).toEqual(['BINANCE:ETHUSDT']);

      const store = new PineOutputStore();
      expect(store.applyDecoded(res.delta).kind).toBe('applied');
      const finite = Array.from(store.output?.plots[0]?.values ?? []).filter((v) =>
        Number.isFinite(v),
      );
      expect(finite.length).toBeGreaterThan(0);
    } finally {
      client.dispose();
      host.dispose();
      channel.port2.close();
    }
  });
});
