// Wire protocol and portable message-port adapter shared between the browser Web Worker host,
// the Node `worker_threads` host, and the `createWorkerEngine` client. Contains no environment-
// specific APIs or `node:` imports.
import type {
  BuiltinCatalog,
  CompileResult,
  CreateResult,
  Diagnostic,
  EngineFault,
  FeedId,
  InputValues,
  InstanceId,
  InstanceSpec,
  LibraryPath,
  LogBatch,
  PineAlertEvent,
  RunResult,
  SecurityRequest,
  StyleRow,
  SymbolInfo,
} from '@md/protocol/pine';
import type { DecodedOutputDelta } from '../decode/index.ts';

/** Default output coalescing interval for fine-pointer (desktop) hosts, in milliseconds. */
export const DESKTOP_COALESCE_MS = 100;

/** Default output coalescing interval for coarse-pointer (touch) hosts, in milliseconds. */
export const COARSE_COALESCE_MS = 250;

/** Decoded `RunOutput`: identical to protocol `RunOutput` except `delta` uses typed arrays. */
export interface DecodedRunOutput {
  readonly kind: 'output';
  readonly delta: DecodedOutputDelta;
  readonly alerts: PineAlertEvent[];
  readonly logs: LogBatch | null;
  readonly error: Diagnostic | null;
  readonly rebuilt: boolean;
}

/** Result of `run` across the worker wire: decoded typed-array output or a typed failure. */
export type DecodedRunResult = DecodedRunOutput | Extract<RunResult, { readonly kind: 'failed' }>;

/** Options sent in the `init` control message when starting or respawning a worker. */
export interface WorkerInitOptions {
  readonly coarsePointer?: boolean;
  readonly coalesceMs?: number;
  readonly hasSecurity?: boolean;
  readonly hasLibraries?: boolean;
}

/** Runtime configuration update for a live worker. */
export interface WorkerConfigureOptions {
  readonly coarsePointer?: boolean;
  readonly coalesceMs?: number;
}

/** Arguments tuple for every `PineEngine` method plus worker control operations. */
export interface WorkerMethodArgs {
  readonly init: readonly [options: WorkerInitOptions];
  readonly configure: readonly [options: WorkerConfigureOptions];
  readonly catalog: readonly [];
  readonly compile: readonly [source: string];
  readonly inputActivity: readonly [source: string, values: InputValues];
  readonly createFeed: readonly [
    feed: FeedId,
    symbol: SymbolInfo,
    bars: Float64Array,
    o?: { readonly barSeconds?: number },
  ];
  readonly spliceFeed: readonly [feed: FeedId, from: number, bars: Float64Array];
  readonly prependFeed: readonly [feed: FeedId, bars: Float64Array];
  readonly dropFeed: readonly [feed: FeedId];
  readonly createInstance: readonly [id: InstanceId, spec: InstanceSpec];
  readonly run: readonly [
    id: InstanceId,
    o: { readonly nowMs: number; readonly visibleRange?: [number, number] | null },
  ];
  readonly setStyle: readonly [id: InstanceId, overrides: Record<string, string>];
  readonly styleRows: readonly [id: InstanceId];
  readonly dropInstance: readonly [id: InstanceId];
}

/** Wire return types for every `PineEngine` method plus worker control operations. */
export interface WorkerMethodResults {
  readonly init: undefined;
  readonly configure: undefined;
  readonly catalog: BuiltinCatalog;
  readonly compile: CompileResult;
  readonly inputActivity: Record<string, boolean>;
  readonly createFeed: undefined;
  readonly spliceFeed: undefined;
  readonly prependFeed: undefined;
  readonly dropFeed: undefined;
  readonly createInstance: CreateResult;
  readonly run: DecodedRunResult;
  readonly setStyle: DecodedOutputDelta;
  readonly styleRows: StyleRow[];
  readonly dropInstance: undefined;
}

export type WorkerMethodName = keyof WorkerMethodArgs;

/** Serialized error envelope crossing the worker boundary. */
export type WorkerSerializedError =
  | { readonly kind: 'engine_fault'; readonly fault: EngineFault }
  | { readonly kind: 'deadline'; readonly message: string }
  | { readonly kind: 'worker_error'; readonly message: string; readonly name?: string };

