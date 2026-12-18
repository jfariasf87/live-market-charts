// The watchlists on the server, as the query cache holds them, and the writes that change them.
// Every write to a list carries the revision it was read at, so the writes to one list run one
// after another, each with the revision the answer before it left; a write that cannot wait for
// its answer without the row jumping (a move, a removal, a fold) shows its result at once and is
// put right by the answer. A write the server refuses for a stale revision or a missing row reads
// the lists again, so the panel shows what the server holds.
import { marketKey } from '@md/core/market/instrument';
import {
  deleteSection,
  moveEntries,
  removeMarketEntry,
  setSectionCollapsed,
} from '@md/core/watchlist';
import type { EntityId, MarketRef } from '@md/protocol/base';
import { API_ROUTES } from '@md/protocol/rest';
import type {
  Watchlist,
  WatchlistDisplay,
  WatchlistEntryAdd,
  WatchlistList,
} from '@md/protocol/watchlist';
import { type QueryClient, queryOptions } from '@tanstack/react-query';
import type { ApiClient } from '../../api/client.ts';
import { useServices } from '../../app/services.tsx';
import { en, type Messages, useMessages } from '../../i18n/index.ts';
import { refused, type WriteOutcome } from './notices.ts';

/** Where the cache keeps every list. */
export const WATCHLISTS_KEY = ['watchlists'] as const;

/** Every list, read once and shared by the panel, the star and the picker. */
export function watchlistsQuery(api: ApiClient) {
  return queryOptions({
    queryKey: WATCHLISTS_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.watchlist.list, {}, { signal }),
  });
}

/** A market or a section as `POST …/entries` takes it. */
export type NewEntry = WatchlistEntryAdd['entry'];
/** A market as `POST …/entries` takes it. */
export type NewMarket = Extract<NewEntry, { kind: 'market' }>;

const DONE: WriteOutcome = { ok: true };

function goneOutcome(m: Messages): WriteOutcome {
  return {
    ok: false,
    code: 'not_found',
    notice: {
      title: m.watchlist.notices.notFoundTitle,
      message: m.watchlist.notices.notFoundMessage,
    },
  };
}

/** The lists the cache holds now. */
function cachedLists(client: QueryClient): readonly Watchlist[] {
  return client.getQueryData<WatchlistList>(WATCHLISTS_KEY)?.watchlists ?? [];
}

/** Puts `list` in the cache in place of the one with its id, or after the others. */
function putList(client: QueryClient, list: Watchlist): void {
  client.setQueryData<WatchlistList>(WATCHLISTS_KEY, (held) => {
    if (held === undefined) return held;
    const known = held.watchlists.some((each) => each.id === list.id);
    return {
      watchlists: known
        ? held.watchlists.map((each) => (each.id === list.id ? list : each))
        : [...held.watchlists, list],
    };
  });
}

/** Takes the list `id` out of the cache. */
function dropList(client: QueryClient, id: EntityId): void {
  client.setQueryData<WatchlistList>(WATCHLISTS_KEY, (held) =>
    held === undefined ? held : { watchlists: held.watchlists.filter((each) => each.id !== id) },
  );
}

/** A change to one list, as it is applied. */
interface ListWrite {
  /** The call, made with the list as the cache holds it when its turn comes. */
  readonly call: (list: Watchlist) => Promise<Watchlist | null>;
  /** What the list looks like once it is done, shown before the answer. */
  readonly optimistic?: (list: Watchlist) => Watchlist | undefined;
  /** The market or list it is about, for the notice when it is refused. */
  readonly subject?: string;
}

/** The writes of one app, made through its REST client into its query cache. */
export class WatchlistWriter {
  readonly #api: ApiClient;
  readonly #client: QueryClient;
  /** The last write queued on each list. */
  readonly #queues = new Map<EntityId, Promise<unknown>>();
  #messages: Messages = en;

  constructor(api: ApiClient, client: QueryClient) {
    this.#api = api;
    this.#client = client;
  }

  setMessages(messages: Messages): void {
    this.#messages = messages;
  }

