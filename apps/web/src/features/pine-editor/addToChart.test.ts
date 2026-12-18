// Unit tests for add-to-chart eligibility, templates, script name validation, and typed errors.
import type { ChartConfig, PineInstanceConfig } from '@md/protocol/layout';
import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../api/client.ts';
import { problemOf } from '../../app/testing.tsx';
import { addScriptToActiveChart, evaluateAddToChart } from './addToChart.ts';
import {
  classifyCandlesError,
  classifyLibraryError,
  classifyRunFailure,
  classifySaveError,
} from './errors.ts';
import { scriptKindLabel, scriptTemplate, validateScriptName } from './templates.ts';

const SAMPLE_CHART: ChartConfig = {
  id: 'c1',
  market: { source: 'binance', symbol: 'BTCUSDT' },
  timeframe: '1h',
  chartType: 'candles',
  scaleMode: 'regular',
  pineInstances: [],
  overlays: [],
};

describe('addToChart', () => {
  it('allows indicators and strategies on a ready active chart', () => {
    expect(
      evaluateAddToChart({ kind: 'indicator', activeChart: SAMPLE_CHART, layoutPhase: 'ready' }),
    ).toEqual({ ok: true });
    expect(
      evaluateAddToChart({ kind: 'strategy', activeChart: SAMPLE_CHART, layoutPhase: 'ready' }),
    ).toEqual({ ok: true });
  });

  it('refuses libraries with a typed library_refused error and clear reason', () => {
    const result = evaluateAddToChart({
      kind: 'library',
      activeChart: SAMPLE_CHART,
      layoutPhase: 'ready',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('library_refused');
      expect(result.error.message).toMatch(/Libraries cannot be added to a chart/);
    }
  });

  it('refuses when the active chart is loading or missing', () => {
    const loading = evaluateAddToChart({
      kind: 'indicator',
      activeChart: null,
      layoutPhase: 'loading',
    });
    expect(loading.ok).toBe(false);
    if (!loading.ok) expect(loading.error.kind).toBe('no_chart');

    const missing = evaluateAddToChart({
      kind: 'indicator',
      activeChart: null,
      layoutPhase: 'failed',
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.kind).toBe('no_chart');
  });

  it('adds a new library-referenced instance to the active chart and flushes', async () => {
    const written: PineInstanceConfig[][] = [];
    const session = {
      setPineInstances: vi.fn((_chartId: string, next: readonly PineInstanceConfig[]) => {
        written.push([...next]);
        return true;
      }),
      flush: vi.fn(async () => 'saved' as const),
    };

    const outcome = await addScriptToActiveChart({
      scriptId: 'script-1',
      name: 'My EMA',
      source: '//@version=6\nindicator("My EMA")\nplot(close)\n',
      kind: 'indicator',
      activeChart: SAMPLE_CHART,
      layoutPhase: 'ready',
      session,
    });

    expect(outcome.ok).toBe(true);
    expect(session.setPineInstances).toHaveBeenCalledTimes(1);
    expect(session.flush).toHaveBeenCalledTimes(1);
    expect(written[0]).toHaveLength(1);
    expect(written[0]?.[0]).toMatchObject({
      name: 'My EMA',
      script: { kind: 'library', id: 'script-1' },
      visible: true,
    });
  });

  it('refuses a library without calling setPineInstances', async () => {
    const session = {
      setPineInstances: vi.fn(() => true),
      flush: vi.fn(async () => 'saved' as const),
    };
    const outcome = await addScriptToActiveChart({
      scriptId: 'lib-1',
      name: 'Math Lib',
      source: '//@version=6\nlibrary("Math Lib")\n',
      kind: 'library',
      activeChart: SAMPLE_CHART,
      layoutPhase: 'ready',
      session,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.kind).toBe('library_refused');
    expect(session.setPineInstances).not.toHaveBeenCalled();
  });
});

describe('templates and script name validation', () => {
  it('generates valid v6 templates for indicator, strategy, and library and escapes quotes', () => {
    expect(scriptTemplate('indicator', 'My "EMA"')).toContain(
      'indicator("My \\"EMA\\"", overlay = true)',
    );
    expect(scriptTemplate('strategy', 'Cross')).toContain('strategy("Cross", overlay = true)');
    expect(scriptTemplate('library', 'Utils')).toContain('library("Utils")');
    expect(scriptKindLabel('indicator')).toBe('Indicator');
    expect(scriptKindLabel('strategy')).toBe('Strategy');
    expect(scriptKindLabel('library')).toBe('Library');
  });

  it('rejects blank, duplicate (case-insensitive), and overlong names while allowing self-rename', () => {
    const existing = [
      { id: 's1', name: 'EMA Cross' },
      { id: 's2', name: 'RSI' },
    ];
    expect(validateScriptName('   ', existing).ok).toBe(false);
    expect(validateScriptName('ema cross', existing).ok).toBe(false);
    expect(validateScriptName('ema cross', existing, 's1')).toEqual({
      ok: true,
      value: 'ema cross',
    });
    expect(validateScriptName('x'.repeat(251), existing).ok).toBe(false);
    expect(validateScriptName('New Script', existing)).toEqual({ ok: true, value: 'New Script' });
  });
});

describe('typed error classifiers', () => {
  it('classifies save failures by error kind', () => {
    const conflict = new ApiFailure(
      'problem',
      'Changed somewhere else',
      problemOf('revision_conflict', { revision: 3 }),
    );
    expect(classifySaveError(conflict).kind).toBe('conflict');

    const storage = new ApiFailure('problem', 'Unavailable', problemOf('storage_unavailable'));
    expect(classifySaveError(storage).kind).toBe('storage');

    const offline = new ApiFailure('network', 'Failed to fetch');
    expect(classifySaveError(offline).kind).toBe('offline');
  });

  it('classifies library, candle and run failures by kind', () => {
    const notFound = new ApiFailure('problem', 'Not found', problemOf('not_found'));
    expect(classifyLibraryError(notFound, 'open the script').kind).toBe('not_found');

    const unknownMarket = new ApiFailure('problem', 'Unknown', problemOf('unknown_market'));
    expect(classifyCandlesError(unknownMarket).kind).toBe('candles_failed');

    expect(classifyRunFailure('deadline').kind).toBe('deadline');
    expect(classifyRunFailure('trap').kind).toBe('trap');
    expect(classifyRunFailure('data-exhausted').kind).toBe('data');
    expect(classifyRunFailure('compile').kind).toBe('compile');
  });
});
