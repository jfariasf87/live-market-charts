// HTTP routes for alert event history (`API_ROUTES.alert.{events,markSeen,clearEvents}`).
import { API_ROUTES, DEFAULT_PAGE_SIZE } from '@md/protocol/rest';
import type { AlertEventRepository } from '../../contracts/repositories/alert-events.ts';
import { httpProblem, problemFromRefusal, requestPathname } from '../../http/problem.ts';
import { type BoundRoute, defineHandler, type RouteModule } from '../../http/route.ts';

declare module '../../http/route.ts' {
  interface AppDeps {
    readonly alertEvents?: AlertEventRepository;
  }
}

function bindAlertEventHandlers(
  resolveRepo: () => AlertEventRepository | undefined,
): readonly BoundRoute[] {
  const routes = API_ROUTES.alert;

  const requireRepo = (instance: string): AlertEventRepository => {
    const repo = resolveRepo();
    if (repo === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Alert event storage is not configured.',
      });
    }
    return repo;
  };

  return [
    defineHandler(routes.events, ({ query, request }) => {
      const repo = requireRepo(requestPathname(request.url));
      const page = repo.page(
        {
          ...(query.kind === undefined ? {} : { kind: query.kind }),
          ...(query.alertId === undefined ? {} : { alertId: query.alertId }),
        },
        {
          limit: query.limit ?? DEFAULT_PAGE_SIZE,
          ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        },
      );
      const seen = repo.seen();
      return {
        items: page.items,
        ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
        unseenCount: seen.unseenCount,
        ...(seen.lastSeenAt === undefined ? {} : { lastSeenAt: seen.lastSeenAt }),
      };
    }),

    defineHandler(routes.markSeen, ({ body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const marked = repo.markSeen(body.through);
      if (!marked.ok) {
        throw problemFromRefusal(marked.error, instance);
      }
      return marked.value;
    }),

    defineHandler(routes.clearEvents, ({ request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const cleared = repo.clear();
      if (!cleared.ok) {
        throw problemFromRefusal(cleared.error, instance);
      }
    }),
  ];
}

/** Builds a standalone route module bound to a specific `AlertEventRepository`. */
export function createAlertEventRoutes(repo: AlertEventRepository): RouteModule {
  return () => bindAlertEventHandlers(() => repo);
}

/** Route module for alert event routes (`events`, `markSeen`, `clearEvents`). */
export const alertEventRoutes: RouteModule = (deps) =>
  bindAlertEventHandlers(() => deps.alertEvents);
