// Append-only list of HTTP route modules registered by `buildApp`.
// Later domain tasks add one line here.
import { pineAlertRoutes } from '../alerts/pine/index.ts';
import { priceAlertsRoutes } from '../alerts/price/index.ts';
import { authRoutes } from '../auth/routes.ts';
import { layoutsRoutes } from '../layouts/index.ts';
import { candlesRoutes } from '../market/candles/routes.ts';
import { quotesRoutes } from '../market/quotes/routes.ts';
import { searchRoutes } from '../market/search/routes.ts';
import { scriptsRoutes } from '../scripts/index.ts';
import { settingsRoutes } from '../settings/index.ts';
import { watchlistsRoutes } from '../watchlists/index.ts';
import { wsRoutes } from '../ws/routes.ts';
import { healthRoutes } from './health.ts';
import type { RouteModule } from './route.ts';

export const ROUTE_MODULES: readonly RouteModule[] = [
  healthRoutes,
  authRoutes,
  candlesRoutes,
  settingsRoutes,
  watchlistsRoutes,
  layoutsRoutes,
  scriptsRoutes,
  wsRoutes,
  searchRoutes,
  quotesRoutes,
  priceAlertsRoutes,
  pineAlertRoutes,
];
