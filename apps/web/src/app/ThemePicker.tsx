// The theme picker at the bottom of the frame's navigation: Dark, Light and VHS as a small switch
// of three icons (a moon, a sun, a cassette), the one the page shows filled. Each is named for screen readers and in its tooltip.
// While the setting is System, the one the device gives is filled and a line under the switch says
// it follows the device; choosing one sets it. A choice shows at once and is saved as every
// setting is; a save that fails says so, with Try again. Radio buttons: Tab reaches the group, the
// arrows move through it (mirrored right to left), a tap or Space chooses. In the sidebar and the
// phone's More sheet; on the tablet's narrow rail, the current theme's icon opens the switch.
import { API_ROUTES } from '@md/protocol/rest';
import type { SettingsDocument } from '@md/protocol/settings';
import { CassetteTape, type LucideIcon, Monitor, Moon, Sun } from 'lucide-react';
import { Direction, Popover, RadioGroup } from 'radix-ui';
import { useCallback, useId, useRef, useState } from 'react';
import { describeError, useMessages } from '../i18n/index.ts';
import { cx } from '../ui/cx.ts';
import { StatusMessage } from '../ui/StatusMessage.tsx';
import { useResolvedTheme } from './media.ts';
import { useServices } from './services.tsx';
import { SETTINGS_KEY } from './settings.ts';
import { useAppStore } from './store.ts';
import type { ResolvedTheme } from './theme.ts';

/** The themes the picker offers, in its order; System stays in Settings › Appearance. */
const PICKER_THEMES = ['dark', 'light', 'vhs'] as const satisfies readonly ResolvedTheme[];

/** Each theme's icon: night, day, and the tape the VHS look comes from. */
export const THEME_ICONS: Readonly<Record<ResolvedTheme, LucideIcon>> = {
  dark: Moon,
  light: Sun,
  vhs: CassetteTape,
};

/** A choice of theme, shown at once and saved; the latest choice's answer is the one kept. */
function useChooseTheme() {
  const { api, queryClient } = useServices();
  const m = useMessages();
  const setTheme = useAppStore((state) => state.setTheme);
  const latest = useRef(0);
  const [failed, setFailed] = useState<{
    readonly theme: ResolvedTheme;
    readonly message: string;
  } | null>(null);
  const choose = useCallback(
    (theme: ResolvedTheme) => {
      latest.current += 1;
      const number = latest.current;
      setTheme(theme);
      setFailed(null);
      api.call(API_ROUTES.settings.update, { body: { theme } }).then(
        (document) => {
          // A later choice is on its way: its answer says what is saved.
          if (latest.current !== number) return;
          const cached = queryClient.getQueryData<SettingsDocument>(SETTINGS_KEY);
          if (cached === undefined || document.revision >= cached.revision) {
            queryClient.setQueryData(SETTINGS_KEY, document);
          }
        },
        (error: unknown) => {
          if (latest.current === number) setFailed({ theme, message: describeError(error, m) });
        },
      );
    },
    [api, queryClient, setTheme, m],
  );
  return { choose, failed };
}

/**
 * The picker as a switch of the three themes' icons across its width, the shown one filled, and how
 * the latest save went: the desktop's sidebar (pinned at its foot) and the phone's More sheet.
 */
export function ThemePicker({ className }: { readonly className?: string }) {
  const m = useMessages();
  const id = useId();
  const choice = useAppStore((state) => state.theme);
  const shown = useResolvedTheme();
  const { choose, failed } = useChooseTheme();
  const followsDevice = choice === 'system';
  const names = m.settings.appearance.themes;
  return (
    <div className={cx('flex flex-col items-stretch gap-1', className)}>
      <RadioGroup.Root
        value={shown}
        aria-label={m.settings.appearance.themeTitle}
        orientation="horizontal"
        className="grid grid-cols-3 gap-0.5 rounded-md border border-separator p-0.5"
      >
        {PICKER_THEMES.map((theme) => {
          const current = theme === shown;
          const Icon = THEME_ICONS[theme];
          return (
            <RadioGroup.Item
              key={theme}
              value={theme}
              aria-label={names[theme]}
              title={names[theme]}
              onClick={() => {
                if (!current || followsDevice) choose(theme);
              }}
              aria-describedby={current && followsDevice ? `${id}-device` : undefined}
              className={cx(
                'flex h-7 min-w-8 items-center justify-center rounded-[5px] transition-colors duration-150 motion-reduce:transition-none coarse:h-11',
                current
                  ? 'bg-selected text-text'
                  : 'text-text-secondary hover:bg-hover hover:text-text',
              )}
            >
              <Icon size={15} aria-hidden />
            </RadioGroup.Item>
          );
        })}
      </RadioGroup.Root>
      {followsDevice ? (
        <p
          id={`${id}-device`}
          className="flex items-center justify-center gap-1 text-caption text-text-secondary"
        >
          <Monitor size={11} aria-hidden className="shrink-0" />
          {m.nav.themeFollowsDevice}
        </p>
      ) : null}
      {failed === null ? null : (
        <div className="flex flex-wrap items-center justify-center gap-x-2">
          <StatusMessage tone="error">{m.settings.notSaved(failed.message)}</StatusMessage>
          <button
            type="button"
            onClick={() => choose(failed.theme)}
            className="text-caption text-text-secondary underline underline-offset-2 hover:text-text coarse:min-h-11"
          >
            {m.common.tryAgain}
          </button>
        </div>
      )}
    </div>
  );
}

/** The picker on the tablet's rail: the current theme's icon, which opens the switch beside it. */
export function RailThemePicker() {
  const m = useMessages();
  const shown = useResolvedTheme();
  const direction = Direction.useDirection();
  const name = m.settings.appearance.themes[shown];
  const Icon = THEME_ICONS[shown];
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={m.nav.themeButton(name)}
          title={m.nav.themeButton(name)}
          className="flex min-h-11 items-center justify-center rounded-md px-1 py-2 text-text-secondary hover:bg-hover hover:text-text data-[state=open]:bg-selected data-[state=open]:text-text"
        >
          <Icon size={18} aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side={direction === 'rtl' ? 'left' : 'right'}
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className="z-50 rounded-lg bg-surface p-1.5 shadow-float"
        >
          <ThemePicker />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
