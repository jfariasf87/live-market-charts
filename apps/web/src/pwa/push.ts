// Browser Web Push client and service worker registration (W-12).
// Every failure returns a typed `PushError` with a `kind` and a plain message written for the user.
import {
  type PushDevice,
  PushSubscriptionJson,
  type PushSubscriptionJson as PushSubscriptionPayload,
} from '@md/protocol/push';
import { API_ROUTES } from '@md/protocol/rest';
import { Workbox } from 'workbox-window';
import { type ApiClient, ApiFailure } from '../api/client.ts';
import { describeError, en, type Messages } from '../i18n/index.ts';
import { browserUpdatingPage, keepAppCurrent } from './update.ts';

export type PushErrorKind =
  | 'insecure_context'
  | 'unsupported'
  | 'permission_denied'
  | 'permission_dismissed'
  | 'service_worker_unavailable'
  | 'subscription_failed'
  | 'api_failed';

export interface PushError {
  readonly kind: PushErrorKind;
  readonly message: string;
}

export type PushSupportState =
  | { readonly supported: true; readonly permission: NotificationPermission }
  | {
      readonly supported: false;
      readonly reason: 'insecure_context' | 'unsupported';
      readonly message: string;
    };

export type PushEnableResult =
  | { readonly ok: true; readonly device: PushDevice }
  | { readonly ok: false; readonly error: PushError };

export interface PushSubscriptionLike {
  toJSON(): {
    readonly endpoint?: string;
    readonly expirationTime?: number | null;
    readonly keys?: { readonly p256dh?: string; readonly auth?: string };
  };
  unsubscribe(): Promise<boolean>;
}

export interface PushManagerLike {
  getSubscription(): Promise<PushSubscriptionLike | null>;
  subscribe(options: {
    readonly userVisibleOnly: true;
    readonly applicationServerKey: Uint8Array<ArrayBuffer>;
  }): Promise<PushSubscriptionLike>;
}

export interface ServiceWorkerRegistrationLike {
  readonly pushManager?: PushManagerLike;
}

export interface PushEnvironment {
  readonly isSecureContext: boolean;
  readonly hasPushManager: boolean;
  readonly notification?: {
    readonly permission: NotificationPermission;
    requestPermission(): Promise<NotificationPermission>;
  };
  readonly serviceWorker?: {
    register(url: string, options?: RegistrationOptions): Promise<ServiceWorkerRegistrationLike>;
    readonly ready: Promise<ServiceWorkerRegistrationLike>;
  };
}

/** Reads browser globals as a `PushEnvironment`. */
export function browserPushEnvironment(): PushEnvironment {
  const hasSw = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  const hasNotification = typeof globalThis.Notification !== 'undefined';
  const hasPush = typeof globalThis.PushManager !== 'undefined';
  return {
    isSecureContext: globalThis.isSecureContext === true,
    hasPushManager: hasPush,
    ...(hasNotification
      ? {
          notification: {
            get permission() {
              return globalThis.Notification.permission;
            },
            requestPermission: () => globalThis.Notification.requestPermission(),
          },
        }
      : {}),
    ...(hasSw && navigator.serviceWorker !== undefined
      ? {
          serviceWorker: {
            register: (url, options) => navigator.serviceWorker.register(url, options),
            get ready() {
              return navigator.serviceWorker.ready;
            },
          },
        }
      : {}),
  };
}

/** Converts an unpadded base64url VAPID public key to the raw bytes `PushManager.subscribe` expects. */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = base64Url + '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = padded.replace(/-/g, '+').replace(/_/g, '/');
  const binary = globalThis.atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Reports whether this browser and context can subscribe to Web Push, and why not when it cannot. */
export function getPushSupport(
  env: PushEnvironment = browserPushEnvironment(),
  messages: Messages = en,
): PushSupportState {
  if (!env.isSecureContext) {
    return {
      supported: false,
      reason: 'insecure_context',
      message: messages.pwa.insecureContext,
    };
  }
  if (!env.hasPushManager || env.notification === undefined || env.serviceWorker === undefined) {
    return {
      supported: false,
      reason: 'unsupported',
      message: messages.pwa.unsupported,
    };
  }
  return {
    supported: true,
    permission: env.notification.permission,
  };
}

/** Registers the PWA service worker in production browsers (no-op when unsupported or insecure). */
export async function registerAppServiceWorker(
  env: PushEnvironment = browserPushEnvironment(),
): Promise<ServiceWorkerRegistrationLike | null> {
  if (!env.isSecureContext || env.serviceWorker === undefined) return null;
  try {
    if (env === undefined && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const wb = new Workbox('/sw.js', { scope: '/' });
      const registration = await wb.register();
      return registration ?? null;
    }
    return await env.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    return null;
  }
}

