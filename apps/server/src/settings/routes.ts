// HTTP routes for app settings (`API_ROUTES.settings`): `GET /api/settings` and
// `PATCH /api/settings`. Settings updates are keyed writes (read, patch, save synchronously) so
// two tabs editing different preferences never overwrite each other.
import { API_ROUTES } from '@md/protocol/rest';
import type { Settings, SettingsPatch } from '@md/protocol/settings';
import type { SettingsRepository } from '../contracts/repositories/settings.ts';
import { httpProblem, problemFromRefusal, requestPathname } from '../http/problem.ts';
import { type BoundRoute, defineHandler, type RouteModule } from '../http/route.ts';

declare module '../http/route.ts' {
  interface AppDeps {
    readonly settings?: SettingsRepository;
  }
}

/**
 * Applies a partial `SettingsPatch` onto `current`: non-null values set the field, `null` removes
 * it so it falls back to `SETTINGS_DEFAULTS`, and omitted fields (including unknown fields from
 * newer versions) stay untouched.
 */
export function applySettingsPatch(current: Settings, patch: SettingsPatch): Settings {
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return next as Settings;
}

function bindSettingsHandlers(
  resolveRepo: () => SettingsRepository | undefined,
): readonly BoundRoute[] {
  const routes = API_ROUTES.settings;

  const requireRepo = (instance: string): SettingsRepository => {
    const repo = resolveRepo();
    if (repo === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Settings storage is not configured.',
      });
    }
    return repo;
  };

  return [
    defineHandler(routes.get, ({ request }) => {
      const repo = requireRepo(requestPathname(request.url));
      return repo.read();
    }),

    defineHandler(routes.update, ({ body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = repo.read();
      const next = applySettingsPatch(current.settings, body);
      const saved = repo.save(next, current.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return saved.value;
    }),
  ];
}

/** Builds a standalone route module bound to a specific `SettingsRepository`. */
export function createSettingsRoutes(repo: SettingsRepository): RouteModule {
  return () => bindSettingsHandlers(() => repo);
}

/** Route module registered in `ROUTE_MODULES` (`apps/server/src/http/modules.ts`). */
export const settingsRoutes: RouteModule = (deps) => bindSettingsHandlers(() => deps.settings);
