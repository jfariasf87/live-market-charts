// The HTTP route of `GET /api/market/search` (`API_ROUTES.market.search`): ranked hits across the
// providers of a scope, and the providers that failed, which hide none of the others.
import { API_ROUTES } from '@md/protocol/rest';
import { httpProblem, requestPathname } from '../../http/problem.ts';
import {
  type BoundRoute,
  defineHandler,
  type RouteModule,
  type ShellModule,
} from '../../http/route.ts';
import type { SearchService } from './service.ts';

declare module '../../http/route.ts' {
  interface AppDeps {
    readonly search?: SearchService;
  }
}

function bindSearchHandler(resolveService: () => SearchService | undefined): BoundRoute {
  return defineHandler(API_ROUTES.market.search, async ({ query, request, reply }) => {
    const service = resolveService();
    if (service === undefined) {
      throw httpProblem('provider_unavailable', {
        instance: requestPathname(request.url),
        detail: 'Search is not configured.',
      });
    }
    // A search typed over is abandoned: its provider requests are cancelled.
    const controller = new AbortController();
    const onClose = (): void => {
      if (!reply.raw.writableEnded) controller.abort(new Error('Client closed request'));
    };
    reply.raw.once('close', onClose);
    try {
      return await service.search(query, { lane: 'interactive', signal: controller.signal });
    } finally {
      reply.raw.removeListener('close', onClose);
    }
  });
}

/** Builds a standalone route module bound to a specific `SearchService`. */
export function createSearchRoutes(service: SearchService): ShellModule {
  return () => [bindSearchHandler(() => service)];
}

/** Route module registered in `ROUTE_MODULES` (`apps/server/src/http/modules.ts`). */
export const searchRoutes: RouteModule = (deps) => [bindSearchHandler(() => deps.search)];
