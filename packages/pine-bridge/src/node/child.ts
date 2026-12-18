// The engine's child process, forked by `createChildPineEngine` (`index.ts`) under Node's
// permission model: the worker loop of `../host` over this process's IPC channel. The engine
// (PineTS) is built here and nowhere else in the child.
// First, so that nothing the engine loads can hold on to a way out.
import './offline.ts';
import { attachPineWorker } from '../host/index.ts';
import type { EventEmitterPort } from '../worker/index.ts';

if (process.send === undefined) {
  throw new Error('The Pine engine child has no IPC channel: start it with createChildPineEngine.');
}

/** The parent's end of the worker protocol. Messages are copied, so no transfer list is used. */
const port: EventEmitterPort = {
  postMessage(message: unknown): void {
    if (process.connected) process.send?.(message);
  },
  on(event, listener) {
    return process.on(event, listener);
  },
  off(event, listener) {
    return process.off(event, listener);
  },
};

attachPineWorker(port);

// The server is gone (stopped, or crashed): nothing can ask this engine anything again, and a timer
// a script left running would otherwise keep the process alive.
process.on('disconnect', () => process.exit(0));
