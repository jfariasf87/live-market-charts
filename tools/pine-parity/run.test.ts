import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { OutputDelta, PineAlertEvent, PineEngine, RunResult } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { ENGINES, type EngineFactory } from './engines.ts';
import { type Clock, parseCommand, readScripts, runParity, type Side } from './run.ts';

const FIXTURES = resolve(import.meta.dirname, '../../packages/protocol/test/fixtures/pine/scripts');

function fixture(name: string) {
  return { name, group: 'scripts', source: readFileSync(join(FIXTURES, `${name}.pine`), 'utf8') };
}

const PINETS: Side = { name: 'pinets', factory: ENGINES.pinets };

/** An engine that answers as `inner` does, except where `changes` says otherwise. */
function wrap(inner: PineEngine, changes: Partial<PineEngine>): PineEngine {
  return {
    catalog: () => inner.catalog(),
    compile: (source) => inner.compile(source),
    inputActivity: (source, values) => inner.inputActivity(source, values),
    createFeed: (feed, symbol, bars, o) => inner.createFeed(feed, symbol, bars, o),
    spliceFeed: (feed, from, bars) => inner.spliceFeed(feed, from, bars),
    prependFeed: (feed, bars) => inner.prependFeed(feed, bars),
    dropFeed: (feed) => inner.dropFeed(feed),
    createInstance: (id, spec) => inner.createInstance(id, spec),
    run: (id, o) => inner.run(id, o),
    setStyle: (id, overrides) => inner.setStyle(id, overrides),
    styleRows: (id) => inner.styleRows(id),
    dropInstance: (id) => inner.dropInstance(id),
    ...changes,
  };
}

const side = (name: string, factory: EngineFactory): Side => ({ name, factory });

const TAMPERED_SCRIPT = {
  name: 'tampered',
  group: 'inline',
  source: [
    '//@version=6',
    'indicator("Tampered", overlay = true)',
    'plot(close, "Close")',
    'if bar_index == 5',
    '    label.new(bar_index, high, "five")',
    'if bar_index == 10',
    '    label.new(bar_index, low, "ten")',
    'if barstate.isrealtime',
    '    alert("Close is " + str.tostring(close, "#.##"), alert.freq_all)',
  ].join('\n'),
};

/** The bar whose value the tampering engine changes. */
const ALTERED_BAR = 3;

/**
 * The adapter with three changes: plot bar 3 one higher, the last label dropped, and the first
 * alert's message changed. A comparison against the plain adapter must find these three only.
 */
const tampering: EngineFactory = (sources) => {
  const inner = ENGINES.pinets(sources);
  let dropped: number | null = null;
  let messageChanged = false;
  const alterValues = (values: (number | null)[], from: number): (number | null)[] =>
    values.map((value, index) =>
      index + from === ALTERED_BAR && value !== null ? value + 1 : value,
    );
  const alterDelta = (delta: OutputDelta): OutputDelta => {
    if (delta.base === null) {
      const { full } = delta;
      dropped = full.labels.at(-1)?.id ?? null;
      return {
        ...delta,
        full: {
          ...full,
          plots: full.plots.map((plot) => ({ ...plot, values: alterValues(plot.values, 0) })),
          labels: full.labels.filter((label) => label.id !== dropped),
        },
      };
    }
    return {
      ...delta,
      series: delta.series.map((tail) =>
        tail.kind === 'plot' ? { ...tail, values: alterValues(tail.values, tail.from) } : tail,
      ),
      drawings: delta.drawings.filter(
        (drawing) => drawing.kind !== 'label' || drawing.id !== dropped,
      ),
    };
  };
  const alterAlerts = (alerts: PineAlertEvent[]): PineAlertEvent[] => {
    if (messageChanged || alerts.length === 0) return alerts;
    messageChanged = true;
    return alerts.map((event, index) =>
      index === 0 ? { ...event, message: `${event.message}!` } : event,
    );
  };
  return wrap(inner, {
    run: async (id, o): Promise<RunResult> => {
      const result = await inner.run(id, o);
      if (result.kind !== 'output') return result;
      return { ...result, delta: alterDelta(result.delta), alerts: alterAlerts(result.alerts) };
    },
  });
};

/** A clock whose timers fire only when a hanging engine fires them, so nothing sleeps. */
function manualClock(): { clock: Clock; fire(): void } {
  const timers: (() => void)[] = [];
  let now = 0;
  return {
    clock: {
      now: () => {
        now += 1;
        return now;
      },
      wait: () => {
        let fire = (): void => {};
        const elapsed = new Promise<void>((done) => {
          fire = done;
        });
        timers.push(fire);
        return { elapsed, cancel: () => {} };
      },
    },
    fire: () => {
      for (const fire of timers.splice(0)) fire();
    },
  };
}

