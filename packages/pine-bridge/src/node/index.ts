// The server's Pine engine in a child process of its own (docs/pine-ts.md §4.k). A script will run
// as JavaScript once PineTS is the engine, so the engine is forked under Node's permission model:
// it reads its code and `node_modules`, and nothing else, and it cannot write a file,
// start a process or a worker, load an addon, use WASI, open the inspector or reach the network.
// Its market data and libraries come from this process over IPC, as the worker protocol's
// `host_request`s. This is the only folder in `@md/pine-bridge` that imports `node:`.
import { type ChildProcess, fork, type Serializable } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { LibrarySource, SecurityDataSource } from '@md/protocol/pine';
import { createWorkerEngine, type WorkerPineEngine } from '../client/index.ts';
import type { EventEmitterPort } from '../worker/index.ts';

/** The child's V8 old-generation heap limit in MiB, as the worker thread had. */
export const DEFAULT_CHILD_MAX_OLD_GEN_MB = 512;

/** The engine's child entry. */
const PINE_CHILD_ENTRY = fileURLToPath(new URL('./child.ts', import.meta.url));

/** Every workspace package, the child's code among them, with their `node_modules` links. */
const PACKAGES_DIR = fileURLToPath(new URL('../../../', import.meta.url));

/** The workspace's installed packages, where the links in `PACKAGES_DIR` lead. */
const NODE_MODULES_DIR = fileURLToPath(new URL('../../../../node_modules/', import.meta.url));

/** How the engine's child is forked. */
export interface PineChildOptions {
  /** V8 old-generation heap limit in MiB (default `DEFAULT_CHILD_MAX_OLD_GEN_MB`). */
  readonly maxOldGenerationSizeMb?: number;
  /**
   * Paths the child may read under `--permission`. Defaults to the workspace `packages/` and
   * `node_modules/` directories; a bundled server restricts this to its own app directory.
   */
  readonly allowFsRead?: readonly string[];
}

/**
 * Forks `entry` as the engine's child. By default it may read the packages and `node_modules`,
 * which hold its code; never the repository's root, which holds the data folder
 * (`apps/server/data`) when the server runs from there. When running from the server bundle,
 * `allowFsRead` narrows this to the bundle's directory alone. Without `--allow-fs-write`,
 * `--allow-child-process`, `--allow-worker`, `--allow-addons`, `--allow-wasi` and
 * `--allow-inspector`, each of those is refused inside it. Node 24's permission model has no
 * network permission, so the engine's child takes its own network away before it loads the engine
 * (`offline.ts`). The environment is not passed on, so a script reads neither the server's secrets
 * (`MD_MASTER_KEY`) nor a `NODE_OPTIONS` that could load code before the permissions hold.
 */
export function forkPineChild(entry: string, options: PineChildOptions = {}): ChildProcess {
  const reads = options.allowFsRead ?? [PACKAGES_DIR, NODE_MODULES_DIR];
  const heapMb = options.maxOldGenerationSizeMb ?? DEFAULT_CHILD_MAX_OLD_GEN_MB;
  return fork(entry, [], {
    // No `--stack-size`: on a main thread it can outgrow the OS's stack and crash the process. The
    // bridge's nesting check (256 brackets, 512 operators) keeps scripts well inside V8's default.
    execArgv: [
      '--permission',
      ...reads.map((path) => `--allow-fs-read=${path}`),
      `--max-old-space-size=${heapMb}`,
    ],
    env: {},
    // Float64Array, Uint8Array and Map cross as themselves.
    serialization: 'advanced',
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
}

/** Kills `child` and resolves once it has exited. */
export function stopPineChild(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    child.once('exit', () => resolve());
    // Not SIGTERM: a script could listen for it and stay.
    child.kill('SIGKILL');
  });
}

/**
 * The worker protocol's port to `child`. IPC copies every message, so the transfer list the
 * worker loop passes is dropped and nothing is detached on either side.
 */
function childProcessPort(child: ChildProcess): EventEmitterPort {
  // Without a listener, an `error` (a fork or a kill that failed) would be thrown in the server.
  // A child that failed to start never answers, and the client's watchdog replaces it.
  child.on('error', () => {});
  return {
    postMessage(message: unknown): void {
      // A send to a child that has exited fails into this callback, not as an `error`; the
      // watchdog answers for the call.
      child.send(message as Serializable, () => {});
    },
    on(event, listener) {
      return child.on(event, listener);
    },
    off(event, listener) {
      return child.off(event, listener);
    },
    terminate(): Promise<void> {
      return stopPineChild(child);
    },
  };
}

/** Configuration for `createChildPineEngine`. */
export interface ChildPineEngineOptions extends PineChildOptions {
  /** Child entry module to fork (default: the unbundled `child.ts` beside this module). */
  readonly entry?: string;
  /** Milliseconds a call may take before the child is killed and forked again (default 25_000). */
  readonly watchdogMs?: number;
  /** Output coalescing interval in ms (0: every run answers at once). */
  readonly coalesceMs?: number;
  /** Where the child's `request.security` candles come from. */
  readonly security?: SecurityDataSource;
  /** Where the child's `import`ed libraries come from. */
  readonly libraries?: LibrarySource;
}

/** A `PineEngine` running in a child process. */
export interface ChildPineEngine extends WorkerPineEngine {
  /** The process id of the child running the engine now; the watchdog's replacement has another. */
  readonly pid: number | undefined;
  /** Disposes the client and resolves once its child has exited. */
  close(): Promise<void>;
}

/**
 * Forks the engine's child and returns a `PineEngine` client over its IPC channel: the worker
 * protocol, its queue and coalescing, and the watchdog, which kills a child that stops answering,
 * forks a new one and answers the run `failed: deadline`.
 */
export function createChildPineEngine(options: ChildPineEngineOptions = {}): ChildPineEngine {
  const entry = options.entry ?? PINE_CHILD_ENTRY;
  let current: ChildProcess | null = null;

  function spawnChild(): EventEmitterPort {
    const child = forkPineChild(entry, {
      maxOldGenerationSizeMb: options.maxOldGenerationSizeMb,
      allowFsRead: options.allowFsRead,
    });
    current = child;
    return childProcessPort(child);
  }

  const client = createWorkerEngine(spawnChild(), {
    watchdogMs: options.watchdogMs,
    respawn: spawnChild,
    init: { coalesceMs: options.coalesceMs },
    security: options.security,
    libraries: options.libraries,
  });

  return {
    ...client,
    get pid(): number | undefined {
      return current?.pid;
    },
    async close(): Promise<void> {
      const child = current;
      current = null;
      client.dispose();
      if (child !== null) await stopPineChild(child);
    },
  };
}
