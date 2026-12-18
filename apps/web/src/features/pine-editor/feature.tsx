// The Pine editor feature: `/pine` page and navigation entry ("Pine", order 40).
import { Code2 } from 'lucide-react';
import { defineFeature, type Feature } from '../../app/feature.ts';
import type { PineEditorSeams } from './api.ts';

/** Builds the Pine editor feature with optional test seams. */
export function pineEditorFeature(seams?: PineEditorSeams): Feature {
  return defineFeature({
    id: 'pine-editor',
    routes: [
      {
        path: 'pine',
        lazy: async () => {
          const { PineEditorPage } = await import('./PineEditorPage.tsx');
          return { Component: () => <PineEditorPage seams={seams} /> };
        },
      },
    ],
    nav: { to: '/pine', label: (m) => m.nav.pine, icon: Code2, order: 40, phoneTab: false },
  });
}

export const feature = pineEditorFeature();
