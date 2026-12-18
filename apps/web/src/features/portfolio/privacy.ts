// Whether the portfolio hides its amounts: the `portfolioPrivacy` setting, which follows the person
// to every device they sign in on. The eye in the page's bar writes it with `PATCH /settings`, and
// the answer goes in the settings' cache unless a later one is there; a write that fails holds the
// choice for this visit. What an earlier version kept on this device (`md.portfolio.privacy`) is
// carried over once, when the setting was never written, and then forgotten.
import { API_ROUTES } from '@md/protocol/rest';
import { SETTINGS_DEFAULTS, type SettingsDocument } from '@md/protocol/settings';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { SETTINGS_KEY, settingsQuery } from '../../app/settings.ts';

/** Where an earlier version kept the choice on this device. */
export const LEGACY_PRIVACY_KEY = 'md.portfolio.privacy';

/** Whether this device kept privacy on, forgetting what it kept. */
function takeLegacyPrivacy(): boolean {
  try {
    const storage = globalThis.localStorage;
    const on = storage?.getItem(LEGACY_PRIVACY_KEY) === 'on';
    storage?.removeItem(LEGACY_PRIVACY_KEY);
    return on;
  } catch {
    return false;
  }
}

/** Whether the amounts are hidden, and the switch that turns it over. */
export function usePortfolioPrivacy(): readonly [boolean, () => void] {
  const api = useApi();
  const queryClient = useQueryClient();
  const settings = useQuery(settingsQuery(api));
  const [chosen, setChosen] = useState<boolean | null>(null);
  const loaded = settings.isSuccess;
  const saved = settings.data?.settings.portfolioPrivacy;

  const write = useCallback(
    (on: boolean) => {
      setChosen(on);
      api
        .call(API_ROUTES.settings.update, { body: { portfolioPrivacy: on } })
        .then((answer) =>
          queryClient.setQueryData<SettingsDocument>(SETTINGS_KEY, (held) =>
            held === undefined || answer.revision >= held.revision ? answer : held,
          ),
        )
        // A choice that did not save holds for this visit: the amounts stay as asked.
        .catch(() => {});
    },
    [api, queryClient],
  );

  useEffect(() => {
    // Read once: the key is gone after the first look.
    if (loaded && takeLegacyPrivacy() && saved === undefined) write(true);
  }, [loaded, saved, write]);

  const privacy = chosen ?? saved ?? SETTINGS_DEFAULTS.portfolioPrivacy;
  return [privacy, () => write(!privacy)];
}
