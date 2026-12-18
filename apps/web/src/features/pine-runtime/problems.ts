// Why a script on a chart is not drawing what it should, in the person's words: it does not
// compile, it stopped at a bar, it ran too long, it crashed the engine, it kept asking for data that
// would not load, or the engine itself is not there. Decided on kinds and codes, never on text.
import type { Diagnostic, RunFailureCode } from '@md/protocol/pine';
import { en, type Messages } from '../../i18n/en.ts';

/** The engine's code for a run stopped at its deadline (`Limits.deadline_seconds`). */
export const DEADLINE_CODE = 'PINE8007';

export const PROBLEM_KINDS = ['compile', 'runtime', 'deadline', 'trap', 'data', 'engine'] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

/** One instance's problem. */
export interface InstanceProblem {
  readonly kind: ProblemKind;
  /** What the person reads. */
  readonly message: string;
  /** The engine's diagnostic, for a compile or runtime error; `null` otherwise. */
  readonly diagnostic: Diagnostic | null;
  /**
   * The script waits for Try again (a crash, a deadline, data that would not load, a missing
   * engine). A script that does not compile or stops at a bar runs again on the next bar, or when
   * its source or inputs change.
   */
  readonly retry: boolean;
}

/** Where a diagnostic is, for the message: "Line 4: …". */
function located(diagnostic: Diagnostic, m: Messages): string {
  const line = diagnostic.range.start.line;
  return line > 0 ? m.pineRuntime.linePrefix(line, diagnostic.message) : diagnostic.message;
}

function deadlineProblem(m: Messages): InstanceProblem {
  return {
    kind: 'deadline',
    message: m.pineRuntime.deadline,
    diagnostic: null,
    retry: true,
  };
}

/** The script does not compile (`instance_create` answered `invalid`). */
export function compileProblem(diagnostic: Diagnostic, m: Messages = en): InstanceProblem {
  return {
    kind: 'compile',
    message: m.pineRuntime.compile(located(diagnostic, m)),
    diagnostic,
    retry: false,
  };
}

/** The run stopped with `error`: at its deadline, or at a bar. */
export function runProblem(error: Diagnostic, m: Messages = en): InstanceProblem {
  if (error.code === DEADLINE_CODE) return { ...deadlineProblem(m), diagnostic: error };
  return {
    kind: 'runtime',
    message: m.pineRuntime.runtime(located(error, m)),
    diagnostic: error,
    retry: false,
  };
}

/** Nothing ran (`RunResult` `failed`). */
export function failureProblem(code: RunFailureCode, m: Messages = en): InstanceProblem {
  switch (code) {
    case 'trap':
      return {
        kind: 'trap',
        message: m.pineRuntime.trap,
        diagnostic: null,
        retry: true,
      };
    case 'deadline':
      return deadlineProblem(m);
    case 'data-exhausted':
      return {
        kind: 'data',
        message: m.pineRuntime.dataExhausted,
        diagnostic: null,
        retry: true,
      };
    case 'compile':
      return {
        kind: 'compile',
        message: m.pineRuntime.compileAfterRestart,
        diagnostic: null,
        retry: true,
      };
  }
}

/** The engine is not there: its worker did not start, or kept failing. */
export function engineProblem(m: Messages = en): InstanceProblem {
  return {
    kind: 'engine',
    message: m.pineRuntime.engineDown,
    diagnostic: null,
    retry: true,
  };
}

/** The engine is not there: its worker did not start, or kept failing. */
export const ENGINE_PROBLEM: InstanceProblem = engineProblem(en);
