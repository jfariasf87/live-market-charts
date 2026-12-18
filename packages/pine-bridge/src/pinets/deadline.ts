// How a PineTS run is bounded and how its faults are answered (docs/pine-ts.md §4.i): one run at a
// time per realm on the run's clock, PineTS's execution budget with a 10-second deadline that it
// checks on every bar, call and 256 loop iterations (`setExecutionTimeout`), and the table that
// turns what a run threw into the diagnostic the user reads.
import type { Diagnostic } from '@md/protocol/pine';
import { PineRuntimeError } from 'pinets';
import { ZERO_RANGE } from './diagnostics.ts';
import { DrawingLimitExceeded } from './hook.ts';

/** DegenView's `Limits.deadline_seconds`, in ms. */
export const RUN_DEADLINE_MS = 10_000;

/**
 * `setMaxLoops`: the loop iterations of a run, all bars and `request.*` contexts together (PineTS
 * 0.14.0 counts them run-wide; one loop may run as many). PineTS's default is 500,000; the corpus
 * on 100,000 bars (`MAX_HISTORY_CANDLES`) runs up to 19,980,200 (Linear Regression Bands), and four
 * times that, rounded up, is this. At 6 to 15 million iterations a second, the deadline stops most
 * runaway loops first.
 */
export const MAX_LOOPS = 100_000_000;

/** What `setExecutionLimits` takes (PineTS's `ExecutionLimits`), each a positive whole number. */
export interface RunLimits {
  readonly maxBars?: number;
  readonly maxFunctionCalls?: number;
  readonly maxWorkUnits?: number;
  readonly maxMemoryBytes?: number;
  readonly maxProviderCalls?: number;
  readonly maxProviderPages?: number;
  readonly maxProviderRawBars?: number;
  readonly maxProviderResponseBytes?: number;
}

/**
 * `setExecutionLimits` (our PineTS fork, docs/pinets-upstream.md U8): the run's other limits.
 * PineTS's default stands where the corpus on 100,000 bars uses under a quarter of it; where it
 * uses more, the limit is four times its most, rounded up. The corpus's most on 100,000 bars: bars
 * 104,197 (Higher Timeframe Trend, with its daily series), function calls 600,000 (Moving Average
 * Ribbon), memory charges 80,601,956 bytes (Liquidity Heatmap), raw bars 499,997 (Big Trades, with
 * its lower timeframe); work units 5,998,260 of 50,000,000. Provider calls are 4 at most in a run,
 * but each `updateTail` tick charges one more to the run it brings forward (U9), so PineTS's 200
 * would stop a forming bar's ticks after about 200: 100,000 lets a bar tick for a day at about one
 * a second. A tick that finds the budget spent anyway runs in full (`engine.ts`).
 */
export const RUN_LIMITS: RunLimits = {
  maxBars: 500_000,
  maxFunctionCalls: 2_500_000,
  maxMemoryBytes: 512 * 1024 * 1024,
  maxProviderCalls: 100_000,
  maxProviderRawBars: 2_500_000,
};

/** Whether PineTS stopped a run on a limit of its budget (`RESOURCE_LIMIT`). */
export function budgetSpent(thrown: unknown): boolean {
  return (
    thrown instanceof PineRuntimeError &&
    (thrown as { readonly code?: string }).code === 'RESOURCE_LIMIT'
  );
}

/** The code the web app shows as a deadline (`problems.ts`'s `DEADLINE_CODE`). */
export const DEADLINE_CODE = 'PINE8007';

let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs `work` once every run started before it has finished, on the run's clock: `Date.now`
 * answers `nowMs` until `deadlineMs` of real time have gone by, and `nowMs + deadlineMs` from then
 * on. PineTS's drawing id counters are module-wide and it reads `Date.now` (`request.security`,
 * realtime bars, alert texts), so two runs must never overlap in one realm and a run's output
 * depends on `nowMs` alone. The deadline PineTS is given (`setExecutionTimeout(deadlineMs)`, read
 * on this clock as `nowMs + deadlineMs`) passes when the clock moves on. The clock reads whole
 * milliseconds, as the real one does: a caller's time may carry a fraction (the web app adds the
 * server's clock offset, often half a millisecond), and PineTS refuses a deadline that is not a
 * whole number, which would stop every script in the run.
 */
export function serialized<T>(
  nowMs: number,
  deadlineMs: number,
  work: () => Promise<T>,
): Promise<T> {
  const run = queue.then(async () => {
    const realNow = Date.now;
    const stopAt = performance.now() + deadlineMs;
    const now = Math.floor(nowMs);
    const late = now + deadlineMs;
    Date.now = () => (performance.now() < stopAt ? now : late);
    try {
      return await work();
    } finally {
      Date.now = realNow;
    }
  });
  // A failed run must not stop the ones queued after it.
  queue = run.catch(() => undefined);
  return run;
}

function runtime(code: string, message: string): Diagnostic {
  return { code, severity: 'error', category: 'runtime', message, range: ZERO_RANGE };
}

/** The diagnostic of a run stopped at its deadline. */
export function deadlineDiagnostic(): Diagnostic {
  return {
    code: DEADLINE_CODE,
    severity: 'error',
    category: 'cancellation',
    message: 'The script took longer than 10 seconds and was stopped.',
    range: ZERO_RANGE,
  };
}

/**
 * What a script's run threw, as §4.i's table answers it: `deadline` when it passed its deadline
 * (the output stays as it was), else the diagnostic of a run that keeps the bars before `bar`.
 * PineTS's errors are told apart by their `code`.
 */
export function scriptFault(
  thrown: unknown,
  bar: number,
): { readonly kind: 'deadline' } | { readonly kind: 'error'; readonly diagnostic: Diagnostic } {
  if (thrown instanceof DrawingLimitExceeded) {
    return { kind: 'error', diagnostic: runtime(thrown.fault.code, thrown.fault.message) };
  }
  if (thrown instanceof PineRuntimeError) {
    // PineTS's declarations do not reach TypeScript (`nodenext`), so its fields are read here.
    const error = thrown as {
      readonly message: string;
      readonly method?: string;
      readonly code?: string;
    };
    if (error.code === 'DEADLINE_EXCEEDED') return { kind: 'deadline' };
    if (budgetSpent(thrown)) {
      return { kind: 'error', diagnostic: runtime('PINE5102', `Bar ${bar}: ${error.message}`) };
    }
    const method = error.method === undefined ? '' : ` (in ${error.method})`;
    return {
      kind: 'error',
      diagnostic: runtime('PINE5101', `Bar ${bar}: ${error.message}${method}`),
    };
  }
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  return { kind: 'error', diagnostic: runtime('PINE5103', `Bar ${bar}: ${message}`) };
}
