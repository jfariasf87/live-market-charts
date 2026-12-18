// The Alerts feature: `/alerts` page, navigation entry (order 30, phone tab), and frame mount for
// live alert banners, the chart alert composer, and PWA service worker registration.
import { Bell } from 'lucide-react';
import { defineFeature, type Feature } from '../../app/feature.ts';
import { AlertsMount } from './AlertsMount.tsx';
import type { AlertsSeams } from './api.ts';

/** Builds the Alerts feature with optional test seams. */
export function alertsFeature(seams?: AlertsSeams): Feature {
  return defineFeature({
    id: 'alerts',
    routes: [
      {
        path: 'alerts',
        lazy: async () => {
          const { AlertsPage } = await import('./AlertsPage.tsx');
          return { Component: () => <AlertsPage seams={seams} /> };
        },
      },
    ],
    nav: { to: '/alerts', label: (m) => m.nav.alerts, icon: Bell, order: 30, phoneTab: true },
    mount: () => <AlertsMount seams={seams} />,
  });
}

export const feature = alertsFeature();
