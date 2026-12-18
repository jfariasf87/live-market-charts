// PWA service worker (W-12): precaches the app shell via Workbox (never caching `/api/*`),
// shows notifications for Web Push messages, and opens the alert's chart on tap.
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  type PrecacheEntry,
  precacheAndRoute,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import {
  handleNotificationClick,
  handlePush,
  type SwClients,
  type SwNotificationClickEvent,
  type SwPushEvent,
  type SwRegistration,
} from './handlers.ts';
import { isCatalogChunk } from './precache.ts';

interface SwWaitUntilEvent {
  waitUntil(promise: Promise<unknown>): void;
}

interface SwMessageEvent {
  readonly data?: unknown;
}

interface SwScope {
  readonly __WB_MANIFEST: (PrecacheEntry | string)[];
  readonly registration: SwRegistration;
  readonly clients: SwClients;
  readonly location: { readonly origin: string };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'push', listener: (event: SwPushEvent & SwWaitUntilEvent) => void): void;
  addEventListener(
    type: 'notificationclick',
    listener: (event: SwNotificationClickEvent & SwWaitUntilEvent) => void,
  ): void;
  addEventListener(type: 'message', listener: (event: SwMessageEvent) => void): void;
}

declare const self: SwScope;

cleanupOutdatedCaches();
// A language's catalog is requested by the app when it selects that language.
precacheAndRoute(
  self.__WB_MANIFEST.filter(
    (entry) => !isCatalogChunk(typeof entry === 'string' ? entry : entry.url),
  ),
);

// Serve the cached SPA shell for app navigations, while leaving `/api/*` untouched.
const navigationHandler = createHandlerBoundToURL('/index.html');
registerRoute(new NavigationRoute(navigationHandler, { denylist: [/^\/api\//] }));

self.addEventListener('push', (event) => {
  event.waitUntil(handlePush(event, self.registration));
});

self.addEventListener('notificationclick', (event) => {
  event.waitUntil(handleNotificationClick(event, self.clients, self.location.origin));
});

self.addEventListener('message', (event) => {
  if (
    typeof event.data === 'object' &&
    event.data !== null &&
    (event.data as { readonly type?: unknown }).type === 'SKIP_WAITING'
  ) {
    void self.skipWaiting();
  }
});