/** Client -> worker RPC request. */
export type WorkerRequestMessage<K extends WorkerMethodName = WorkerMethodName> = {
  readonly [M in K]: {
    readonly kind: 'request';
    readonly id: number;
    readonly method: M;
    readonly args: WorkerMethodArgs[M];
  };
}[K];

/** Worker -> client RPC response. */
export type WorkerResponseMessage =
  | {
      readonly kind: 'response';
      readonly id: number;
      readonly ok: true;
      readonly value: unknown;
    }
  | {
      readonly kind: 'response';
      readonly id: number;
      readonly ok: false;
      readonly error: WorkerSerializedError;
    };

/** Worker -> client callback request (for `SecurityDataSource` and `LibrarySource`). */
export type HostRequestMessage =
  | {
      readonly kind: 'host_request';
      readonly callId: number;
      readonly method: 'security_candles';
      readonly request: SecurityRequest;
    }
  | {
      readonly kind: 'host_request';
      readonly callId: number;
      readonly method: 'library_source';
      readonly path: LibraryPath;
    };

/** Client -> worker callback response. */
export type HostResponseMessage =
  | {
      readonly kind: 'host_response';
      readonly callId: number;
      readonly ok: true;
      readonly value: Float64Array | string | null;
    }
  | {
      readonly kind: 'host_response';
      readonly callId: number;
      readonly ok: false;
      readonly error: WorkerSerializedError;
    };

export type ClientToWorkerMessage = WorkerRequestMessage | HostResponseMessage;
export type WorkerToClientMessage = WorkerResponseMessage | HostRequestMessage;

/** A DOM / WHATWG `Worker`, `DedicatedWorkerGlobalScope`, or `MessagePort`. */
export interface EventTargetPort {
  postMessage(message: unknown): void;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  start?(): void;
  close?(): void;
  terminate?(): unknown;
}

/** A Node `worker_threads` `Worker` or EventEmitter-style port. */
export interface EventEmitterPort {
  postMessage(message: unknown): void;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
  on(event: 'message', listener: (data: unknown) => void): unknown;
  off(event: 'message', listener: (data: unknown) => void): unknown;
  close?(): void;
  terminate?(): unknown;
}

/** Any `postMessage`-style bidirectional port supported by both browser and Node hosts. */
export type MessagePortLike = EventTargetPort | EventEmitterPort;

/** Resolves the effective coalescing interval in ms from explicit `coalesceMs` or `coarsePointer`. */
export function resolveCoalesceMs(options?: {
  readonly coalesceMs?: number;
  readonly coarsePointer?: boolean;
}): number {
  if (options?.coalesceMs !== undefined) {
    return Math.max(0, options.coalesceMs);
  }
  return options?.coarsePointer ? COARSE_COALESCE_MS : DESKTOP_COALESCE_MS;
}

/** Posts a message to `port`, passing `transfer` only when non-empty. */
export function postToPort(
  port: MessagePortLike,
  message: unknown,
  transfer?: ArrayBuffer[],
): void {
  if (transfer !== undefined && transfer.length > 0) {
    port.postMessage(message, transfer);
  } else {
    port.postMessage(message);
  }
}

/** Attaches a message listener to any `MessagePortLike` and returns a detach function. */
export function subscribePort(
  port: MessagePortLike,
  onMessage: (data: unknown) => void,
): () => void {
  if ('addEventListener' in port && typeof port.addEventListener === 'function') {
    const listener = (event: { readonly data: unknown }): void => {
      onMessage(event.data);
    };
    port.addEventListener('message', listener);
    port.start?.();
    return () => {
      port.removeEventListener('message', listener);
    };
  }
  const emitter = port as EventEmitterPort;
  const listener = (data: unknown): void => {
    onMessage(data);
  };
  emitter.on('message', listener);
  return () => {
    emitter.off('message', listener);
  };
}

/** Terminates a worker port or closes a message port, ignoring shutdown errors. */
export function closeOrTerminatePort(port: MessagePortLike): Promise<void> {
  if (typeof port.terminate === 'function') {
    const result = port.terminate();
    return Promise.resolve(result).then(
      () => {},
      () => {},
    );
  }
  if (typeof port.close === 'function') {
    try {
      port.close();
    } catch {
      // Ignore already-closed ports.
    }
  }
  return Promise.resolve();
}
