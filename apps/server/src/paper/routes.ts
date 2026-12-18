// HTTP routes of paper trading (`API_ROUTES.paper`): accounts, their book, orders, positions and
// histories, each answered by the paper service; a refusal is the problem of its protocol code.
import { API_ROUTES, DEFAULT_PAGE_SIZE, type PageQuery } from '@md/protocol/rest';
import type { PageRequest } from '../contracts/store.ts';
import { httpProblem, requestPathname } from '../http/problem.ts';
import { defineHandler, type RouteModule } from '../http/route.ts';
import type { PaperOutcome, PaperService } from './service.ts';

/** The value of `outcome`, or the problem it is refused with. */
function answer<T>(outcome: PaperOutcome<T>, instance: string): T {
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

function pageRequest(query: PageQuery): PageRequest {
  return {
    limit: query.limit ?? DEFAULT_PAGE_SIZE,
    ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
  };
}

/** The paper trading routes over `service`. */
export function createPaperRoutes(service: PaperService): RouteModule {
  const routes = API_ROUTES.paper;
  return () => [
    defineHandler(routes.accounts, () => service.accounts()),

    defineHandler(routes.createAccount, ({ body, request }) =>
      answer(service.createAccount(body), requestPathname(request.url)),
    ),

    defineHandler(routes.account, ({ params, request }) =>
      answer(service.account(params.id), requestPathname(request.url)),
    ),

    defineHandler(routes.updateAccount, ({ params, body, request }) =>
      answer(service.updateAccount(params.id, body), requestPathname(request.url)),
    ),

    defineHandler(routes.removeAccount, ({ params, query, request }) => {
      answer(service.removeAccount(params.id, query.revision), requestPathname(request.url));
    }),

    defineHandler(routes.selectAccount, ({ params, request }) =>
      answer(service.selectAccount(params.id), requestPathname(request.url)),
    ),

    defineHandler(routes.resetAccount, ({ params, body, request }) =>
      answer(service.resetAccount(params.id, body), requestPathname(request.url)),
    ),

    defineHandler(routes.orders, ({ params, query, request }) =>
      answer(service.orders(params.id, pageRequest(query)), requestPathname(request.url)),
    ),

    defineHandler(routes.placeOrder, async ({ params, body, request }) =>
      answer(await service.placeOrder(params.id, body), requestPathname(request.url)),
    ),

    defineHandler(routes.modifyOrder, ({ params, body, request }) =>
      answer(service.modifyOrder(params.id, params.orderId, body), requestPathname(request.url)),
    ),

    defineHandler(routes.cancelOrder, ({ params, request }) =>
      answer(service.cancelOrder(params.id, params.orderId), requestPathname(request.url)),
    ),

    defineHandler(routes.closePosition, async ({ params, body, request }) =>
      answer(await service.closePosition(params.id, body), requestPathname(request.url)),
    ),

    defineHandler(routes.fills, ({ params, query, request }) =>
      answer(service.fills(params.id, pageRequest(query)), requestPathname(request.url)),
    ),

    defineHandler(routes.trades, ({ params, query, request }) =>
      answer(service.trades(params.id, pageRequest(query)), requestPathname(request.url)),
    ),
  ];
}
