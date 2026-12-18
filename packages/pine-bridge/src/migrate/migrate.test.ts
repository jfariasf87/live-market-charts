// The move of saved Pine data to PineTS: DegenView's output numbering, the source hash, the
// replacement of DegenView's scripts by their originals, and the style keys' new ids.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scan } from '@md/pine-lang/scan';
import { PINE_ENGINE, type PineInstanceConfig } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { DEGENVIEW_SCRIPTS } from './degenview.ts';
import { createMigration } from './migrate.ts';
import { sha256Hex } from './sha256.ts';
import { degenviewOutputIds } from './sites.ts';
import type { DegenViewScript, OriginalSources } from './types.ts';

const PACKAGES = resolve(import.meta.dirname, '../../..');
const FIXTURES = join(PACKAGES, 'protocol/test/fixtures/pine');

/** The snapshot's lists, by the scanner's output kind. */
const SNAPSHOT_LISTS = {
  plots: 'plot',
  hlines: 'hline',
  fills: 'fill',
  markers: 'marker',
  arrows: 'arrow',
  candles: 'candle',
  backgrounds: 'background',
  barColors: 'bar_color',
} as const;

/** `kind:id` of every output, under DegenView's ids, sorted. */
function degenviewIds(source: string): string[] {
  const ids = degenviewOutputIds(source);
  return scan(source)
    .outputs.map((output) => `${output.kind}:${ids.get(output.id) ?? 'none'}`)
    .sort();
}

describe("DegenView's output numbering", () => {
  it('gives each written fixture script the ids its recorded run has', () => {
    const scripts = readdirSync(join(FIXTURES, 'scripts')).filter((file) => file.endsWith('.pine'));
    expect(scripts).toHaveLength(13);
    for (const file of scripts) {
      const name = file.slice(0, -'.pine'.length);
      const run = JSON.parse(readFileSync(join(FIXTURES, 'runs', `${name}.json`), 'utf8')) as {
        readonly snapshot: Record<string, readonly { readonly id: number }[]>;
      };
      const recorded = Object.entries(SNAPSHOT_LISTS)
        .flatMap(([list, kind]) =>
          (run.snapshot[list] ?? []).map((output) => `${kind}:${output.id}`),
        )
        .sort();
      const source = readFileSync(join(FIXTURES, 'scripts', file), 'utf8');
      expect({ name, ids: degenviewIds(source) }).toEqual({ name, ids: recorded });
    }
  });

  it("numbers a call when its ')' is read, so the calls in its arguments come first", () => {
    const source = '//@version=6\nindicator("T")\nplot(ta.sma(close, 14))\nplot(close)\n';
    expect([...degenviewOutputIds(source)]).toEqual([
      [0, 3],
      [1, 4],
    ]);
  });

  it('counts member calls on a result and the generic constructors', () => {
    const source = [
      '//@version=6',
      'indicator("T")',
      'a = array.new<float>(3)',
      'b = map.new<string, float>()',
      'c = matrix.new<float>(2, 2)',
      'x = a.get(0)',
      'y = line.new(0, 0, 1, 1).get_x1()',
      'plot(x + y)',
    ].join('\n');
    expect([...degenviewOutputIds(source)]).toEqual([[0, 8]]);
  });

  it('counts na(), casts and calls in a switch, and leaves definitions and keywords out', () => {
    const source = [
      '//@version=6',
      'indicator("T")',
      'f(x) =>',
      '    math.abs(x)',
      'method twice(float v) => v * 2',
      's = switch',
      '    ta.crossover(close, open) => 1',
      '    => 0',
      'if (close > 0)',
      '    s := 2',
      'w = open < high > (low)',
      'plot(f(float(na(close) ? 0 : close)))',
      'plotshape(s > 0)',
    ].join('\n');
    // indicator 1, math.abs 2, ta.crossover 3, na 4, float 5, f 6, plot 7, plotshape 8; a
    // comparison is no generic call.
    expect([...degenviewOutputIds(source)]).toEqual([
      [0, 7],
      [1, 8],
    ]);
  });
});