/** Registers the Workbox service worker at `/sw.js` during app mount. */
export function startServiceWorkerRegistration(): void {
  if (
    typeof window === 'undefined' ||
    !globalThis.isSecureContext ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    navigator.serviceWorker === undefined
  ) {
    return;
  }
  try {
    const wb = new Workbox('/sw.js', { scope: '/' });
    keepAppCurrent(wb, browserUpdatingPage());
    void wb.register().catch(() => {
      // Dev servers or private browsing may refuse service worker registration; push reports it cleanly.
    });
  } catch {
    // Ignore unsupported environments.
  }
}

function toSubscriptionPayload(sub: PushSubscriptionLike): PushSubscriptionPayload | null {
  const parsed = PushSubscriptionJson.safeParse(sub.toJSON());
  return parsed.success ? parsed.data : null;
}

/**
 * Enables Web Push on this device: asks for permission, fetches the server's VAPID public key,
 * subscribes through the service worker's `PushManager`, and registers the device on the server.
 */
export async function enableWebPush(
  api: ApiClient,
  options?: {
    readonly name?: string;
    readonly env?: PushEnvironment;
    readonly messages?: Messages;
  },
): Promise<PushEnableResult> {
  const messages = options?.messages ?? en;
  const env = options?.env ?? browserPushEnvironment();
  const support = getPushSupport(env, messages);
  if (!support.supported) {
    return {
      ok: false,
      error: { kind: support.reason, message: support.message },
    };
  }

  let permission: NotificationPermission = env.notification?.permission ?? 'default';
  if (permission === 'default') {
    permission = (await env.notification?.requestPermission()) ?? 'denied';
  }
  if (permission === 'denied') {
    return {
      ok: false,
      error: {
        kind: 'permission_denied',
        message: messages.pwa.permissionDenied,
      },
    };
  }
  if (permission !== 'granted') {
    return {
      ok: false,
      error: {
        kind: 'permission_dismissed',
        message: messages.pwa.permissionDismissed,
      },
    };
  }

  let publicKey: string;
  try {
    const response = await api.call(API_ROUTES.push.vapidKey, {});
    publicKey = response.publicKey;
  } catch (error) {
    return {
      ok: false,
      error: {
        kind: 'api_failed',
        message:
          error instanceof ApiFailure ? describeError(error, messages) : messages.pwa.vapidFailed,
      },
    };
  }

  let registration: ServiceWorkerRegistrationLike;
  try {
    const sw = env.serviceWorker;
    if (sw === undefined) {
      throw new Error('Service worker unavailable');
    }
    await sw.register('/sw.js', { scope: '/' }).catch(() => undefined);
    registration = await sw.ready;
  } catch {
    return {
      ok: false,
      error: {
        kind: 'service_worker_unavailable',
        message: messages.pwa.swUnavailable,
      },
    };
  }

  const pushManager = registration.pushManager;
  if (pushManager === undefined) {
    return {
      ok: false,
      error: {
        kind: 'unsupported',
        message: messages.pwa.pushManagerUnsupported,
      },
    };
  }

  let subscription: PushSubscriptionLike;
  try {
    const existing = await pushManager.getSubscription();
    subscription =
      existing ??
      (await pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      }));
  } catch {
    return {
      ok: false,
      error: {
        kind: 'subscription_failed',
        message: messages.pwa.subscriptionFailed,
      },
    };
  }

  const payload = toSubscriptionPayload(subscription);
  if (payload === null) {
    return {
      ok: false,
      error: {
        kind: 'subscription_failed',
        message: messages.pwa.subscriptionIncomplete,
      },
    };
  }

  try {
    const device = await api.call(API_ROUTES.push.register, {
      body: {
        subscription: payload,
        ...(options?.name === undefined || options.name.trim().length === 0
          ? {}
          : { name: options.name.trim() }),
      },
    });
    return { ok: true, device };
  } catch (error) {
    return {
      ok: false,
      error: {
        kind: 'api_failed',
        message:
          error instanceof ApiFailure
            ? describeError(error, messages)
            : messages.pwa.registerFailed,
      },
    };
  }
}

/** Unsubscribes the current browser's local push subscription, if one exists. */
export async function unsubscribeBrowserPush(
  env: PushEnvironment = browserPushEnvironment(),
): Promise<boolean> {
  if (!env.isSecureContext || env.serviceWorker === undefined) return false;
  try {
    const registration = await env.serviceWorker.ready;
    const subscription = await registration.pushManager?.getSubscription();
    if (subscription === null || subscription === undefined) return false;
    return await subscription.unsubscribe();
  } catch {
    return false;
  }
}
