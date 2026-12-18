// Ported from DegenView src/model/pine/bundled/mod.rs and src/model/indicators/mod.rs (GPL-3.0-only).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import { BundledIndicatorId } from '@md/protocol/layout';
import { toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import {
  BOLLINGER_MULTIPLIER,
  BOLLINGER_PERIOD,
  BUNDLED_INDICATORS,
  BUNDLED_SOURCES,
  EMA_DEFAULT_PERIOD,
  EMA_PERIODS,
  findBundled,
  RSI_OVERBOUGHT,
  RSI_OVERSOLD,
  RSI_PERIOD,
  SCRIPT_ID_PREFIX,
  SUPERTREND_MULTIPLIER,
  SUPERTREND_PERIOD,
  scriptId,
} from './index.ts';
import { bars, intrabarsOf, runScript } from './test/run.ts';

const PACKAGE_ROOT = resolve(import.meta.dirname, '../..');
const PINE_DIR = join(PACKAGE_ROOT, 'pine');
const SOURCES_DIR = join(import.meta.dirname, 'sources');

const DEGEN_VIEW_IDS = [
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

/**
 * SHA-256 of DegenView's 20 bundled scripts (`src/model/pine/bundled` at commit f3b55525), with LF
 * line ends, as they were copied into `pine/`. PT-06a to PT-06c replaced them with originals under
 * the same ids and interfaces. The hashes stay so a test can check that none came back, and for
 * PT-11c, which swaps saved copies of DegenView's scripts for the originals.
 */
const DEGEN_VIEW_SHA256: Readonly<Record<(typeof DEGEN_VIEW_IDS)[number], string>> = {
  'ichimoku-cloud': 'a2864a18d19ca21cedc3daebea1aa2089c2b39f954595900df6d59775799f58b',
  'parabolic-sar': '690347793cf00371d88f2137b589546c69b55f35d9964432b0e384966f88d119',
  'donchian-channels': 'f493d5395c92cc0e93b87acba416324e64e5085da6d3287bbe17d5e800e4afc0',
  'keltner-channels': '7066b20872abe0d32d2373a0366950b79f9b9c2a574c59f8bd22dd871ab05147',
  vwap: 'a7d3bf2619ed5e1f1856986fc4398c93fe99d879bded6e3afeb175c486e436a3',
  'moving-average-ribbon': 'a8c53ce4b7ba7fb2bfa76b816767d325597e41d283837dfb0a258432db764d40',
  'williams-fractals': 'fa1dec6e8e301d2be87f3ef8230ecee9e3c687952246796944f4243f3550cb71',
  'linear-regression-bands': '791d2cb70525c5310f0817efd6e57ee3aa23a235ecfe2e489400f5f69cd52646',
  macd: '8c4736084a97e83f72e8d8a312aba455b6447f20daba27c55fedf2b73fd207ee',
  stochastic: '7da18bfcb8215391adee3beefcb3753872ec757022c4bc97a2e4f63cfde155b4',
  'stochastic-rsi': '8ab37b1ff5d828360f2a7922ee3a0c65aaa42af6048166633913b77afc0cd377',
  cci: '1532b7b5b7b1597eeb81d8d3f60c56b21a7bc17ac869ac651e3adb07bde30c51',
  'williams-r': '1f57b643863d7a4dff0c5d5e0f65e78e7e76b769144de4de99539f6fd617354c',
  'adx-dmi': '55c66b87e25e0303d75cdf05fa602fa3828fcf6f6b95ec42e3526487c407d186',
  aroon: '01fbdde1f9420034ccf456f81a39fdebcc7ee24587b4932dd3d8a6809c3efdc0',
  atr: 'a9349d000475a6de61292dbffe221fcb77ca71a315f49907c14906d973b89239',
  obv: 'feeae6183a04613cdccac59fc3d1b5b8f4376d899bd7da55e60b86513f01a6ed',
  'money-flow-index': '7bd6b747fe6da376011b71f16e7c4bb0f04f3fc09a07856b65d1b20dd3394422',
  'chaikin-money-flow': '361612be2e35d2b403d5268a4fadc408f3fd7edbd5e9cbd6c12cdaf6c650bd62',
  'awesome-oscillator': 'bdb437986db21efae7a11f24373c07c1fd4f2c79ef1760e1c05247507b54b454',
};

/** The second line of every original bundled script, after `//@version=6`. */
const ORIGINAL_HEADER =
  '// Built-in indicator bundled with Live Market Charts. Original work, GPL-3.0-only.';

function simpleCandle(index: number, close: number, high: number, low: number): Candle {
  return {
    openTime: 1_700_000_000_000 + index * 3_600_000,
    closeTime: 1_700_000_000_000 + (index + 1) * 3_600_000 - 1,
    open: close,
    high,
    low,
    close,
    volume: 1000.0,
  };
}

function normalizeLf(text: string): string {
  return text.replaceAll('\r\n', '\n');
}

describe('bundled indicators', () => {
  it('ids_are_unique_and_script_ids_name_them', () => {
    // One catalog entry for each script in pine/, and a script for each entry.
    const files = readdirSync(PINE_DIR).filter((name) => name.endsWith('.pine'));
    expect(BUNDLED_INDICATORS.length).toBe(files.length);
    expect(BUNDLED_INDICATORS.map((indicator) => `${indicator.id}.pine`).sort()).toEqual(
      files.sort(),
    );
    const ids = new Set(BUNDLED_INDICATORS.map((indicator) => indicator.id));
    expect(ids.size).toBe(BUNDLED_INDICATORS.length);
    for (const indicator of BUNDLED_INDICATORS) {
      expect(BundledIndicatorId.safeParse(indicator.id).success, indicator.id).toBe(true);
      const fullId = scriptId(indicator);
      expect(fullId.startsWith(SCRIPT_ID_PREFIX)).toBe(true);
      const stripped = fullId.slice(SCRIPT_ID_PREFIX.length);
      expect(findBundled(stripped)?.id).toBe(indicator.id);
    }
  });

  it('every_indicator_compiles_with_no_diagnostics_at_all', async () => {
    const engine = createPineTsEngine();
    const problems: string[] = [];
    for (const indicator of BUNDLED_INDICATORS) {
      const compiled = await engine.compile(indicator.source);
      for (const diagnostic of compiled.diagnostics) {
        problems.push(`${indicator.name}: ${diagnostic.severity} ${diagnostic.message}`);
      }
      if (compiled.declaration.scriptType !== 'indicator') {
        problems.push(
          `${indicator.name}: expected indicator(), got ${compiled.declaration.scriptType}`,
        );
      }
      if (compiled.declaration.overlay !== indicator.overlay) {
        problems.push(
          `${indicator.name}: overlay flag (${indicator.overlay}) disagrees with declaration (${compiled.declaration.overlay})`,
        );
      }
      // The declaration's own flag: a drawing's `force_overlay = true` is not it.
      const declaredOverlay = /^indicator\(.*\boverlay = true/m.test(indicator.source);
      if (declaredOverlay !== indicator.overlay) {
        problems.push(`${indicator.name}: overlay flag disagrees with source literal`);
      }
    }
    expect(problems).toEqual([]);
  }, 30_000);

  it('bounded_oscillators_stay_inside_their_range', async () => {
    const engine = createPineTsEngine();
    const testBars = bars(400);
    // (indicator id, plot title, lowest, highest)
    const ranges: ReadonlyArray<readonly [string, string, number, number]> = [
      ['rsi', 'RSI', 0.0, 100.0],
      ['stochastic', '%K', 0.0, 100.0],
      ['stochastic', '%D', 0.0, 100.0],
      ['stochastic-rsi', '%K', 0.0, 100.0],
      ['williams-r', '%R', -100.0, 0.0],
      ['money-flow-index', 'MFI', 0.0, 100.0],
      ['aroon', 'Aroon Up', 0.0, 100.0],
      ['aroon', 'Aroon Down', 0.0, 100.0],
      ['chaikin-money-flow', 'CMF', -1.0, 1.0],
      ['adx-dmi', 'ADX', 0.0, 100.0],
      ['adx-dmi', '+DI', 0.0, 100.0],
      ['adx-dmi', '-DI', 0.0, 100.0],
      ['cci', 'CCI', -400.0, 400.0],
    ];

    const cache = new Map<string, DecodedOutputSnapshot>();
    for (const [id, title, low, high] of ranges) {
      let output = cache.get(id);
      if (output === undefined) {
        const indicator = findBundled(id);
        expect(indicator, id).toBeDefined();
        if (indicator === undefined) continue;
        const ran = await runScript(engine, `bounded-${id}`, testBars, indicator.source);
        expect(ran.error, id).toBeNull();
        output = ran.output;
        cache.set(id, output);
      }
      const plot = output.plots.find((candidate) => candidate.title === title);
      expect(plot, `${id} has no plot ${title}`).toBeDefined();
      if (plot === undefined) continue;

      const values = Array.from(plot.values).filter((v) => Number.isFinite(v));
      expect(values.length, `${id} ${title}: only ${values.length} values`).toBeGreaterThan(300);
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (const value of values) {
        expect(value, `${id} ${title}: ${value} is outside ${low}..${high}`).toBeGreaterThanOrEqual(
          low,
        );
        expect(value, `${id} ${title}: ${value} is outside ${low}..${high}`).toBeLessThanOrEqual(
          high,
        );
        if (value < min) min = value;
        if (value > max) max = value;
      }
      // A flat line would pass a range check and still be wrong.
      expect(max - min, `${id} ${title} is flat`).toBeGreaterThan(1e-6);
    }
  }, 30_000);

  it('every_indicator_runs_to_the_end_and_draws_something', async () => {
    const testBars = bars(300);
    // Big Trades reads intrabars, which the host serves from the test bars.
    const engine = createPineTsEngine({
      security: {
        candles: async (request) => toBarBlock(intrabarsOf(testBars, request.intervalSeconds)),
      },
    });
    const problems: string[] = [];

    for (const indicator of BUNDLED_INDICATORS) {
      const { output, error } = await runScript(
        engine,
        `draw-${indicator.id}`,
        testBars,
        indicator.source,
      );
      const drawn =
        output.plots.length +
        output.markers.length +
        output.hlines.length +
        output.labels.length +
        output.boxes.length +
        output.lines.length +
        output.candles.length;
      if (drawn === 0) {
        problems.push(`${indicator.name}: draws nothing`);
      }
      if (error !== null) {
        problems.push(`${indicator.name}: runtime error: ${error}`);
      }
      // A plot that is all gaps would be a blank pane.
      for (const plot of output.plots) {
        const hasValue = Array.from(plot.values).some((value) => Number.isFinite(value));
        // The heatmap fills its rows strongest first, so its last rows can stay empty; the
        // second moving average is off until it is asked for.
        const off =
          indicator.id === 'liquidity-heatmap' ||
          (indicator.id === 'moving-average' && plot.title === 'Second average');
        if (!hasValue && !indicator.name.includes('Fractals') && !off) {
          problems.push(`${indicator.name}: plot ${String(plot.title)} has no values`);
        }
      }
    }
    expect(problems).toEqual([]);
  }, 30_000);

  it('ema_seeds_with_simple_average, takes any length from 1, and runs DegenView’s presets', async () => {
    const engine = createPineTsEngine();
    const ema = findBundled('ema');
    expect(ema).toBeDefined();
    if (ema === undefined) return;

    const compiled = await engine.compile(ema.source);
    const lengthInput = compiled.inputs.find((input) => input.id === 'length');
    expect(lengthInput?.defaultValue).toEqual({ kind: 'int', value: EMA_DEFAULT_PERIOD });
    // Any whole length from 1, as DegenView's test needs (it seeds at 3) and as TradingView's EMA
    // takes: a list of options would make PineTS 0.14.0 refuse every other length ("out-of-list
    // overrides are rejected"), saved ones included. DegenView's presets are lengths it suggested.
    expect(lengthInput?.options).toBeNull();
    expect(lengthInput?.minValue).toBe(1);

    const candles = [1, 2, 3, 4, 5].map((value, index) => simpleCandle(index, value, value, value));
    const { output, error } = await runScript(engine, 'ema-seed', candles, ema.source, {
      length: { kind: 'int', value: 3 },
    });
    expect(error).toBeNull();
    const values = output.plots[0]?.values;
    expect(values).toBeDefined();
    if (values === undefined) return;
    expect(Number.isNaN(values[0])).toBe(true);
    expect(Number.isNaN(values[1])).toBe(true);
    expect(values[2]).toBe(2.0); // seed = (1 + 2 + 3) / 3
    expect(Number.isFinite(values[4])).toBe(true);

    // Every preset runs cleanly on bars(300).
    const testBars = bars(300);
    for (const period of EMA_PERIODS) {
      const presetRun = await runScript(engine, `ema-p-${period}`, testBars, ema.source, {
        length: { kind: 'int', value: period },
      });
      expect(presetRun.error).toBeNull();
      const finite = Array.from(presetRun.output.plots[0]?.values ?? []).filter((v) =>
        Number.isFinite(v),
      );
      expect(finite.length).toBe(300 - period + 1);
    }
  });

  it('rsi_pins_to_100_on_all_gains and draws 70/30 levels', async () => {
    const engine = createPineTsEngine();
    const rsi = findBundled('rsi');
    expect(rsi).toBeDefined();
    if (rsi === undefined) return;

    const compiled = await engine.compile(rsi.source);
    expect(compiled.inputs.find((i) => i.id === 'length')?.defaultValue).toEqual({
      kind: 'int',
      value: RSI_PERIOD,
    });
    expect(compiled.inputs.find((i) => i.id === 'upperLevel')?.defaultValue).toEqual({
      kind: 'int',
      value: RSI_OVERBOUGHT,
    });
    expect(compiled.inputs.find((i) => i.id === 'lowerLevel')?.defaultValue).toEqual({
      kind: 'int',
      value: RSI_OVERSOLD,
    });

    const candles = Array.from({ length: 20 }, (_, i) =>
      simpleCandle(i, i + 10.0, i + 10.0, i + 10.0),
    );
    const { output, error } = await runScript(engine, 'rsi-all-gains', candles, rsi.source);
    expect(error).toBeNull();
    expect(output.plots[0]?.values[14]).toBe(100.0);
    expect(output.hlines.map((line) => line.value)).toEqual([RSI_OVERBOUGHT, 50, RSI_OVERSOLD]);
  });

  it('bollinger_upper_above_middle_above_lower with 20/2 defaults', async () => {
    const engine = createPineTsEngine();
    const bb = findBundled('bollinger');
    expect(bb).toBeDefined();
    if (bb === undefined) return;

    const compiled = await engine.compile(bb.source);
    expect(compiled.inputs.find((i) => i.id === 'length')?.defaultValue).toEqual({
      kind: 'int',
      value: BOLLINGER_PERIOD,
    });
    expect(compiled.inputs.find((i) => i.id === 'mult')?.defaultValue).toEqual({
      kind: 'float',
      value: BOLLINGER_MULTIPLIER,
    });

    const candles = Array.from({ length: 30 }, (_, i) => {
      const v = i % 10;
      return simpleCandle(i, v, v + 0.5, v - 0.5);
    });
    const { output, error } = await runScript(engine, 'bb-order', candles, bb.source);
    expect(error).toBeNull();
    const upper = output.plots.find((plot) => plot.title === 'Upper')?.values[29];
    const basis = output.plots.find((plot) => plot.title === 'Basis')?.values[29];
    const lower = output.plots.find((plot) => plot.title === 'Lower')?.values[29];
    expect(upper).toBeDefined();
    expect(basis).toBeDefined();
    expect(lower).toBeDefined();
    if (upper === undefined || basis === undefined || lower === undefined) return;
    expect(upper).toBeGreaterThanOrEqual(basis);
    expect(basis).toBeGreaterThanOrEqual(lower);
    expect(upper).toBeGreaterThan(lower);
  });

  it('bollinger keeps its name with the trademark notice', () => {
    const bb = findBundled('bollinger');
    expect(bb?.name).toBe('Bollinger Bands');
    expect(bb?.description).toMatch(
      / Bollinger Bands® is a registered trademark of John Bollinger\.$/,
    );
  });

  it('supertrend uses 10/3 defaults and flips direction on trend reversals', async () => {
    const engine = createPineTsEngine();
    const st = findBundled('supertrend');
    expect(st).toBeDefined();
    if (st === undefined) return;

    const compiled = await engine.compile(st.source);
    expect(compiled.inputs.find((i) => i.id === 'atrLength')?.defaultValue).toEqual({
      kind: 'int',
      value: SUPERTREND_PERIOD,
    });
    expect(compiled.inputs.find((i) => i.id === 'factor')?.defaultValue).toEqual({
      kind: 'float',
      value: SUPERTREND_MULTIPLIER,
    });

    const testBars = bars(300);
    const { output, error } = await runScript(engine, 'supertrend-run', testBars, st.source);
    expect(error).toBeNull();
    const line = output.plots.find((plot) => plot.title === 'Supertrend');
    expect(line).toBeDefined();
    if (line === undefined) return;

    const finite = Array.from(line.values).filter((v) => Number.isFinite(v));
    expect(finite.length).toBeGreaterThan(280);
    // Both bullish (below close) and bearish (above close) regimes occur on oscillating bars.
    let bullishCount = 0;
    let bearishCount = 0;
    for (let i = 0; i < testBars.length; i += 1) {
      const value = line.values[i];
      const bar = testBars[i];
      if (value === undefined || bar === undefined || !Number.isFinite(value)) continue;
      if (value <= bar.close) bullishCount += 1;
      else bearishCount += 1;
    }
    expect(bullishCount).toBeGreaterThan(0);
    expect(bearishCount).toBeGreaterThan(0);

    // Flip markers fire for both bullish and bearish reversals.
    const bullishMarkers = output.markers.find((m) => m.title === 'Bullish flip');
    const bearishMarkers = output.markers.find((m) => m.title === 'Bearish flip');
    expect(bullishMarkers?.values.some((v) => v !== 0)).toBe(true);
    expect(bearishMarkers?.values.some((v) => v !== 0)).toBe(true);
  });

  it('generated TS source modules match the .pine files on disk', () => {
    const expectedIds = readdirSync(PINE_DIR)
      .filter((name) => name.endsWith('.pine'))
      .map((name) => name.slice(0, -'.pine'.length))
      .sort();
    const exportedIds = Object.keys(BUNDLED_SOURCES).sort();
    expect(exportedIds).toEqual(expectedIds);

    const generatedIds = readdirSync(SOURCES_DIR)
      .filter((name) => name.endsWith('.ts') && name !== 'index.ts')
      .map((name) => name.slice(0, -'.ts'.length))
      .sort();
    expect(generatedIds).toEqual(expectedIds);

    for (const id of expectedIds) {
      const pineText = normalizeLf(readFileSync(join(PINE_DIR, `${id}.pine`), 'utf8'));
      const exported = BUNDLED_SOURCES[id as keyof typeof BUNDLED_SOURCES];
      expect(exported, id).toBe(pineText);
    }
  });

  it('each of the 20 is an original, not the script DegenView wrote', () => {
    for (const id of DEGEN_VIEW_IDS) {
      const localPine = normalizeLf(readFileSync(join(PINE_DIR, `${id}.pine`), 'utf8'));
      const digest = createHash('sha256').update(localPine, 'utf8').digest('hex');
      expect(digest, `${id} is DegenView's`).not.toBe(DEGEN_VIEW_SHA256[id]);
      expect(localPine.split('\n')[1], `${id} header`).toBe(ORIGINAL_HEADER);
      expect(localPine, `${id} names DegenView`).not.toMatch(/degen\s*view/i);
      expect(findBundled(id)?.source, `${id} exported source`).toBe(localPine);
    }
  });
});
