// HTTP routes for saved layouts (`API_ROUTES.layout`).
// Unknown fields on layouts and charts pass through unchanged so older clients writing a newer
// version's layout back never drop fields.
import type { Layout, LayoutSummary } from '@md/protocol/layout';
import { API_ROUTES } from '@md/protocol/rest';
import type { Clock } from '../contracts/clock.ts';
import type { LayoutRepository } from '../contracts/repositories/layouts.ts';
import type { Draft, Unrevisioned } from '../contracts/store.ts';
import { httpProblem, problemFromRefusal, requestPathname } from '../http/problem.ts';
import { type BoundRoute, defineHandler, type RouteModule } from '../http/route.ts';

declare module '../http/route.ts' {
  interface AppDeps {
    readonly layouts?: LayoutRepository;
  }
}

const MAX_LAYOUT_NAME_LENGTH = 48;
const COPY_SUFFIX = ' copy';

/** Builds the list-view summary of a stored layout. */
export function toLayoutSummary(layout: Layout): LayoutSummary {
  return {
    id: layout.id,
    name: layout.name,
    revision: layout.revision,
    createdAt: layout.createdAt,
    updatedAt: layout.updatedAt,
    chartCount: layout.charts.length,
  };
}

/** Cuts `text` to at most `maxCodeUnits` UTF-16 code units without splitting a surrogate pair. */
function truncateCodeUnits(text: string, maxCodeUnits: number): string {
  let end = 0;
  for (const char of text) {
    if (end + char.length > maxCodeUnits) break;
    end += char.length;
  }
  return text.slice(0, end);
}

/**
 * Default name for `POST /layouts/:id/duplicate`: `"<name> copy"`, cutting the original name to
 * fit `LayoutName`'s 48-character limit.
 */
export function defaultLayoutCopyName(originalName: string): string {
  const maxPrefix = MAX_LAYOUT_NAME_LENGTH - COPY_SUFFIX.length;
  const prefix = truncateCodeUnits(originalName.trim(), maxPrefix).trimEnd();
  return prefix.length > 0 ? `${prefix}${COPY_SUFFIX}` : 'Copy';
}

function compareLayoutsMostRecentFirst(a: Layout, b: Layout): number {
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
  if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function bindLayoutHandlers(
  resolveRepo: () => LayoutRepository | undefined,
  clock: Clock,
): readonly BoundRoute[] {
  const routes = API_ROUTES.layout;

  const requireRepo = (instance: string): LayoutRepository => {
    const repo = resolveRepo();
    if (repo === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Layout storage is not configured.',
      });
    }
    return repo;
  };

  const requireLayout = (repo: LayoutRepository, id: string, instance: string): Layout => {
    const layout = repo.get(id);
    if (layout === undefined) {
      throw httpProblem('not_found', { instance });
    }
    return layout;
  };

  return [
    defineHandler(routes.listLayouts, ({ request }) => {
      const repo = requireRepo(requestPathname(request.url));
      return [...repo.list()].sort(compareLayoutsMostRecentFirst).map(toLayoutSummary);
    }),

    defineHandler(routes.getLayout, ({ params, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      return requireLayout(repo, params.id, instance);
    }),

    defineHandler(routes.createLayout, ({ body, request, reply }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const now = clock.now();
      const raw = { ...(body as Record<string, unknown>) };
      delete raw.id;
      delete raw.revision;
      const draft = { ...raw, createdAt: now, updatedAt: now } as Draft<Layout>;
      const inserted = repo.insert(draft);
      if (!inserted.ok) {
        throw problemFromRefusal(inserted.error, instance);
      }
      reply.code(201);
      return inserted.value;
    }),

    defineHandler(routes.updateLayout, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireLayout(repo, params.id, instance);
      if (current.revision !== body.revision) {
        throw httpProblem('revision_conflict', { revision: current.revision, instance });
      }

      const raw = { ...(body as Record<string, unknown>) };
      delete raw.revision;
      const next = {
        ...raw,
        id: current.id,
        name: current.name,
        createdAt: current.createdAt,
        updatedAt: Math.max(clock.now(), current.updatedAt),
      } as Unrevisioned<Layout>;

      const saved = repo.update(next, body.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return saved.value;
    }),

    defineHandler(routes.renameLayout, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireLayout(repo, params.id, instance);
      const { revision: _revision, ...rest } = current;
      const next: Unrevisioned<Layout> = {
        ...rest,
        name: body.name,
        updatedAt: Math.max(clock.now(), current.updatedAt),
      };
      const saved = repo.update(next, current.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return toLayoutSummary(saved.value);
    }),

    defineHandler(routes.duplicateLayout, ({ params, body, request, reply }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireLayout(repo, params.id, instance);
      const now = clock.now();
      const { id: _id, revision: _revision, ...rest } = current;
      const draft: Draft<Layout> = {
        ...rest,
        name: body.name ?? defaultLayoutCopyName(current.name),
        createdAt: now,
        updatedAt: now,
      };
      const inserted = repo.insert(draft);
      if (!inserted.ok) {
        throw problemFromRefusal(inserted.error, instance);
      }
      reply.code(201);
      return inserted.value;
    }),

    defineHandler(routes.deleteLayout, ({ params, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireLayout(repo, params.id, instance);
      const removed = repo.remove(params.id, current.revision);
      if (!removed.ok) {
        throw problemFromRefusal(removed.error, instance);
      }
    }),
  ];
}

/** Builds a standalone route module bound to a specific `LayoutRepository` and `Clock`. */
export function createLayoutRoutes(repo: LayoutRepository, clock: Clock): RouteModule {
  return () => bindLayoutHandlers(() => repo, clock);
}

/** Route module for saved layouts (`API_ROUTES.layout`). */
export const layoutRoutes: RouteModule = (deps) =>
  bindLayoutHandlers(() => deps.layouts, deps.clock);
