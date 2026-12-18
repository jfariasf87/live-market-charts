// Unit tests for the PWA service worker push and notification-click handlers as plain functions,
// plus Web Push subscription client helpers (W-12).
import { describe, expect, it } from 'vitest';
import { ApiClient } from '../api/client.ts';
import {
  handleNotificationClick,
  handlePush,
  parsePushPayload,
  type SwClients,
  type SwShowNotificationOptions,
  type SwWindowClient,
  sanitizeNotificationUrl,
} from './handlers.ts';
import {
  enableWebPush,
  getPushSupport,
  type PushEnvironment,
  urlBase64ToUint8Array,
} from './push.ts';

const VALID_VAPID_KEY = 'B'.repeat(87);
const VALID_P256DH = 'C'.repeat(87);
const VALID_AUTH = 'D'.repeat(22);

describe('service worker push and click handlers', () => {
  it('parses structured push payloads and falls back safely on malformed input', () => {
    expect(
      parsePushPayload(
        JSON.stringify({
          title: 'BTC price alert',
          body: 'Reached $70,000.00',
          tag: 'evt-1',
          data: { url: '/chart?source=binance&symbol=BTCUSDT' },
        }),
      ),
    ).toEqual({
      title: 'BTC price alert',
      body: 'Reached $70,000.00',
      tag: 'evt-1',
      url: '/chart?source=binance&symbol=BTCUSDT',
    });

    expect(parsePushPayload('plain text alert')).toEqual({
      title: 'Live Market Charts',
      body: 'plain text alert',
      url: '/alerts',
    });

    expect(parsePushPayload(null)).toEqual({
      title: 'Live Market Charts',
      body: 'Alert triggered',
      url: '/alerts',
    });
  });

  it('sanitizes notification target URLs to same-origin paths only', () => {
    expect(sanitizeNotificationUrl('/chart?source=binance&symbol=BTCUSDT')).toBe(
      '/chart?source=binance&symbol=BTCUSDT',
    );
    expect(sanitizeNotificationUrl('https://evil.example/phish')).toBe('/alerts');
    expect(sanitizeNotificationUrl('//evil.example/phish')).toBe('/alerts');
    expect(sanitizeNotificationUrl('/\\evil.example/phish')).toBe('/alerts');
    expect(sanitizeNotificationUrl('/\t/evil.example/phish')).toBe('/alerts');
    expect(sanitizeNotificationUrl(' /alerts#events ')).toBe('/alerts#events');
    expect(sanitizeNotificationUrl(undefined)).toBe('/alerts');
  });

  it('handlePush shows a notification with the alert title, body, tag, and chart URL', async () => {
    const shown: { readonly title: string; readonly options: SwShowNotificationOptions }[] = [];
    await handlePush(
      {
        data: {
          text: () =>
            JSON.stringify({
              title: 'RSI Cross · BTCUSDT · 1h',
              body: 'RSI crossed 70',
              tag: 'evt-pine-1',
              data: { url: '/chart?source=binance&symbol=BTCUSDT&timeframe=1h' },
            }),
        },
      },
      {
        async showNotification(title, options) {
          shown.push({ title, options });
        },
      },
    );

    expect(shown).toEqual([
      {
        title: 'RSI Cross · BTCUSDT · 1h',
        options: {
          body: 'RSI crossed 70',
          icon: '/icons/icon-192.svg',
          badge: '/icons/icon-192.svg',
          tag: 'evt-pine-1',
          data: { url: '/chart?source=binance&symbol=BTCUSDT&timeframe=1h' },
        },
      },
    ]);
  });

  it('handleNotificationClick focuses and navigates an existing app window to the alert chart', async () => {
    let closed = false;
    const navigated: string[] = [];
    let focused = false;
    const opened: string[] = [];

    const existingClient: SwWindowClient = {
      url: 'https://dash.local/alerts',
      async navigate(url) {
        navigated.push(url);
        return existingClient;
      },
      async focus() {
        focused = true;
        return existingClient;
      },
    };
    const clients: SwClients = {
      async matchAll() {
        return [existingClient];
      },
      async openWindow(url) {
        opened.push(url);
        return null;
      },
    };

    await handleNotificationClick(
      {
        notification: {
          data: { url: '/chart?source=binance&symbol=BTCUSDT' },
          close() {
            closed = true;
          },
        },
      },
      clients,
      'https://dash.local',
    );

    expect(closed).toBe(true);
    expect(navigated).toEqual(['https://dash.local/chart?source=binance&symbol=BTCUSDT']);
    expect(focused).toBe(true);
    expect(opened).toEqual([]);
  });

  it('handleNotificationClick opens a new window when no app window is open', async () => {
    let closed = false;
    const opened: string[] = [];
    const clients: SwClients = {
      async matchAll() {
        return [];
      },
      async openWindow(url) {
        opened.push(url);
        return null;
      },
    };

    await handleNotificationClick(
      {
        notification: {
          data: { url: '/chart?source=coinbase&symbol=ETH-USD&timeframe=4h' },
          close() {
            closed = true;
          },
        },
      },
      clients,
      'https://dash.local',
    );

    expect(closed).toBe(true);
    expect(opened).toEqual([
      'https://dash.local/chart?source=coinbase&symbol=ETH-USD&timeframe=4h',
    ]);
  });
});

