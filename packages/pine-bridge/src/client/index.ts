// Message-passing `PineEngine` client over any `postMessage`-style port (browser `Worker`, the
// server's engine process, or in-process `MessageChannel`). Correlates requests
// with responses, bridges `SecurityDataSource` and `LibrarySource` callbacks, and runs a 15 s
// configurable watchdog that terminates and respawns a hung worker.
import type {
  BuiltinCatalog,
  CompileResult,
  CreateResult,
  FeedId,
  InputValues,
  InstanceId,
  InstanceSpec,
  LibrarySource,
  OutputDelta,
  PineEngine,
  RunResult,
  SecurityDataSource,
  StyleRow,
  SymbolInfo,
} from '@md/protocol/pine';
import type { DecodedOutputDelta } from '../decode/index.ts';
import { EngineFaultError } from '../pinets/faults.ts';
import {
  closeOrTerminatePort,
  type DecodedRunResult,
  encodeDelta,
  type HostRequestMessage,
  type HostResponseMessage,
  type MessagePortLike,
  postToPort,
  subscribePort,
  type WorkerConfigureOptions,
  type WorkerInitOptions,
  type WorkerMethodArgs,
  type WorkerMethodName,
  type WorkerMethodResults,
  type WorkerRequestMessage,
  type WorkerResponseMessage,
  type WorkerSerializedError,
  type WorkerToClientMessage,
} from '../worker/index.ts';

/** Default watchdog timeout in milliseconds before a hung worker is terminated and respawned. */
// Above the engine's own 10 s deadline (docs/pine-ts.md §4.i), so a run that is too long reports
// PINE8007 itself first. The watchdog catches a worker that stopped answering, such as a single
// bar that never yields.
export const DEFAULT_WATCHDOG_MS = 25_000;

/** Error kinds produced by the worker client itself. */
export const WORKER_ENGINE_ERROR_KINDS = ['deadline', 'disposed', 'worker_error'] as const;
export type WorkerEngineErrorKind = (typeof WORKER_ENGINE_ERROR_KINDS)[number];

/** Typed error thrown when a worker call hits the watchdog deadline, fails, or is disposed. */
export class WorkerEngineError extends Error {
  readonly kind: WorkerEngineErrorKind;
  readonly code: WorkerEngineErrorKind;

  constructor(kind: WorkerEngineErrorKind, message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'WorkerEngineError';
    this.kind = kind;
    this.code = kind;
  }
}

/** Configuration for `createWorkerEngine`. */
export interface WorkerEngineOptions {
  /** Watchdog timeout in ms before terminating and respawning a hung worker (default: 25_000). */
  readonly watchdogMs?: number;
  /**
   * Factory invoked by the watchdog after terminating a hung worker to create its replacement.
   * May return a port synchronously or as a promise.
   */
  readonly respawn?: () => MessagePortLike | Promise<MessagePortLike>;
  /** Optional `init` payload sent automatically on startup and after every respawn. */
  readonly init?: WorkerInitOptions;
  /** Host-side `request.security` data source bridged to worker callbacks. */
  readonly security?: SecurityDataSource;
  /** Host-side `import` library resolver bridged to worker callbacks. */
  readonly libraries?: LibrarySource;
}

/**
 * `PineEngine` backed by a worker port, plus zero-copy decoded variants (`runDecoded`,
 * `setStyleDecoded`), runtime coalescing configuration, and lifecycle cleanup.
 */
export interface WorkerPineEngine extends PineEngine {
  /** Runs an instance and returns the transferred `DecodedRunResult` directly. */
  runDecoded(
    id: InstanceId,
    o: { readonly nowMs: number; readonly visibleRange?: [number, number] | null },
  ): Promise<DecodedRunResult>;
  /** Replaces style overrides and returns the transferred `DecodedOutputDelta` directly. */
  setStyleDecoded(id: InstanceId, overrides: Record<string, string>): Promise<DecodedOutputDelta>;
  /** Updates worker coalescing / coarse-pointer settings at runtime. */
  configure(options: WorkerConfigureOptions): Promise<void>;
  /** Detaches listeners, cancels timers, and terminates/closes the current worker port. */
  dispose(): void;
}

