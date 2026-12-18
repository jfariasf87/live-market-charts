// Node entry point for `@md/chart`'s non-browser layout and display-list benchmarks (K-09), and
// the canvas calls a zoomed-out frame makes for Pine lines (the second charts review's R11) and
// for a compared market's line (the Astra review's eleventh finding).
// Uses no `node:*` imports so `@md/chart` stays pure under `tools/layering.test.ts`.
import {
  countZoomedOutCalls,
  countZoomedOutCompareCalls,
  formatTimingRow,
  runNodeBenchmarks,
} from './scenarios.ts';

interface MinimalProcess {
  readonly stdout?: { write(chunk: string): void };
  exitCode?: number;
}

const proc = (globalThis as { readonly process?: MinimalProcess }).process;
const rows = runNodeBenchmarks();
const counts = [countZoomedOutCalls(), ...countZoomedOutCompareCalls()];
const lines = [
  '# Chart Node Benchmarks (K-09)',
  '',
  '| Scenario | p50 | p95 | max | Budget | Result |',
  '| --- | ---: | ---: | ---: | ---: | --- |',
  ...rows.map(formatTimingRow),
  '',
  '| Count | Calls | Budget | Result |',
  '| --- | ---: | ---: | --- |',
  ...counts.map(
    (count) =>
      `| ${count.name} | ${count.calls} | ≤ ${count.budget} | ${count.pass ? 'PASS' : 'FAIL'} |`,
  ),
  '',
];
proc?.stdout?.write(`${lines.join('\n')}\n`);
if ((rows.some((row) => !row.pass) || counts.some((count) => !count.pass)) && proc !== undefined) {
  proc.exitCode = 1;
}
