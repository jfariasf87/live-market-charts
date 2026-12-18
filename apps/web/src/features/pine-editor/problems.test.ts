// Ported from DegenView src/pine_studio/drawer/problems/mod.rs (GPL-3.0-only).
import type { Diagnostic, DiagnosticSeverity } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import {
  combinedProblems,
  countSeverities,
  diagnosticOffset,
  formatDiagnosticLocation,
  relocateDiagnostics,
  runtimeProblems,
} from './problems.ts';

function diagnostic(
  severity: DiagnosticSeverity,
  message: string,
  range = {
    start: { line: 0, column: 0, offset: 0 },
    end: { line: 0, column: 0, offset: 0 },
  },
): Diagnostic {
  return {
    code: 'PINE0001',
    severity,
    category: 'runtime',
    message,
    range,
  };
}

const error = (message: string) => diagnostic('error', message);
const warning = (message: string) => diagnostic('warning', message);

describe('problems list (DegenView drawer/problems/mod.rs)', () => {
  it('a_clean_compile_with_no_failures_has_no_runtime_problems', () => {
    expect(runtimeProblems([], null, null)).toEqual([]);
    expect(runtimeProblems([warning('w')], null, null)).toEqual([]);
  });

  it('the_chart_and_the_profile_failures_are_listed_in_that_order', () => {
    const chart = error('chart');
    const profile = error('profile');
    expect(runtimeProblems([], chart, profile)).toEqual([chart, profile]);
  });

  it('a_failure_both_runs_reported_is_listed_once', () => {
    const failure = error("Unknown or unsupported function 'array.resize'.");
    expect(runtimeProblems([], failure, { ...failure })).toEqual([failure]);
  });

  it('either_run_alone_is_enough', () => {
    const failure = error('boom');
    expect(runtimeProblems([], failure, null)).toHaveLength(1);
    expect(runtimeProblems([], null, failure)).toHaveLength(1);
  });

  it('a_compile_error_hides_runtime_failures_of_older_text', () => {
    const failure = error('boom');
    const compile = [error('syntax')];
    expect(runtimeProblems(compile, failure, failure)).toEqual([]);
    // A compile warning does not: the text compiles and ran.
    expect(runtimeProblems([warning('w')], failure, null)).toHaveLength(1);
  });

  it('the_combined_list_is_compile_first_then_runtime', () => {
    const compile = [warning('w')];
    const runtime = [error('boom')];
    const list = combinedProblems(compile, runtime);
    expect(list).toHaveLength(2);
    expect(list[0]?.message).toBe('w');
    expect(list[1]?.message).toBe('boom');
    expect(combinedProblems([], [])).toEqual([]);
  });
});

describe('diagnostic relocation and cursor offsets', () => {
  it('counts error and warning severities separately', () => {
    expect(countSeverities([error('e1'), warning('w1'), error('e2')])).toEqual({
      errors: 2,
      warnings: 1,
    });
  });

  it('relocates out-of-bounds library diagnostics to line 1, col 1', () => {
    const source = '//@version=6\nindicator("A")\nplot(close)\n';
    const inside = diagnostic('error', 'inside', {
      start: { line: 2, column: 1, offset: 13 },
      end: { line: 2, column: 10, offset: 22 },
    });
    const outside = diagnostic('error', 'from imported lib', {
      start: { line: 99, column: 4, offset: 9999 },
      end: { line: 99, column: 10, offset: 10005 },
    });
    const result = relocateDiagnostics(source, [inside, outside]);
    expect(result[0]).toEqual(inside);
    expect(result[1]?.range).toEqual({
      start: { line: 1, column: 1, offset: 0 },
      end: { line: 1, column: 1, offset: 0 },
    });
  });

  it('resolves offsets from explicit offsets or 1-based line and column', () => {
    const source = 'line1\nline2\nline3';
    const byOffset = diagnostic('error', 'e', {
      start: { line: 2, column: 3, offset: 8 },
      end: { line: 2, column: 5, offset: 10 },
    });
    expect(diagnosticOffset(source, byOffset)).toBe(8);

    const byLineCol = diagnostic('error', 'e', {
      start: { line: 3, column: 4, offset: 0 },
      end: { line: 3, column: 5, offset: 0 },
    });
    // 'line1\n' (6) + 'line2\n' (6) + col 4 - 1 (3) = 15
    expect(diagnosticOffset(source, byLineCol)).toBe(15);

    const pastEnd = diagnostic('error', 'e', {
      start: { line: 99, column: 1, offset: 0 },
      end: { line: 99, column: 1, offset: 0 },
    });
    expect(diagnosticOffset(source, pastEnd)).toBe(source.length);
  });

  it('formats locations cleanly', () => {
    expect(
      formatDiagnosticLocation(
        diagnostic('error', 'e', {
          start: { line: 4, column: 12, offset: 0 },
          end: { line: 4, column: 12, offset: 0 },
        }),
      ),
    ).toBe('Line 4, Col 12');
    expect(
      formatDiagnosticLocation(
        diagnostic('error', 'e', {
          start: { line: 4, column: 0, offset: 0 },
          end: { line: 4, column: 0, offset: 0 },
        }),
      ),
    ).toBe('Line 4');
    expect(formatDiagnosticLocation(error('e'))).toBe('');
  });
});
