// HTTP routes for per-market drawings (`API_ROUTES.drawing`): read and replace a market's set.
// Markets are canonicalized with `@md/core/market/instrument` so aliases (`BTC`, `btcusdt`,
// `BTC/USDT` on Binance) share one stored set. Unreadable rows and unknown fields stay untouched.
import { canonicalMarket } from '@md/core/market/instrument';
import type { MarketDrawings } from '@md/protocol/drawing';
import { API_ROUTES } from '@md/protocol/rest';
import type { DrawingRepository } from '../contracts/repositories/drawings.ts';
import type { Unrevisioned } from '../contracts/store.ts';
import { httpProblem, problemFromRefusal, requestPathname } from '../http/problem.ts';
import { type BoundRoute, defineHandler, type RouteModule } from '../http/route.ts';

declare module '../http/route.ts' {
  interface AppDeps {
    readonly drawings?: DrawingRepository;
  }
}

function bindDrawingHandlers(
  resolveRepo: () => DrawingRepository | undefined,
): readonly BoundRoute[] {
  const routes = API_ROUTES.drawing;

  const requireRepo = (instance: string): DrawingRepository => {
    const repo = resolveRepo();
    if (repo === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Drawing storage is not configured.',
      });
    }
    return repo;
  };

  return [
    defineHandler(routes.getDrawings, ({ query, request }) => {
      const repo = requireRepo(requestPathname(request.url));
      return repo.get(canonicalMarket(query));
    }),

    defineHandler(routes.replaceDrawings, ({ body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const { revision, ...rest } = body;
      const set = {
        ...rest,
        market: canonicalMarket(body.market),
      } as Unrevisioned<MarketDrawings>;

      const saved = repo.replace(set, revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return saved.value;
    }),
  ];
}

/** Builds a standalone route module bound to a specific `DrawingRepository`. */
export function createDrawingsRoutes(repo: DrawingRepository): RouteModule {
  return () => bindDrawingHandlers(() => repo);
}

/** Route module for per-market drawings (`API_ROUTES.drawing`). */
export const drawingsRoutes: RouteModule = (deps) => bindDrawingHandlers(() => deps.drawings);
