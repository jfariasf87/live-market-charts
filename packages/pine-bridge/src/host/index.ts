// The worker loop a host runs where the engine lives (the page's module Web Worker, the server's
// engine process): PineTS comes with it. The page itself takes the wire protocol from `../worker`,
// which brings no engine, so PineTS is never in the page's own code.
export {
  attachPineWorker,
  type PineWorkerHost,
  type PineWorkerHostOptions,
} from '../worker/handler.ts';
