// Ported from DegenView src/ui/settings/window.rs (the window: a sidebar of sections beside the
// open one, each page a header of its title and a line about it over its content, no bar under
// it) (GPL-3.0-only).
// The Settings page (`/settings`, `/settings/<section>`). On a desktop or a tablet the sections
// are a sidebar beside the open one; on a phone `/settings` is the list of them, and a section
// opens on its own with a way back to the list. Everything saves as it changes: the page has no
// Save button and no bar under it.
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Compass, ServerCrash } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { useLayout } from '../../app/media.ts';
import { useApi } from '../../app/services.tsx';
import { settingsQuery } from '../../app/settings.ts';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { TextLink } from '../../ui/TextLink.tsx';
import type { Timer } from '../../ws/socket.ts';
import { AccountSection } from './Account.tsx';
import { ConnectorsSection } from './Connectors.tsx';
import { SettingsWriterProvider } from './fields.tsx';
import { failureMessage } from './messages.ts';
import {
  AppearanceSection,
  ChartsSection,
  NotificationsSection,
  PaperTradingSection,
  PortfolioSection,
} from './preferences.tsx';
import {
  FIRST_SECTION,
  SECTIONS,
  type SectionId,
  type SectionInfo,
  sectionCopy,
  sectionOf,
  sectionPath,
} from './sections.ts';

/** What the page is made with, which a test replaces. */
export interface SettingsSeams {
  /** The wait before a typed value is written: a test's timers, else the page's. */
  readonly timer?: Timer;
  /** The sections the page shows, in their usual order; default every one. */
  readonly sections?: readonly SectionId[];
}

const browserTimer: Timer = (ms, callback) => {
  const handle = setTimeout(callback, ms);
  return () => clearTimeout(handle);
};

/** Each section's content, and whether it shows fields of the settings document. */
const BODIES: Readonly<
  Record<SectionId, { readonly Body: ComponentType; readonly fields: boolean }>
> = {
  appearance: { Body: AppearanceSection, fields: true },
  charts: { Body: ChartsSection, fields: true },
  connectors: { Body: ConnectorsSection, fields: false },
  notifications: { Body: NotificationsSection, fields: true },
  'paper-trading': { Body: PaperTradingSection, fields: true },
  portfolio: { Body: PortfolioSection, fields: true },
  account: { Body: AccountSection, fields: false },
};

/** The settings document, read before the fields show: loading, or failed with Try again. */
function SettingsLoaded({ children }: { readonly children: ReactNode }) {
  const m = useMessages();
  const api = useApi();
  const settings = useQuery(settingsQuery(api));
  if (settings.isPending) {
    return (
      <div className="flex justify-center py-8">
        <LoadingIndicator size={28} label={m.settings.loading} />
      </div>
    );
  }
  if (settings.isError) {
    return (
      <EmptyState
        icon={<ServerCrash size={28} aria-hidden />}
        title={m.settings.loadFailed}
        message={failureMessage(settings.error, m)}
        action={<Button onClick={() => void settings.refetch()}>{m.common.tryAgain}</Button>}
      />
    );
  }
  return <>{children}</>;
}

/** A section: its title, the line about it, and its content. */
function SectionView({ section }: { readonly section: SectionInfo }) {
  const m = useMessages();
  const copy = sectionCopy(section.id, m);
  const { Body, fields } = BODIES[section.id];
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 py-6 sm:px-6">
      <header className="flex flex-col gap-1 px-1">
        <h1 className="text-title font-semibold">{copy.title}</h1>
        <p className="text-text-secondary">{copy.description}</p>
      </header>
      {fields ? (
        <SettingsLoaded>
          <Body />
        </SettingsLoaded>
      ) : (
        <Body />
      )}
    </div>
  );
}