  /** Runs `write` on list `id` once the writes queued on it before are done. */
  #onList(id: EntityId, write: ListWrite): Promise<WriteOutcome> {
    const run = async (): Promise<WriteOutcome> => {
      const list = cachedLists(this.#client).find((each) => each.id === id);
      if (list === undefined) return goneOutcome(this.#messages);
      const shown = write.optimistic?.(list);
      if (shown !== undefined) putList(this.#client, shown);
      try {
        const answer = await write.call(list);
        if (answer === null) dropList(this.#client, id);
        else putList(this.#client, answer);
        return DONE;
      } catch (error) {
        // What is shown may no longer be what the server holds: read it again.
        await this.#client.invalidateQueries({ queryKey: WATCHLISTS_KEY });
        return refused(error, write.subject, this.#messages);
      }
    };
    const queued = (this.#queues.get(id) ?? Promise.resolve()).then(run, run);
    this.#queues.set(id, queued);
    return queued;
  }

  /** Makes a list called `name`; resolves to it, or to why not. */
  async create(name: string): Promise<WriteOutcome & { readonly list?: Watchlist }> {
    try {
      const list = await this.#api.call(API_ROUTES.watchlist.create, { body: { name } });
      putList(this.#client, list);
      return { ok: true, list };
    } catch (error) {
      return refused(error, name, this.#messages);
    }
  }

  /** Copies list `id` under `name`. */
  async duplicate(
    id: EntityId,
    name: string,
  ): Promise<WriteOutcome & { readonly list?: Watchlist }> {
    try {
      const list = await this.#api.call(API_ROUTES.watchlist.duplicate, {
        params: { id },
        body: { name },
      });
      putList(this.#client, list);
      return { ok: true, list };
    } catch (error) {
      return refused(error, name, this.#messages);
    }
  }

  rename(id: EntityId, name: string): Promise<WriteOutcome> {
    return this.#onList(id, {
      subject: name,
      call: (list) =>
        this.#api.call(API_ROUTES.watchlist.update, {
          params: { id },
          body: { revision: list.revision, name },
        }),
    });
  }

  /** Changes how the list looks: its sort, its columns, its subtitles. */
  setDisplay(id: EntityId, display: WatchlistDisplay): Promise<WriteOutcome> {
    return this.#onList(id, {
      optimistic: (list) => ({ ...list, display }),
      call: (list) =>
        this.#api.call(API_ROUTES.watchlist.update, {
          params: { id },
          body: { revision: list.revision, display },
        }),
    });
  }

  remove(id: EntityId): Promise<WriteOutcome> {
    return this.#onList(id, {
      call: async (list) => {
        await this.#api.call(API_ROUTES.watchlist.remove, {
          params: { id },
          query: { revision: list.revision },
        });
        return null;
      },
    });
  }

  /** Adds a market or a section before the entry `before`, or at the end. */
  addEntry(id: EntityId, entry: NewEntry, before?: EntityId): Promise<WriteOutcome> {
    return this.#onList(id, {
      subject: entry.kind === 'market' ? entry.name : entry.title,
      call: (list) =>
        this.#api.call(API_ROUTES.watchlist.addEntry, {
          params: { id },
          body: { revision: list.revision, entry, ...(before === undefined ? {} : { before }) },
        }),
    });
  }

  /** Removes a row: a market, or a section's heading (its markets join the section above). */
  removeEntry(id: EntityId, entryId: EntityId): Promise<WriteOutcome> {
    return this.#onList(id, {
      optimistic: (list) => {
        const section = list.entries.some(
          (entry) => entry.id === entryId && entry.kind === 'section',
        );
        const removed = section ? deleteSection(list, entryId) : removeMarketEntry(list, entryId);
        return removed.ok ? removed.value : undefined;
      },
      call: (list) =>
        this.#api.call(API_ROUTES.watchlist.removeEntry, {
          params: { id, entryId },
          query: { revision: list.revision },
        }),
    });
  }

  /**
   * Removes `market`'s row, however it is spelled; a market not in the list is left as it is
   * (DegenView's `remove_from_list`).
   */
  removeMarket(id: EntityId, market: MarketRef): Promise<WriteOutcome> {
    const key = marketKey(market);
    const list = cachedLists(this.#client).find((each) => each.id === id);
    const row = list?.entries.find(
      (entry) => entry.kind === 'market' && marketKey(entry.market) === key,
    );
    return row === undefined ? Promise.resolve(DONE) : this.removeEntry(id, row.id);
  }

  /** Moves `entryIds` together before `before`, or to the end (`Watchlist::move_entries`). */
  move(id: EntityId, entryIds: readonly EntityId[], before?: EntityId): Promise<WriteOutcome> {
    return this.#onList(id, {
      optimistic: (list) => {
        const moved = moveEntries(list, entryIds, before);
        return moved.ok ? moved.value : undefined;
      },
      call: (list) =>
        this.#api.call(API_ROUTES.watchlist.reorder, {
          params: { id },
          body: {
            revision: list.revision,
            entryIds: [...entryIds],
            ...(before === undefined ? {} : { before }),
          },
        }),
    });
  }

  renameSection(id: EntityId, section: EntityId, title: string): Promise<WriteOutcome> {
    return this.#onList(id, {
      subject: title,
      call: (list) =>
        this.#api.call(API_ROUTES.watchlist.updateEntry, {
          params: { id, entryId: section },
          body: { revision: list.revision, change: { kind: 'section', title } },
        }),
    });
  }

  setSectionCollapsed(id: EntityId, section: EntityId, collapsed: boolean): Promise<WriteOutcome> {
    return this.#onList(id, {
      optimistic: (list) => {
        const folded = setSectionCollapsed(list, section, collapsed);
        return folded.ok ? folded.value : undefined;
      },
      call: (list) =>
        this.#api.call(API_ROUTES.watchlist.updateEntry, {
          params: { id, entryId: section },
          body: { revision: list.revision, change: { kind: 'section', collapsed } },
        }),
    });
  }
}

const writers = new WeakMap<QueryClient, WatchlistWriter>();

/** The app's watchlist writes: one queue per list, shared by every part that writes. */
export function useWatchlistWriter(): WatchlistWriter {
  const { api, queryClient } = useServices();
  const messages = useMessages();
  let writer = writers.get(queryClient);
  if (writer === undefined) {
    writer = new WatchlistWriter(api, queryClient);
    writers.set(queryClient, writer);
  }
  writer.setMessages(messages);
  return writer;
}
