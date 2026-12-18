import type { LibrarySource, SymbolInfo } from '@md/protocol/pine';
import { CORPUS_START_MS, syntheticBars, toBarBlock } from '@md/testkit/candles';
import { type ImportInfo, Indicator, PineTS } from 'pinets';
import { describe, expect, it } from 'vitest';
import { FeedStore } from './feeds.ts';
import { createImportResolver, extractPineVersion, passesVersionGate } from './libraries.ts';
import { createChartProvider } from './provider.ts';

const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: 'BTC',
  chart: 'standard',
};

const MATH_LIB_V6 = [
  '//@version=6',
  'library("MathLib")',
  'export doubleVal(float x) =>',
  '    x * 2',
].join('\n');

const MATH_LIB_V5 = [
  '//@version=5',
  'library("MathLib5")',
  'export tripleVal(float x) =>',
  '    x * 3',
].join('\n');

function dummyInfo(path: string): ImportInfo {
  const [user = '', name = '', version = '1'] = path.split('/');
  return { path, user, name, version: Number(version) };
}

describe('extractPineVersion and passesVersionGate (§4.b.1)', () => {
  it('accepts versions 5 and 6 and rejects missing or unsupported versions', () => {
    expect(extractPineVersion('//@version=6\nlibrary("A")')).toBe(6);
    expect(extractPineVersion('  // @VERSION = 5 \r\nlibrary("A")')).toBe(5);
    expect(extractPineVersion('// comment\n//@version=6\nlibrary("A")')).toBe(6);
    expect(extractPineVersion('library("NoVersion")')).toBeNull();
    expect(extractPineVersion('//@version=4\nlibrary("Old")')).toBe(4);
    expect(extractPineVersion('//@version=7\nlibrary("Future")')).toBe(7);

    expect(passesVersionGate(MATH_LIB_V6)).toBe(true);
    expect(passesVersionGate(MATH_LIB_V5)).toBe(true);
    expect(passesVersionGate('library("RawJS")\nexport f() => 1')).toBe(false);
    expect(passesVersionGate('//@version=4\nlibrary("V4")')).toBe(false);
    expect(passesVersionGate('//@version=7\nlibrary("V7")')).toBe(false);
  });
});

describe('createImportResolver', () => {
  it('memoizes lookups per resolver across repeated and concurrent requests', async () => {
    const calls: string[] = [];
    const source: LibrarySource = {
      async source(path) {
        calls.push(path);
        if (path === 'user/MathLib/1') return MATH_LIB_V6;
        if (path === 'user/Missing/1') return null;
        return null;
      },
    };

    const resolver = createImportResolver(source);
    resolver.configure({});

    const [a, b] = await Promise.all([
      resolver('user/MathLib/1'),
      resolver.resolve('user/MathLib/1', dummyInfo('user/MathLib/1')),
    ]);
    expect(a).toBe(MATH_LIB_V6);
    expect(b).toBe(MATH_LIB_V6);
    expect(calls).toEqual(['user/MathLib/1']);

    // Third call still hits memo cache.
    expect(await resolver('user/MathLib/1')).toBe(MATH_LIB_V6);
    expect(calls).toEqual(['user/MathLib/1']);

    // Null responses are also memoized within one resolver.
    expect(await resolver('user/Missing/1')).toBeNull();
    expect(await resolver('user/Missing/1')).toBeNull();
    expect(calls).toEqual(['user/MathLib/1', 'user/Missing/1']);
  });

  it('reads edited libraries anew on a fresh resolver', async () => {
    let body = MATH_LIB_V6;
    let calls = 0;
    const source: LibrarySource = {
      async source() {
        calls += 1;
        return body;
      },
    };

    const r1 = createImportResolver(source);
    expect(await r1('user/MathLib/1')).toBe(MATH_LIB_V6);
    expect(calls).toBe(1);

    body = `${MATH_LIB_V6}\n// edited`;
    // Old resolver stays memoized.
    expect(await r1('user/MathLib/1')).toBe(MATH_LIB_V6);
    expect(calls).toBe(1);

    // Fresh resolver asks the source again.
    const r2 = createImportResolver(source);
    expect(await r2('user/MathLib/1')).toBe(body);
    expect(calls).toBe(2);
  });

  it('answers null and memoizes when a library fails the version gate', async () => {
    let calls = 0;
    const source: LibrarySource = {
      async source(path) {
        calls += 1;
        if (path === 'user/NoVer/1') return 'library("NoVer")\nexport f() => 1';
        if (path === 'user/OldVer/1') return '//@version=4\nlibrary("OldVer")';
        if (path === 'user/NewVer/1') return '//@version=7\nlibrary("NewVer")';
        return null;
      },
    };

    const resolver = createImportResolver(source);
    expect(await resolver('user/NoVer/1')).toBeNull();
    expect(await resolver('user/NoVer/1')).toBeNull();
    expect(await resolver('user/OldVer/1')).toBeNull();
    expect(await resolver('user/NewVer/1')).toBeNull();
    expect(calls).toBe(3);
  });

  it('returns null and reports via onError when LibrarySource throws', async () => {
    const errors: Array<{ error: unknown; path: string }> = [];
    const boom = new Error('disk offline');
    const source: LibrarySource = {
      async source() {
        throw boom;
      },
    };

    const resolver = createImportResolver(source, {
      onError: (error, path) => errors.push({ error, path }),
    });

    expect(await resolver('user/MathLib/1')).toBeNull();
    expect(errors).toEqual([{ error: boom, path: 'user/MathLib/1' }]);
  });
});

