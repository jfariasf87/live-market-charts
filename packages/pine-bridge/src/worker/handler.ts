// Environment-independent worker-side runner shared by the browser's Web Worker, the server's
// engine process, and in-process `MessageChannel` tests. Handles typed `PineEngine` requests, transfers decoded
// `Float64Array`/`Uint8Array` output channels with zero copy, keeps a per-instance newest-wins
// queue for `run`, and coalesces output delivery every 100 ms (desktop) or 250 ms (coarse touch).
import type {
  FeedId,
  InstanceId,
  LibraryPath,
  LibrarySource,
  PineEngine,
  RunResult,
  SecurityDataSource,
  SecurityRequest,
} from '@md/protocol/pine';
import { type DecodedOutputDelta, decodeDelta } from '../decode/index.ts';
import { createPineTsEngine } from '../pinets/engine.ts';
import { EngineFaultError } from '../pinets/faults.ts';
import {
  type ClientToWorkerMessage,
  type DecodedRunResult,
  type HostRequestMessage,
  type HostResponseMessage,
  type MessagePortLike,
  postToPort,
  resolveCoalesceMs,
  subscribePort,
  type WorkerInitOptions,
  type WorkerRequestMessage,
  type WorkerResponseMessage,
  type WorkerSerializedError,
} from './protocol.ts';
import { cloneDecodedSnapshot, collectTransferables } from './transfer.ts';

/** Configuration for `attachPineWorker`. */
export interface PineWorkerHostOptions {
  /** Pre-created `PineEngine` (e.g. a test double or an already-instantiated engine). */
  readonly engine?: PineEngine;
  /** Whether the host pointer is coarse (touch -> 250 ms coalescing; desktop -> 100 ms). */
  readonly coarsePointer?: boolean;
  /** Explicit output coalescing interval in ms (overrides `coarsePointer`; 0 disables). */
  readonly coalesceMs?: number;
  /** Injectable clock in milliseconds used for coalescing windows (defaults to `Date.now`). */
  readonly nowMs?: () => number;
}

/** Handle returned by `attachPineWorker`. */
export interface PineWorkerHost {
  /** Updates the coalescing interval explicitly in milliseconds (0 disables). */
  setCoalesceMs(ms: number): void;
  /** Switches between coarse pointer (250 ms) and desktop (100 ms) coalescing. */
  setCoarsePointer(coarse: boolean): void;
  /** Detaches listeners, cancels pending timers, and rejects any in-flight host callbacks. */
  dispose(): void;
}

interface PendingRun {
  id: number;
  options: { readonly nowMs: number; readonly visibleRange?: [number, number] | null };
  readonly supersededIds: number[];
}

interface InstanceQueueState {
  inFlight: boolean;
  pending: PendingRun | null;
  timer: ReturnType<typeof setTimeout> | null;
  lastEmitAt: number | null;
  lastBarCount: number;
}

interface PendingHostCall {
  readonly resolve: (value: Float64Array | string | null) => void;
  readonly reject: (error: Error) => void;
}

function serializeError(error: unknown): WorkerSerializedError {
  if (error instanceof EngineFaultError) {
    return { kind: 'engine_fault', fault: error.fault };
  }
  if (error instanceof Error) {
    return { kind: 'worker_error', message: error.message, name: error.name };
  }
  return { kind: 'worker_error', message: String(error) };
}

function deserializeHostError(error: WorkerSerializedError): Error {
  if (error.kind === 'engine_fault') return new EngineFaultError(error.fault);
  const err = new Error(error.message);
  if (error.kind === 'worker_error' && error.name !== undefined) err.name = error.name;
  return err;
}

function isClientMessage(data: unknown): data is ClientToWorkerMessage {
  if (typeof data !== 'object' || data === null) return false;
  const record = data as Record<string, unknown>;
  return record.kind === 'request' || record.kind === 'host_response';
}

function decodeRunResult(result: RunResult): DecodedRunResult {
  if (result.kind === 'failed') return result;
  return {
    kind: 'output',
    delta: decodeDelta(result.delta),
    alerts: result.alerts,
    logs: result.logs,
    error: result.error,
    rebuilt: result.rebuilt,
  };
}

/**
 * Builds the response sent to a `run` request that was superseded by a newer `run` for the same
 * instance. Keeps every caller's `PineOutputStore` consistent without re-firing alerts or sharing
 * detached `ArrayBuffer`s with the winning `run`.
 */
