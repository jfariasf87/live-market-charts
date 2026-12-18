// The engine in a forked child process, for real: it answers as the engine in this thread does,
// reaches this process's `request.security` and library sources, is killed and replaced when it
// hangs, leaves nothing behind when closed, and, from inside, cannot write, spawn, start a worker,
// read past its own code or reach the network (`test/probe.ts` tries each).
import type { ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo, createServer as createLocalServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import {
  CHART_THEME_DARK,
  type InstanceSpec,
  type LibraryPath,
  type LibrarySource,
  type SecurityDataSource,
  type SecurityRequest,
  type SymbolInfo,
} from '@md/protocol/pine';
import { SyntheticSecurityData, syntheticBars, toBarBlock } from '@md/testkit/candles';
import { closeTo } from '@md/testkit/float';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PineOutputStore } from '../output-store/index.ts';
import { createPineTsEngine } from '../pinets/engine.ts';
import {
  createChildPineEngine,
  DEFAULT_CHILD_MAX_OLD_GEN_MB,
  forkPineChild,
  stopPineChild,
} from './index.ts';
import { NETWORK_WAYS, type NetworkTarget, reach } from './test/network.ts';
import type { ProbeAnswer, ProbeOperation, ProbeRequest } from './test/probe.ts';

const PACKAGE_DIR = resolve(import.meta.dirname, '../..');
const REPOSITORY_DIR = resolve(PACKAGE_DIR, '../..');
const BUNDLED_DIR = resolve(PACKAGE_DIR, '../indicators/pine');
const PROBE_ENTRY = resolve(import.meta.dirname, 'test/probe.ts');

const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: 'BTC',
  chart: 'standard',
};

/**
 * A million loop steps of three math calls on every bar: minutes over `SLOW_BARS` bars, and over a
 * minute before PineTS's loop budget (100,000,000 steps) runs out, so the engine's 10 s deadline
 * (`PINE8007`), which PineTS checks inside the loop, stops it.
 */
const SLOW_SCRIPT = [
  '//@version=6',
  'indicator("Slow")',
  'float acc = 0.0',
  'for i = 0 to 999',
  '    for j = 0 to 999',
  '        acc += math.sqrt(math.abs(math.sin(j)))',
  'plot(acc)',
].join('\n');
const SLOW_BARS = 400;

/**
 * Ten billion loop steps of three math calls on bar 0: only the deadline would stop it, after 10 s,
 * so a watchdog shorter than that stops it first.
 */
const RUNAWAY_SCRIPT = [
  '//@version=6',
  'indicator("Runaway")',
  'float acc = 0.0',
  'for i = 0 to 99999',
  '    for j = 0 to 99999',
  '        acc += math.sqrt(math.abs(math.sin(j)))',
  'plot(acc)',
].join('\n');

const HEALTHY_SCRIPT = '//@version=6\nindicator("Healthy")\nplot(close)';

function makeSpec(
  feed: string,
  source: string,
  overrides: Partial<InstanceSpec> = {},
): InstanceSpec {
  return {
    feed,
    source,
    inputs: {},
    theme: CHART_THEME_DARK,
    alertMode: false,
    logs: true,
    styleOverrides: {},
    visibleRange: null,
    ...overrides,
  };
}

/** Whether a process with this id still runs. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { readonly code?: unknown }).code === 'EPERM';
  }
}

let nextProbeId = 1;

/** Asks the probe child to try `operation` and resolves with its answer. */
function probe(child: ChildProcess, operation: ProbeOperation): Promise<ProbeAnswer> {
  const id = nextProbeId;
  nextProbeId += 1;
  return new Promise((done) => {
    const listen = (message: unknown): void => {
      const answer = message as Partial<ProbeAnswer>;
      if (answer.kind !== 'probe_result' || answer.id !== id) return;
      child.off('message', listen);
      done(answer as ProbeAnswer);
    };
    child.on('message', listen);
    const request: ProbeRequest = { kind: 'probe', id, operation };
    child.send(request);
  });
}

