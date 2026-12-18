// K-09 browser chart performance tests: 100k candles, 20 plots with 300 labels, 200 drawings, and
// five Pine lines over 2,500 bars in view of a 100k history (the second charts review's R11).
// Measures real Canvas2D frame times in Chromium at 1x desktop CPU (p95 < 8 ms) and at 4x CPU
// throttle via Chromium DevTools Protocol (p95 < 16 ms).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { REPO_ROOT } from '../support/server.ts';

const SCENARIOS = [
  'candles-100k',
  'plots-20-labels-300',
  'drawings-200',
  'plots-5-zoomed-out-100k',
] as const;
const DESKTOP_P95_BUDGET_MS = 8;
const THROTTLED_4X_P95_BUDGET_MS = 16;
const WARMUP_FRAMES = 10;
const MEASURED_FRAMES = 60;

interface FrameStats {
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? Number.POSITIVE_INFINITY;
}

function round2(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function buildBenchBundle(): { readonly code: string; readonly cleanup: () => void } {
  const outDir = mkdtempSync(join(tmpdir(), 'md-chart-bench-'));
  const outFile = join(outDir, 'bench.js');
  const bundler = join(REPO_ROOT, 'tools', 'pine-corpus', 'bundle-bench.ts');
  const built = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', bundler, outFile],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  if (built.status !== 0) {
    rmSync(outDir, { recursive: true, force: true });
    throw new Error(
      `Failed to bundle chart benchmark entry: ${built.stderr || built.stdout || String(built.error)}`,
    );
  }
  const code = readFileSync(outFile, 'utf8');
  return {
    code,
    cleanup: () => rmSync(outDir, { recursive: true, force: true }),
  };
}

async function startBenchServer(bundleJs: string): Promise<{
  readonly url: string;
  readonly close: () => Promise<void>;
}> {
  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><title>Chart Perf Bench</title>',
    '<style>html,body{margin:0;padding:0;background:#16181c;}#host{width:1280px;height:720px;position:relative;}</style>',
    '</head>',
    '<body><div id="host"></div><script src="/bench.js"></script></body>',
    '</html>',
  ].join('');

  const server: Server = createServer((req, res) => {
    if (req.url === '/bench.js') {
      res.setHeader('content-type', 'application/javascript; charset=utf-8');
      res.end(bundleJs);
      return;
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(html);
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

async function measureScenario(
  page: import('@playwright/test').Page,
  scenarioId: (typeof SCENARIOS)[number],
): Promise<FrameStats> {
  const durations = await page.evaluate(
    async ({ id, warmup, measured }) => {
      const api = (
        window as unknown as {
          __mdChartBench?: {
            mountBrowserScenario(
              host: HTMLElement,
              scenarioId: string,
            ): { step(index: number): number; destroy(): void };
          };
        }
      ).__mdChartBench;
      if (api === undefined) throw new Error('window.__mdChartBench is not loaded');
      const host = document.getElementById('host');
      if (host === null) throw new Error('#host element missing');
      host.innerHTML = '';

      const handle = api.mountBrowserScenario(host, id);
      const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
      try {
        for (let i = 0; i < warmup; i += 1) {
          await nextFrame();
          handle.step(i);
        }
        const samples: number[] = [];
        for (let i = 0; i < measured; i += 1) {
          await nextFrame();
          samples.push(handle.step(warmup + i));
        }
        return samples;
      } finally {
        handle.destroy();
      }
    },
    { id: scenarioId, warmup: WARMUP_FRAMES, measured: MEASURED_FRAMES },
  );

  return {
    p50: percentile(durations, 50),
    p95: percentile(durations, 95),
    max: Math.max(...durations),
  };
}

test.describe('chart browser performance budgets (K-09)', () => {
  test.describe.configure({ mode: 'serial' });
  let benchUrl = '';
  let closeServer: (() => Promise<void>) | undefined;
  let cleanupBundle: (() => void) | undefined;

  test.beforeAll(async () => {
    const bundle = buildBenchBundle();
    cleanupBundle = bundle.cleanup;
    const server = await startBenchServer(bundle.code);
    benchUrl = server.url;
    closeServer = server.close;
  });

  test.afterAll(async () => {
    if (closeServer !== undefined) await closeServer();
    cleanupBundle?.();
  });

  for (const scenarioId of SCENARIOS) {
    test(`${scenarioId}: p95 < ${DESKTOP_P95_BUDGET_MS} ms desktop and < ${THROTTLED_4X_P95_BUDGET_MS} ms at 4x CPU`, async ({
      page,
      context,
      browserName,
    }) => {
      test.skip(browserName !== 'chromium', 'CDP CPU throttling is Chromium-only.');

      await page.goto(benchUrl);
      const cdp = await context.newCDPSession(page);

      const desktop = await measureScenario(page, scenarioId);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      let throttled: FrameStats;
      try {
        throttled = await measureScenario(page, scenarioId);
      } finally {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      }

      process.stdout.write(
        `[K-09] ${scenarioId} | desktop p50=${round2(desktop.p50)}ms p95=${round2(desktop.p95)}ms max=${round2(desktop.max)}ms | 4x p50=${round2(throttled.p50)}ms p95=${round2(throttled.p95)}ms max=${round2(throttled.max)}ms\n`,
      );

      expect(desktop.p95, `${scenarioId} desktop p95 frame time`).toBeLessThan(
        DESKTOP_P95_BUDGET_MS,
      );
      expect(throttled.p95, `${scenarioId} 4x throttled p95 frame time`).toBeLessThan(
        THROTTLED_4X_P95_BUDGET_MS,
      );
    });
  }
});
