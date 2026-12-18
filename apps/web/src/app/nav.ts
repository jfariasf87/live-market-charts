// The navigation the frame shows, from the features: the sidebar on a desktop, the rail on a
// tablet, and on a phone a bar of tabs along the bottom, the features asking for a tab first and
// the rest under More, which also holds the account.
import { en } from '../i18n/en.ts';
import { type Feature, type FeatureNav, navLabel } from './feature.ts';

/** The tabs a phone's bar holds besides More. */
export const PHONE_TABS = 4;

/** The frame's layouts: phone under 640 px wide, tablet under 1024, desktop from there. */
export const LAYOUTS = ['phone', 'tablet', 'desktop'] as const;
export type Layout = (typeof LAYOUTS)[number];

/** The widths the layouts change at, in CSS pixels. */
export const BREAKPOINTS = { tablet: 640, desktop: 1024 } as const;

/** The layout for a viewport `width` pixels wide. */
export function layoutFor(width: number): Layout {
  if (width >= BREAKPOINTS.desktop) return 'desktop';
  if (width >= BREAKPOINTS.tablet) return 'tablet';
  return 'phone';
}

/** The entries of the navigation, in order. */
export function navEntries(features: readonly Feature[]): FeatureNav[] {
  return features
    .flatMap((feature) => (feature.nav === undefined ? [] : [feature.nav]))
    .sort((a, b) => a.order - b.order || navLabel(a, en).localeCompare(navLabel(b, en)));
}

/**
 * A phone's tabs: the entries that ask for a tab, then the first of the others, up to
 * `PHONE_TABS`, in their order; the rest go under More.
 */
export function phoneTabs(entries: readonly FeatureNav[]): {
  readonly tabs: FeatureNav[];
  readonly more: FeatureNav[];
} {
  const asked = entries.filter((entry) => entry.phoneTab === true).slice(0, PHONE_TABS);
  const filled = [
    ...asked,
    ...entries.filter((entry) => !asked.includes(entry)).slice(0, PHONE_TABS - asked.length),
  ];
  const tabs = entries.filter((entry) => filled.includes(entry));
  return { tabs, more: entries.filter((entry) => !tabs.includes(entry)) };
}
