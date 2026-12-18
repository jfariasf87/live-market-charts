// The scripts the PineTS spike (PT-01) measures: the 26 bundled indicators, the 9 demo scripts and
// the 13 scripts written for the protocol fixtures (DegenView's 3 sample corpus scripts left with
// its engine in F-01). Read from their files at run time, so the spike never imports another
// workspace's code.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Where a script comes from. */
export type CorpusGroup = 'bundled' | 'demo' | 'fixture';

/** One script of the corpus. */
export interface CorpusScript {
  readonly group: CorpusGroup;
  /** The file's base name, or the demo's name. */
  readonly name: string;
  readonly source: string;
}

/** The repository root, three levels above this file's folder. */
export const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');

function pineFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.pine'))
    .sort();
}

function readPine(dir: string, group: CorpusGroup): CorpusScript[] {
  return pineFiles(dir).map((file) => ({
    group,
    name: file.slice(0, -'.pine'.length),
    source: readFileSync(join(dir, file), 'utf8'),
  }));
}

interface DemoModule {
  readonly DEMO_SCRIPTS: readonly { readonly name: string; readonly source: string }[];
}

/** The demo scripts, from `@md/indicators/demos` (a data module of plain strings). */
async function demos(): Promise<CorpusScript[]> {
  const url = pathToFileURL(join(REPO_ROOT, 'packages', 'indicators', 'src', 'demos', 'index.ts'));
  const module = (await import(url.href)) as DemoModule;
  return module.DEMO_SCRIPTS.map((demo) => ({
    group: 'demo',
    name: demo.name,
    source: demo.source,
  }));
}

/** The 20 DegenView indicators of the protocol fixtures, in `dump_fixtures.rs`'s `BUNDLED` order. */
const FIXTURE_BUNDLED = [
  'ichimoku-cloud',
  'parabolic-sar',
  'donchian-channels',
  'keltner-channels',
  'vwap',
  'moving-average-ribbon',
  'williams-fractals',
  'linear-regression-bands',
  'macd',
  'stochastic',
  'stochastic-rsi',
  'cci',
  'williams-r',
  'adx-dmi',
  'aroon',
  'atr',
  'obv',
  'money-flow-index',
  'chaikin-money-flow',
  'awesome-oscillator',
] as const;

/** The 13 scripts written for the protocol fixtures, in `dump_fixtures.rs`'s `WRITTEN` order. */
const FIXTURE_WRITTEN = [
  'labels',
  'lines',
  'boxes',
  'table',
  'polylines',
  'linefills',
  'breakouts',
  'heatmap',
  'levels',
  'timed',
  'series-kinds',
  'strategy',
  'logs-and-alerts',
] as const;

/** Every script of the corpus, grouped: bundled, demos, then the fixture scripts. */
export async function loadCorpus(): Promise<CorpusScript[]> {
  return [
    ...readPine(join(REPO_ROOT, 'packages', 'indicators', 'pine'), 'bundled'),
    ...(await demos()),
    ...readPine(
      join(REPO_ROOT, 'packages', 'protocol', 'test', 'fixtures', 'pine', 'scripts'),
      'fixture',
    ),
  ];
}

/** The 33 scripts behind `packages/protocol/test/fixtures/pine/runs`, in the dump's order. */
export function fixtureScripts(): CorpusScript[] {
  const bundled = join(REPO_ROOT, 'packages', 'indicators', 'pine');
  const written = join(REPO_ROOT, 'packages', 'protocol', 'test', 'fixtures', 'pine', 'scripts');
  return [
    ...FIXTURE_BUNDLED.map((name) => ({
      group: 'bundled' as const,
      name,
      source: readFileSync(join(bundled, `${name}.pine`), 'utf8'),
    })),
    ...FIXTURE_WRITTEN.map((name) => ({
      group: 'fixture' as const,
      name,
      source: readFileSync(join(written, `${name}.pine`), 'utf8'),
    })),
  ];
}
