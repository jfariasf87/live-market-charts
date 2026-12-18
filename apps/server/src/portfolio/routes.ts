// HTTP routes of the portfolios (`API_ROUTES.portfolio`): the portfolios and their ledgers, the
// valuation, statistics and history of a selection, and CSV import and export, each answered by
// the portfolio service; a refusal is the problem of its protocol code.
import { API_ROUTES } from '@md/protocol/rest';
import { httpProblem, requestPathname } from '../http/problem.ts';
import { defineHandler, type RouteModule } from '../http/route.ts';
import type { PortfolioOutcome, PortfolioService } from './service.ts';

/** The value of `outcome`, or the problem it is refused with. */
function answer<T>(outcome: PortfolioOutcome<T>, instance: string): T {
  if (outcome.ok) return outcome.value;
  const { error } = outcome;
  if (error.code === 'revision_conflict') {
    throw httpProblem('revision_conflict', { revision: error.revision, instance });
  }
  throw httpProblem(error.code, {
    instance,
    ...(error.detail === undefined ? {} : { detail: error.detail }),
  });
}

/** The portfolio routes over `service`. */
export function createPortfolioRoutes(service: PortfolioService): RouteModule {
  const routes = API_ROUTES.portfolio;
  return () => [
    defineHandler(routes.list, () => service.list()),

    defineHandler(routes.create, ({ body, request }) =>
      answer(service.create(body), requestPathname(request.url)),
    ),

    defineHandler(routes.get, ({ params, request }) =>
      answer(service.get(params.id), requestPathname(request.url)),
    ),

    defineHandler(routes.update, ({ params, body, request }) =>
      answer(service.update(params.id, body), requestPathname(request.url)),
    ),

    defineHandler(routes.remove, ({ params, query, request }) => {
      answer(service.remove(params.id, query.revision), requestPathname(request.url));
    }),

    defineHandler(routes.duplicate, ({ params, request }) =>
      answer(service.duplicate(params.id), requestPathname(request.url)),
    ),

    defineHandler(routes.reorder, ({ body, request }) =>
      answer(service.reorder(body.ids), requestPathname(request.url)),
    ),

    defineHandler(routes.transactions, ({ params, request }) =>
      answer(service.transactions(params.id), requestPathname(request.url)),
    ),

    defineHandler(routes.addTransaction, ({ params, body, request }) =>
      answer(service.addTransaction(params.id, body), requestPathname(request.url)),
    ),

    defineHandler(routes.updateTransaction, ({ params, body, request }) =>
      answer(
        service.updateTransaction(params.id, params.transactionId, body),
        requestPathname(request.url),
      ),
    ),

    defineHandler(routes.removeTransaction, ({ params, query, request }) => {
      answer(
        service.removeTransaction(params.id, params.transactionId, query.revision),
        requestPathname(request.url),
      );
    }),

    defineHandler(routes.remap, ({ params, body, request }) =>
      answer(service.remap(params.id, body), requestPathname(request.url)),
    ),

    defineHandler(routes.holdings, ({ query, request }) =>
      answer(service.holdings(query), requestPathname(request.url)),
    ),

    defineHandler(routes.statistics, ({ query, request }) =>
      answer(service.statistics(query), requestPathname(request.url)),
    ),

    defineHandler(routes.history, async ({ query, request }) =>
      answer(await service.history(query), requestPathname(request.url)),
    ),

    defineHandler(routes.previewImport, ({ body }) => service.previewImport(body.csv)),

    defineHandler(routes.importCsv, ({ body, request }) =>
      answer(service.importCsv(body.csv), requestPathname(request.url)),
    ),

    defineHandler(routes.exportCsv, ({ query, request }) =>
      answer(service.exportCsv(query), requestPathname(request.url)),
    ),
  ];
}
