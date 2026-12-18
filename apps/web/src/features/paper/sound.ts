// Ported from DegenView src/model/paper/prefs.rs (`PaperPrefs::fill_sound`: a sound when a paper
// order fills) (GPL-3.0-only); the chime is this app's own.
// The fill sound: while the `paperFillSound` setting is on, a short chime when the selected
// account gets a fill it did not have before. The newest fill is read with the book, every poll;
// the first read only notes it, so opening the chart plays nothing for fills already made, and
// switching accounts plays nothing either. The chime is made with Web Audio, with no file to load.
import type { EntityId } from '@md/protocol/base';
import { API_ROUTES } from '@md/protocol/rest';
import { SETTINGS_DEFAULTS } from '@md/protocol/settings';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { useApi } from '../../app/services.tsx';
import { settingsQuery } from '../../app/settings.ts';
import { PAPER_KEY } from './api.ts';

/** The account's newest fill, under the key every poll reads again. */
function newestFillQuery(api: ApiClient, accountId: EntityId) {
  return queryOptions({
    queryKey: [...PAPER_KEY, 'newest-fill', accountId] as const,
    queryFn: ({ signal }) =>
      api.call(
        API_ROUTES.paper.fills,
        { params: { id: accountId }, query: { limit: 1 } },
        { signal },
      ),
  });
}

let audio: AudioContext | null = null;

/** A short rising two-note chime, quiet, a quarter of a second long. */
export function playFillChime(): void {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
    const start = audio.currentTime;
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.12, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.25);
    const tone = audio.createOscillator();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(880, start);
    tone.frequency.setValueAtTime(1320, start + 0.08);
    tone.connect(gain).connect(audio.destination);
    tone.start(start);
    tone.stop(start + 0.3);
  } catch {
    // A browser that cannot make sound here fills quietly.
  }
}

/** Plays `play` when the selected account gets a new fill, while the setting is on. */
export function useFillSound(accountId: EntityId | undefined, play: () => void): void {
  const api = useApi();
  const settings = useQuery(settingsQuery(api));
  const on = settings.data?.settings.paperFillSound ?? SETTINGS_DEFAULTS.paperFillSound;
  const enabled = on && settings.isSuccess && accountId !== undefined;
  const newest = useQuery({ ...newestFillQuery(api, accountId ?? ''), enabled });
  const fillId = newest.isSuccess ? (newest.data.items[0]?.id ?? null) : undefined;
  // The fill last seen, and whose; `null` until the first read since the sound was on.
  const seen = useRef<{ readonly accountId: EntityId; readonly fillId: string | null } | null>(
    null,
  );
  const player = useRef(play);
  player.current = play;

  // Runs only when the newest fill, the account or the setting changed: a new fill of the same
  // account, once seen one, is the only thing that chimes.
  useEffect(() => {
    if (!enabled || accountId === undefined) {
      seen.current = null;
      return;
    }
    if (fillId === undefined) return;
    const held = seen.current;
    seen.current = { accountId, fillId };
    if (held !== null && held.accountId === accountId && fillId !== null) player.current();
  }, [enabled, accountId, fillId]);
}
