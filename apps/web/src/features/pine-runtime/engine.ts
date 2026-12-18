// The Pine engine as a chart's runs use it, and the one the browser runs: a module Web Worker
// running PineTS (`@md/pine-bridge`), shared by every chart of the page. The worker may connect
// nowhere: its `request.security` series come from the server's candles (P-10's source over
// `GET /market/candles`), following the live socket's bars while a script reads them (the second
// charts review's R15), and its `import`s from the saved libraries (`GET /scripts`), all fetched
// here. A test hands the runtime the same engine in-process.

import { createWorkerEngine, type WorkerPineEngine } from '@md/pine-bridge/client';
import {
  type CandleFetcher,
  createLibrarySource,
  createSecurityDataSource,
  type LiveBars,
} from '@md/pine-bridge/data';
import { type DecodedOutputDelta, decodeDelta } from '@md/pine-bridge/decode';
import type { DecodedRunResult, MessagePortLike } from '@md/pine-bridge/worker';
import type { Candle } from '@md/protocol/base';
import { MAX_CANDLE_LIMIT } from '@md/protocol/market';
import type { PineEngine, ScriptSummary } from '@md/protocol/pine';
import { API_ROUTES } from '@md/protocol/rest';
import type { ApiClient } from '../../api/client.ts';
import type { LiveSocket } from '../../ws/socket.ts';

/**
 * What a chart's runs ask of the engine: `PineEngine` with its run and restyle answered as decoded
 * outputs, which the worker hands over without copying.
 */
export type RuntimeEngine = Omit<PineEngine, 'run' | 'setStyle'> & {
  run(
    id: string,
    o: { readonly nowMs: number; readonly visibleRange?: [number, number] | null },
  ): Promise<DecodedRunResult>;
  setStyle(id: string, overrides: Record<string, string>): Promise<DecodedOutputDelta>;
};

/** The worker's engine, once it has started, as the runs use it. */
function workerRuntimeEngine(started: () => Promise<WorkerPineEngine>): RuntimeEngine {
  return {
    catalog: async () => (await started()).catalog(),
    compile: async (source) => (await started()).compile(source),
    inputActivity: async (source, values) => (await started()).inputActivity(source, values),
    createFeed: async (feed, symbol, bars, o) =>
      (await started()).createFeed(feed, symbol, bars, o),
    spliceFeed: async (feed, from, bars) => (await started()).spliceFeed(feed, from, bars),
    prependFeed: async (feed, bars) => (await started()).prependFeed(feed, bars),
    dropFeed: async (feed) => (await started()).dropFeed(feed),
    createInstance: async (id, spec) => (await started()).createInstance(id, spec),
    run: async (id, o) => (await started()).runDecoded(id, o),
    setStyle: async (id, overrides) => (await started()).setStyleDecoded(id, overrides),
    styleRows: async (id) => (await started()).styleRows(id),
    dropInstance: async (id) => (await started()).dropInstance(id),
  };
}

/** An engine in this thread (a test's, over the real PineTS adapter) as the runs use it. */
export function inProcessRuntimeEngine(engine: PineEngine): RuntimeEngine {
  return {
    catalog: () => engine.catalog(),
    compile: (source) => engine.compile(source),
    inputActivity: (source, values) => engine.inputActivity(source, values),
    createFeed: (feed, symbol, bars, o) => engine.createFeed(feed, symbol, bars, o),
    spliceFeed: (feed, from, bars) => engine.spliceFeed(feed, from, bars),
    prependFeed: (feed, bars) => engine.prependFeed(feed, bars),
    dropFeed: (feed) => engine.dropFeed(feed),
    createInstance: (id, spec) => engine.createInstance(id, spec),
    async run(id, o) {
      const result = await engine.run(id, { nowMs: o.nowMs, visibleRange: o.visibleRange });
      if (result.kind === 'failed') return result;
      return { ...result, delta: decodeDelta(result.delta) };
    },
    setStyle: async (id, overrides) => decodeDelta(await engine.setStyle(id, overrides)),
    styleRows: (id) => engine.styleRows(id),
    dropInstance: (id) => engine.dropInstance(id),
  };
}

/** A page of candles; `null` when the server has none for the market or refuses it. */
async function candlesOr(
  answer: Promise<{ readonly candles: readonly Candle[] }>,
): Promise<readonly Candle[] | null> {
  try {
    return (await answer).candles;
  } catch {
    return null;
  }
}

