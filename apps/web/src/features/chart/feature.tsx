// The chart: one market's chart on its own page (`/chart`), with its own entry in the navigation
// and a tab of its own on a phone. The page's code, the chart engine with it, loads when it is
// first opened.
import { ChartCandlestick } from 'lucide-react';
import { defineFeature, type Feature } from '../../app/feature.ts';
import type { ChartSeams } from './ChartPage.tsx';

/**
 * The chart page's code: the route's import and an app's early one (while it starts) are the same
 * load, so a page opened on the chart finds it loaded.
 */
export function loadChartPage(): Promise<typeof import('./ChartPage.tsx')> {
  return import('./ChartPage.tsx');
}

/** The chart feature, made with `seams` in place of the page's own (a test's chart engine). */
export function chartFeature(seams?: Partial<ChartSeams>): Feature {
  return defineFeature({
    id: 'chart',
    routes: [
      {
        path: 'chart',
        lazy: async () => {
          const { ChartPage } = await loadChartPage();
          return { Component: () => <ChartPage seams={seams} /> };
        },
      },
    ],
    nav: {
      to: '/chart',
      label: (m) => m.nav.chart,
      icon: ChartCandlestick,
      order: 10,
      phoneTab: true,
    },
  });
}

export const feature = chartFeature();