/** The sections beside the open one, on a desktop or a tablet. */
function Sidebar({
  open,
  sections,
}: {
  readonly open: SectionId;
  readonly sections: readonly SectionInfo[];
}) {
  const m = useMessages();
  return (
    <nav
      aria-label={m.settings.navLabel}
      className="flex w-48 shrink-0 flex-col gap-0.5 overflow-y-auto border-e border-separator bg-background p-2 lg:w-56 lg:p-3"
    >
      {sections.map((section) => {
        const Icon = section.icon;
        const copy = sectionCopy(section.id, m);
        const isOpen = section.id === open;
        return (
          <Link
            key={section.id}
            to={sectionPath(section.id)}
            aria-current={isOpen ? 'page' : undefined}
            className={cx(
              'flex h-[30px] shrink-0 items-center gap-2.5 rounded-md px-2.5 coarse:h-11',
              isOpen
                ? 'bg-selected font-medium text-text'
                : 'text-text-secondary hover:bg-hover hover:text-text',
            )}
          >
            <Icon size={16} aria-hidden />
            <span className="truncate">{copy.title}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** A phone's list of the sections. */
function SectionList({ sections }: { readonly sections: readonly SectionInfo[] }) {
  const m = useMessages();
  return (
    <div className="flex flex-col gap-4 px-4 py-6">
      <h1 className="px-1 text-title font-semibold">{m.settings.title}</h1>
      <nav aria-label={m.settings.navLabel}>
        <ul className="divide-y divide-separator rounded-card border border-card-border bg-card">
          {sections.map((section) => {
            const Icon = section.icon;
            const copy = sectionCopy(section.id, m);
            return (
              <li key={section.id}>
                <Link
                  to={sectionPath(section.id)}
                  className="flex min-h-14 items-center gap-3 px-4 py-2"
                >
                  <span className="shrink-0 text-text-secondary">
                    <Icon size={18} aria-hidden />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-medium">{copy.title}</span>
                    <span className="truncate text-caption text-text-secondary">
                      {copy.description}
                    </span>
                  </span>
                  <ChevronRight
                    size={16}
                    aria-hidden
                    className="mirror-inline shrink-0 text-text-tertiary"
                  />
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}

/** A section open on a phone, under the way back to the list. */
function PhoneSection({ section }: { readonly section: SectionInfo }) {
  const m = useMessages();
  return (
    <div className="flex flex-col">
      <div className="sticky top-0 z-10 flex h-12 items-center border-b border-separator bg-chrome px-1">
        <Link
          to="/settings"
          className="flex min-h-11 items-center gap-1 rounded-md pe-3 ps-1 text-text-secondary"
        >
          <ChevronLeft size={20} aria-hidden className="mirror-inline" />
          {m.settings.title}
        </Link>
      </div>
      <SectionView section={section} />
    </div>
  );
}

/** The page's sections, laid out for the screen. */
function SettingsLayout({ sections }: { readonly sections: readonly SectionInfo[] }) {
  const m = useMessages();
  const layout = useLayout();
  const { section: id } = useParams();
  const named = id === undefined ? undefined : sectionOf(id);
  const section = named !== undefined && sections.includes(named) ? named : undefined;
  if (id !== undefined && section === undefined) {
    return (
      <EmptyState
        icon={<Compass size={32} aria-hidden />}
        title={m.settings.unknownSectionTitle}
        message={m.settings.unknownSectionMessage}
        action={<TextLink to="/settings">{m.settings.seeEverySetting}</TextLink>}
      />
    );
  }
  if (layout === 'phone') {
    return section === undefined ? (
      <SectionList sections={sections} />
    ) : (
      <PhoneSection section={section} />
    );
  }
  const shown = section ?? sections[0] ?? FIRST_SECTION;
  return (
    <div className="flex h-full min-h-0">
      <Sidebar open={shown.id} sections={sections} />
      <div className="min-w-0 flex-1 overflow-y-auto">
        <SectionView section={shown} />
      </div>
    </div>
  );
}

/** The Settings page. */
export function SettingsPage({ seams }: { readonly seams?: SettingsSeams | undefined }) {
  const shown = seams?.sections;
  const sections =
    shown === undefined ? SECTIONS : SECTIONS.filter((section) => shown.includes(section.id));
  return (
    <SettingsWriterProvider timer={seams?.timer ?? browserTimer}>
      <SettingsLayout sections={sections} />
    </SettingsWriterProvider>
  );
}
