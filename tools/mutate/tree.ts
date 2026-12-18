// Ending a run of the mutation runner with everything it started: Vitest's own worker processes
// outlive a parent that is only killed, and one stuck in a mutant's endless loop never ends.
import { spawnSync } from 'node:child_process';

/** Ends `pid` and every process under it. Elsewhere than Windows, `pid` must lead its group. */
export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}