describe('createImportResolver end-to-end with real PineTS', () => {
  it('resolves imports for Indicator.resolveImports and executes a script via PineTS.setImportResolver', async () => {
    const calls: string[] = [];
    const source: LibrarySource = {
      async source(path) {
        calls.push(path);
        return path === 'user/MathLib/1' ? MATH_LIB_V6 : null;
      },
    };

    const script = [
      '//@version=6',
      'indicator("Uses Lib")',
      'import user/MathLib/1 as m',
      'plot(m.doubleVal(close), "Doubled")',
    ].join('\n');

    // Works with Indicator.resolveImports (compile path).
    const compileResolver = createImportResolver(source);
    const indicator = new Indicator(script);
    await indicator.resolveImports(compileResolver);
    const prepared = indicator.prepare();
    expect(typeof prepared.fn).toBe('function');
    expect(calls).toEqual(['user/MathLib/1']);

    // Works with PineTS.setImportResolver (run path).
    const store = new FeedStore();
    const bars = syntheticBars(8, { startMs: CORPUS_START_MS, spacingMs: 3_600_000 });
    store.create('lib-e2e', SYMBOL, toBarBlock(bars));
    const entry = store.get('lib-e2e');
    if (!entry.ok) throw new Error('expected feed');

    const runResolver = createImportResolver(source);
    const provider = createChartProvider({
      feed: entry.value,
      nowMs: (bars[7]?.closeTime ?? 0) + 1,
    });
    const pine = new PineTS(provider, SYMBOL.tickerId, provider.timeframe);
    pine.setImportResolver(runResolver);
    const ctx = await pine.run(script);

    const plotted =
      (ctx.plots.Doubled?.data as Array<{ value: number }> | undefined)?.map((d) => d.value) ?? [];
    expect(plotted).toHaveLength(bars.length);
    for (let i = 0; i < bars.length; i += 1) {
      expect(plotted[i]).toBeCloseTo((bars[i]?.close ?? 0) * 2, 8);
    }
    expect(calls).toEqual(['user/MathLib/1', 'user/MathLib/1']);
  });

  it('refuses a library without //@version= during Indicator.resolveImports', async () => {
    const source: LibrarySource = {
      async source() {
        return 'library("Unsafe")\nexport bad() => 42';
      },
    };

    const script = [
      '//@version=6',
      'indicator("Unsafe Import")',
      'import user/Unsafe/1 as u',
      'plot(u.bad())',
    ].join('\n');

    const indicator = new Indicator(script);
    await expect(indicator.resolveImports(createImportResolver(source))).rejects.toThrow();
  });
});
