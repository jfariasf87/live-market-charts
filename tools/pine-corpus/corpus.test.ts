// Unit tests for `tools/pine-corpus` loader, comparator, CLI parsing, and report rendering.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCorpusCheck, sameValue } from './check.ts';
import { loadExternalScripts, loadShippedScripts, parseCorpusEnv } from './load.ts';
import { renderCorpusMarkdown } from './report.ts';
import { parseCorpusCli } from './run.ts';

describe('pine-corpus loader and CLI', () => {
  it('loads all shipped scripts (bundled indicators, demos, and protocol fixtures)', async () => {
    const scripts = await loadShippedScripts();
    const groups = new Set(scripts.map((s) => s.group));
    expect(groups).toEqual(new Set(['bundled', 'demo', 'fixture']));
    expect(scripts.length).toBeGreaterThanOrEqual(48);
  });

  it('loads external .pine scripts from MD_PINE_CORPUS folders', () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-corpus-ext-'));
    try {
      writeFileSync(
        join(dir, 'sample.pine'),
        '//@version=6\nindicator("Sample")\nplot(close)\n',
        'utf8',
      );
      const parsed = parseCorpusEnv(dir);
      expect(parsed).toEqual([dir]);
      const loaded = loadExternalScripts(parsed);
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.name).toBe('sample');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses CLI options and MD_PINE_CORPUS', () => {
    const cli = parseCorpusCli(['--bars', '120', '--ticks', '3', '--out', 'out.md'], {
      MD_PINE_CORPUS: '',
    });
    expect(cli.bars).toBe(120);
    expect(cli.ticks).toBe(3);
    expect(cli.extraPaths).toEqual([]);
  });
});

describe('pine-corpus check and report', () => {
  it('verifies compile, live ticks vs fresh run, determinism, and renders Markdown', async () => {
    const report = await runCorpusCheck({
      bars: 60,
      ticks: 2,
      scripts: [
        {
          name: 'simple-sma',
          group: 'unit',
          source: '//@version=6\nindicator("Simple SMA")\nplot(ta.sma(close, 5), "SMA")\n',
          origin: 'inline',
        },
        {
          name: 'broken-script',
          group: 'unit',
          source: '//@version=6\nindicator("Broken")\nplot(close + )\n',
          origin: 'inline',
        },
      ],
    });

    expect(report.totals.scripts).toBe(2);
    expect(report.totals.passed).toBe(1);
    expect(report.totals.failed).toBe(1);

    const md = renderCorpusMarkdown(report);
    expect(md).toContain('# Pine corpus check (PineTS)');
    expect(md).toMatch(
      /\|\s*simple-sma\s*\|\s*unit\s*\|\s*indicator\s*\|\s*ok\s*\|\s*ok\s*\|\s*ok\s*\|\s*ok\s*\|/,
    );
    expect(md).toContain('## Failures');
    expect(md).toContain('### broken-script (unit)');
  });

  it('compares typed arrays and NaNs accurately', () => {
    expect(
      sameValue(new Float64Array([1, Number.NaN, 3]), new Float64Array([1, Number.NaN, 3])),
    ).toBeNull();
    expect(sameValue(new Float64Array([1, 2]), new Float64Array([1, 3]))).toContain('[1]');
    expect(sameValue(new Float64Array([1, 2]), new Float32Array([1, 2]))).toContain(
      'typed array kinds differ',
    );
  });

  it('finds a difference anywhere in nested objects and arrays', () => {
    const output = { plots: [{ title: 'A', values: [1, 2] }], drawings: { lines: [] } };
    expect(sameValue(output, structuredClone(output))).toBeNull();
    expect(
      sameValue(output, { plots: [{ title: 'B', values: [1, 2] }], drawings: { lines: [] } }),
    ).toBe('root.plots[0].title: A !== B');
    expect(
      sameValue(output, { plots: [{ title: 'A', values: [1, 3] }], drawings: { lines: [] } }),
    ).toBe('root.plots[0].values[1]: 2 !== 3');
    expect(sameValue({ a: 1 }, { b: 1 })).toBe('root: keys differ (a vs b)');
  });

  it('fails a script whose live run differs from a fresh run, or from a second run', async () => {
    // A `varip` counter adds one per tick, which a fresh run over the same bars never sees, yet
    // every live run counts the same; `math.random()` differs between any two runs.
    const report = await runCorpusCheck({
      bars: 60,
      ticks: 2,
      scripts: [
        {
          name: 'varip-ticks',
          group: 'unit',
          source: '//@version=6\nindicator("Ticks")\nvarip int n = 0\nn += 1\nplot(n, "N")\n',
          origin: 'inline',
        },
        {
          name: 'random',
          group: 'unit',
          source: '//@version=6\nindicator("Random")\nplot(math.random(), "R")\n',
          origin: 'inline',
        },
      ],
    });

    expect(report.totals.passed).toBe(0);
    const [ticks, random] = report.scripts;
    expect(ticks?.runOk).toBe(true);
    expect(ticks?.liveMatchesFresh).toBe(false);
    expect(ticks?.deterministic).toBe(true);
    expect(ticks?.issues.join('\n')).toContain('live vs fresh mismatch at output.plots[0].values');
    expect(random?.deterministic).toBe(false);
    expect(random?.issues.join('\n')).toContain('determinism mismatch at output.plots[0].values');
  });
});
