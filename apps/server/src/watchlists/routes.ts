// HTTP routes for watchlists and per-market flags (`API_ROUTES.watchlist`).
// Watchlist behaviour (market-key deduplication, limits, sections, reordering, text import/export,
// and canonical per-market flags) delegates to `@md/core/watchlist`.
import { randomUUID } from 'node:crypto';
import {
  addMarketBefore,
  addSection,
  checkWatchlistCountLimit,
  clearMarketFlag,
  createWatchlistMarket,
  deleteSection,
  duplicateWatchlist,
  exportFileName,
  formatWatchlistText,
  type IdGenerator,
  importWatchlistText,
  indexOfEntry,
  moveEntries,
  parseWatchlistText,
  removeMarketEntry,
  renameSection,
  setMarketFlag,
  setSectionCollapsed,
  touchWatchlist,
  validateWatchlistName,
  type WatchlistError,
  watchlistErrorMessage,
} from '@md/core/watchlist';
import { API_ROUTES } from '@md/protocol/rest';
import { WATCHLIST_DISPLAY_DEFAULTS, type Watchlist } from '@md/protocol/watchlist';
import type { Clock } from '../contracts/clock.ts';
import type { WatchlistRepository } from '../contracts/repositories/watchlists.ts';
import {
  type HttpProblemError,
  httpProblem,
  problemFromRefusal,
  requestPathname,
} from '../http/problem.ts';
import { type BoundRoute, defineHandler, type RouteModule } from '../http/route.ts';

declare module '../http/route.ts' {
  interface AppDeps {
    readonly watchlists?: WatchlistRepository;
  }
}

/** Maps a `@md/core/watchlist` `WatchlistError` to its protocol RFC 9457 `HttpProblemError`. */
export function problemFromWatchlistError(
  error: WatchlistError,
  instance?: string,
): HttpProblemError {
  const detail = watchlistErrorMessage(error);
  switch (error.kind) {
    case 'duplicate':
      return httpProblem('watchlist_duplicate_market', { detail, instance });
    case 'list_full':
      return httpProblem('watchlist_full', { detail, instance });
    case 'too_many_lists':
      return httpProblem('too_many_watchlists', { detail, instance });
    case 'not_found':
      return httpProblem('not_found', { detail, instance });
    case 'empty_name':
    case 'name_too_long':
    case 'invalid_name':
    case 'ambiguous_section':
      return httpProblem('invalid_request', { detail, instance });
    case 'persistence_unavailable':
    case 'save_failed':
      return httpProblem('storage_unavailable', { detail, instance });
  }
}

function defaultDisplay() {
  return {
    columns: [...WATCHLIST_DISPLAY_DEFAULTS.columns],
    sort: { ...WATCHLIST_DISPLAY_DEFAULTS.sort },
    showsDescription: WATCHLIST_DISPLAY_DEFAULTS.showsDescription,
    showsChart: WATCHLIST_DISPLAY_DEFAULTS.showsChart,
  };
}

/**
 * Ensures the Favorites list exists before any other watchlist (as DegenView's `WatchlistStore`
 * and `WatchlistList` require), returning all stored lists in creation order.
 */
function ensureFavorites(repo: WatchlistRepository, clock: Clock, instance: string): Watchlist[] {
  const lists = repo.list();
  if (lists.some((list) => list.isFavorites)) {
    return lists;
  }
  const now = clock.now();
  const inserted = repo.insert({
    name: 'Favorites',
    entries: [],
    display: defaultDisplay(),
    isFavorites: true,
    createdAt: now,
    updatedAt: now,
  });
  if (!inserted.ok) {
    throw problemFromRefusal(inserted.error, instance);
  }
  return repo.list();
}