function supersededResponseFor(
  winner: DecodedRunResult,
  fallbackBarCount: number,
): { readonly result: DecodedRunResult; readonly transfer: ArrayBuffer[] } {
  if (winner.kind === 'failed') {
    return { result: winner, transfer: [] };
  }
  if (winner.delta.base !== null) {
    const noopDelta: DecodedOutputDelta = {
      rev: winner.delta.base,
      base: winner.delta.base,
      barCount: fallbackBarCount,
      series: [],
      drawings: [],
      removed: [],
      strategy: null,
    };
    return {
      result: {
        kind: 'output',
        delta: noopDelta,
        alerts: [],
        logs: null,
        error: null,
        rebuilt: false,
      },
      transfer: [],
    };
  }
  const clonedDelta: DecodedOutputDelta = {
    rev: winner.delta.rev,
    base: null,
    full: cloneDecodedSnapshot(winner.delta.full),
  };
  return {
    result: {
      kind: 'output',
      delta: clonedDelta,
      alerts: [],
      logs: null,
      error: winner.error,
      rebuilt: winner.rebuilt,
    },
    transfer: collectTransferables(clonedDelta),
  };
}

/**
 * Wires a bidirectional message port to the shared Pine worker loop.
 * Decoded output deltas cross with their `Float64Array`/`Uint8Array` buffers transferred.
 */
