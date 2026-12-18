// The Portfolio feature: the `/portfolio` page and its navigation entry (order 40).
import { PieChart } from 'lucide-react';
import { defineFeature, type Feature } from '../../app/feature.ts';
import type { PortfolioSeams } from './api.ts';

/** Builds the Portfolio feature with optional test seams. */
export function portfolioFeature(seams?: PortfolioSeams): Feature {
  return defineFeature({
    id: 'portfolio',
    routes: [
      {
        path: 'portfolio',
        lazy: async () => {
          const { PortfolioPage } = await import('./PortfolioPage.tsx');
          return { Component: () => <PortfolioPage seams={seams} /> };
        },
      },
    ],
    nav: { to: '/portfolio', label: (m) => m.nav.portfolio, icon: PieChart, order: 40 },
  });
}

export const feature = portfolioFeature();
