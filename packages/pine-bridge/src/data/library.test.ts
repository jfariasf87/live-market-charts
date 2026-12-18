import { CHART_THEME_DARK, type InstanceSpec, type SymbolInfo } from '@md/protocol/pine';
import { syntheticBars, toBarBlock } from '@md/testkit/candles';
import { closeTo } from '@md/testkit/float';
import { describe, expect, it } from 'vitest';
import { PineOutputStore } from '../output-store/index.ts';
import { createPineTsEngine } from '../pinets/engine.ts';
import {
  createLibrarySource,
  type LibraryScriptEntry,
  libraryNameOfPath,
  resolveLibrarySource,
  type ScriptLookup,
  titleOf,
} from './index.ts';

describe('titleOf (DegenView store/scripts/registry.rs)', () => {
  it('reads_library_title', () => {
    expect(titleOf('//@version=6\nlibrary("Math Utils")\n')).toBe('Math Utils');
    expect(titleOf("library( 'x' )")).toBe('x');
    expect(titleOf('indicator("x")')).toBeNull();
  });

  it('handles whitespace, CRLF, comments, identifier prefixes, empty titles, and malformed args', () => {
    expect(titleOf('//@version=6\r\n  \tlibrary\t(\t"CRLF Lib", overlay = false)\r\n')).toBe(
      'CRLF Lib',
    );
    expect(titleOf('// library("Commented")\nlibrary("Actual")')).toBe('Actual');
    expect(titleOf('library_helper("NotDecl")\nlibrary("Actual")')).toBe('Actual');
    expect(titleOf('library("")\nlibrary("Second")')).toBe('Second');
    expect(titleOf('library(123)\nlibrary("Unreached")')).toBeNull();
    expect(titleOf('library("Unterminated')).toBeNull();
    expect(titleOf('')).toBeNull();
  });
});

describe('libraryNameOfPath', () => {
  it('extracts the middle segment from 3-part paths and rejects other shapes', () => {
    expect(libraryNameOfPath('alice/MathUtils/1')).toBe('MathUtils');
    expect(libraryNameOfPath('/alice/MathUtils/42/')).toBe('MathUtils');
    expect(libraryNameOfPath('MathUtils/1')).toBeNull();
    expect(libraryNameOfPath('a/b/c/d')).toBeNull();
    expect(libraryNameOfPath('')).toBeNull();
  });
});

describe('resolveLibrarySource and createLibrarySource', () => {
  const libByName: LibraryScriptEntry = {
    name: 'MathLib',
    kind: 'library',
    source: '//@version=6\nlibrary("Different Title")\nexport f(float x) => x + 1\n',
  };
  const libByTitle: LibraryScriptEntry = {
    name: 'local-file-name',
    kind: 'library',
    source: '//@version=6\nlibrary("SignalHelpers")\nexport g(float x) => x * 2\n',
  };
  const indicatorWithSameName: LibraryScriptEntry = {
    name: 'OnlyIndicator',
    kind: 'indicator',
    source: '//@version=6\nindicator("OnlyIndicator")\nplot(close)\n',
  };
  const strategyWithLibraryText: LibraryScriptEntry = {
    name: 'OnlyStrategy',
    kind: 'strategy',
    source: '//@version=6\nlibrary("FakeLib")\n',
  };

  it('matches library scripts by name first, then by library("Title"), ignoring non-libraries', () => {
    const scripts = [libByName, libByTitle, indicatorWithSameName, strategyWithLibraryText];

    expect(resolveLibrarySource(scripts, 'anyuser/MathLib/1')).toBe(libByName.source);
    expect(resolveLibrarySource(scripts, 'otheruser/MathLib/99')).toBe(libByName.source);
    expect(resolveLibrarySource(scripts, 'user/Different Title/1')).toBe(libByName.source);
    expect(resolveLibrarySource(scripts, 'user/SignalHelpers/3')).toBe(libByTitle.source);
    expect(resolveLibrarySource(scripts, 'user/OnlyIndicator/1')).toBeNull();
    expect(resolveLibrarySource(scripts, 'user/OnlyStrategy/1')).toBeNull();
    expect(resolveLibrarySource(scripts, 'user/FakeLib/1')).toBeNull();
    expect(resolveLibrarySource(scripts, 'user/Missing/1')).toBeNull();
    expect(resolveLibrarySource(scripts, 'not-three-parts/1')).toBeNull();
  });

  it('prefers name over title, later entry for duplicate names, and first entry for duplicate titles', () => {
    const first: LibraryScriptEntry = {
      name: 'Alpha',
      kind: 'library',
      source: '//@version=6\nlibrary("SharedTitle")\nexport v() => 1\n',
    };
    const secondSameName: LibraryScriptEntry = {
      name: 'Alpha',
      kind: 'library',
      source: '//@version=6\nlibrary("SharedTitle")\nexport v() => 2\n',
    };
    const namedSharedTitle: LibraryScriptEntry = {
      name: 'SharedTitle',
      kind: 'library',
      source: '//@version=6\nlibrary("Other")\nexport v() => 3\n',
    };

    // Duplicate name: later wins (matches Rust `HashMap::insert`).
    expect(resolveLibrarySource([first, secondSameName], 'u/Alpha/1')).toBe(secondSameName.source);
    // Duplicate title: first wins (matches Rust `entry().or_insert_with()`).
    expect(resolveLibrarySource([first, secondSameName], 'u/SharedTitle/1')).toBe(first.source);
    // Name match beats title match.
    expect(resolveLibrarySource([first, secondSameName, namedSharedTitle], 'u/SharedTitle/1')).toBe(
      namedSharedTitle.source,
    );
  });

  it('works with synchronous and async ScriptLookup, reflects updates, and handles errors cleanly', async () => {
    let entries: LibraryScriptEntry[] = [libByName];
    let listCalls = 0;
    const syncLookup: ScriptLookup = {
      list() {
        listCalls += 1;
        return entries;
      },
    };
    const syncSource = createLibrarySource(syncLookup);

    // Invalid paths do not call lookup.list().
    expect(await syncSource.source('bad/path' as never)).toBeNull();
    expect(listCalls).toBe(0);

    expect(await syncSource.source('u/MathLib/1')).toBe(libByName.source);
    expect(await syncSource.source('u/SignalHelpers/1')).toBeNull();

    // Adding a library is immediately visible on subsequent lookups.
    entries = [libByName, libByTitle];
    expect(await syncSource.source('u/SignalHelpers/1')).toBe(libByTitle.source);

    // Async lookup + error handling.
    const errors: Array<{ error: unknown; path: string }> = [];
    const failingSource = createLibrarySource(
      {
        async list() {
          throw new Error('storage offline');
        },
      },
      {
        onError: (error, path) => errors.push({ error, path }),
      },
    );
    expect(await failingSource.source('u/MathLib/1')).toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.path).toBe('u/MathLib/1');
  });
});

