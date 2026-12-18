// Ported from DegenView src/ui/settings/window.rs (`SettingsSection`: the pages, their titles,
// their icons and the line under each title) (GPL-3.0-only).
// The settings page's sections, in the order the sidebar and a phone's list show them, each with
// the path it opens at (`/settings/<id>`).
import { Bell, ChartCandlestick, KeyRound, Palette, PieChart, Plug, Wallet } from 'lucide-react';
import type { NavIcon } from '../../app/feature.ts';
import type { Messages } from '../../i18n/index.ts';

export type SectionId =
  | 'appearance'
  | 'charts'
  | 'connectors'
  | 'notifications'
  | 'paper-trading'
  | 'portfolio'
  | 'account';

export interface SectionInfo {
  readonly id: SectionId;
  readonly icon: NavIcon;
}

/** The section `/settings` opens on a desktop or a tablet. */
export const FIRST_SECTION: SectionInfo = {
  id: 'appearance',
  icon: Palette,
};

export const SECTIONS: readonly SectionInfo[] = [
  FIRST_SECTION,
  { id: 'charts', icon: ChartCandlestick },
  { id: 'connectors', icon: Plug },
  { id: 'notifications', icon: Bell },
  { id: 'paper-trading', icon: Wallet },
  { id: 'portfolio', icon: PieChart },
  { id: 'account', icon: KeyRound },
];

/** The title and description for `id` in `messages`. */
export function sectionCopy(
  id: SectionId,
  messages: Messages,
): { readonly title: string; readonly description: string } {
  switch (id) {
    case 'appearance':
      return messages.settings.sections.appearance;
    case 'charts':
      return messages.settings.sections.charts;
    case 'connectors':
      return messages.settings.sections.connectors;
    case 'notifications':
      return messages.settings.sections.notifications;
    case 'paper-trading':
      return messages.settings.sections.paperTrading;
    case 'portfolio':
      return messages.settings.sections.portfolio;
    case 'account':
      return messages.settings.sections.account;
  }
}

/** The section `id` names, or `undefined` for a path that is none. */
export function sectionOf(id: string): SectionInfo | undefined {
  return SECTIONS.find((section) => section.id === id);
}

/** Where a section opens. */
export function sectionPath(id: SectionId): `/settings/${SectionId}` {
  return `/settings/${id}`;
}