/**
 * The server's candles for `request.security` (P-10's `CandleFetcher`). One request answers at
 * most `MAX_CANDLE_LIMIT`, so the security source pages a longer intrabar range.
 */
export function serverCandles(api: ApiClient): CandleFetcher {
  return {
    rangePageLimit: MAX_CANDLE_LIMIT,
    fetchLatest: (request) =>
      candlesOr(
        api.call(API_ROUTES.market.candles, {
          query: {
            source: request.source,
            symbol: request.symbol,
            timeframe: request.timeframe,
            limit: Math.min(Math.max(1, request.limit), MAX_CANDLE_LIMIT),
          },
        }),
      ),
    fetchRange: (request) =>
      candlesOr(
        api.call(API_ROUTES.market.candles, {
          query: {
            source: request.source,
            symbol: request.symbol,
            timeframe: request.timeframe,
            from: request.startMs,
            to: request.endMs,
            limit: Math.min(Math.max(1, request.limit), MAX_CANDLE_LIMIT),
          },
        }),
      ),
  };
}

/** The saved libraries, with their sources, for `import user/Name/1`. */
export function savedLibraries(api: ApiClient) {
  return createLibrarySource({
    async list() {
      const { scripts } = await api.call(API_ROUTES.pine.list, {});
      const libraries = scripts.filter((script: ScriptSummary) => script.kind === 'library');
      return Promise.all(
        libraries.map((script) => api.call(API_ROUTES.pine.get, { params: { id: script.id } })),
      );
    },
  });
}

/**
 * A market's live bars over the page's socket, for the `request.security` series that follow them
 * (`@md/pine-bridge/data`'s `LiveBars`).
 */
export function socketBars(socket: () => LiveBarsSocket | undefined): LiveBars {
  return (market, timeframe, handlers) =>
    socket()?.subscribeBars(market, timeframe, {
      bar: (candle) => handlers.bar(candle),
      reset: () => handlers.reset(),
      error: () => handlers.end(),
    }) ?? null;
}

/** What of the page's live socket a `request.security` series follows. */
export type LiveBarsSocket = Pick<LiveSocket, 'subscribeBars'>;

/**
 * How the page's engine is made: a touch screen's coalescing on a coarse pointer, and the socket
 * its `request.security` series follow.
 */
export interface BrowserEngineOptions {
  readonly api: ApiClient;
  readonly coarsePointer: boolean;
  /** A chart's caller has it; the editor's and the alerts' may not: series then go stale. */
  readonly socket?: LiveBarsSocket;
}

/** What the page's engine is made with, besides its options: how it starts workers. */
export interface PageEngineOptions extends BrowserEngineOptions {
  readonly spawnWorker: () => MessagePortLike;
  /** The live socket now, read each time a series starts following. */
  readonly liveSocket?: () => LiveBarsSocket | undefined;
}

/**
 * The page's engine over a worker, started the first time a chart asks it something. The client
 * starts the worker's replacement when its watchdog gives up on one.
 */
export function pageEngine(options: PageEngineOptions): RuntimeEngine {
  const security = createSecurityDataSource(serverCandles(options.api), {
    live: socketBars(() => options.liveSocket?.() ?? options.socket),
  });
  const libraries = savedLibraries(options.api);
  let started: Promise<WorkerPineEngine> | null = null;
  const start = (): Promise<WorkerPineEngine> => {
    started ??= Promise.resolve(
      createWorkerEngine(options.spawnWorker(), {
        respawn: options.spawnWorker,
        init: { coarsePointer: options.coarsePointer },
        security,
        libraries,
      }),
    );
    return started;
  };
  return workerRuntimeEngine(start);
}

let shared: RuntimeEngine | null = null;
/** The live socket the latest caller with one handed over: the page has one. */
let pageSocket: LiveBarsSocket | undefined;

/** Makes the module worker that runs the Pine engine. */
function spawnWorker(): Worker {
  return new Worker(new URL('./pine.worker.ts', import.meta.url), {
    type: 'module',
    name: 'pine',
  });
}

/**
 * The page's one Pine engine, made the first time a chart needs it and kept for the page's life.
 * A worker that stops answering is replaced by the client's watchdog.
 */
export function browserEngine(options: BrowserEngineOptions): RuntimeEngine {
  if (options.socket !== undefined) pageSocket = options.socket;
  shared ??= pageEngine({ ...options, spawnWorker, liveSocket: () => pageSocket });
  return shared;
}
