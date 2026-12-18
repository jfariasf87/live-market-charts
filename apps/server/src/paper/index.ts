// Paper trading (S-08): the service that fills orders from live quotes, and its REST routes.
export { createPaperRoutes } from './routes.ts';
export {
  createPaperService,
  type PaperFailure,
  type PaperOutcome,
  type PaperService,
  type PaperServiceOptions,
} from './service.ts';
