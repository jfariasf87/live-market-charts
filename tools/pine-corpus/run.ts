// CLI runner for the Pine corpus check (P-08, Q-04).
//
// Usage:
//   node tools/pine-corpus/run.ts [--bars 300] [--ticks 5] [--out <dir-or-md-file>] [extra paths...]
//
// Also reads `MD_PINE_CORPUS` (optional folder(s) of extra `.pine` scripts, never committed).
// Writes a Markdown report (default `report.md` beside this file, or `<dir>/corpus.md` and
// `<dir>/corpus.json` when `--out` names a directory) and exits non-zero if any script fails.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fixed } from '@md/core/format';
import { DEFAULT_CORPUS_BARS, DEFAULT_CORPUS_TICKS, runCorpusCheck } from './check.ts';
import { loadExternalScripts, loadShippedScripts, parseCorpusEnv } from './load.ts';
import { renderCorpusMarkdown } from './report.ts';

const DEFAULT_REPORT_PATH = resolve(import.meta.dirname, 'report.md');

export interface ParsedCli {
  readonly bars: number;
  readonly ticks: number;
  readonly out: string;
  readonly extraPaths: readonly string[];
}

export function parseCorpusCli(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): ParsedCli {
  let bars = DEFAULT_CORPUS_BARS;
  let ticks = DEFAULT_CORPUS_TICKS;
  let out = DEFAULT_REPORT_PATH;
  const extraPaths: string[] = [...parseCorpusEnv(env.MD_PINE_CORPUS)];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--bars' || arg === '--ticks' || arg === '--out') {
      const val = args[i + 1];
      if (val === undefined) throw new Error(`${arg} requires a value.`);
      i += 1;
      if (arg === '--out') {
        out = val === '-' ? '-' : resolve(val);
      } else {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error(`${arg} requires a positive integer.`);
        }
        if (arg === '--bars') bars = num;
        else ticks = num;
      }
      continue;
    }
    if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    extraPaths.push(arg);
  }

  return { bars, ticks, out, extraPaths };
}

async function main(): Promise<void> {
  const cli = parseCorpusCli(process.argv.slice(2));
  const shipped = await loadShippedScripts();
  const external = loadExternalScripts(cli.extraPaths);
  const scripts = [...shipped, ...external];

  const started = performance.now();
  const report = await runCorpusCheck({
    scripts,
    bars: cli.bars,
    ticks: cli.ticks,
  });
  const elapsedSeconds = fixed((performance.now() - started) / 1000, 1);

  const markdown = renderCorpusMarkdown(report);
  if (cli.out === '-') {
    process.stdout.write(markdown);
    process.stderr.write(
      `Pine corpus check: ${report.totals.passed} of ${report.totals.scripts} passed ` +
        `(${report.totals.failed} failed) in ${elapsedSeconds} s\n`,
    );
  } else {
    let markdownPath: string;
    if (extname(cli.out) === '.md') {
      mkdirSync(dirname(cli.out), { recursive: true });
      writeFileSync(cli.out, markdown, 'utf8');
      markdownPath = cli.out;
    } else {
      mkdirSync(cli.out, { recursive: true });
      markdownPath = join(cli.out, 'corpus.md');
      writeFileSync(markdownPath, markdown, 'utf8');
      writeFileSync(join(cli.out, 'corpus.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    }

    process.stdout.write(
      `Pine corpus check: ${report.totals.passed} of ${report.totals.scripts} passed ` +
        `(${report.totals.failed} failed) in ${elapsedSeconds} s -> ${markdownPath}\n`,
    );
  }

  if (report.totals.failed > 0) {
    process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