describe('runParity', () => {
  it('finds no difference between the adapter and itself', async () => {
    const report = await runParity({
      a: PINETS,
      b: PINETS,
      scripts: [fixture('logs-and-alerts'), fixture('strategy'), fixture('labels')],
      bars: 150,
    });
    expect(report.totals).toEqual({ scripts: 3, same: 3, differing: 0, unexplained: 0 });
    for (const script of report.scripts) {
      expect(script.findings, script.name).toEqual([]);
      expect(script.a.outcome, script.name).toEqual({ kind: 'ran' });
    }
    // The runs had something to compare: series, alerts, trades and drawings.
    const [alerts, strategy, labels] = report.scripts;
    expect(alerts?.series).toMatchObject({ outputs: 1, same: 1 });
    expect(alerts?.a.alerts).toBe(6);
    expect(strategy?.a.trades).toBeGreaterThan(0);
    expect(labels?.a.drawings).toBeGreaterThan(0);
  }, 30_000);

  it('finds exactly an altered value, a dropped drawing and a changed alert message', async () => {
    const report = await runParity({
      a: PINETS,
      b: side('tampered', tampering),
      scripts: [TAMPERED_SCRIPT],
      bars: 150,
    });
    const findings = report.scripts[0]?.findings ?? [];
    expect(findings).toMatchObject([
      {
        area: 'series',
        output: { kind: 'plot', title: 'Close', ordinal: 0 },
        problem: 'channel',
        channel: 'values',
        outside: 1,
        worst: { bar: ALTERED_BAR },
        steps: ['history', 'tick 1', 'tick 2', 'tick 2 again', 'tick 3', 'close', 'next bar'],
      },
      { area: 'drawing', kind: 'label', problem: 'count', a: 2, b: 1 },
      { area: 'alert', problem: 'field', field: 'message', pairs: 1, steps: ['tick 1'] },
    ]);
    expect(findings).toHaveLength(3);
    const [value] = findings;
    if (value?.area !== 'series' || value.problem !== 'channel') throw new Error('not a channel');
    expect(value.worst.abs).toBeCloseTo(1, 9);
    expect(report.totals).toMatchObject({ differing: 1, unexplained: 1 });
  }, 30_000);

  it('records an engine that throws, and goes on', async () => {
    const throwing: EngineFactory = (sources) => {
      const inner = ENGINES.pinets(sources);
      return wrap(inner, {
        compile: () => Promise.reject(new Error('the compiler broke')),
        createInstance: () => {
          throw new Error('no instance today');
        },
      });
    };
    const report = await runParity({
      a: PINETS,
      b: side('throwing', throwing),
      scripts: [fixture('labels'), fixture('lines')],
      bars: 50,
    });
    for (const script of report.scripts) {
      expect(script.b.compile).toEqual({ kind: 'threw', message: 'the compiler broke' });
      expect(script.b.outcome).toEqual({
        kind: 'threw',
        at: 'create',
        message: 'no instance today',
      });
      expect(script.findings.map((f) => f.area)).toEqual(['compile', 'outcome']);
    }
  }, 30_000);

  it('warms each side up on the first script, and makes a fresh engine per script', async () => {
    const made: string[] = [];
    const counting =
      (name: string): EngineFactory =>
      (sources) => {
        made.push(name);
        return ENGINES.pinets(sources);
      };
    const scripts = [fixture('labels'), fixture('lines')];
    await runParity({
      a: side('a', counting('a')),
      b: side('b', counting('b')),
      scripts,
      bars: 20,
    });
    expect(made).toEqual(['a', 'b', 'a', 'b', 'a', 'b']);
    made.length = 0;
    await runParity({
      a: side('a', counting('a')),
      b: side('b', counting('b')),
      scripts,
      bars: 20,
      warmUp: false,
    });
    expect(made).toEqual(['a', 'b', 'a', 'b']);
  }, 30_000);

  it('records an engine that cannot be made', async () => {
    const report = await runParity({
      a: PINETS,
      b: side('broken', () => {
        throw new Error('the engine is missing');
      }),
      scripts: [fixture('labels')],
      bars: 50,
    });
    expect(report.scripts[0]?.b).toMatchObject({
      compile: { kind: 'threw', message: 'the engine is missing' },
      outcome: { kind: 'threw', at: 'feed' },
    });
  }, 30_000);

  it('stops a script that hangs past the time limit, and runs the next one', async () => {
    const { clock, fire } = manualClock();
    const hanging: EngineFactory = (sources) => {
      const inner = ENGINES.pinets(sources);
      let runs = 0;
      return wrap(inner, {
        run: (id, o) => {
          runs += 1;
          if (runs < 2) return inner.run(id, o);
          fire();
          return new Promise<RunResult>(() => {});
        },
      });
    };
    const report = await runParity({
      a: PINETS,
      b: side('hanging', hanging),
      scripts: [fixture('labels'), fixture('lines')],
      bars: 50,
      clock,
      warmUp: false,
    });
    for (const script of report.scripts) {
      expect(script.b.outcome).toEqual({
        kind: 'timeout',
        at: 'tick 1',
        message: 'no answer within the time limit',
      });
      expect(script.findings.map((f) => f.area)).toEqual(['outcome']);
    }
  }, 30_000);

  it('starts nothing once the time limit has run out', async () => {
    let late = false;
    const clock: Clock = {
      now: () => (late ? 1e9 : 0),
      wait: () => ({ elapsed: new Promise<void>(() => {}), cancel: () => {} }),
    };
    const slow: EngineFactory = (sources) => {
      const inner = ENGINES.pinets(sources);
      return wrap(inner, {
        compile: async (source) => {
          const result = await inner.compile(source);
          late = true;
          return result;
        },
      });
    };
    const report = await runParity({
      a: side('slow', slow),
      b: PINETS,
      scripts: [fixture('labels')],
      bars: 50,
      clock,
      warmUp: false,
    });
    expect(report.scripts[0]?.a.outcome).toEqual({
      kind: 'timeout',
      at: 'feed',
      message: 'the time limit had run out',
    });
  }, 30_000);

  it('records a step the engine failed, and the steps after it', async () => {
    const trapping: EngineFactory = (sources) => {
      const inner = ENGINES.pinets(sources);
      let runs = 0;
      return wrap(inner, {
        run: async (id, o) => {
          runs += 1;
          if (runs === 6)
            return { kind: 'failed', failure: { code: 'trap', message: 'unreachable' } };
          return inner.run(id, o);
        },
      });
    };
    const report = await runParity({
      a: PINETS,
      b: side('trapping', trapping),
      scripts: [fixture('logs-and-alerts')],
      bars: 150,
    });
    const script = report.scripts[0];
    expect(script?.b.outcome).toEqual({ kind: 'ran' });
    expect(script?.b.trouble).toBe('trap at close');
    expect(script?.findings).toMatchObject([
      { area: 'run', problem: 'result', a: 'output', b: 'failed: trap', steps: ['close'] },
      // The close's events, which B skipped, come with the next bar's run instead.
      { area: 'alert', problem: 'count', a: 0, b: 2, steps: ['next bar'] },
    ]);
  }, 30_000);
});