export function attachPineWorker(
  port: MessagePortLike,
  options: PineWorkerHostOptions = {},
): PineWorkerHost {
  const now = options.nowMs ?? (() => Date.now());
  let coalesceMs = resolveCoalesceMs(options);
  let disposed = false;

  let engine: PineEngine | null = options.engine ?? null;
  let enginePromise: Promise<PineEngine> | null = engine !== null ? Promise.resolve(engine) : null;

  let serialQueue: Promise<void> = Promise.resolve();
  const instanceQueues = new Map<InstanceId, InstanceQueueState>();
  const instanceFeeds = new Map<InstanceId, FeedId>();

  let nextHostCallId = 1;
  const pendingHostCalls = new Map<number, PendingHostCall>();

  function sendOk(id: number, value: unknown, transfer?: ArrayBuffer[]): void {
    if (disposed) return;
    const message: WorkerResponseMessage = { kind: 'response', id, ok: true, value };
    postToPort(port, message, transfer);
  }

  function sendError(id: number, error: unknown): void {
    if (disposed) return;
    const message: WorkerResponseMessage = {
      kind: 'response',
      id,
      ok: false,
      error: serializeError(error),
    };
    postToPort(port, message);
  }

  type HostCallPayload =
    | { readonly method: 'security_candles'; readonly request: SecurityRequest }
    | { readonly method: 'library_source'; readonly path: LibraryPath };

  function callHost(request: HostCallPayload): Promise<Float64Array | string | null> {
    if (disposed) {
      return Promise.reject(new Error('worker was disposed'));
    }
    const callId = nextHostCallId;
    nextHostCallId += 1;
    return new Promise<Float64Array | string | null>((resolve, reject) => {
      pendingHostCalls.set(callId, { resolve, reject });
      const message: HostRequestMessage =
        request.method === 'security_candles'
          ? {
              kind: 'host_request',
              callId,
              method: 'security_candles',
              request: request.request,
            }
          : {
              kind: 'host_request',
              callId,
              method: 'library_source',
              path: request.path,
            };
      postToPort(port, message);
    });
  }

  function makeSecurityBridge(): SecurityDataSource {
    return {
      async candles(request: SecurityRequest): Promise<Float64Array | null> {
        const result = await callHost({ method: 'security_candles', request });
        return result instanceof Float64Array ? result : null;
      },
    };
  }

  function makeLibraryBridge(): LibrarySource {
    return {
      async source(path: LibraryPath): Promise<string | null> {
        const result = await callHost({ method: 'library_source', path });
        return typeof result === 'string' ? result : null;
      },
    };
  }

  function buildEngine(init: WorkerInitOptions): Promise<PineEngine> {
    if (init.coalesceMs !== undefined || init.coarsePointer !== undefined) {
      coalesceMs = resolveCoalesceMs(init);
    }
    if (options.engine !== undefined) {
      engine = options.engine;
      enginePromise = Promise.resolve(options.engine);
      return enginePromise;
    }
    const instance = createPineTsEngine({
      ...(init.hasSecurity === true ? { security: makeSecurityBridge() } : {}),
      ...(init.hasLibraries === true ? { libraries: makeLibraryBridge() } : {}),
    });
    engine = instance;
    enginePromise = Promise.resolve(instance);
    return enginePromise;
  }

  function ensureEngine(): Promise<PineEngine> {
    if (engine !== null) return Promise.resolve(engine);
    if (enginePromise !== null) return enginePromise;
    return buildEngine({});
  }

  function enqueueSerial<T>(task: () => Promise<T>): Promise<T> {
    const run = serialQueue.then(task, task);
    serialQueue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  function getOrCreateQueue(id: InstanceId): InstanceQueueState {
    let state = instanceQueues.get(id);
    if (state === undefined) {
      state = {
        inFlight: false,
        pending: null,
        timer: null,
        lastEmitAt: null,
        lastBarCount: 0,
      };
      instanceQueues.set(id, state);
    }
    return state;
  }

  function cancelPendingRun(id: InstanceId, reason: EngineFaultError): void {
    const state = instanceQueues.get(id);
    if (state === undefined) return;
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    if (state.pending !== null) {
      const dropped = state.pending;
      state.pending = null;
      for (const supersededId of dropped.supersededIds) {
        sendError(supersededId, reason);
      }
      sendError(dropped.id, reason);
    }
  }

  function runInstanceJob(id: InstanceId, state: InstanceQueueState): void {
    state.inFlight = true;
    void enqueueSerial(async () => {
      let job: PendingRun | null = null;
      try {
        if (disposed) return;
        job = state.pending;
        if (job === null) return;
        state.pending = null;

        const targetEngine = await ensureEngine();
        const raw = await targetEngine.run(id, job.options);
        if (disposed) return;

        const decoded = decodeRunResult(raw);
        const prevBarCount = state.lastBarCount;
        state.lastEmitAt = now();
        if (decoded.kind === 'output') {
          state.lastBarCount =
            decoded.delta.base === null ? decoded.delta.full.barCount : decoded.delta.barCount;
        }

        // Settle superseded requests first so a caller applying responses in arrival order stays
        // in sync with `PineOutputStore`, then transfer the winning delta's buffers zero-copy.
        for (const supersededId of job.supersededIds) {
          const fallback = supersededResponseFor(decoded, prevBarCount);
          sendOk(supersededId, fallback.result, fallback.transfer);
        }

        const transfer = decoded.kind === 'output' ? collectTransferables(decoded.delta) : [];
        sendOk(job.id, decoded, transfer);
      } catch (error) {
        if (job !== null && !disposed) {
          for (const supersededId of job.supersededIds) {
            sendError(supersededId, error);
          }
          sendError(job.id, error);
        }
      } finally {
        state.inFlight = false;
        if (!disposed && state.pending !== null) {
          scheduleRun(id);
        }
      }
    });
  }

  function scheduleRun(id: InstanceId): void {
    if (disposed) return;
    const state = instanceQueues.get(id);
    if (state === undefined || state.inFlight || state.pending === null || state.timer !== null) {
      return;
    }
    if (coalesceMs > 0 && state.lastEmitAt !== null) {
      const elapsed = now() - state.lastEmitAt;
      const remaining = coalesceMs - elapsed;
      if (remaining > 0) {
        state.timer = setTimeout(() => {
          state.timer = null;
          if (!disposed && !state.inFlight && state.pending !== null) {
            runInstanceJob(id, state);
          }
        }, remaining);
        return;
      }
    }
    runInstanceJob(id, state);
  }

  function handleRunRequest(
    requestId: number,
    instanceId: InstanceId,
    runOptions: { readonly nowMs: number; readonly visibleRange?: [number, number] | null },
  ): void {
    const state = getOrCreateQueue(instanceId);
    if (state.pending !== null) {
      state.pending.supersededIds.push(state.pending.id);
      state.pending.id = requestId;
      state.pending.options = runOptions;
    } else {
      state.pending = {
        id: requestId,
        options: runOptions,
        supersededIds: [],
      };
    }
    scheduleRun(instanceId);
  }

  function handleRequest(message: WorkerRequestMessage): void {
    if (message.method === 'run') {
      const [instanceId, runOptions] = message.args;
      handleRunRequest(message.id, instanceId, runOptions);
      return;
    }

    if (message.method === 'configure') {
      const [config] = message.args;
      coalesceMs = resolveCoalesceMs(config);
      sendOk(message.id, undefined);
      return;
    }

    if (message.method === 'init') {
      const [initOptions] = message.args;
      void enqueueSerial(async () => {
        try {
          await buildEngine(initOptions);
          sendOk(message.id, undefined);
        } catch (error) {
          sendError(message.id, error);
        }
      });
      return;
    }

    void enqueueSerial(async () => {
      try {
        const target = await ensureEngine();
        switch (message.method) {
          case 'catalog': {
            sendOk(message.id, await target.catalog());
            return;
          }
          case 'compile': {
            const [source] = message.args;
            sendOk(message.id, await target.compile(source));
            return;
          }
          case 'inputActivity': {
            const [source, values] = message.args;
            sendOk(message.id, await target.inputActivity(source, values));
            return;
          }
          case 'createFeed': {
            const [feed, symbol, bars, opts] = message.args;
            await target.createFeed(feed, symbol, bars, opts);
            sendOk(message.id, undefined);
            return;
          }
          case 'spliceFeed': {
            const [feed, from, bars] = message.args;
            await target.spliceFeed(feed, from, bars);
            sendOk(message.id, undefined);
            return;
          }
          case 'prependFeed': {
            const [feed, bars] = message.args;
            await target.prependFeed(feed, bars);
            sendOk(message.id, undefined);
            return;
          }
          case 'dropFeed': {
            const [feed] = message.args;
            for (const [instId, instFeed] of [...instanceFeeds.entries()]) {
              if (instFeed === feed) {
                cancelPendingRun(
                  instId,
                  new EngineFaultError({
                    kind: 'unknown_instance',
                    message: `feed ${feed} was dropped before run executed`,
                  }),
                );
                instanceQueues.delete(instId);
                instanceFeeds.delete(instId);
              }
            }
            await target.dropFeed(feed);
            sendOk(message.id, undefined);
            return;
          }
          case 'createInstance': {
            const [id, spec] = message.args;
            const prevState = instanceQueues.get(id);
            let hadTimer = false;
            if (prevState !== undefined) {
              if (prevState.timer !== null) {
                clearTimeout(prevState.timer);
                prevState.timer = null;
                hadTimer = true;
              }
              prevState.lastEmitAt = null;
            }
            const result = await target.createInstance(id, spec);
            if (result.kind === 'created') {
              instanceFeeds.set(id, spec.feed);
            } else {
              instanceFeeds.delete(id);
            }
            sendOk(message.id, result);
            if (hadTimer && prevState !== undefined && prevState.pending !== null) {
              scheduleRun(id);
            }
            return;
          }
          case 'setStyle': {
            const [id, overrides] = message.args;
            const delta = await target.setStyle(id, overrides);
            const decoded = decodeDelta(delta);
            const state = instanceQueues.get(id);
            if (state !== undefined) {
              state.lastBarCount = decoded.base === null ? decoded.full.barCount : decoded.barCount;
            }
            sendOk(message.id, decoded, collectTransferables(decoded));
            return;
          }
          case 'styleRows': {
            const [id] = message.args;
            sendOk(message.id, await target.styleRows(id));
            return;
          }
          case 'dropInstance': {
            const [id] = message.args;
            cancelPendingRun(
              id,
              new EngineFaultError({
                kind: 'unknown_instance',
                message: `instance ${id} was dropped before run executed`,
              }),
            );
            instanceQueues.delete(id);
            instanceFeeds.delete(id);
            await target.dropInstance(id);
            sendOk(message.id, undefined);
            return;
          }
        }
      } catch (error) {
        sendError(message.id, error);
      }
    });
  }

  function handleHostResponse(message: HostResponseMessage): void {
    const pending = pendingHostCalls.get(message.callId);
    if (pending === undefined) return;
    pendingHostCalls.delete(message.callId);
    if (message.ok) {
      pending.resolve(message.value);
    } else {
      pending.reject(deserializeHostError(message.error));
    }
  }

  const detach = subscribePort(port, (data) => {
    if (disposed || !isClientMessage(data)) return;
    if (data.kind === 'request') {
      handleRequest(data);
    } else {
      handleHostResponse(data);
    }
  });

  return {
    setCoalesceMs(ms: number): void {
      coalesceMs = Math.max(0, ms);
    },
    setCoarsePointer(coarse: boolean): void {
      coalesceMs = resolveCoalesceMs({ coarsePointer: coarse });
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      detach();
      for (const state of instanceQueues.values()) {
        if (state.timer !== null) {
          clearTimeout(state.timer);
          state.timer = null;
        }
        state.pending = null;
      }
      instanceQueues.clear();
      instanceFeeds.clear();
      const disposedError = new Error('worker was disposed');
      for (const pending of pendingHostCalls.values()) {
        pending.reject(disposedError);
      }
      pendingHostCalls.clear();
    },
  };
}
