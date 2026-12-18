// The About page: licences, third-party notices and the source archive offer (`/about`), placed
// last in the navigation and under More on a phone. The page's code loads when it is first opened.
import { Info } from 'lucide-react';
import { defineFeature } from '../../app/feature.ts';

export const feature = defineFeature({
  id: 'about',
  routes: [
    {
      path: 'about',
      lazy: async () => {
        const { AboutPage } = await import('./AboutPage.tsx');
        return { Component: AboutPage };
      },
    },
  ],
  nav: { to: '/about', label: (m) => m.nav.about, icon: Info, order: 100, phoneTab: false },
});
