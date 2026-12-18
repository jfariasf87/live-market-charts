// Test support for the chart's Pine runs: the real engine, run in this thread
// (`createPineTsEngine`), an engine that counts what it is asked and can hold a run or answer for
// it, a chart that keeps the views it is handed, DegenView's hourly test bars, and a turn of the
// event loop that lets every engine call finish. Only tests import it.
import type { PineOutputView, PinePlacement } from '@md/chart/api';
import type { CandleFetcher } from '@md/pine-bridge/data';
import { createSecurityDataSource } from '@md/pine-bridge/data';
import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { DecodedRunResult } from '@md/pine-bridge/worker';
import type { Candle } from '@md/protocol/base';
import { PINE_ENGINE, type PineInstanceConfig } from '@md/protocol/layout';
import { barBlock } from '../chart/bars.ts';
import { ChartBarsTap, type TappedChart } from './bars.ts';
import { inProcessRuntimeEngine, type RuntimeEngine } from './engine.ts';
import type { PineChart } from './runtime.ts';

/** What a test's engine was asked, in order: `run chart1-a`, `createFeed chart1-f1`. */
export interface EngineLog {
  readonly calls: string[];
  /** How many calls of `method` were made (about `id`, when given). */
  count(method: keyof RuntimeEngine, id?: string): number;
}

/** A test's engine: the real one in this thread, recorded, with runs a test may hold or answer. */
export interface TestEngine extends EngineLog {
  readonly engine: RuntimeEngine;
  /** The next runs of `id` wait until `release` is called. */
  hold(id: string): { release(): void };
  /** The next runs of `id` answer `result` instead of running. */
  answer(id: string, result: DecodedRunResult): void;
  /** Every run of an instance made from `source` answers `result`: a crash a test makes. */
  answerSource(source: string, result: DecodedRunResult): void;
  /** The next calls of `method` throw. */
  fail(method: keyof RuntimeEngine, times?: number): void;
}

/** The real engine, `request.security` answered from `candles`. */
export async function testEngine(candles?: CandleFetcher): Promise<TestEngine> {
  const inner = inProcessRuntimeEngine(
    createPineTsEngine({
      ...(candles === undefined ? {} : { security: createSecurityDataSource(candles) }),
    }),
  );
  const calls: string[] = [];
  const held = new Map<string, Promise<void>>();
  const answers = new Map<string, DecodedRunResult>();
  const bySource = new Map<string, DecodedRunResult>();
  const sources = new Map<string, string>();
  const failing = new Map<string, number>();
  const record = (method: keyof RuntimeEngine, id: string) => {
    calls.push(`${method} ${id}`);
    const left = failing.get(method) ?? 0;
    if (left > 0) {
      failing.set(method, left - 1);
      throw new Error(`${method} failed in the test`);
    }
  };
  const engine: RuntimeEngine = {
    catalog: () => inner.catalog(),
    compile: (source) => inner.compile(source),
    inputActivity: (source, values) => inner.inputActivity(source, values),
    async createFeed(feed, symbol, bars, o) {
      record('createFeed', feed);
      return inner.createFeed(feed, symbol, bars, o);
    },
    async spliceFeed(feed, from, bars) {
      record('spliceFeed', feed);
      return inner.spliceFeed(feed, from, bars);
    },
    async prependFeed(feed, bars) {
      record('prependFeed', feed);
      return inner.prependFeed(feed, bars);
    },
    async dropFeed(feed) {
      record('dropFeed', feed);
      return inner.dropFeed(feed);
    },
    async createInstance(id, spec) {
      record('createInstance', id);
      sources.set(id, spec.source);
      return inner.createInstance(id, spec);
    },
    async run(id, o) {
      record('run', id);
      await held.get(id);
      const scripted = answers.get(id);
      if (scripted !== undefined) {
        answers.delete(id);
        return scripted;
      }
      const crashed = bySource.get(sources.get(id) ?? '');
      if (crashed !== undefined) return crashed;
      return inner.run(id, o);
    },
    async setStyle(id, overrides) {
      record('setStyle', id);
      return inner.setStyle(id, overrides);
    },
    async styleRows(id) {
      record('styleRows', id);
      return inner.styleRows(id);
    },
    async dropInstance(id) {
      record('dropInstance', id);
      return inner.dropInstance(id);
    },
  };
  return {
    engine,
    calls,
    count: (method, id) =>
      calls.filter((call) =>
        id === undefined ? call.startsWith(`${method} `) : call === `${method} ${id}`,
      ).length,
    hold(id) {
      let release = () => {};
      held.set(
        id,
        new Promise<void>((resolve) => {
          release = () => {
            held.delete(id);
            resolve();
          };
        }),
      );
      return { release: () => release() };
    },
    answer: (id, result) => answers.set(id, result),
    answerSource: (source, result) => bySource.set(source, result),
    fail: (method, times = 1) => failing.set(method, times),
  };
}

/** A chart that keeps the Pine views it is handed, and counts the times it is told they changed. */
export class FakePineChart implements PineChart {
  readonly views = new Map<string, { view: PineOutputView; placement: PinePlacement }>();
  readonly removed: string[] = [];
  changes = 0;

  pineChanged(): void {
    this.changes += 1;
  }

  setPine(id: string, view: PineOutputView, placement: PinePlacement): void {
    this.views.set(id, { view, placement });
  }

  removePine(id: string): void {
    this.views.delete(id);
    this.removed.push(id);
  }

  /** The values of an instance's plot `index`, `null` for `na`. */
  plot(id: string, index = 0): (number | null)[] {
    const values = this.views.get(id)?.view.plots[index]?.values;
    return values === undefined
      ? []
      : [...values].map((value) => (Number.isNaN(value) ? null : value));
  }
}

/** A data feed's chart that draws nothing: the tap's candles are what a test reads. */
export function quietChart(): TappedChart {
  return {
    setMarket: () => {},
    setBars: () => {},
    spliceBars: () => {},
    prependBars: () => {},
    on: () => () => {},
  };
}

/** A tap over a chart that draws nothing. */
export function testTap(): ChartBarsTap {
  return new ChartBarsTap(quietChart());
}

export const HOUR = 3_600_000;

/** DegenView's `hourly(count)`: closes from 100 up by one, every bar an hour long and closed. */
export function hourly(count: number, from = 0): Candle[] {
  return Array.from({ length: count }, (_, offset) => {
    const index = from + offset;
    const close = 100 + index;
    return {
      openTime: index * HOUR,
      closeTime: (index + 1) * HOUR - 1,
      open: close - 1,
      high: close + 1,
      low: close - 2,
      close,
      volume: 10,
    };
  });
}

/** `candles` as a bar block. */
export function block(candles: readonly Candle[]): Float64Array {
  return barBlock(candles);
}

/** A script on the chart, visible, at its defaults, as the picker adds one. */
export function instance(id: string, source: string, change: Partial<PineInstanceConfig> = {}) {
  return {
    id,
    name: id,
    source,
    inputs: {},
    visible: true,
    styleOverrides: {},
    engine: PINE_ENGINE,
    visualOrder: 'script',
    paneCollapsed: false,
    ...change,
  } satisfies PineInstanceConfig;
}

/** Lets every engine call asked for so far, and the ones they ask for, finish. */
export async function flush(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** DegenView's plain overlay script. */
export const PLAIN = '//@version=6\nindicator("Plain", overlay = true)\nplot(close)\n';
