// HTTP routes for the Pine script library (`API_ROUTES.pine`).
// Seeds DegenView's 9 demo scripts once on first run, sorts list responses by name without
// source text, checks revisions on updates, and determines `kind` from the script declaration.
import {
  MAX_SCRIPT_NAME_LENGTH,
  type PineEngine,
  type Script,
  type ScriptSummary,
  type ScriptType,
} from '@md/protocol/pine';
import { API_ROUTES } from '@md/protocol/rest';
import type { Clock } from '../contracts/clock.ts';
import type { Logger } from '../contracts/logger.ts';
import type { ScriptRepository } from '../contracts/repositories/scripts.ts';
import type { Draft, StoreResult } from '../contracts/store.ts';
import { httpProblem, problemFromRefusal, requestPathname } from '../http/problem.ts';
import { type BoundRoute, defineHandler, type RouteModule } from '../http/route.ts';
import { DEMO_SCRIPTS, detectDeclaredScriptType } from './demos.ts';

/** Minimal compiler slice used to determine a script's `ScriptType` from its source. */
export type ScriptCompiler = Pick<PineEngine, 'compile'>;

declare module '../http/route.ts' {
  interface AppDeps {
    readonly scripts?: ScriptRepository;
    readonly pine?: ScriptCompiler;
  }
}

const COPY_SUFFIX = ' copy';

/** Drops `source` to build the library list entry of a script. */
export function toScriptSummary(script: Script): ScriptSummary {
  return {
    id: script.id,
    name: script.name,
    kind: script.kind,
    createdAt: script.createdAt,
    updatedAt: script.updatedAt,
    revision: script.revision,
  };
}