function bindWatchlistHandlers(
  resolveRepo: () => WatchlistRepository | undefined,
  clock: Clock,
  nextId: IdGenerator,
): readonly BoundRoute[] {
  const routes = API_ROUTES.watchlist;

  const requireRepo = (instance: string): WatchlistRepository => {
    const repo = resolveRepo();
    if (repo === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Watchlist storage is not configured.',
      });
    }
    return repo;
  };

  const requireList = (repo: WatchlistRepository, id: string, instance: string): Watchlist => {
    const list = repo.get(id);
    if (list === undefined) {
      throw httpProblem('not_found', { instance });
    }
    return list;
  };

  const requireRevision = (list: Watchlist, expected: number, instance: string): void => {
    if (list.revision !== expected) {
      throw httpProblem('revision_conflict', { revision: list.revision, instance });
    }
  };

  return [
    defineHandler(routes.list, ({ request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const watchlists = ensureFavorites(repo, clock, instance);
      return { watchlists };
    }),

    defineHandler(routes.create, ({ body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const validated = validateWatchlistName(body.name);
      if (!validated.ok) {
        throw problemFromWatchlistError(validated.error, instance);
      }

      const lists = ensureFavorites(repo, clock, instance);
      const limit = checkWatchlistCountLimit(lists);
      if (!limit.ok) {
        throw problemFromWatchlistError(limit.error, instance);
      }

      const now = clock.now();
      const inserted = repo.insert({
        name: validated.value,
        entries: [],
        display: defaultDisplay(),
        isFavorites: false,
        createdAt: now,
        updatedAt: now,
      });
      if (!inserted.ok) {
        throw problemFromRefusal(inserted.error, instance);
      }
      return inserted.value;
    }),

    defineHandler(routes.get, ({ params, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      return requireList(repo, params.id, instance);
    }),

    defineHandler(routes.update, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireList(repo, params.id, instance);
      requireRevision(current, body.revision, instance);

      let next = current;
      let editedContent = false;
      if (body.name !== undefined) {
        const validated = validateWatchlistName(body.name);
        if (!validated.ok) {
          throw problemFromWatchlistError(validated.error, instance);
        }
        next = { ...next, name: validated.value };
        editedContent = true;
      }
      if (body.display !== undefined) {
        next = { ...next, display: body.display };
      }
      if (editedContent) {
        next = touchWatchlist(next, clock.now());
      }

      const saved = repo.update(next, body.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return saved.value;
    }),

    defineHandler(routes.remove, ({ params, query, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireList(repo, params.id, instance);
      if (current.isFavorites) {
        throw httpProblem('favorites_not_deletable', { instance });
      }
      const removed = repo.remove(params.id, query.revision);
      if (!removed.ok) {
        throw problemFromRefusal(removed.error, instance);
      }
    }),

    defineHandler(routes.duplicate, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireList(repo, params.id, instance);

      const validated = validateWatchlistName(body.name);
      if (!validated.ok) {
        throw problemFromWatchlistError(validated.error, instance);
      }

      const limit = checkWatchlistCountLimit(repo.list());
      if (!limit.ok) {
        throw problemFromWatchlistError(limit.error, instance);
      }

      const copy = duplicateWatchlist(current, validated.value, nextId, clock.now());
      const { id: _id, revision: _revision, ...draft } = copy;
      const inserted = repo.insert(draft);
      if (!inserted.ok) {
        throw problemFromRefusal(inserted.error, instance);
      }
      return inserted.value;
    }),

    defineHandler(routes.addEntry, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireList(repo, params.id, instance);
      requireRevision(current, body.revision, instance);

      let updated: Watchlist;
      if (body.entry.kind === 'market') {
        const entry = createWatchlistMarket(
          nextId(),
          body.entry.market,
          body.entry.name,
          body.entry.label,
          { imageUrl: body.entry.imageUrl, note: body.entry.note },
        );
        const added = addMarketBefore(current, entry, body.before);
        if (!added.ok) {
          throw problemFromWatchlistError(added.error, instance);
        }
        updated = added.value;
      } else {
        const added = addSection(current, body.entry.title, nextId, body.before);
        if (!added.ok) {
          throw problemFromWatchlistError(added.error, instance);
        }
        updated = added.value.watchlist;
      }

      const saved = repo.update(touchWatchlist(updated, clock.now()), body.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return saved.value;
    }),

    defineHandler(routes.updateEntry, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireList(repo, params.id, instance);
      requireRevision(current, body.revision, instance);

      const index = indexOfEntry(current, params.entryId);
      const entry = current.entries[index];
      if (index === -1 || entry === undefined) {
        throw httpProblem('not_found', { instance });
      }
      if (entry.kind !== body.change.kind) {
        throw httpProblem('invalid_request', {
          instance,
          detail: `Entry ${params.entryId} is a ${entry.kind}, not a ${body.change.kind}.`,
        });
      }

      let next = current;
      let editedContent = false;
      if (entry.kind === 'market' && body.change.kind === 'market') {
        const { note: existingNote, ...rest } = entry;
        const nextNote =
          body.change.note === undefined
            ? existingNote
            : body.change.note === null
              ? undefined
              : body.change.note;
        const updatedEntry = {
          ...rest,
          name: body.change.name ?? entry.name,
          ...(nextNote === undefined ? {} : { note: nextNote }),
        };
        const entries = [
          ...current.entries.slice(0, index),
          updatedEntry,
          ...current.entries.slice(index + 1),
        ];
        next = { ...current, entries };
        editedContent = true;
      } else if (entry.kind === 'section' && body.change.kind === 'section') {
        if (body.change.title !== undefined) {
          const renamed = renameSection(next, params.entryId, body.change.title);
          if (!renamed.ok) {
            throw problemFromWatchlistError(renamed.error, instance);
          }
          next = renamed.value;
          editedContent = true;
        }
        if (body.change.collapsed !== undefined) {
          const toggled = setSectionCollapsed(next, params.entryId, body.change.collapsed);
          if (!toggled.ok) {
            throw problemFromWatchlistError(toggled.error, instance);
          }
          next = toggled.value;
        }
      }

      if (editedContent) {
        next = touchWatchlist(next, clock.now());
      }

      const saved = repo.update(next, body.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return saved.value;
    }),

    defineHandler(routes.removeEntry, ({ params, query, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireList(repo, params.id, instance);
      requireRevision(current, query.revision, instance);

      const index = indexOfEntry(current, params.entryId);
      const entry = current.entries[index];
      if (index === -1 || entry === undefined) {
        throw httpProblem('not_found', { instance });
      }

      const removed =
        entry.kind === 'market'
          ? removeMarketEntry(current, params.entryId)
          : deleteSection(current, params.entryId);
      if (!removed.ok) {
        throw problemFromWatchlistError(removed.error, instance);
      }

      const saved = repo.update(touchWatchlist(removed.value, clock.now()), query.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return saved.value;
    }),

    defineHandler(routes.reorder, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireList(repo, params.id, instance);
      requireRevision(current, body.revision, instance);

      const moved = moveEntries(current, body.entryIds, body.before);
      if (!moved.ok) {
        throw problemFromWatchlistError(moved.error, instance);
      }

      const saved = repo.update(touchWatchlist(moved.value, clock.now()), body.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return saved.value;
    }),

    defineHandler(routes.importText, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireList(repo, params.id, instance);
      requireRevision(current, body.revision, instance);

      const parsed = parseWatchlistText(body.text);
      const imported = importWatchlistText(current, parsed, nextId);
      if (!imported.ok) {
        throw problemFromWatchlistError(imported.error, instance);
      }

      const { watchlist, report } = imported.value;
      if (report.added === 0 && report.sectionsAdded === 0) {
        return { watchlist: current, report };
      }

      const saved = repo.update(touchWatchlist(watchlist, clock.now()), body.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return { watchlist: saved.value, report };
    }),

    defineHandler(routes.exportText, ({ params, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireList(repo, params.id, instance);
      return {
        fileName: exportFileName(current.name),
        text: formatWatchlistText(current),
      };
    }),

    defineHandler(routes.flags, ({ request }) => {
      const repo = requireRepo(requestPathname(request.url));
      return repo.flags();
    }),

    defineHandler(routes.setFlag, ({ body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = repo.flags();
      const updated = setMarketFlag(current, body.market, body.color);
      if (!updated.ok) {
        throw problemFromWatchlistError(updated.error, instance);
      }
      if (!updated.value.changed) {
        return current;
      }
      const saved = repo.saveFlags(updated.value.flags.flags, current.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return saved.value;
    }),

    defineHandler(routes.clearFlag, ({ query, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = repo.flags();
      const updated = clearMarketFlag(current, query);
      if (!updated.changed) {
        return current;
      }
      const saved = repo.saveFlags(updated.flags.flags, current.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return saved.value;
    }),
  ];
}

/** Builds a standalone route module bound to a specific `WatchlistRepository` and `Clock`. */
export function createWatchlistsRoutes(
  repo: WatchlistRepository,
  clock: Clock,
  nextId: IdGenerator = randomUUID,
): RouteModule {
  return () => bindWatchlistHandlers(() => repo, clock, nextId);
}

/** Route module registered in `ROUTE_MODULES` (`apps/server/src/http/modules.ts`). */
export const watchlistsRoutes: RouteModule = (deps) =>
  bindWatchlistHandlers(() => deps.watchlists, deps.clock, randomUUID);