describe('sha256Hex', () => {
  it('matches the FIPS 180-4 examples', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  it("hashes a string's UTF-8 bytes as Node does, across block edges and surrogates", () => {
    const texts = [
      'a'.repeat(55),
      'a'.repeat(56),
      'a'.repeat(64),
      'a'.repeat(1000),
      'é ünïcödé — €',
      '😀 plot("📈")',
      'lone \ud800 high, lone \udc00 low',
    ];
    for (const text of texts) {
      const expected = createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
      expect({ text, hash: sha256Hex(text) }).toEqual({ text, hash: expected });
    }
  });
});

const OLD =
  '//@version=6\nindicator("Old")\nx = ta.ema(close, 9)\nplot(x, "Line")\nhline(50, "Mid")\n';
const NEW = '//@version=6\nindicator("New")\nhline(50, "Mid")\nplot(ta.ema(close, 9), "Line")\n';
const OLD_DEMO = '//@version=6\nindicator("Old demo")\nplot(close)\n';
const NEW_DEMO = '//@version=6\nindicator("Demo")\nplot(close, "Close")\n';

const TABLE: ReadonlyMap<string, DegenViewScript> = new Map<string, DegenViewScript>([
  // DegenView: indicator 1, ta.ema 2, plot 3, hline 4. Ours in NEW: hline 0, plot 1.
  [
    sha256Hex(OLD),
    {
      original: { kind: 'bundled', id: 'line' },
      ids: [
        [3, 1],
        [4, 0],
      ],
    },
  ],
  [sha256Hex(OLD_DEMO), { original: { kind: 'demo', name: 'Close' }, ids: [[2, 0]] }],
]);

const ORIGINALS: OriginalSources = {
  bundled: { line: NEW },
  demos: [{ name: 'Close', source: NEW_DEMO }],
};

function instance(source: string, styleOverrides: Record<string, string>): PineInstanceConfig {
  return {
    id: 'pine-1',
    script: { kind: 'bundled', id: 'line' },
    name: 'Line',
    source,
    inputs: { length: { kind: 'int', value: 9 } },
    visible: true,
    styleOverrides,
    visualOrder: 'script',
    paneCollapsed: false,
  };
}

describe('the migration', () => {
  const migration = createMigration(TABLE, ORIGINALS);

  it("replaces a DegenView script by its original and moves its style keys to the original's ids", () => {
    const saved = {
      ...instance(OLD, {
        'plot.3.color': 'ff0000ff',
        'hline.4.visible': 'false',
        'plot.9.width': '3',
      }),
      later: { kept: true },
    };
    expect(migration.migratePineInstance(saved)).toEqual({
      ...saved,
      source: NEW,
      styleOverrides: { 'plot.1.color': 'ff0000ff', 'hline.0.visible': 'false' },
      engine: PINE_ENGINE,
    });
  });

  it('knows a DegenView script saved with CRLF line ends, and a demo by its name', () => {
    expect(migration.migrateScriptSource(OLD.replaceAll('\n', '\r\n'))).toBe(NEW);
    expect(migration.migrateScriptSource(OLD_DEMO)).toBe(NEW_DEMO);
    expect(migration.migrateScriptSource(`${OLD} `)).toBe(`${OLD} `);
  });

  it("keeps a user's own script and moves its style keys from DegenView's ids to ours", () => {
    const source = '//@version=6\nindicator("Mine")\nplot(ta.rsi(close, 14), "RSI")\nhline(70)\n';
    const saved = instance(source, {
      'plot.3.color': '00ff00ff',
      'hline.4.width': '2',
      'plot.0.visible': 'false',
      'not a key': 'x',
    });
    expect(migration.migratePineInstance(saved)).toEqual({
      ...saved,
      styleOverrides: { 'plot.0.color': '00ff00ff', 'hline.1.width': '2' },
      engine: PINE_ENGINE,
    });
  });

  it('keeps a DegenView script whose original this build lacks, renumbering it in place', () => {
    const lacking = createMigration(TABLE, { bundled: {}, demos: [] });
    const saved = instance(OLD, { 'plot.3.color': 'ff0000ff' });
    expect(lacking.migratePineInstance(saved)).toEqual({
      ...saved,
      styleOverrides: { 'plot.0.color': 'ff0000ff' },
      engine: PINE_ENGINE,
    });
    expect(lacking.migrateScriptSource(OLD)).toBe(OLD);
  });

  it('leaves an instance saved for PineTS as it is, so a second read changes nothing', () => {
    const once = migration.migratePineInstance(instance(OLD, { 'plot.3.color': 'ff0000ff' }));
    expect(migration.migratePineInstance(once)).toBe(once);
    const marked = { ...instance(OLD, { 'plot.3.color': 'ff0000ff' }), engine: PINE_ENGINE };
    expect(migration.migratePineInstance(marked)).toBe(marked);
  });
});

interface DemoModule {
  readonly DEMO_SCRIPTS: readonly { readonly name: string; readonly source: string }[];
}

describe("the table of DegenView's scripts", () => {
  it('names the 20 bundled indicators and 9 demos, and only ids their originals have', async () => {
    const demosUrl = pathToFileURL(join(PACKAGES, 'indicators/src/demos/index.ts'));
    const { DEMO_SCRIPTS } = (await import(demosUrl.href)) as DemoModule;
    const entries = [...DEGENVIEW_SCRIPTS.values()];
    expect(entries.filter((entry) => entry.original.kind === 'bundled')).toHaveLength(20);
    expect(entries.filter((entry) => entry.original.kind === 'demo')).toHaveLength(9);
    for (const { original, ids } of entries) {
      const source =
        original.kind === 'bundled'
          ? readFileSync(join(PACKAGES, 'indicators/pine', `${original.id}.pine`), 'utf8')
          : DEMO_SCRIPTS.find((demo) => demo.name === original.name)?.source;
      expect(source, JSON.stringify(original)).toBeTypeOf('string');
      const outputs = new Set(scan(source ?? '').outputs.map((output) => output.id));
      expect(new Set(ids.map(([degenview]) => degenview)).size).toBe(ids.length);
      expect(new Set(ids.map(([, ours]) => ours)).size).toBe(ids.length);
      for (const [, ours] of ids) expect(outputs.has(ours), JSON.stringify(original)).toBe(true);
    }
  });
});