describe('the engine in a child process', () => {
  it('compiles and runs an indicator over LCG bars and live ticks, as the engine in this thread does', async () => {
    const HISTORY = 150;
    const TICKS = 3;
    const bars = syntheticBars(HISTORY + 2, { spacingMs: 3_600_000 });
    const nextBar = bars[HISTORY];
    const bar151 = bars[HISTORY + 1];
    if (nextBar === undefined || bar151 === undefined) throw new Error('missing bars');

    const forming = (tick: number): Candle => {
      const close = nextBar.open + ((nextBar.close - nextBar.open) * tick) / TICKS;
      return {
        openTime: nextBar.openTime,
        closeTime: UNCONFIRMED_CLOSE_TIME,
        open: nextBar.open,
        high: Math.max(nextBar.open, close),
        low: Math.min(nextBar.open, close),
        close,
        volume: (nextBar.volume * tick) / TICKS,
      };
    };

    const macdSource = readFileSync(resolve(BUNDLED_DIR, 'macd.pine'), 'utf8');
    const inProcess = createPineTsEngine();
    const child = createChildPineEngine({ coalesceMs: 0 });

    try {
      expect(child.pid).toBeTypeOf('number');
      expect(child.pid).not.toBe(process.pid);

      const [inCompiled, childCompiled] = await Promise.all([
        inProcess.compile(macdSource),
        child.compile(macdSource),
      ]);
      expect(childCompiled).toEqual(inCompiled);
      expect(childCompiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

      const historyBlock = toBarBlock(bars.slice(0, HISTORY));
      await inProcess.createFeed('btc-1h', SYMBOL, historyBlock);
      await child.createFeed('btc-1h', SYMBOL, historyBlock);

      const spec = makeSpec('btc-1h', macdSource);
      expect((await inProcess.createInstance('macd', spec)).kind).toBe('created');
      expect((await child.createInstance('macd', spec)).kind).toBe('created');

      const inStore = new PineOutputStore();
      const childStore = new PineOutputStore();
      const childDecodedStore = new PineOutputStore();

      const step = async (nowMs: number): Promise<void> => {
        const [inRes, childRes] = await Promise.all([
          inProcess.run('macd', { nowMs }),
          child.run('macd', { nowMs }),
        ]);
        expect(inRes.kind).toBe('output');
        expect(childRes.kind).toBe('output');
        if (inRes.kind !== 'output' || childRes.kind !== 'output') return;
        expect(childRes.error).toBeNull();
        expect(inStore.apply(inRes.delta).kind).toBe('applied');
        expect(childStore.apply(childRes.delta).kind).toBe('applied');
        expect(childStore.output).toEqual(inStore.output);
      };

      await step(nextBar.openTime);

      for (let tick = 1; tick <= TICKS; tick += 1) {
        const tickBlock = toBarBlock([forming(tick)]);
        await inProcess.spliceFeed('btc-1h', HISTORY, tickBlock);
        await child.spliceFeed('btc-1h', HISTORY, tickBlock);
        await step(nextBar.openTime + tick * 60_000);
      }

      const closeBlock = toBarBlock([nextBar]);
      await inProcess.spliceFeed('btc-1h', HISTORY, closeBlock);
      await child.spliceFeed('btc-1h', HISTORY, closeBlock);
      await step(nextBar.closeTime);

      const bar151Block = toBarBlock([bar151]);
      await inProcess.spliceFeed('btc-1h', HISTORY + 1, bar151Block);
      await child.spliceFeed('btc-1h', HISTORY + 1, bar151Block);
      await step(bar151.closeTime);

      // Style rows, a restyle and its decoded delta cross the IPC channel as they left the child.
      const rows = await child.styleRows('macd');
      expect(rows).toEqual(await inProcess.styleRows('macd'));
      const firstPlotId = rows[0]?.outputId ?? 0;

      const [inStyled, childStyled] = await Promise.all([
        inProcess.setStyle('macd', { [`plot.${firstPlotId}.width`]: '3' }),
        child.setStyleDecoded('macd', { [`plot.${firstPlotId}.width`]: '3' }),
      ]);
      expect(inStore.apply(inStyled).kind).toBe('applied');
      expect(childDecodedStore.applyDecoded(childStyled).kind).toBe('applied');
      expect(childDecodedStore.output).toEqual(inStore.output);
    } finally {
      await child.close();
    }
  }, 30_000);

  it('takes request.security candles and imported libraries from the sources in this process', async () => {
    const bars = syntheticBars(50, { spacingMs: 3_600_000 });
    const synthetic = SyntheticSecurityData.over(bars);
    const asked: SecurityRequest[] = [];
    const security: SecurityDataSource = {
      candles: (request) => {
        asked.push(request);
        return Promise.resolve(synthetic.candles(request));
      },
    };
    const imported: LibraryPath[] = [];
    const libraries: LibrarySource = {
      async source(path) {
        imported.push(path);
        if (path === 'bob/Boost/1') {
          return '//@version=6\nlibrary("Boost")\nexport triple(float x) => x * 3.0\n';
        }
        return null;
      },
    };

    const child = createChildPineEngine({ security, libraries, coalesceMs: 0 });
    try {
      const source = [
        '//@version=6',
        'indicator("ChildSecLib")',
        'import bob/Boost/1 as b',
        'eth = request.security("BINANCE:ETHUSDT", "240", close)',
        'plot(b.triple(close), "TripleClose")',
        'plot(eth, "ETH")',
      ].join('\n');

      await child.createFeed('btc-1h', SYMBOL, toBarBlock(bars));
      expect((await child.createInstance('sec', makeSpec('btc-1h', source))).kind).toBe('created');
      const res = await child.runDecoded('sec', { nowMs: bars[49]?.closeTime ?? 0 });
      expect(res.kind).toBe('output');
      if (res.kind !== 'output') return;
      expect(res.error).toBeNull();

      expect(imported).toContain('bob/Boost/1');
      expect(asked.map((request) => request.symbol)).toContain('BINANCE:ETHUSDT');

      const store = new PineOutputStore();
      expect(store.applyDecoded(res.delta).kind).toBe('applied');
      closeTo(
        store.output?.plots[0]?.values ?? new Float64Array(),
        bars.map((b) => b.close * 3),
      );
      const ethFinite = Array.from(store.output?.plots[1]?.values ?? []).filter((v) =>
        Number.isFinite(v),
      );
      expect(ethFinite.length).toBeGreaterThan(0);
    } finally {
      await child.close();
    }
  }, 30_000);

  it('reports PINE8007 for a script past its deadline before the watchdog, and keeps running', async () => {
    const child = createChildPineEngine({ coalesceMs: 0 });
    try {
      const pid = child.pid;
      const bars = syntheticBars(SLOW_BARS, { spacingMs: 3_600_000 });
      await child.createFeed('loop-feed', SYMBOL, toBarBlock(bars));

      const created = await child.createInstance('slow', makeSpec('loop-feed', SLOW_SCRIPT));
      expect(created.kind).toBe('created');

      const result = await child.run('slow', { nowMs: bars.at(-1)?.closeTime ?? 0 });
      expect(result.kind).toBe('output');
      if (result.kind !== 'output') return;
      expect(result.error?.code).toBe('PINE8007');

      // The same child, still healthy, runs a normal script afterwards.
      expect((await child.createInstance('ok', makeSpec('loop-feed', HEALTHY_SCRIPT))).kind).toBe(
        'created',
      );
      const okRun = await child.run('ok', { nowMs: bars.at(-1)?.closeTime ?? 0 });
      expect(okRun.kind).toBe('output');
      if (okRun.kind === 'output') expect(okRun.error).toBeNull();
      expect(child.pid).toBe(pid);
    } finally {
      await child.close();
    }
  }, 40_000);

  it('kills a child that stops answering, forks a new one, and answers the run failed: deadline', async () => {
    // Long enough for a fresh child to start, and shorter than the runaway's 10 s deadline.
    const child = createChildPineEngine({ coalesceMs: 0, watchdogMs: 3_000 });
    try {
      const bars = syntheticBars(5, { spacingMs: 3_600_000 });
      const nowMs = bars[4]?.closeTime ?? 0;
      await child.createFeed('loop-feed', SYMBOL, toBarBlock(bars));
      await child.createInstance('runaway', makeSpec('loop-feed', RUNAWAY_SCRIPT));
      const hung = child.pid;
      if (hung === undefined) throw new Error('the child has no pid');

      const result = await child.run('runaway', { nowMs });
      expect(result).toEqual({
        kind: 'failed',
        failure: { code: 'deadline', message: 'worker watchdog timed out after 3000 ms' },
      });
      expect(child.pid).toBeTypeOf('number');
      expect(child.pid).not.toBe(hung);
      await vi.waitFor(() => expect(isAlive(hung)).toBe(false), { timeout: 5_000, interval: 25 });

      // The new child starts empty and runs what it is given.
      await child.createFeed('loop-feed', SYMBOL, toBarBlock(bars));
      expect((await child.createInstance('ok', makeSpec('loop-feed', HEALTHY_SCRIPT))).kind).toBe(
        'created',
      );
      const okRun = await child.run('ok', { nowMs });
      expect(okRun.kind).toBe('output');
      if (okRun.kind === 'output') expect(okRun.error).toBeNull();
    } finally {
      await child.close();
    }
  }, 30_000);

  it('leaves no child process behind once closed', async () => {
    const child = createChildPineEngine({ coalesceMs: 0 });
    expect((await child.compile(HEALTHY_SCRIPT)).diagnostics).toEqual([]);
    const pid = child.pid;
    if (pid === undefined) throw new Error('the child has no pid');
    expect(isAlive(pid)).toBe(true);
    await child.close();
    expect(isAlive(pid)).toBe(false);
    expect(child.pid).toBeUndefined();
    await expect(child.compile(HEALTHY_SCRIPT)).rejects.toMatchObject({ kind: 'disposed' });
  }, 30_000);

  it('coalesces one instance’s runs at the interval it was given', async () => {
    // The server gives 0, so an alert is never held back; the worker's own default is 100 ms.
    const child = createChildPineEngine({ coalesceMs: 2_000 });
    try {
      const bars = syntheticBars(20, { spacingMs: 3_600_000 });
      await child.createFeed('coalesce-feed', SYMBOL, toBarBlock(bars));
      const created = await child.createInstance('held', makeSpec('coalesce-feed', HEALTHY_SCRIPT));
      expect(created.kind).toBe('created');
      const nowMs = bars.at(-1)?.closeTime ?? 0;
      expect((await child.run('held', { nowMs })).kind).toBe('output');
      const asked = performance.now();
      expect((await child.run('held', { nowMs })).kind).toBe('output');
      expect(performance.now() - asked).toBeGreaterThanOrEqual(1_500);
    } finally {
      await child.close();
    }
  }, 30_000);

  it('is stopped with SIGKILL, and the stop resolves once it has exited', async () => {
    const child = forkPineChild(PROBE_ENTRY);
    expect((await probe(child, { op: 'spawn' })).outcome).toBe('ERR_ACCESS_DENIED');
    await stopPineChild(child);
    expect(child.signalCode).toBe('SIGKILL');
    // Stopping a child that has exited resolves at once.
    await stopPineChild(child);
  }, 30_000);

  it('exits when the server that forked it is gone, even with a timer left running', async () => {
    const child = forkPineChild(PROBE_ENTRY);
    try {
      expect((await probe(child, { op: 'linger' })).outcome).toBe('allowed');
      const exited = new Promise<number | null>((done) => child.once('exit', (code) => done(code)));
      child.disconnect();
      expect(await exited).toBe(0);
    } finally {
      await stopPineChild(child);
    }
  }, 30_000);
});

describe('what a script in the engine’s child can do', () => {
  const SECRET = 'MD_PINE_CHILD_TEST_SECRET';
  let child: ChildProcess;
  let scratch: string;

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'md-pine-child-'));
    process.env[SECRET] = 'the server’s secret';
    try {
      child = forkPineChild(PROBE_ENTRY);
    } finally {
      delete process.env[SECRET];
    }
  });

  afterAll(async () => {
    await stopPineChild(child);
    rmSync(scratch, { recursive: true, force: true });
  });

  it('cannot write a file, start a process or start a worker', async () => {
    const target = join(scratch, 'written.txt');
    expect((await probe(child, { op: 'write', path: target })).outcome).toBe('ERR_ACCESS_DENIED');
    expect(existsSync(target)).toBe(false);
    expect((await probe(child, { op: 'spawn' })).outcome).toBe('ERR_ACCESS_DENIED');
    expect((await probe(child, { op: 'worker' })).outcome).toBe('ERR_ACCESS_DENIED');
  }, 30_000);

  it('reads its code and node_modules, and nothing else', async () => {
    const readable = [
      join(PACKAGE_DIR, 'package.json'),
      join(PACKAGE_DIR, '../protocol/package.json'),
      // Where `node_modules/pinets` leads: the workspace's own `node_modules/.pnpm`.
      realpathSync(join(PACKAGE_DIR, 'node_modules/pinets/package.json')),
    ];
    for (const path of readable) {
      expect({ path, outcome: (await probe(child, { op: 'read', path })).outcome }).toEqual({
        path,
        outcome: 'allowed',
      });
    }

    const outside = join(scratch, 'data.json');
    writeFileSync(outside, '{"secret": true}');
    const refused = [
      outside,
      join(REPOSITORY_DIR, 'package.json'),
      // The server's folder, where its data folder is by default (`./data`).
      join(REPOSITORY_DIR, 'apps/server/package.json'),
    ];
    for (const path of refused) {
      expect({ path, outcome: (await probe(child, { op: 'read', path })).outcome }).toEqual({
        path,
        outcome: 'ERR_ACCESS_DENIED',
      });
    }
  }, 30_000);

  it('sees none of the server’s environment, and has the heap limit it was forked with', async () => {
    const env = await probe(child, { op: 'env' });
    expect(env.outcome).toBe('allowed');
    expect(env.value).not.toContain(SECRET);
    expect(env.value).not.toContain('NODE_OPTIONS');

    const heap = await probe(child, { op: 'heap' });
    // The old generation's limit plus the young generation's spaces (192 MiB on 64-bit V8); V8's
    // own default on a 64-bit machine is 2 GiB or more.
    const limitMb = (heap.value as number) / 2 ** 20;
    expect(limitMb).toBeGreaterThanOrEqual(DEFAULT_CHILD_MAX_OLD_GEN_MB);
    expect(limitMb).toBeLessThan(DEFAULT_CHILD_MAX_OLD_GEN_MB * 2);
  }, 30_000);

  it('has no network: it connects nowhere, listens nowhere and looks nothing up', async () => {
    let connections = 0;
    const web = createServer((_request, response) => response.end('reached'));
    const local = createLocalServer((socket) => socket.destroy());
    for (const server of [web, local]) server.on('connection', () => (connections += 1));
    const path =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\md-pine-child-${process.pid}`
        : join(scratch, 'local.sock');
    await new Promise<void>((done) => web.listen(0, '127.0.0.1', done));
    await new Promise<void>((done) => local.listen(path, done));
    const target: NetworkTarget = { port: (web.address() as AddressInfo).port, path };
    try {
      for (const way of NETWORK_WAYS) {
        const { outcome } = await probe(child, { op: 'network', way, target });
        // A WebSocket reports every failure as a bare TypeError, so what the server saw counts too.
        const refusal = way === 'websocket' ? 'TypeError' : 'EACCES';
        expect({ way, outcome, connections }).toEqual({ way, outcome: refusal, connections: 0 });
      }

      // The same attempts from this process, which has its network, do get out. Left out: the one
      // that asks a real name server, the one that would break this process's own sockets, the
      // WebSocket (this server speaks none), and the import, which Vitest refuses a script here.
      const uncontrolled = ['resolve', 'put_it_back', 'websocket', 'import_in_script'];
      for (const way of NETWORK_WAYS.filter((name) => !uncontrolled.includes(name))) {
        await expect(reach(way, target), way).resolves.toBeDefined();
      }
      expect(connections).toBeGreaterThan(0);
    } finally {
      web.closeAllConnections();
      await Promise.all([web, local].map((server) => new Promise((done) => server.close(done))));
    }

    // Still an engine: the channel to the server is not the network.
    expect((await probe(child, { op: 'env' })).outcome).toBe('allowed');
  }, 30_000);

  it('supports a custom entry and restricts --allow-fs-read when configured', async () => {
    const allowedDir = mkdtempSync(join(tmpdir(), 'md-pine-bundled-'));
    const blockedDir = mkdtempSync(join(tmpdir(), 'md-pine-blocked-'));
    const allowedFile = join(allowedDir, 'allowed.txt');
    const blockedFile = join(blockedDir, 'secret.txt');
    const customEntry = join(allowedDir, 'custom-child.mjs');
    writeFileSync(allowedFile, 'readable from bundle dir');
    writeFileSync(blockedFile, 'outside bundle dir');
    writeFileSync(
      customEntry,
      [
        "import { readFileSync } from 'node:fs';",
        "process.on('message', (msg) => {",
        "  if (msg?.kind !== 'probe') return;",
        '  try {',
        "    const len = readFileSync(msg.operation.path, 'utf8').length;",
        "    process.send({ kind: 'probe_result', id: msg.id, outcome: 'allowed', value: len });",
        '  } catch (err) {',
        "    process.send({ kind: 'probe_result', id: msg.id, outcome: err.code ?? String(err), value: null });",
        '  }',
        '});',
      ].join('\n'),
    );

    const restricted = forkPineChild(customEntry, { allowFsRead: [allowedDir] });
    try {
      expect((await probe(restricted, { op: 'read', path: allowedFile })).outcome).toBe('allowed');
      expect((await probe(restricted, { op: 'read', path: blockedFile })).outcome).toBe(
        'ERR_ACCESS_DENIED',
      );
      expect(
        (await probe(restricted, { op: 'read', path: join(PACKAGE_DIR, 'package.json') })).outcome,
      ).toBe('ERR_ACCESS_DENIED');
    } finally {
      await stopPineChild(restricted);
      rmSync(allowedDir, { recursive: true, force: true });
      rmSync(blockedDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('the engine forks the entry and grants the reads it is given, as the bundled server does', async () => {
    // A child that isn't the engine never answers, and a child that may read nothing can't load
    // its own code: either way the call fails, where the default entry and reads would work.
    const scratchDir = mkdtempSync(join(tmpdir(), 'md-pine-entry-'));
    const silent = join(scratchDir, 'silent-child.mjs');
    writeFileSync(silent, "process.on('message', () => {});\n");
    const wrongEntry = createChildPineEngine({ entry: silent, coalesceMs: 0, watchdogMs: 2_000 });
    const noReads = createChildPineEngine({
      allowFsRead: [scratchDir],
      coalesceMs: 0,
      watchdogMs: 2_000,
    });
    try {
      await expect(wrongEntry.compile(HEALTHY_SCRIPT)).rejects.toBeDefined();
      await expect(noReads.compile(HEALTHY_SCRIPT)).rejects.toBeDefined();
    } finally {
      await wrongEntry.close();
      await noReads.close();
      rmSync(scratchDir, { recursive: true, force: true });
    }
  }, 30_000);
});
