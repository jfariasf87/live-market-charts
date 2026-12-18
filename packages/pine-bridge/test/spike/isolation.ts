// The server isolation sketch (docs/pine-ts.md §k) tried: `isolation-child.ts` forked under
// `--permission` with read access to the repository only, IPC with `serialization: 'advanced'`
// (so a bar block travels as a Float64Array), and the child's clock pinned by the parent.
//
//   node packages/pine-bridge/test/spike/isolation.ts
import { fork } from 'node:child_process';
import { join } from 'node:path';
import { REPO_ROOT } from './corpus.ts';

const child = fork(join(import.meta.dirname, 'isolation-child.ts'), [], {
  execArgv: ['--permission', `--allow-fs-read=${REPO_ROOT}`],
  serialization: 'advanced',
  stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
});
child.on('message', (report) => {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  child.kill();
});
child.on('exit', (code, signal) => {
  process.stdout.write(`child exited: ${code ?? signal}\n`);
});
child.send({ nowMs: 1_700_000_000_000, bars: new Float64Array([1, 2, 3, 4, 5, 6, 7]) });
