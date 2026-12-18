// Markdown report renderer for the Pine corpus check (styled after `docs/pine-ts-parity.md`).
import { fixed } from '@md/core/format';
import type { CorpusReport, CorpusScriptResult } from './check.ts';

function cell(text: string): string {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll(/\s*\n\s*/g, ' ');
}

function yesNo(ok: boolean): string {
  return ok ? 'ok' : 'FAIL';
}

function compileText(script: CorpusScriptResult): string {
  if (!script.compileOk) return `error (${script.compileCodes.join(', ')})`;
  return script.compileCodes.length === 0 ? 'ok' : `ok (${script.compileCodes.join(', ')})`;
}

const HEADERS = [
  'Script',
  'Group',
  'Kind',
  'Compile',
  'Run',
  'Live = Fresh',
  'Repeat',
  'Plots',
  'Drawings',
  'Alerts',
  'Trades',
  'Time',
] as const;

const ALIGN_RIGHT: readonly boolean[] = [
  false,
  false,
  false,
  false,
  false,
  false,
  false,
  true,
  true,
  true,
  true,
  true,
];

function formatTableRow(cells: readonly string[], widths: readonly number[]): string {
  const padded = cells.map((value, idx) => {
    const width = widths[idx] ?? value.length;
    return ALIGN_RIGHT[idx] === true ? value.padStart(width, ' ') : value.padEnd(width, ' ');
  });
  return `| ${padded.join(' | ')} |`;
}

function formatTableSeparator(widths: readonly number[]): string {
  const parts = widths.map((width, idx) =>
    ALIGN_RIGHT[idx] === true ? `${'-'.repeat(Math.max(1, width - 1))}:` : '-'.repeat(width),
  );
  return `| ${parts.join(' | ')} |`;
}

/** Renders `report` as a GitHub-flavored Markdown document like `docs/pine-ts-parity.md`. */
export function renderCorpusMarkdown(report: CorpusReport): string {
  const { totals } = report;
  const rows = report.scripts.map((script) =>
    [
      script.name,
      script.group,
      script.kind,
      compileText(script),
      script.kind === 'library' ? '—' : yesNo(script.runOk),
      script.kind === 'library' ? '—' : yesNo(script.liveMatchesFresh),
      script.kind === 'library' ? '—' : yesNo(script.deterministic),
      script.plots === 0 ? '—' : String(script.plots),
      script.drawings === 0 ? '—' : String(script.drawings),
      script.alerts === 0 ? '—' : String(script.alerts),
      script.trades === null ? '—' : String(script.trades),
      `${fixed(script.runMs, 0)} ms`,
    ].map(cell),
  );

  const widths = HEADERS.map((header, idx) => {
    let width = Math.max(3, header.length);
    for (const row of rows) {
      const value = row[idx] ?? '';
      if (value.length > width) width = value.length;
    }
    return width;
  });

  const lines: string[] = [
    '# Pine corpus check (PineTS)',
    '',
    `${totals.scripts} scripts (${totals.libraries} libraries) checked on ${report.bars} closed hourly bars ` +
      `plus ${report.ticks} forming ticks, bar close, and next-bar ticks through \`@md/pine-bridge/pinets\`.`,
    '',
    'For every non-library script, the check verifies:',
    '',
    '- compiles cleanly with zero error diagnostics;',
    '- runs through history and live ticks with no runtime error and every delta applied in sync;',
    '- live ticks end identically to one fresh run over the final bars;',
    '- two independent runs agree identically (deterministic).',
    '',
    `**Passed: ${totals.passed} of ${totals.scripts}.** Failed: ${totals.failed}.`,
    '',
    formatTableRow(HEADERS, widths),
    formatTableSeparator(widths),
    ...rows.map((row) => formatTableRow(row, widths)),
  ];

  const failing = report.scripts.filter((item) => item.issues.length > 0);
  if (failing.length > 0) {
    lines.push('', '## Failures');
    for (const script of failing) {
      lines.push('', `### ${cell(script.name)} (${cell(script.group)})`, '');
      for (const issue of script.issues) {
        lines.push(`- ${cell(issue)}`);
      }
    }
  }

  return `${lines.join('\n')}\n`;
}
