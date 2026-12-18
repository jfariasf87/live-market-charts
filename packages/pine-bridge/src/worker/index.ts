// The Pine worker's wire protocol, transferables helpers, and the browser worker entry URL: what
// the page and the server speak to the engine with. The worker loop itself, with PineTS, is
// `../host`, so nothing here brings the engine into the page.
export {
  type ClientToWorkerMessage,
  COARSE_COALESCE_MS,
  closeOrTerminatePort,
  DESKTOP_COALESCE_MS,
  type DecodedRunOutput,
  type DecodedRunResult,
  type EventEmitterPort,
  type EventTargetPort,
  type HostRequestMessage,
  type HostResponseMessage,
  type MessagePortLike,
  postToPort,
  resolveCoalesceMs,
  subscribePort,
  type WorkerConfigureOptions,
  type WorkerInitOptions,
  type WorkerMethodArgs,
  type WorkerMethodName,
  type WorkerMethodResults,
  type WorkerRequestMessage,
  type WorkerResponseMessage,
  type WorkerSerializedError,
  type WorkerToClientMessage,
} from './protocol.ts';
export {
  cloneDecodedSnapshot,
  collectTransferables,
  encodeDelta,
  encodeSnapshot,
} from './transfer.ts';

/** Module URL for `new Worker(BROWSER_WORKER_URL, { type: 'module' })` in browser hosts. */
export const BROWSER_WORKER_URL = new URL('./browser.ts', import.meta.url);
