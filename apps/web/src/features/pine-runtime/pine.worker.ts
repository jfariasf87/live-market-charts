// The module Web Worker that runs the Pine engine (PineTS) for the page's charts: the bridge's
// worker loop on this worker's own port. The worker fetches nothing: the server gives it a policy
// of its own that forbids every connection (`connect-src 'none'`), and its market data and
// libraries come through the page. Written here, rather than taken from the bridge, so the app's
// build finds the worker by the `new Worker(new URL(…))` it is spawned with.
import { attachPineWorker } from '@md/pine-bridge/host';
import type { MessagePortLike } from '@md/pine-bridge/worker';

attachPineWorker(globalThis as unknown as MessagePortLike);
