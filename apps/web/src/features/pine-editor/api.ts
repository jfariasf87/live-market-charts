// Query keys, data queries, and test seams for the Pine editor feature.
import type { EntityId } from '@md/protocol/base';
import type { ScriptSummary } from '@md/protocol/pine';
import { API_ROUTES } from '@md/protocol/rest';
import { queryOptions } from '@tanstack/react-query';
import type { ApiClient } from '../../api/client.ts';
import type { Timer } from '../../ws/socket.ts';
import type { RuntimeEngine } from '../pine-runtime/engine.ts';

/** Optional seams replaced in tests (in-process PineTS engine, fake timers, memory storage). */
export interface PineEditorSeams {
  readonly engine?: () => RuntimeEngine;
  readonly storage?: Storage | null;
  readonly now?: () => number;
  readonly timer?: Timer;
  /** Override linter debounce delay in milliseconds (defaults to CodeMirror's 300 ms). */
  readonly lintDelayMs?: number;
}

export const SCRIPTS_KEY = ['pine-editor', 'scripts'] as const;

export function scriptDetailKey(id: EntityId) {
  return ['pine-editor', 'script', id] as const;
}

/** Fetches the script library list (`GET /scripts`). */
export function scriptListQuery(api: ApiClient) {
  return queryOptions({
    queryKey: SCRIPTS_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.pine.list, {}, { signal }),
  });
}

/** Fetches one script with its saved source (`GET /scripts/:id`). */
export function scriptDetailQuery(api: ApiClient, id: EntityId) {
  return queryOptions({
    queryKey: scriptDetailKey(id),
    queryFn: ({ signal }) => api.call(API_ROUTES.pine.get, { params: { id } }, { signal }),
  });
}

/** Case-insensitive alphabetical sort matching `GET /scripts` (`compareScriptsByName`). */
export function sortScriptsByName(scripts: readonly ScriptSummary[]): ScriptSummary[] {
  return [...scripts].sort((a, b) => {
    const al = a.name.toLowerCase();
    const bl = b.name.toLowerCase();
    if (al !== bl) return al < bl ? -1 : 1;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