/** Deterministic case-insensitive alphabetical sort for `GET /api/scripts`. */
function compareScriptsByName(a: Script, b: Script): number {
  const al = a.name.toLowerCase();
  const bl = b.name.toLowerCase();
  if (al !== bl) return al < bl ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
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
 * Computes a disambiguated default copy name (`"<name> copy"`, `"<name> copy 2"`, ...) fitting
 * within `MAX_SCRIPT_NAME_LENGTH`, matching DegenView's `ScriptStore::duplicate`.
 */
export function defaultScriptCopyName(
  originalName: string,
  existingNames: readonly string[],
): string {
  const taken = new Set(existingNames.map((name) => name.toLowerCase()));
  const withSuffix = (suffix: string): string => {
    const maxPrefix = MAX_SCRIPT_NAME_LENGTH - suffix.length;
    const prefix = truncateCodeUnits(originalName.trim(), maxPrefix).trimEnd();
    return prefix.length > 0 ? `${prefix}${suffix}` : suffix.trim();
  };

  const first = withSuffix(COPY_SUFFIX);
  if (!taken.has(first.toLowerCase())) {
    return first;
  }
  let n = 2;
  while (true) {
    const candidate = withSuffix(`${COPY_SUFFIX} ${n}`);
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
    n += 1;
  }
}

/**
 * Seeds the 9 demo scripts into `repo` at most once (never re-seeding after
 * deletion). Returns the underlying `StoreResult<boolean>` indicating whether demos were added.
 */
export function seedDemoScripts(
  repo: ScriptRepository,
  clock: Clock,
  logger?: Logger,
): StoreResult<boolean> {
  const now = clock.now();
  const drafts: Draft<Script>[] = DEMO_SCRIPTS.map((demo) => ({
    name: demo.name,
    kind: demo.kind,
    source: demo.source,
    createdAt: now,
    updatedAt: now,
  }));
  const result = repo.seedOnce(drafts);
  if (!result.ok) {
    logger?.warn({ code: result.error.code }, 'Could not seed demo Pine scripts');
  } else if (result.value) {
    logger?.info({ count: drafts.length }, 'Seeded demo Pine scripts');
  }
  return result;
}

async function resolveScriptKind(
  source: string,
  fallback: ScriptType,
  compiler?: ScriptCompiler,
): Promise<ScriptType> {
  if (compiler !== undefined) {
    const compiled = await compiler.compile(source);
    // PINE3001 means missing or duplicated declaration: keep the fallback type, as DegenView does.
    const missingOrDuplicate = compiled.diagnostics.some((d) => d.code === 'PINE3001');
    return missingOrDuplicate ? fallback : compiled.declaration.scriptType;
  }
  return detectDeclaredScriptType(source) ?? fallback;
}

function bindScriptHandlers(
  resolveRepo: () => ScriptRepository | undefined,
  clock: Clock,
  resolveCompiler: () => ScriptCompiler | undefined,
  logger?: Logger,
): readonly BoundRoute[] {
  const routes = API_ROUTES.pine;
  let seededConfirmed = false;

  const trySeed = (repo: ScriptRepository): void => {
    if (seededConfirmed) return;
    const result = seedDemoScripts(repo, clock, logger);
    if (result.ok) {
      seededConfirmed = true;
    }
  };

  // Seed eagerly on startup when the repository is already wired.
  const initialRepo = resolveRepo();
  if (initialRepo !== undefined) {
    trySeed(initialRepo);
  }

  const requireRepo = (instance: string): ScriptRepository => {
    const repo = resolveRepo();
    if (repo === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Script library storage is not configured.',
      });
    }
    return repo;
  };

  const requireScript = (repo: ScriptRepository, id: string, instance: string): Script => {
    const script = repo.get(id);
    if (script === undefined) {
      throw httpProblem('not_found', { instance });
    }
    return script;
  };

  return [
    defineHandler(routes.list, ({ request }) => {
      const repo = requireRepo(requestPathname(request.url));
      trySeed(repo);
      const scripts = [...repo.list()].sort(compareScriptsByName).map(toScriptSummary);
      return { scripts };
    }),

    defineHandler(routes.get, ({ params, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      return requireScript(repo, params.id, instance);
    }),

    defineHandler(routes.create, async ({ body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const kind = await resolveScriptKind(body.source, 'indicator', resolveCompiler());
      const now = clock.now();
      const inserted = repo.insert({
        name: body.name,
        kind,
        source: body.source,
        createdAt: now,
        updatedAt: now,
      });
      if (!inserted.ok) {
        throw problemFromRefusal(inserted.error, instance);
      }
      return inserted.value;
    }),

    defineHandler(routes.update, async ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireScript(repo, params.id, instance);
      if (current.revision !== body.revision) {
        throw httpProblem('revision_conflict', { revision: current.revision, instance });
      }

      const kind =
        body.source !== undefined
          ? await resolveScriptKind(body.source, current.kind, resolveCompiler())
          : current.kind;

      const { revision: _revision, ...rest } = current;
      const saved = repo.update(
        {
          ...rest,
          name: body.name ?? current.name,
          source: body.source ?? current.source,
          kind,
          updatedAt: Math.max(clock.now(), current.updatedAt),
        },
        body.revision,
      );
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return saved.value;
    }),

    defineHandler(routes.delete, ({ params, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireScript(repo, params.id, instance);
      const removed = repo.remove(params.id, current.revision);
      if (!removed.ok) {
        throw problemFromRefusal(removed.error, instance);
      }
    }),

    defineHandler(routes.duplicate, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireScript(repo, params.id, instance);
      const name =
        body.name ??
        defaultScriptCopyName(
          current.name,
          repo.list().map((s) => s.name),
        );
      const now = clock.now();
      const inserted = repo.insert({
        name,
        kind: current.kind,
        source: current.source,
        createdAt: now,
        updatedAt: now,
      });
      if (!inserted.ok) {
        throw problemFromRefusal(inserted.error, instance);
      }
      return inserted.value;
    }),
  ];
}

/** Builds a standalone route module bound to a specific `ScriptRepository` and `Clock`. */
export function createScriptsRoutes(
  repo: ScriptRepository,
  clock: Clock,
  compiler?: ScriptCompiler,
  logger?: Logger,
): RouteModule {
  return () =>
    bindScriptHandlers(
      () => repo,
      clock,
      () => compiler,
      logger,
    );
}

/** Route module registered in `ROUTE_MODULES` (`apps/server/src/http/modules.ts`). */
export const scriptsRoutes: RouteModule = (deps) =>
  bindScriptHandlers(
    () => deps.scripts,
    deps.clock,
    () => deps.pine,
    deps.logger.child({ module: 'scripts' }),
  );