describe('parseCommand', () => {
  it('reads a command, with the defaults', () => {
    expect(
      parseCommand(['--a', 'pinets', '--b', 'pinets', '--out', 'out', 'x.pine', 'dir']),
    ).toEqual({
      a: 'pinets',
      b: 'pinets',
      out: 'out',
      bars: 500,
      seed: null,
      timeoutMs: 60_000,
      paths: ['x.pine', 'dir'],
    });
  });

  it('reads the bars, the seed and the time limit', () => {
    const args = ['--a', 'pinets', '--b', 'pinets', '--out', 'o', '--bars', '20', '--seed', '0'];
    expect(parseCommand([...args, '--timeout', '5', 'x'])).toMatchObject({
      bars: 20,
      seed: 0,
      timeoutMs: 5000,
    });
  });

  it('refuses what is not a command', () => {
    const base = ['--a', 'pinets', '--b', 'pinets', '--out', 'o'];
    expect(parseCommand([...base])).toHaveProperty('error');
    expect(parseCommand(['--b', 'pinets', '--out', 'o', 'x'])).toHaveProperty('error');
    expect(parseCommand(['--a', 'pinets', '--out', 'o', 'x'])).toHaveProperty('error');
    expect(parseCommand(['--a', 'pinets', '--b', 'pinets', 'x'])).toHaveProperty('error');
    expect(parseCommand([...base, '--bars'])).toEqual({
      error: expect.stringMatching(/^--bars needs a value/),
    });
    expect(parseCommand([...base, '--bars', '1.5', 'x'])).toEqual({
      error: expect.stringMatching(/^--bars takes a whole number/),
    });
    expect(parseCommand([...base, '--seed', '-1', 'x'])).toHaveProperty('error');
    expect(parseCommand([...base, '--bars', '0', 'x'])).toHaveProperty('error');
    expect(parseCommand([...base, '--timeout', '0', 'x'])).toHaveProperty('error');
    expect(parseCommand([...base, '--jobs', '2', 'x'])).toEqual({
      error: expect.stringMatching(/^Unknown option --jobs/),
    });
  });

  it('names the engines when one is unknown', () => {
    expect(parseCommand(['--a', 'pinets', '--b', 'pine9', '--out', 'o', 'x'])).toEqual({
      error: 'No engine is named pine9. The engines: pinets.',
    });
    expect(parseCommand(['--a', 'pine9', '--b', 'pinets', '--out', 'o', 'x'])).toEqual({
      error: 'No engine is named pine9. The engines: pinets.',
    });
  });
});

describe('readScripts', () => {
  it('reads the .pine files of a folder, named by file and grouped by folder', () => {
    const scripts = readScripts([FIXTURES]);
    expect(scripts.map((script) => script.name)).toEqual([
      'boxes',
      'breakouts',
      'heatmap',
      'labels',
      'levels',
      'linefills',
      'lines',
      'logs-and-alerts',
      'polylines',
      'series-kinds',
      'strategy',
      'table',
      'timed',
    ]);
    expect(new Set(scripts.map((script) => script.group))).toEqual(new Set(['scripts']));
    expect(scripts[0]?.source).toContain('//@version=6');
  });

  it('reads a file as given', () => {
    expect(readScripts([join(FIXTURES, 'lines.pine')])).toMatchObject([
      { name: 'lines', group: 'scripts' },
    ]);
  });
});
