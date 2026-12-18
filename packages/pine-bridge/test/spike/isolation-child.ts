// The child half of `isolation.ts`: a PineTS run inside a process under Node's permission model.
// It reports, over IPC, whether a run works, whether writing a file, starting a process and
// starting a worker are refused, and what `Date.now` reads once the parent pins it.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { syntheticBars } from '@md/testkit/candles';
import { Indicator, PineTS } from 'pinets';
import { SPIKE_TICKER, SpikeProvider } from './provider.ts';

function refused(work: () => unknown): string {
  try {
    work();
    return 'allowed';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

process.on('message', async (message: { nowMs: number; bars: Float64Array }) => {
  Date.now = () => message.nowMs;
  const pine = new PineTS(
    new SpikeProvider(syntheticBars(500, { spacingMs: 3_600_000 }), '60'),
    SPIKE_TICKER,
    '60',
  );
  const ctx = await pine.run(
    new Indicator('//@version=6\nindicator("T")\nplot(ta.sma(close, 10), "SMA")'),
  );
  const plots = ctx.plots as Record<string, { data: { value: number }[] }>;
  process.send?.({
    run: plots.SMA?.data.length ?? 0,
    received: message.bars instanceof Float64Array ? message.bars.length : typeof message.bars,
    write: refused(() => writeFileSync(join(tmpdir(), 'pine-isolation-probe.txt'), 'x')),
    spawn: refused(() => spawnSync(process.execPath, ['--version'])),
    worker: refused(() => new Worker('process.exit(0)', { eval: true })),
    now: Date.now(),
    permission: process.permission?.has('fs.write') ?? 'no permission model',
  });
});
