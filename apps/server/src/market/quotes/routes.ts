// The HTTP route of `POST /api/market/quotes` (`API_ROUTES.market.quotes`): every market's quote,
// asked of the providers now where none is held fresh. It never fails as a whole: a market the
// provider could not price comes back `unavailable` or `unsupported`. The personal server serves
// the connector routes beside it; the online site, which has no connectors to change, only this.
import { API_ROUTES } from '@md/protocol/rest';
import type { QuotesService } from '../../contracts/market.ts';
import { httpProblem, requestPathname } from '../../http/problem.ts';
import {
  type BoundRoute,
  defineHandler,
  type RouteModule,
  type ShellModule,
} from '../../http/route.ts';
import { connectorsRoutes } from '../connectors/routes.ts';

declare module '../../http/route.ts' {
  interface AppDeps {
    readonly quotes?: QuotesService;
  }
}

function bindQuotesHandler(resolveService: () => QuotesService | undefined): BoundRoute {
  return defineHandler(API_ROUTES.market.quotes, async ({ body, request, reply }) => {
    const service = resolveService();
    if (service === undefined) {
      throw httpProblem('provider_unavailable', {
        instance: requestPathname(request.url),
        detail: 'Quotes service is not configured.',
      });
    }
    // A browser that went away leaves nothing to wait for: its provider requests are cancelled.
    const controller = new AbortController();
    const onClose = (): void => {
      if (!reply.raw.writableEnded) controller.abort(new Error('Client closed request'));
    };
    reply.raw.once('close', onClose);
    try {
      const quotes = await service.request(body.markets, {
        lane: 'interactive',
        signal: controller.signal,
      });
      return { quotes };
    } finally {
      reply.raw.removeListener('close', onClose);
    }
  });
}

/** Builds a standalone module of the quote route alone, bound to a specific `QuotesService`. */
export function createQuotesRoutes(service: QuotesService): ShellModule {
  return () => [bindQuotesHandler(() => service)];
}

/** Route module registered in `ROUTE_MODULES` (`apps/server/src/http/modules.ts`). */
export const quotesRoutes: RouteModule = (deps) => [
  bindQuotesHandler(() => deps.quotes),
  ...connectorsRoutes(deps),
];
