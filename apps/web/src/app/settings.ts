// The settings document, as one query every page shares: the frame reads the theme from it, and
// the settings pages (W-13) read and change it through the same key.
import { API_ROUTES } from '@md/protocol/rest';
import { SETTINGS_DEFAULTS, type SettingsDocument } from '@md/protocol/settings';
import type { QueryClient } from '@tanstack/react-query';
import type { ApiClient } from '../api/client.ts';
import { browserLanguages, CATALOGS, type CatalogLoader, resolveLanguage } from '../i18n/index.ts';
import { useAppStore } from './store.ts';

export const SETTINGS_KEY = ['settings'] as const;

/** The settings, with their revision. */
export function settingsQuery(api: ApiClient, probe = false) {
  return {
    queryKey: SETTINGS_KEY,
    queryFn: ({ signal }: { readonly signal: AbortSignal }): Promise<SettingsDocument> =>
      api.call(API_ROUTES.settings.get, {}, { signal, probe }),
  } as const;
}

/** Reads the saved preferences and warms the active catalog before the app first mounts. */
export async function prepareApp(
  { api, queryClient }: { readonly api: ApiClient; readonly queryClient: QueryClient },
  catalogs: CatalogLoader = CATALOGS,
): Promise<void> {
  const saved = await queryClient
    .fetchQuery({ ...settingsQuery(api, true), retry: false })
    .catch(() => undefined);
  const state = useAppStore.getState();
  const choice =
    saved === undefined ? state.language : (saved.settings.language ?? SETTINGS_DEFAULTS.language);
  const code = resolveLanguage(choice, browserLanguages(), catalogs.supports);
  await catalogs.load(code).catch(() => undefined);
  state.setLanguage(choice);
  if (saved !== undefined) state.setTheme(saved.settings.theme ?? SETTINGS_DEFAULTS.theme);
}
