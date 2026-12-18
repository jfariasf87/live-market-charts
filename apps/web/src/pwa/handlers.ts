// Pure service worker event handlers for Web Push and notification clicks (W-12).
// Kept free of `ServiceWorkerGlobalScope` globals so they typecheck under the web tsconfig
// and can be tested directly as plain functions.
import { en, type Messages } from '../i18n/en.ts';

export interface ParsedPushPayload {
  readonly title: string;
  readonly body: string;
  readonly tag?: string;
  /** Safe same-origin path (e.g. `/chart?source=binance&symbol=BTCUSDT`). */
  readonly url: string;
}

export interface SwNotificationData {
  readonly url?: string;
}

export interface SwShowNotificationOptions {
  readonly body: string;
  readonly icon: string;
  readonly badge: string;
  readonly tag?: string;
  readonly data: SwNotificationData;
}

export interface SwRegistration {
  showNotification(title: string, options: SwShowNotificationOptions): Promise<void>;
}

export interface SwPushData {
  text(): string;
}

export interface SwPushEvent {
  readonly data: SwPushData | null;
}

export interface SwWindowClient {
  readonly url: string;
  focus(): Promise<SwWindowClient | undefined>;
  navigate?(url: string): Promise<SwWindowClient | null>;
}

export interface SwClients {
  matchAll(options: {
    readonly type: 'window';
    readonly includeUncontrolled?: boolean;
  }): Promise<readonly SwWindowClient[]>;
  openWindow(url: string): Promise<SwWindowClient | null>;
}

export interface SwNotificationLike {
  readonly data?: unknown;
  close(): void;
}

export interface SwNotificationClickEvent {
  readonly notification: SwNotificationLike;
}

const DEFAULT_URL = '/alerts';
const NOTIFICATION_ICON = '/icons/icon-192.svg';

/** An origin no real page has, to resolve a path against and see whether it stays there. */
const PROBE_ORIGIN = 'https://app.invalid';

/**
 * Keeps only same-origin paths so a notification click can never navigate off-origin. The URL
 * parser decides, as the browser will: it reads `/\evil` and `/<tab>/evil` as `//evil`.
 */
export function sanitizeNotificationUrl(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_URL;
  const trimmed = value.trim();
  if (!trimmed.startsWith('/')) return DEFAULT_URL;
  let url: URL;
  try {
    url = new URL(trimmed, PROBE_ORIGIN);
  } catch {
    return DEFAULT_URL;
  }
  if (url.origin !== PROBE_ORIGIN) return DEFAULT_URL;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Parses a Web Push message body into notification title, body, tag and safe in-app target path. */
export function parsePushPayload(
  raw: string | null | undefined,
  messages: Messages = en,
): ParsedPushPayload {
  const defaultTitle = messages.common.appName;
  const defaultBody = messages.pwa.defaultNotificationBody;
  if (raw === null || raw === undefined || raw.trim().length === 0) {
    return { title: defaultTitle, body: defaultBody, url: DEFAULT_URL };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return { title: defaultTitle, body: raw, url: DEFAULT_URL };
    }
    const obj = parsed as Record<string, unknown>;
    const title =
      typeof obj.title === 'string' && obj.title.trim().length > 0 ? obj.title : defaultTitle;
    const body =
      typeof obj.body === 'string' && obj.body.trim().length > 0 ? obj.body : defaultBody;
    const tag = typeof obj.tag === 'string' && obj.tag.length > 0 ? obj.tag : undefined;
    const data =
      typeof obj.data === 'object' && obj.data !== null
        ? (obj.data as Record<string, unknown>)
        : undefined;
    const url = sanitizeNotificationUrl(data?.url ?? obj.url);
    return {
      title,
      body,
      ...(tag === undefined ? {} : { tag }),
      url,
    };
  } catch {
    return { title: defaultTitle, body: raw, url: DEFAULT_URL };
  }
}

/** Displays a browser notification for an incoming Web Push event. */
export async function handlePush(
  event: SwPushEvent,
  registration: SwRegistration,
  messages: Messages = en,
): Promise<void> {
  const raw = event.data === null ? null : event.data.text();
  const payload = parsePushPayload(raw, messages);
  await registration.showNotification(payload.title, {
    body: payload.body,
    icon: NOTIFICATION_ICON,
    badge: NOTIFICATION_ICON,
    ...(payload.tag === undefined ? {} : { tag: payload.tag }),
    data: { url: payload.url },
  });
}

/** Closes the tapped notification and focuses or opens the alert's chart in the app. */
export async function handleNotificationClick(
  event: SwNotificationClickEvent,
  clients: SwClients,
  origin: string,
): Promise<void> {
  event.notification.close();
  const rawData = event.notification.data;
  const rawUrl =
    typeof rawData === 'object' && rawData !== null
      ? (rawData as Record<string, unknown>).url
      : undefined;
  const safePath = sanitizeNotificationUrl(rawUrl);
  const targetUrl = new URL(safePath, origin).href;

  const list = await clients.matchAll({ type: 'window', includeUncontrolled: true });
  const sameOrigin = list.find((client) => {
    try {
      return new URL(client.url).origin === origin;
    } catch {
      return false;
    }
  });

  if (sameOrigin !== undefined) {
    if (sameOrigin.url !== targetUrl && typeof sameOrigin.navigate === 'function') {
      await sameOrigin.navigate(targetUrl);
    }
    await sameOrigin.focus();
    return;
  }

  await clients.openWindow(targetUrl);
}
