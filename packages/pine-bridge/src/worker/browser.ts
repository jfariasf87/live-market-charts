// Module Web Worker entry point for the browser host (`new Worker(url, { type: 'module' })`): the
// shared worker loop on this worker's own port, with zero Node APIs.
import { attachPineWorker } from './handler.ts';
import type { MessagePortLike } from './protocol.ts';

attachPineWorker(globalThis as unknown as MessagePortLike);
