// HTTP routes for connector status/toggles (`/api/market/providers`, `/api/market/providers/:source`)
// and write-only provider API keys (`/api/market/provider-keys/*`).
import { API_ROUTES } from '@md/protocol/rest';
import { httpProblem, requestPathname } from '../../http/problem.ts';
import { type BoundRoute, defineHandler, type RouteModule } from '../../http/route.ts';
import type { ConnectorController } from './controller.ts';
import type { ProviderKeyService } from './keys.ts';

declare module '../../http/route.ts' {
  interface AppDeps {
    readonly connectors?: ConnectorController;
    readonly providerKeys?: ProviderKeyService;
  }
}

export const connectorsRoutes: RouteModule = (deps) => {
  const routes: BoundRoute[] = [];

  if (deps.connectors !== undefined) {
    const controller = deps.connectors;
    routes.push(
      defineHandler(API_ROUTES.market.providers, async () => ({
        providers: controller.statuses(),
      })),
      defineHandler(API_ROUTES.market.setProviderEnabled, async ({ params, body }) => ({
        providers: controller.setEnabled(params.source, body.enabled),
      })),
    );
  }

  if (deps.providerKeys !== undefined) {
    const keys = deps.providerKeys;
    routes.push(
      defineHandler(API_ROUTES.market.providerKeys, async () => keys.states()),
      defineHandler(API_ROUTES.market.setAlpacaKeys, async ({ body }) => keys.setAlpaca(body)),
      defineHandler(API_ROUTES.market.removeAlpacaKeys, async () => keys.removeAlpaca()),
      defineHandler(API_ROUTES.market.testAlpacaKeys, async () => keys.testAlpaca()),
      defineHandler(API_ROUTES.market.setCoinMarketCapKey, async ({ body }) =>
        keys.setCoinMarketCap(body),
      ),
      defineHandler(API_ROUTES.market.removeCoinMarketCapKey, async () =>
        keys.removeCoinMarketCap(),
      ),
      defineHandler(API_ROUTES.market.testCoinMarketCapKey, async () => keys.testCoinMarketCap()),
      defineHandler(API_ROUTES.market.setKalshiKeys, async ({ body, request }) => {
        const res = keys.setKalshi(body);
        if (!res.ok) {
          throw httpProblem('invalid_request', {
            instance: requestPathname(request.url),
            detail: res.detail,
          });
        }
        return res.keys;
      }),
      defineHandler(API_ROUTES.market.removeKalshiKeys, async () => keys.removeKalshi()),
      defineHandler(API_ROUTES.market.testKalshiKeys, async () => keys.testKalshi()),
    );
  }

  return routes;
};
