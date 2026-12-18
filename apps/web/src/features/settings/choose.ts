// Settings chosen from outside the Settings page, on the thing they change: a choice shows at once.
// The settings' cache holds it while its write is on the way, and the server's answer, or the
// stored document when the write fails, replaces it.
import { API_ROUTES } from '@md/protocol/rest';
import type { Settings, SettingsDocument } from '@md/protocol/settings';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useApi } from '../../app/services.tsx';
import { SETTINGS_KEY } from '../../app/settings.ts';

/** Saves the settings it is given, shown at once. */
export function useChooseSettings(): (chosen: Settings) => void {
  const api = useApi();
  const queryClient = useQueryClient();
  return useCallback(
    (chosen: Settings) => {
      const held = queryClient.getQueryData<SettingsDocument>(SETTINGS_KEY);
      if (held !== undefined) {
        queryClient.setQueryData<SettingsDocument>(SETTINGS_KEY, {
          ...held,
          settings: { ...held.settings, ...chosen },
        });
      }
      api
        .call(API_ROUTES.settings.update, { body: chosen })
        .then((answer) =>
          queryClient.setQueryData<SettingsDocument>(SETTINGS_KEY, (kept) =>
            kept === undefined || answer.revision >= kept.revision ? answer : kept,
          ),
        )
        // Not saved: the stored document says what holds.
        .catch(() => queryClient.invalidateQueries({ queryKey: SETTINGS_KEY }));
    },
    [api, queryClient],
  );
}
