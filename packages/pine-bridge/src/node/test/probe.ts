// Test only: the engine's child (`../child.ts`) with a way to try, from inside it, what its
// permissions forbid. A `probe` message names one operation; the answer says `allowed` or the
// error's code, so a test forks this entry exactly as the engine's child is forked and sees what a
// script running in it could do. The worker loop ignores these messages, as the client ignores
// the answers.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { Worker } from 'node:worker_threads';
import '../child.ts';
import { type NetworkTarget, type NetworkWay, reach } from './network.ts';

/** What a test asks the probe to try. */
export type ProbeOperation =
  | { readonly op: 'write'; readonly path: string }
  | { readonly op: 'read'; readonly path: string }
  | { readonly op: 'spawn' }
  | { readonly op: 'worker' }
  | { readonly op: 'env' }
  | { readonly op: 'heap' }
  | { readonly op: 'network'; readonly way: NetworkWay; readonly target: NetworkTarget }
  /** Starts a timer that never ends, as a script could, so the event loop never empties. */
  | { readonly op: 'linger' };

export interface ProbeRequest {
  readonly kind: 'probe';
  readonly id: number;
  readonly operation: ProbeOperation;
}

export interface ProbeAnswer {
  readonly kind: 'probe_result';
  readonly id: number;
  /** `allowed`, or the code of the error the operation threw. */
  readonly outcome: string;
  /** What an allowed `env` or `heap` read. */
  readonly value: unknown;
}

function attempt(operation: ProbeOperation): unknown {
  switch (operation.op) {
    case 'write':
      return writeFileSync(operation.path, 'written from the Pine child');
    case 'read':
      return readFileSync(operation.path, 'utf8').length;
    case 'spawn':
      return spawnSync(process.execPath, ['--version']).status;
    case 'worker':
      return new Worker('process.exit(0)', { eval: true }).threadId;
    case 'env':
      return Object.keys(process.env);
    case 'heap':
      return getHeapStatistics().heap_size_limit;
    case 'network':
      return reach(operation.way, operation.target);
    case 'linger':
      return typeof setInterval(() => {}, 60_000);
  }
}

function isProbe(message: unknown): message is ProbeRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { readonly kind?: unknown }).kind === 'probe'
  );
}

/** The code of `error`, or of what caused it (`fetch` wraps the socket's), else its text. */
export function codeOf(error: unknown): string {
  for (const at of [error, (error as { readonly cause?: unknown } | null | undefined)?.cause]) {
    const code = (at as { readonly code?: unknown } | null | undefined)?.code;
    if (typeof code === 'string') return code;
  }
  return String(error);
}

async function answer({ id, operation }: ProbeRequest): Promise<ProbeAnswer> {
  try {
    const value = await attempt(operation);
    return { kind: 'probe_result', id, outcome: 'allowed', value };
  } catch (error) {
    return { kind: 'probe_result', id, outcome: codeOf(error), value: null };
  }
}

process.on('message', (message: unknown) => {
  if (isProbe(message)) void answer(message).then((result) => process.send?.(result));
});
