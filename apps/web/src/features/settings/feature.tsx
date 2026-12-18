// The Settings feature: `/settings` and `/settings/<section>`, and its place in the navigation,
// near the end and under More on a phone. The page's code loads when it is first opened.
import { Settings } from 'lucide-react';
import type { ReactNode } from 'react';
import { defineFeature, type Feature } from '../../app/feature.ts';
import type { SettingsSeams } from './SettingsPage.tsx';

/** Builds the Settings feature, with a test's seams. */
export function settingsFeature(seams?: SettingsSeams): Feature {
  // One component for both paths, so moving between the list and a section keeps the page.
  let page: Promise<{ Component: () => ReactNode }> | undefined;
  const lazy = () => {
    page ??= import('./SettingsPage.tsx').then(({ SettingsPage }) => ({
      Component: () => <SettingsPage seams={seams} />,
    }));
    return page;
  };
  return defineFeature({
    id: 'settings',
    routes: [
      { path: 'settings', lazy },
      { path: 'settings/:section', lazy },
    ],
    nav: {
      to: '/settings',
      label: (m) => m.nav.settings,
      icon: Settings,
      order: 90,
      phoneTab: false,
    },
  });
}

export const feature = settingsFeature();