interface PendingRequest {
  readonly id: number;
  readonly method: WorkerMethodName;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

function isWorkerMessage(data: unknown): data is WorkerToClientMessage {
  if (typeof data !== 'object' || data === null) return false;
  const record = data as Record<string, unknown>;
  return record.kind === 'response' || record.kind === 'host_request';
}

function deserializeError(error: WorkerSerializedError): Error {
  switch (error.kind) {
    case 'engine_fault':
      return new EngineFaultError(error.fault);
    case 'deadline':
      return new WorkerEngineError('deadline', error.message);
    case 'worker_error': {
      const err = new WorkerEngineError('worker_error', error.message);
      if (error.name !== undefined) err.name = error.name;
      return err;
    }
  }
}

function serializeHostError(error: unknown): WorkerSerializedError {
  if (error instanceof EngineFaultError) {
    return { kind: 'engine_fault', fault: error.fault };
  }
  if (error instanceof Error) {
    return { kind: 'worker_error', message: error.message, name: error.name };
  }
  return { kind: 'worker_error', message: String(error) };
}

/**
 * Wraps any `postMessage`-style port in a `PineEngine` client with request/response correlation,
 * host callback bridging (`security`/`libraries`), and a watchdog that respawns a hung worker.
 */
export function createWorkerEngine(
  initialPort: MessagePortLike,
  options: WorkerEngineOptions = {},
): WorkerPineEngine {
  const watchdogMs = options.watchdogMs ?? DEFAULT_WATCHDOG_MS;
  const respawnFn = options.respawn;
  const security = options.security;
  const libraries = options.libraries;
  const baseInit: WorkerInitOptions | undefined =
    options.init !== undefined
      ? {
          ...options.init,
          hasSecurity: options.init.hasSecurity ?? security !== undefined,
          hasLibraries: options.init.hasLibraries ?? libraries !== undefined,
        }
      : undefined;

  let activePort: MessagePortLike = initialPort;
  let detachPort: () => void = () => {};
  let disposed = false;
  let nextId = 1;
  let readyPromise: Promise<void> | null = null;
  let lastConfigure: WorkerConfigureOptions | null = null;

  const pending = new Map<number, PendingRequest>();

  function clearPendingTimer(entry: PendingRequest): void {
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }

  function settleTimedOut(entries: PendingRequest[], message: string): void {
    for (const entry of entries) {
      clearPendingTimer(entry);
      if (entry.method === 'run') {
        const failed: DecodedRunResult = {
          kind: 'failed',
          failure: { code: 'deadline', message },
        };
        entry.resolve(failed);
      } else {
        entry.reject(new WorkerEngineError('deadline', message));
      }
    }
  }

  function handleHostRequest(port: MessagePortLike, message: HostRequestMessage): void {
    const run = async (): Promise<void> => {
      try {
        let value: Float64Array | string | null = null;
        if (message.method === 'security_candles') {
          value = security !== undefined ? await security.candles(message.request) : null;
        } else {
          value = libraries !== undefined ? await libraries.source(message.path) : null;
        }
        if (disposed || port !== activePort) return;
        const reply: HostResponseMessage = {
          kind: 'host_response',
          callId: message.callId,
          ok: true,
          value,
        };
        postToPort(port, reply);
      } catch (error) {
        if (disposed || port !== activePort) return;
        const reply: HostResponseMessage = {
          kind: 'host_response',
          callId: message.callId,
          ok: false,
          error: serializeHostError(error),
        };
        postToPort(port, reply);
      }
    };
    void run();
  }

  function handleResponse(message: WorkerResponseMessage): void {
    const entry = pending.get(message.id);
    if (entry === undefined) return;
    pending.delete(message.id);
    clearPendingTimer(entry);
    if (message.ok) {
      entry.resolve(message.value);
    } else {
      entry.reject(deserializeError(message.error));
    }
  }

  function attachPort(port: MessagePortLike): void {
    detachPort();
    activePort = port;
    detachPort = subscribePort(port, (data) => {
      if (disposed || port !== activePort || !isWorkerMessage(data)) return;
      if (data.kind === 'response') {
        handleResponse(data);
      } else {
        handleHostRequest(port, data);
      }
    });
  }

  function sendRaw<K extends WorkerMethodName>(
    method: K,
    args: WorkerMethodArgs[K],
  ): Promise<WorkerMethodResults[K]> {
    if (disposed) {
      return Promise.reject(new WorkerEngineError('disposed', 'the worker engine was disposed'));
    }

    const id = nextId;
    nextId += 1;

    return new Promise<WorkerMethodResults[K]>((resolve, reject) => {
      const entry: PendingRequest = {
        id,
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer: null,
      };
      if (watchdogMs > 0 && Number.isFinite(watchdogMs)) {
        entry.timer = setTimeout(() => {
          triggerWatchdog(id);
        }, watchdogMs);
      }
      pending.set(id, entry);

      const message = {
        kind: 'request',
        id,
        method,
        args,
      } as WorkerRequestMessage<K>;
      postToPort(activePort, message);
    });
  }

  function initializeActivePort(): Promise<void> | null {
    if (baseInit === undefined && lastConfigure === null) return null;
    const tasks: Promise<void>[] = [];
    if (baseInit !== undefined) {
      tasks.push(sendRaw('init', [baseInit]).then(() => {}));
    }
    if (lastConfigure !== null) {
      tasks.push(sendRaw('configure', [lastConfigure]).then(() => {}));
    }
    const combined = Promise.all(tasks).then(() => {});
    // Avoid unhandled rejection warnings if disposed before a caller awaits a method.
    combined.catch(() => {});
    return combined;
  }

  function triggerWatchdog(timedOutId: number): void {
    if (disposed || !pending.has(timedOutId)) return;

    const interrupted = [...pending.values()];
    pending.clear();
    for (const entry of interrupted) {
      clearPendingTimer(entry);
    }

    const deadPort = activePort;
    detachPort();
    detachPort = () => {};
    void closeOrTerminatePort(deadPort);

    if (respawnFn !== undefined) {
      const next = respawnFn();
      if (next instanceof Promise) {
        const boot = next.then(async (freshPort) => {
          if (disposed) {
            await closeOrTerminatePort(freshPort);
            return;
          }
          attachPort(freshPort);
          const init = initializeActivePort();
          if (init !== null) await init;
        });
        boot.catch(() => {});
        readyPromise = boot;
      } else {
        attachPort(next);
        readyPromise = initializeActivePort();
      }
    }

    settleTimedOut(interrupted, `worker watchdog timed out after ${watchdogMs} ms`);
  }

  async function call<K extends WorkerMethodName>(
    method: K,
    args: WorkerMethodArgs[K],
  ): Promise<WorkerMethodResults[K]> {
    if (disposed) {
      throw new WorkerEngineError('disposed', 'the worker engine was disposed');
    }
    if (readyPromise !== null) {
      try {
        await readyPromise;
      } catch (error) {
        if (method === 'run' && error instanceof WorkerEngineError && error.kind === 'deadline') {
          const failed: DecodedRunResult = {
            kind: 'failed',
            failure: { code: 'deadline', message: error.message },
          };
          return failed as WorkerMethodResults[K];
        }
        throw error;
      }
    }
    return sendRaw(method, args);
  }

  attachPort(initialPort);
  readyPromise = initializeActivePort();

  return {
    catalog(): Promise<BuiltinCatalog> {
      return call('catalog', []);
    },

    compile(source: string): Promise<CompileResult> {
      return call('compile', [source]);
    },

    inputActivity(source: string, values: InputValues): Promise<Record<string, boolean>> {
      return call('inputActivity', [source, values]);
    },

    async createFeed(
      feed: FeedId,
      symbol: SymbolInfo,
      bars: Float64Array,
      o?: { barSeconds?: number },
    ): Promise<void> {
      await call('createFeed', o === undefined ? [feed, symbol, bars] : [feed, symbol, bars, o]);
    },

    async spliceFeed(feed: FeedId, from: number, bars: Float64Array): Promise<void> {
      await call('spliceFeed', [feed, from, bars]);
    },

    async prependFeed(feed: FeedId, bars: Float64Array): Promise<void> {
      await call('prependFeed', [feed, bars]);
    },

    async dropFeed(feed: FeedId): Promise<void> {
      await call('dropFeed', [feed]);
    },

    createInstance(id: InstanceId, spec: InstanceSpec): Promise<CreateResult> {
      return call('createInstance', [id, spec]);
    },

    runDecoded(
      id: InstanceId,
      o: { readonly nowMs: number; readonly visibleRange?: [number, number] | null },
    ): Promise<DecodedRunResult> {
      return call('run', [id, o]);
    },

    async run(
      id: InstanceId,
      o: { nowMs: number; visibleRange?: [number, number] | null },
    ): Promise<RunResult> {
      const decoded = await call('run', [id, o]);
      if (decoded.kind === 'failed') return decoded;
      return {
        kind: 'output',
        delta: encodeDelta(decoded.delta),
        alerts: decoded.alerts,
        logs: decoded.logs,
        error: decoded.error,
        rebuilt: decoded.rebuilt,
      };
    },

    setStyleDecoded(
      id: InstanceId,
      overrides: Record<string, string>,
    ): Promise<DecodedOutputDelta> {
      return call('setStyle', [id, overrides]);
    },

    async setStyle(id: InstanceId, overrides: Record<string, string>): Promise<OutputDelta> {
      const decoded = await call('setStyle', [id, overrides]);
      return encodeDelta(decoded);
    },

    styleRows(id: InstanceId): Promise<StyleRow[]> {
      return call('styleRows', [id]);
    },

    async dropInstance(id: InstanceId): Promise<void> {
      await call('dropInstance', [id]);
    },

    async configure(config: WorkerConfigureOptions): Promise<void> {
      lastConfigure = { ...lastConfigure, ...config };
      await call('configure', [config]);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      detachPort();
      detachPort = () => {};
      const err = new WorkerEngineError('disposed', 'the worker engine was disposed');
      for (const entry of pending.values()) {
        clearPendingTimer(entry);
        entry.reject(err);
      }
      pending.clear();
      void closeOrTerminatePort(activePort);
    },
  };
}
