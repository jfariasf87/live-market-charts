// The signed-in frame: the navigation, the banners and the page. On a desktop the navigation is a
// sidebar of rows; on a tablet a rail of icons with their names under them; on a phone a bar of
// tabs along the bottom with More for the rest and the account. The theme picker is at the bottom
// of each: the sidebar's, the rail's and the More sheet's. A desktop's sidebar folds to the rail, and
// back, with the button at its top. Nothing needs hover, and every target is
// 44 px on a touch screen. The live socket runs while the frame is open, and the theme
// follows the `theme` setting; in VHS the tape's layers lie over the frame.

import { API_ROUTES } from '@md/protocol/rest';
import { SETTINGS_DEFAULTS } from '@md/protocol/settings';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, LogOut, PanelLeftClose, PanelLeftOpen, RefreshCw } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { loginPath, signedOut } from '../auth/session.ts';
import { describeError, useMessages } from '../i18n/index.ts';
import { Banner } from '../ui/Banner.tsx';
import { cx } from '../ui/cx.ts';
import { LoadingIndicator } from '../ui/LoadingIndicator.tsx';
import { StatusMessage } from '../ui/StatusMessage.tsx';
import { LiveSocketProvider, useSocketState } from '../ws/LiveSocketProvider.tsx';
import { useExtensions } from './extensions.ts';
import { type Feature, type FeatureNav, navLabel } from './feature.ts';
import { HttpsBanner } from './HttpsBanner.tsx';
import { useLayout } from './media.ts';
import { navEntries, phoneTabs } from './nav.ts';
import { useServices } from './services.tsx';
import { settingsQuery } from './settings.ts';
import { useAppStore } from './store.ts';
import { TapeLayers } from './TapeLayers.tsx';
import { RailThemePicker, ThemePicker } from './ThemePicker.tsx';

/** How long the socket is down before the banner says so: a quick reconnect shows nothing. */
export const RECONNECT_BANNER_DELAY_MS = 2_000;

/** Signing out: the server ends the session, then nothing of it is left in the tab. */
function useSignOut() {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => api.call(API_ROUTES.auth.logout, {}),
    onSuccess: async () => {
      signedOut(queryClient);
      await navigate('/login', { replace: true });
    },
  });
}

/** The banners over the page: an insecure connection, a lost socket. */
function Banners() {
  const m = useMessages();
  const state = useSocketState();
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (state !== 'reconnecting') {
      setLate(false);
      return;
    }
    const timer = setTimeout(() => setLate(true), RECONNECT_BANNER_DELAY_MS);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <>
      <HttpsBanner />
      {state === 'outdated' ? (
        <Banner icon={<RefreshCw size={16} aria-hidden />}>{m.app.serverUpdated}</Banner>
      ) : null}
      {state === 'reconnecting' && late ? (
        <Banner icon={<LoadingIndicator size={16} />}>{m.app.reconnecting}</Banner>
      ) : null}
    </>
  );
}

/** A row of the sidebar. */
function SidebarRow({ entry }: { readonly entry: FeatureNav }) {
  const m = useMessages();
  const Icon = entry.icon;
  return (
    <>
      {entry.apart === true ? (
        <div aria-hidden data-nav-apart="" className="mx-2.5 my-1.5 h-px bg-separator" />
      ) : null}
      <NavLink
        to={entry.to}
        className={({ isActive }) =>
          cx(
            'flex h-[30px] items-center gap-2.5 rounded-md px-2.5 coarse:h-11',
            isActive
              ? 'bg-selected text-text'
              : entry.apart === true
                ? 'text-text hover:bg-hover'
                : 'text-text-secondary hover:bg-hover hover:text-text',
          )
        }
      >
        <Icon size={16} aria-hidden />
        <span className="truncate">{navLabel(entry, m)}</span>
      </NavLink>
    </>
  );
}

/** A place of the rail and the phone's bar: the icon over its name, sharing the room unless `fixed`. */
function StackedLink({
  entry,
  compact,
  fixed = false,
}: {
  readonly entry: FeatureNav;
  readonly compact: boolean;
  readonly fixed?: boolean;
}) {
  const m = useMessages();
  const Icon = entry.icon;
  return (
    <NavLink
      to={entry.to}
      className={({ isActive }) =>
        cx(
          'flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-md px-1 text-[10px] leading-3',
          fixed ? 'flex-none' : 'flex-1',
          compact ? 'py-1' : 'py-2',
          isActive || entry.apart === true ? 'text-text' : 'text-text-secondary',
          !compact && isActive && 'bg-selected',
        )
      }
    >
      <Icon size={20} aria-hidden />
      <span className="max-w-full truncate">{navLabel(entry, m)}</span>
    </NavLink>
  );
}

