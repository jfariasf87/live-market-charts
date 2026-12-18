// Price alerts: the 24/7 runner, the price alert HTTP routes, and the combined S-05 route module
// (price alerts + alert events) registered in `apps/server/src/http/modules.ts`.
import type { RouteModule } from '../../http/route.ts';
import { alertEventRoutes } from '../events/routes.ts';
import {
  createPriceAlertRoutes,
  type PriceAlertRoutesOptions,
  priceAlertRoutes,
} from './routes.ts';
import {
  createPriceAlertRunner,
  type FxRateLookup,
  type PriceAlertRunner,
  type PriceAlertRunnerOptions,
} from './runner.ts';

/** Combined route module registering S-05's price alert routes and alert event routes. */
export const priceAlertsRoutes: RouteModule = (deps) => [
  ...priceAlertRoutes(deps),
  ...alertEventRoutes(deps),
];

export {
  createPriceAlertRoutes,
  createPriceAlertRunner,
  type FxRateLookup,
  type PriceAlertRoutesOptions,
  type PriceAlertRunner,
  type PriceAlertRunnerOptions,
  priceAlertRoutes,
};
