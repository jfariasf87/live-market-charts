// The app shell, for an app built from these features (the online site): its services, its
// features checked and in order, its routes and frame, and the hooks its parts read.
export { App } from './App.tsx';
export type { AppExtensions } from './extensions.ts';
export { defineFeature, type Feature, type NavIcon } from './feature.ts';
export { checkFeatures } from './features.ts';
export type { LayoutLimits } from './limits.ts';
export { useLayout } from './media.ts';
export { appRoutes, createAppRouter } from './router.tsx';
export { type Services, useApi, useServices } from './services.tsx';
export { prepareApp, SETTINGS_KEY } from './settings.ts';
export { useAppStore } from './store.ts';