/** The sign-out control and what went wrong with it. */
function SignOut({ layout }: { readonly layout: 'row' | 'stacked' }) {
  const m = useMessages();
  const signOut = useSignOut();
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={() => signOut.mutate()}
        disabled={signOut.isPending}
        className={cx(
          'flex items-center rounded-md text-text-secondary hover:bg-hover hover:text-text disabled:opacity-60',
          layout === 'row'
            ? 'h-[30px] gap-2.5 px-2.5 coarse:h-11'
            : 'min-h-11 flex-col justify-center gap-0.5 px-1 text-[10px] leading-3',
        )}
      >
        {signOut.isPending ? (
          <LoadingIndicator size={layout === 'row' ? 16 : 20} />
        ) : (
          <LogOut size={layout === 'row' ? 16 : 20} aria-hidden className="mirror-inline" />
        )}
        <span>{m.nav.signOut}</span>
      </button>
      {signOut.isError ? (
        <StatusMessage tone="error">{describeError(signOut.error, m)}</StatusMessage>
      ) : null}
    </div>
  );
}

/** Folds the desktop's sidebar to the rail, and back; it keeps the focus as the one gives way. */
function MenuButton({ hidden }: { readonly hidden: boolean }) {
  const m = useMessages();
  const setMenuHidden = useAppStore((state) => state.setMenuHidden);
  const label = hidden ? m.nav.showMenu : m.nav.hideMenu;
  const Icon = hidden ? PanelLeftOpen : PanelLeftClose;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => {
        const frame = event.currentTarget.closest('[data-frame]');
        flushSync(() => setMenuHidden(!hidden));
        frame?.querySelector<HTMLElement>('[data-menu-button]')?.focus();
      }}
      data-menu-button=""
      className={cx(
        'flex shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text',
        hidden ? 'min-h-11' : 'size-7 coarse:size-11',
      )}
    >
      <Icon size={hidden ? 20 : 16} aria-hidden className="mirror-inline" />
    </button>
  );
}

/** The desktop's sidebar. One that holds an app's own panel stays: the rail has no place for it. */
function Sidebar({
  entries,
  session,
}: {
  readonly entries: readonly FeatureNav[];
  readonly session: boolean;
}) {
  const m = useMessages();
  const { sidebarPanel: Panel, nameTag: NameTag } = useExtensions();
  return (
    <nav
      aria-label={m.nav.mainLabel}
      className="flex w-56 shrink-0 flex-col gap-4 overflow-y-auto border-e border-separator bg-background p-3"
    >
      <div className="flex items-center gap-2 ps-2.5">
        <p className="flex min-w-0 flex-1 items-center gap-2">
          <span className="app-name text-body font-semibold">{m.common.appName}</span>
          {NameTag === undefined ? null : <NameTag />}
        </p>
        {Panel === undefined ? <MenuButton hidden={false} /> : null}
      </div>
      <div className="flex flex-1 flex-col gap-0.5">
        {entries.map((entry) => (
          <SidebarRow key={entry.to} entry={entry} />
        ))}
        {Panel === undefined ? null : (
          <div className="mt-4">
            <Panel />
          </div>
        )}
      </div>
      {session ? <SignOut layout="row" /> : null}
      {/* Pinned at the foot, over what scrolls under it, so the switch is always in reach. */}
      <div className="sticky bottom-0 -mx-3 -mb-3 border-t border-separator bg-background px-3 py-2.5">
        <ThemePicker />
      </div>
    </nav>
  );
}

/** The tablet's rail, and a desktop's while its sidebar is hidden (`folded`). */
function Rail({
  entries,
  session,
  folded,
}: {
  readonly entries: readonly FeatureNav[];
  readonly session: boolean;
  readonly folded: boolean;
}) {
  const m = useMessages();
  return (
    <nav
      aria-label={m.nav.mainLabel}
      className="flex w-18 shrink-0 flex-col gap-1 overflow-y-auto border-e border-separator bg-background p-1.5"
    >
      {folded ? <MenuButton hidden /> : null}
      <div className="flex flex-1 flex-col gap-1">
        {entries.map((entry) => (
          <StackedLink key={entry.to} entry={entry} compact={false} fixed={folded} />
        ))}
      </div>
      {session ? <SignOut layout="stacked" /> : null}
      <RailThemePicker />
    </nav>
  );
}

