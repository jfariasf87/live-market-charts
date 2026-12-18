// The watchlists: a page of their own (`/watchlist`, a tab of its own on a phone), and the panel
// and the star on the chart page (`chart.tsx`). The page's code loads when it is first opened.
import { List } from 'lucide-react';
import { defineFeature } from '../../app/feature.ts';

export const feature = defineFeature({
  id: 'watchlist',
  routes: [
    {
      path: 'watchlist',
      lazy: async () => {
        const { WatchlistPage } = await import('./WatchlistPage.tsx');
        return { Component: WatchlistPage };
      },
    },
  ],
  nav: { to: '/watchlist', label: (m) => m.nav.watchlist, icon: List, order: 20, phoneTab: true },
});