describe('createLibrarySource + createPineEngine integration', () => {
  const SYMBOL: SymbolInfo = {
    ticker: 'BTCUSDT',
    tickerId: 'BINANCE:BTCUSDT',
    currency: 'USD',
    kind: 'crypto',
    baseCurrency: null,
    chart: 'standard',
  };

  function spec(feed: string, source: string): InstanceSpec {
    return {
      feed,
      source,
      inputs: {},
      theme: CHART_THEME_DARK,
      alertMode: false,
      logs: false,
      styleOverrides: {},
      visibleRange: null,
    };
  }

  it('compiles and runs transitive imports matched by both name and library("Title")', async () => {
    const saved: LibraryScriptEntry[] = [
      {
        // Matched via `library("BaseMath")` title (name differs).
        name: 'my_base_math_file',
        kind: 'library',
        source: '//@version=6\nlibrary("BaseMath")\nexport twice(float x) => x * 2.0\n',
      },
      {
        // Matched via `name` (`SignalOps`).
        name: 'SignalOps',
        kind: 'library',
        source: [
          '//@version=6',
          'library("Signal Ops Display Title")',
          'import anyone/BaseMath/1 as bm',
          'export quadruple(float x) => bm.twice(bm.twice(x))',
        ].join('\n'),
      },
    ];

    const libraries = createLibrarySource({ list: () => saved });
    const engine = createPineTsEngine({ libraries });

    const script = [
      '//@version=6',
      'indicator("Uses Saved Libraries")',
      'import someuser/SignalOps/7 as ops',
      'plot(ops.quadruple(close), "Quad")',
    ].join('\n');

    const compiled = await engine.compile(script);
    expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const bars = syntheticBars(10, { spacingMs: 3_600_000 });
    await engine.createFeed('f', SYMBOL, toBarBlock(bars));
    const created = await engine.createInstance('lib-real', spec('f', script));
    expect(created.kind).toBe('created');

    const result = await engine.run('lib-real', { nowMs: bars[9]?.closeTime ?? 0 });
    expect(result.kind).toBe('output');
    if (result.kind !== 'output') return;
    expect(result.error).toBeNull();

    const store = new PineOutputStore();
    expect(store.apply(result.delta).kind).toBe('applied');
    closeTo(
      store.output?.plots[0]?.values ?? new Float64Array(),
      bars.map((b) => b.close * 4),
    );
  });
});