/** The phone's bar of tabs, and the sheet of what is under More. */
function TabBar({
  entries,
  session,
}: {
  readonly entries: readonly FeatureNav[];
  readonly session: boolean;
}) {
  const m = useMessages();
  const { tabs, more } = phoneTabs(entries);
  const [open, setOpen] = useState(false);
  return (
    <nav
      aria-label={m.nav.mainLabel}
      className="flex shrink-0 items-stretch gap-1 border-t border-separator bg-chrome px-1 pt-1 pb-[max(4px,env(safe-area-inset-bottom))]"
    >
      {tabs.map((entry) => (
        <StackedLink key={entry.to} entry={entry} compact />
      ))}
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger asChild>
          <button
            type="button"
            className="flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1 text-[10px] leading-3 text-text-secondary"
          >
            <Ellipsis size={20} aria-hidden />
            <span>{m.common.more}</span>
          </button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
          <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 flex max-h-[80dvh] flex-col gap-1 overflow-y-auto rounded-t-card bg-surface p-3 pb-[max(12px,env(safe-area-inset-bottom))] shadow-float">
            <Dialog.Title className="px-2.5 pb-1 text-body font-semibold">
              {m.common.more}
            </Dialog.Title>
            <Dialog.Description className="sr-only">{m.nav.moreDescription}</Dialog.Description>
            {more.map((entry) => (
              <div key={entry.to} onClickCapture={() => setOpen(false)}>
                <SidebarRow entry={entry} />
              </div>
            ))}
            {session ? <SignOut layout="row" /> : null}
            <ThemePicker className="px-2.5 pt-2" />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </nav>
  );
}

/** The theme and language the settings ask for, shown once the settings are read. */
function useAppSettings(): void {
  const { api } = useServices();
  const settings = useQuery(settingsQuery(api));
  const setTheme = useAppStore((state) => state.setTheme);
  const setLanguage = useAppStore((state) => state.setLanguage);
  // An absent field is its default; until the settings are read, the remembered values stay.
  const theme = settings.isSuccess
    ? (settings.data.settings.theme ?? SETTINGS_DEFAULTS.theme)
    : null;
  const language = settings.isSuccess
    ? (settings.data.settings.language ?? SETTINGS_DEFAULTS.language)
    : null;
  useEffect(() => {
    if (theme !== null) setTheme(theme);
  }, [theme, setTheme]);
  useEffect(() => {
    if (language !== null) setLanguage(language);
  }, [language, setLanguage]);
}

/** What the frame holds: it needs the live socket around it. */
function FrameBody({
  features,
  session,
}: {
  readonly features: readonly Feature[];
  readonly session: boolean;
}) {
  const layout = useLayout();
  const entries = navEntries(features);
  const { frameNotice: Notice, sidebarPanel } = useExtensions();
  const menuHidden = useAppStore((state) => state.menuHidden);
  const folded = layout === 'desktop' && menuHidden && sidebarPanel === undefined;
  useAppSettings();
  return (
    <div data-frame="" className="flex h-full flex-col bg-background">
      {Notice === undefined ? null : <Notice />}
      <Banners />
      <div className="flex min-h-0 flex-1">
        {layout === 'desktop' && !folded ? <Sidebar entries={entries} session={session} /> : null}
        {layout === 'tablet' || folded ? (
          <Rail entries={entries} session={session} folded={folded} />
        ) : null}
        <main className="min-w-0 flex-1 overflow-auto bg-surface">
          <Outlet />
        </main>
      </div>
      {layout === 'phone' ? <TabBar entries={entries} session={session} /> : null}
      {features.map((feature) => {
        const Mount = feature.mount;
        return Mount === undefined ? null : <Mount key={feature.id} />;
      })}
      <TapeLayers />
    </div>
  );
}

/**
 * The signed-in frame around every feature's pages; without `session` (an app with no accounts),
 * the frame of every visitor, with no Sign out.
 */
export function Frame({
  features,
  session = true,
}: {
  readonly features: readonly Feature[];
  readonly session?: boolean;
}) {
  const services = useServices();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Where the person is when the session ends: a sign-in brings them back there.
  const location = useLocation();
  const where = useRef(location);
  useEffect(() => {
    where.current = location;
  }, [location]);
  const [options] = useState(() =>
    session
      ? {
          ...services.socket,
          onSignedOut: () => {
            signedOut(queryClient);
            const { pathname, search } = where.current;
            void navigate(loginPath(`${pathname}${search}`), { replace: true });
          },
        }
      : { ...services.socket },
  );
  return (
    <LiveSocketProvider options={options}>
      <FrameBody features={features} session={session} />
    </LiveSocketProvider>
  );
}
