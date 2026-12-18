import type { BuiltinCatalog, CompileResult, PineEngine, RunResult } from '@md/protocol/pine';
import { DEFAULT_DECLARATION, EMPTY_OUTPUT_SNAPSHOT } from '@md/testkit/pine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachPineWorker } from '../host/index.ts';
import { EngineFaultError } from '../pinets/faults.ts';
import type { MessagePortLike, WorkerRequestMessage } from '../worker/index.ts';
import { createWorkerEngine, DEFAULT_WATCHDOG_MS, WorkerEngineError } from './index.ts';

function makeHungPort(): {
  readonly port: MessagePortLike;
  readonly terminated: () => boolean;
  readonly received: WorkerRequestMessage[];
} {
  let isTerminated = false;
  const received: WorkerRequestMessage[] = [];
  const listeners = new Set<(event: { readonly data: unknown }) => void>();

  const port: MessagePortLike = {
    postMessage(message: unknown): void {
      received.push(message as WorkerRequestMessage);
      // Intentionally never answers to simulate a hung worker.
    },
    addEventListener(_type, listener): void {
      listeners.add(listener);
    },
    removeEventListener(_type, listener): void {
      listeners.delete(listener);
    },
    terminate(): void {
      isTerminated = true;
      listeners.clear();
    },
  };

  return {
    port,
    terminated: () => isTerminated,
    received,
  };
}

function makeWorkingPair(overrides: Partial<PineEngine> = {}): {
  readonly clientPort: MessagePortLike;
  readonly cleanup: () => void;
} {
  const channel = new MessageChannel();
  const engine: PineEngine = {
    async catalog(): Promise<BuiltinCatalog> {
      return {
        functions: ['ta.ema'],
        variables: ['close'],
        constants: [],
        types: [],
        namespaces: [],
      };
    },
    async compile(): Promise<CompileResult> {
      return { diagnostics: [], declaration: DEFAULT_DECLARATION, inputs: [], alertSites: [] };
    },
    async inputActivity() {
      return {};
    },
    async createFeed() {},
    async spliceFeed() {},
    async prependFeed() {},
    async dropFeed() {},
    async createInstance() {
      return { kind: 'created', declaration: DEFAULT_DECLARATION };
    },
    async run(): Promise<RunResult> {
      return {
        kind: 'output',
        delta: { rev: 1, base: null, full: EMPTY_OUTPUT_SNAPSHOT },
        alerts: [],
        logs: null,
        error: null,
        rebuilt: true,
      };
    },
    async setStyle() {
      return { rev: 2, base: null, full: EMPTY_OUTPUT_SNAPSHOT };
    },
    async styleRows() {
      return [];
    },
    async dropInstance() {},
    ...overrides,
  };
  const host = attachPineWorker(channel.port2, { engine, coalesceMs: 0 });
  return {
    clientPort: channel.port1,
    cleanup() {
      host.dispose();
      channel.port1.close();
      channel.port2.close();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createWorkerEngine client and watchdog', () => {
  it('terminates and respawns a hung worker after the default 15 s watchdog and fails run with code deadline', async () => {
    vi.useFakeTimers();

    const hung = makeHungPort();
    const fresh = makeWorkingPair();
    const respawn = vi.fn(() => fresh.clientPort);

    const engine = createWorkerEngine(hung.port, { respawn });

    try {
      const runPromise = engine.run('inst-1', { nowMs: 1000 });
      expect(hung.received.length).toBe(1);

      // Not timed out yet at 14,999 ms.
      await vi.advanceTimersByTimeAsync(DEFAULT_WATCHDOG_MS - 1);
      expect(hung.terminated()).toBe(false);
      expect(respawn).not.toHaveBeenCalled();

      // At 15,000 ms, watchdog terminates the hung worker, respawns, and fails run with deadline.
      await vi.advanceTimersByTimeAsync(1);
      const result = await runPromise;
      expect(hung.terminated()).toBe(true);
      expect(respawn).toHaveBeenCalledTimes(1);
      expect(result.kind).toBe('failed');
      if (result.kind === 'failed') {
        expect(result.failure.code).toBe('deadline');
      }

      // Subsequent calls go to the respawned worker and succeed.
      const nextRun = await engine.run('inst-1', { nowMs: 2000 });
      expect(nextRun.kind).toBe('output');
    } finally {
      engine.dispose();
      fresh.cleanup();
    }
  });

  it('rejects non-run calls with WorkerEngineError(code: deadline) and supports async respawn()', async () => {
    vi.useFakeTimers();

    const hung = makeHungPort();
    const fresh = makeWorkingPair();
    const respawn = vi.fn(async () => fresh.clientPort);

    const engine = createWorkerEngine(hung.port, {
      watchdogMs: 500,
      respawn,
    });

    try {
      const compilePromise = engine.compile('//@version=6\nindicator("X")');
      // Attach rejection expectation before advancing timers so Vitest sees it handled.
      const caught = compilePromise.then(
        () => null,
        (err: unknown) => err,
      );

      await vi.advanceTimersByTimeAsync(500);
      const error = await caught;
      expect(error).toBeInstanceOf(WorkerEngineError);
      if (error instanceof WorkerEngineError) {
        expect(error.kind).toBe('deadline');
        expect(error.code).toBe('deadline');
      }
      expect(hung.terminated()).toBe(true);
      expect(respawn).toHaveBeenCalledTimes(1);

      // Next call waits for async respawn and succeeds on the fresh worker.
      const catalog = await engine.catalog();
      expect(catalog.functions).toEqual(['ta.ema']);
    } finally {
      engine.dispose();
      fresh.cleanup();
    }
  });

  it('correlates concurrent out-of-order responses and round-trips EngineFaultError and a plain error', async () => {
    const pair = makeWorkingPair({
      async compile(source) {
        if (source === 'fault') {
          throw new EngineFaultError({ kind: 'bad_request', message: 'bad compile' });
        }
        if (source === 'type') {
          throw new TypeError('boom');
        }
        return {
          diagnostics: [],
          declaration: { ...DEFAULT_DECLARATION, title: source },
          inputs: [],
          alertSites: [],
        };
      },
    });
    const engine = createWorkerEngine(pair.clientPort);

    try {
      const [a, b] = await Promise.all([engine.compile('first'), engine.compile('second')]);
      expect(a.declaration.title).toBe('first');
      expect(b.declaration.title).toBe('second');

      await expect(engine.compile('fault')).rejects.toSatisfy(
        (err: unknown) => err instanceof EngineFaultError && err.kind === 'bad_request',
      );
      await expect(engine.compile('type')).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof WorkerEngineError &&
          err.kind === 'worker_error' &&
          err.name === 'TypeError' &&
          err.message === 'boom',
      );
    } finally {
      engine.dispose();
      pair.cleanup();
    }
  });

  it('rejects in-flight and subsequent calls after dispose()', async () => {
    const hung = makeHungPort();
    const engine = createWorkerEngine(hung.port, { watchdogMs: 60_000 });

    const inFlight = engine.catalog();
    engine.dispose();

    await expect(inFlight).rejects.toSatisfy(
      (err: unknown) => err instanceof WorkerEngineError && err.kind === 'disposed',
    );
    await expect(engine.catalog()).rejects.toSatisfy(
      (err: unknown) => err instanceof WorkerEngineError && err.kind === 'disposed',
    );
    expect(hung.terminated()).toBe(true);
  });
});