describe('Web Push client helpers', () => {
  it('decodes base64url VAPID public keys to raw bytes', () => {
    const bytes = urlBase64ToUint8Array('AQID_-8');
    expect([...bytes]).toEqual([1, 2, 3, 255, 239]);
  });

  it('reports plain messages for insecure contexts and unsupported browsers', () => {
    expect(
      getPushSupport({
        isSecureContext: false,
        hasPushManager: true,
      }),
    ).toMatchObject({
      supported: false,
      reason: 'insecure_context',
    });

    expect(
      getPushSupport({
        isSecureContext: true,
        hasPushManager: false,
      }),
    ).toMatchObject({
      supported: false,
      reason: 'unsupported',
    });
  });

  it('subscribes with the server VAPID key and handles refused permission', async () => {
    const subscribedKeys: Uint8Array[] = [];
    const postedBodies: unknown[] = [];

    const api = new ApiClient({
      fetch: async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname === '/api/push/vapid-key') {
          return new Response(JSON.stringify({ publicKey: VALID_VAPID_KEY }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.pathname === '/api/push/devices' && init?.method === 'POST') {
          postedBodies.push(JSON.parse(String(init.body)));
          return new Response(
            JSON.stringify({
              id: 'dev-1',
              name: 'My Laptop',
              service: 'push.example.com',
              createdAt: 1000,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      },
    });

    const grantedEnv: PushEnvironment = {
      isSecureContext: true,
      hasPushManager: true,
      notification: {
        permission: 'default',
        async requestPermission() {
          return 'granted';
        },
      },
      serviceWorker: {
        async register() {
          return {};
        },
        ready: Promise.resolve({
          pushManager: {
            async getSubscription() {
              return null;
            },
            async subscribe(options) {
              subscribedKeys.push(options.applicationServerKey);
              return {
                toJSON: () => ({
                  endpoint: 'https://push.example.com/sub/1',
                  keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
                }),
                async unsubscribe() {
                  return true;
                },
              };
            },
          },
        }),
      },
    };

    const okResult = await enableWebPush(api, { name: 'My Laptop', env: grantedEnv });
    expect(okResult).toEqual({
      ok: true,
      device: {
        id: 'dev-1',
        name: 'My Laptop',
        service: 'push.example.com',
        createdAt: 1000,
      },
    });
    expect(subscribedKeys).toHaveLength(1);
    expect(subscribedKeys[0]?.byteLength).toBe(urlBase64ToUint8Array(VALID_VAPID_KEY).byteLength);
    expect(postedBodies).toEqual([
      {
        name: 'My Laptop',
        subscription: {
          endpoint: 'https://push.example.com/sub/1',
          keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
        },
      },
    ]);

    const deniedEnv: PushEnvironment = {
      ...grantedEnv,
      notification: {
        permission: 'default',
        async requestPermission() {
          return 'denied';
        },
      },
    };
    const deniedResult = await enableWebPush(api, { env: deniedEnv });
    expect(deniedResult.ok).toBe(false);
    if (!deniedResult.ok) {
      expect(deniedResult.error.kind).toBe('permission_denied');
      expect(deniedResult.error.message).toContain('blocked');
    }
  });
});
