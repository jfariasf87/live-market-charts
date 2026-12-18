// docs/pine-ts.md §4.h.6: live ticks through the engine end where one fresh run over the final bars
// ends, for every script of the corpus that is not a library.
import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import { CHART_THEME_DARK, type InstanceSpec, type SymbolInfo } from '@md/protocol/pine';
import { Lcg, SyntheticSecurityData, syntheticBars, toBarBlock } from '@md/testkit/candles';
import type { Context } from 'pinets';
import { beforeAll, describe, expect, it } from 'vitest';
import { type CorpusScript, loadCorpus } from '../../test/spike/corpus.ts';
import { PineOutputStore } from '../output-store/index.ts';
import { createPineTsEngine } from './engine.ts';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const HISTORY = 300;
const TICKS = 5;

const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: null,
  chart: 'standard',
};

function spec(source: string): InstanceSpec {
  return {
    feed: 'chart',
    source,
    inputs: {},
    theme: CHART_THEME_DARK,
    alertMode: true,
    logs: false,
    styleOverrides: {},
    visibleRange: null,
  };
}

/** `bar` as it stands mid-way: closed at `close`, which `random` picks inside the bar's range. */
function forming(bar: Candle, random: Lcg, part: number): Candle {
  const close = bar.low + (bar.high - bar.low) * random.next();
  return {
    openTime: bar.openTime,
    closeTime: UNCONFIRMED_CLOSE_TIME,
    open: bar.open,
    high: Math.max(bar.open, close),
    low: Math.min(bar.open, close),
    close,
    volume: bar.volume * part,
  };
}

const bars = syntheticBars(320, { spacingMs: HOUR_MS });
const security = SyntheticSecurityData.over(bars);

/** The plots of every context the engine ran, by instance, to check them against #263. */
function engine(observed: Context[]) {
  return createPineTsEngine({
    security,
    observeRun: (_id, ctx) => {
      observed.push(ctx);
    },
  });
}

async function liveTicks(source: string, observed: Context[]) {
  const random = new Lcg(0x5eed_0f_71c5n);
  const bar300 = bars[HISTORY] as Candle;
  const bar301 = bars[HISTORY + 1] as Candle;
  const a = engine(observed);
  const store = new PineOutputStore();
  await a.createFeed(
    'chart',
    SYMBOL,
    toBarBlock([...bars.slice(0, HISTORY), forming(bar300, random, 0.2)]),
  );
  const created = await a.createInstance('a', spec(source));
  if (created.kind !== 'created') return null;
  const apply = async (nowMs: number) => {
    const result = await a.run('a', { nowMs });
    expect(result.kind).toBe('output');
    if (result.kind === 'output') expect(store.apply(result.delta).kind).toBe('applied');
  };
  let clock = bar300.openTime + MINUTE_MS;
  await apply(clock);
  for (let tick = 1; tick <= TICKS; tick += 1) {
    await a.spliceFeed('chart', HISTORY, toBarBlock([forming(bar300, random, 0.2 + tick / 10)]));
    clock += MINUTE_MS;
    await apply(clock);
  }
  await a.spliceFeed('chart', HISTORY, toBarBlock([bar300]));
  clock = bar300.closeTime;
  await apply(clock);
  let last = forming(bar301, random, 0.3);
  await a.spliceFeed('chart', HISTORY + 1, toBarBlock([last]));
  clock = bar301.openTime + MINUTE_MS;
  await apply(clock);
  for (let tick = 1; tick <= 2; tick += 1) {
    last = forming(bar301, random, 0.3 + tick / 10);
    await a.spliceFeed('chart', HISTORY + 1, toBarBlock([last]));
    clock += MINUTE_MS;
    await apply(clock);
  }
  return { output: store.output, finalBars: [...bars.slice(0, HISTORY + 1), last], clock };
}

async function freshRun(source: string, finalBars: readonly Candle[], clock: number) {
  const b = engine([]);
  const store = new PineOutputStore();
  await b.createFeed('chart', SYMBOL, toBarBlock(finalBars));
  const created = await b.createInstance('b', spec(source));
  expect(created.kind).toBe('created');
  const result = await b.run('b', { nowMs: clock });
  expect(result.kind).toBe('output');
  if (result.kind === 'output') store.apply(result.delta);
  return store.output;
}

let scripts: CorpusScript[] = [];

beforeAll(async () => {
  scripts = await loadCorpus();
});

describe('live ticks against one fresh run (§4.h.6)', () => {
  it('covers the whole corpus', () => {
    expect(scripts.length).toBeGreaterThanOrEqual(48);
  });

  it('ends every script of the corpus where a fresh run ends, with no plot growing', async () => {
    let compared = 0;
    // A tick brought in with `updateTail` ends with the context the run before it ended with.
    let tailed = 0;
    for (const script of scripts) {
      const observed: Context[] = [];
      const live = await liveTicks(script.source, observed);
      if (live === null) continue;
      const fresh = await freshRun(script.source, live.finalBars, live.clock);
      expect(live.output, script.name).toEqual(fresh);
      const last = observed.at(-1);
      expect(last, script.name).toBeDefined();
      for (const [key, plot] of Object.entries(
        (last as unknown as { plots: Record<string, { data: unknown[] }> }).plots,
      )) {
        if (key.startsWith('__')) continue;
        expect(plot.data.length, `${script.name} ${key}`).toBeLessThanOrEqual(HISTORY + 2);
      }
      compared += 1;
      if (observed.some((ctx, i) => i > 0 && ctx === observed[i - 1])) tailed += 1;
    }
    expect(compared).toBeGreaterThanOrEqual(48);
    expect(tailed).toBeGreaterThanOrEqual(30);
  }, 600_000);

  // Scripts written for rules the corpus does not reach: a call's result read a bar back (PineTS
  // keeps that series in `ctx.params`, which §4.h.3 restores before `updateTail`), a function
  // parameter read a bar back, and a table that no `var` holds, which only §4.h.5 rule 2 keeps off
  // `updateTail`.
  const RULES: readonly [string, string][] = [
    [
      "a call's result read a bar back",
      '//@version=6\nindicator("T")\nplot(ta.sma(close, 3)[1], "previous")',
    ],
    [
      'a function parameter read a bar back',
      '//@version=6\nindicator("T")\nchange(float x) => x - x[1]\nplot(change(close), "change")',
    ],
    [
      'a table no var holds',
      [
        '//@version=6',
        'indicator("T", overlay = true)',
        'if barstate.islast',
        '    t = table.new(position.top_right, 1, 1)',
        '    table.cell(t, 0, 0, str.tostring(close))',
      ].join('\n'),
    ],
  ];

  for (const [name, source] of RULES) {
    it(`ends ${name} where a fresh run ends`, async () => {
      const live = await liveTicks(source, []);
      expect(live).not.toBeNull();
      if (live === null) return;
      expect(live.output).toEqual(await freshRun(source, live.finalBars, live.clock));
    });
  }
});
