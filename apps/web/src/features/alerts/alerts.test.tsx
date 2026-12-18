// Tests for the Alerts feature (W-08) and Web Push UI (W-12) over the shell's FakeServer:
// creating, editing, pausing, resuming and deleting price and Pine alerts; picking a library
// script and configuring its inputs; managing and testing webhook endpoints; viewing alert
// events; enabling Web Push with the server's VAPID key and handling permission refusal; the
// navigation entry; and creating a price alert from the chart.
import type { AlertEvent, PineAlert, PriceAlert } from '@md/protocol/alert';
import type { CompileResult, Script } from '@md/protocol/pine';
import type { PushDevice, PushTestResult } from '@md/protocol/push';
import type { WebhookDelivery, WebhookEndpoint } from '@md/protocol/webhook';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  button,
  byLabel,
  byText,
  cleanup,
  click,
  FakeServer,
  FakeWebSocket,
  hasText,
  problemOf,
  renderApp,
  settle,
  submit,
  type,
  viewport,
} from '../../app/testing.tsx';
import type { PushEnvironment } from '../../pwa/push.ts';
import { feature as aboutFeature } from '../about/feature.tsx';
import { bars, pageOf, renderChart } from '../chart/testing.tsx';
import type { AlertsSeams } from './api.ts';
import { alertsFeature } from './feature.tsx';
import { useAlertUiStore } from './store.ts';

const VALID_VAPID_KEY = 'A'.repeat(87);
const VALID_P256DH = 'B'.repeat(87);
const VALID_AUTH = 'C'.repeat(22);

function json(status: number, body: unknown, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': contentType },
  });
}

/** FakeServer extended with price alerts, Pine alerts, events, scripts, webhooks and push routes. */
class AlertsServer extends FakeServer {
  priceAlerts: PriceAlert[] = [];
  pineAlerts: PineAlert[] = [];
  events: AlertEvent[] = [];
  unseenCount = 0;
  lastSeenAt: number | undefined;
  scripts: Script[] = [];
  webhooks: WebhookEndpoint[] = [];
  devices: PushDevice[] = [];
  vapidPublicKey = VALID_VAPID_KEY;
  testWebhookStatus = 200;
  testPushOutcome: PushTestResult = { outcome: 'delivered' };

  #seq = 1;
  readonly #shell: typeof fetch = (this as FakeServer).fetch;

  constructor() {
    super();
    this.password = 'test-passphrase';
    this.signedIn = true;
  }

  #nextId(prefix: string): string {
    const id = `${prefix}-${this.#seq}`;
    this.#seq += 1;
    return id;
  }

  override readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const path = url.pathname;
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};

    if (
      !path.startsWith('/api/alerts') &&
      !path.startsWith('/api/webhooks') &&
      !path.startsWith('/api/push') &&
      !path.startsWith('/api/scripts')
    ) {
      return this.#shell(input, init);
    }

    this.calls.push(`${method} ${path}`);
    if (this.offline) throw new TypeError('Failed to fetch');

    // Price alerts
    if (method === 'GET' && path === '/api/alerts/price') {
      return json(200, { alerts: this.priceAlerts });
    }
    if (method === 'POST' && path === '/api/alerts/price') {
      const created: PriceAlert = {
        id: this.#nextId('pa'),
        revision: 0,
        ...(body as Omit<
          PriceAlert,
          'id' | 'revision' | 'state' | 'armed' | 'createdAt' | 'updatedAt'
        >),
        state: 'active',
        armed: true,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      };
      this.priceAlerts.push(created);
      return json(200, created);
    }
    const priceMatch = /^\/api\/alerts\/price\/([^/]+)$/.exec(path);
    if (priceMatch !== null) {
      const id = decodeURIComponent(priceMatch[1] ?? '');
      const index = this.priceAlerts.findIndex((a) => a.id === id);
      if (index === -1) return json(404, problemOf('not_found'), 'application/problem+json');
      const current = this.priceAlerts[index];
      if (current === undefined) {
        return json(404, problemOf('not_found'), 'application/problem+json');
      }
      if (method === 'PUT') {
        const { revision: _rev, ...rest } = body;
        const updated: PriceAlert = {
          ...current,
          ...(rest as Partial<PriceAlert>),
          revision: current.revision + 1,
          updatedAt: current.updatedAt + 1000,
        };
        this.priceAlerts[index] = updated;
        return json(200, updated);
      }
      if (method === 'DELETE') {
        this.priceAlerts.splice(index, 1);
        return new Response(null, { status: 204 });
      }
    }
    const priceStateMatch = /^\/api\/alerts\/price\/([^/]+)\/state$/.exec(path);
    if (method === 'POST' && priceStateMatch !== null) {
      const id = decodeURIComponent(priceStateMatch[1] ?? '');
      const index = this.priceAlerts.findIndex((a) => a.id === id);
      if (index === -1) return json(404, problemOf('not_found'), 'application/problem+json');
      const current = this.priceAlerts[index];
      if (current === undefined) {
        return json(404, problemOf('not_found'), 'application/problem+json');
      }
      const updated: PriceAlert = {
        ...current,
        state: body.state as 'active' | 'paused',
        revision: current.revision + 1,
        updatedAt: current.updatedAt + 1000,
      };
      this.priceAlerts[index] = updated;
      return json(200, updated);
    }

    // Pine alerts
    if (method === 'GET' && path === '/api/alerts/pine') {
      return json(200, { alerts: this.pineAlerts });
    }
    if (method === 'POST' && path === '/api/alerts/pine') {
      const created: PineAlert = {
        id: this.#nextId('pine'),
        revision: 0,
        ...(body as Omit<PineAlert, 'id' | 'revision' | 'state' | 'createdAt' | 'updatedAt'>),
        state: 'active',
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      };
      this.pineAlerts.push(created);
      return json(200, created);
    }
    const pineMatch = /^\/api\/alerts\/pine\/([^/]+)$/.exec(path);
    if (pineMatch !== null) {
      const id = decodeURIComponent(pineMatch[1] ?? '');
      const index = this.pineAlerts.findIndex((a) => a.id === id);
      if (index === -1) return json(404, problemOf('not_found'), 'application/problem+json');
      const current = this.pineAlerts[index];
      if (current === undefined) {
        return json(404, problemOf('not_found'), 'application/problem+json');
      }
      if (method === 'PUT') {
        const { revision: _rev, ...rest } = body;
        const updated: PineAlert = {
          ...current,
          ...(rest as Partial<PineAlert>),
          revision: current.revision + 1,
          updatedAt: current.updatedAt + 1000,
        };
        this.pineAlerts[index] = updated;
        return json(200, updated);
      }
      if (method === 'DELETE') {
        this.pineAlerts.splice(index, 1);
        return new Response(null, { status: 204 });
      }
    }
    const pineStateMatch = /^\/api\/alerts\/pine\/([^/]+)\/state$/.exec(path);
    if (method === 'POST' && pineStateMatch !== null) {
      const id = decodeURIComponent(pineStateMatch[1] ?? '');
      const index = this.pineAlerts.findIndex((a) => a.id === id);
      if (index === -1) return json(404, problemOf('not_found'), 'application/problem+json');
      const current = this.pineAlerts[index];
      if (current === undefined) {
        return json(404, problemOf('not_found'), 'application/problem+json');
      }
      const updated: PineAlert = {
        ...current,
        state: body.state as 'active' | 'paused',
        revision: current.revision + 1,
        updatedAt: current.updatedAt + 1000,
      };
      this.pineAlerts[index] = updated;
      return json(200, updated);
    }

    // Events
    if (method === 'GET' && path === '/api/alerts/events') {
      const kind = url.searchParams.get('kind');
      const items = kind === null ? this.events : this.events.filter((e) => e.kind === kind);
      return json(200, {
        items,
        unseenCount: this.unseenCount,
        ...(this.lastSeenAt === undefined ? {} : { lastSeenAt: this.lastSeenAt }),
      });
    }
    if (method === 'POST' && path === '/api/alerts/events/seen') {
      this.unseenCount = 0;
      this.lastSeenAt = Number(body.through);
      return json(200, { unseenCount: 0, lastSeenAt: this.lastSeenAt });
    }
    if (method === 'DELETE' && path === '/api/alerts/events') {
      this.events = [];
      this.unseenCount = 0;
      return new Response(null, { status: 204 });
    }

    // Scripts
    if (method === 'GET' && path === '/api/scripts') {
      return json(200, {
        scripts: this.scripts.map(({ source: _src, ...summary }) => summary),
      });
    }
    const scriptMatch = /^\/api\/scripts\/([^/]+)$/.exec(path);
    if (method === 'GET' && scriptMatch !== null) {
      const id = decodeURIComponent(scriptMatch[1] ?? '');
      const found = this.scripts.find((s) => s.id === id);
      return found === undefined
        ? json(404, problemOf('not_found'), 'application/problem+json')
        : json(200, found);
    }

    // Webhooks
    if (method === 'GET' && path === '/api/webhooks') {
      return json(200, { endpoints: this.webhooks });
    }
    if (method === 'POST' && path === '/api/webhooks') {
      const { secret, ...rest } = body;
      const created: WebhookEndpoint = {
        id: this.#nextId('wh'),
        revision: 0,
        ...(rest as Omit<
          WebhookEndpoint,
          'id' | 'revision' | 'secret' | 'createdAt' | 'updatedAt'
        >),
        secret: { isSet: typeof secret === 'string' && secret.length > 0 },
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      };
      this.webhooks.push(created);
      return json(200, created);
    }
    const whTestMatch = /^\/api\/webhooks\/([^/]+)\/test$/.exec(path);
    if (method === 'POST' && whTestMatch !== null) {
      const id = decodeURIComponent(whTestMatch[1] ?? '');
      const delivery: WebhookDelivery = {
        id: this.#nextId('del'),
        endpointId: id,
        source: 'test',
        at: 1_700_000_000_000,
        durationMs: 42,
        state: 'delivered',
        statusCode: this.testWebhookStatus,
      };
      return json(200, delivery);
    }
    const whMatch = /^\/api\/webhooks\/([^/]+)$/.exec(path);
    if (whMatch !== null) {
      const id = decodeURIComponent(whMatch[1] ?? '');
      const index = this.webhooks.findIndex((w) => w.id === id);
      if (index === -1) return json(404, problemOf('not_found'), 'application/problem+json');
      if (method === 'DELETE') {
        this.webhooks.splice(index, 1);
        return new Response(null, { status: 204 });
      }
    }

    // Push
    if (method === 'GET' && path === '/api/push/vapid-key') {
      return json(200, { publicKey: this.vapidPublicKey });
    }
    if (method === 'GET' && path === '/api/push/devices') {
      return json(200, { devices: this.devices });
    }
    if (method === 'POST' && path === '/api/push/devices') {
      const sub = body.subscription as { endpoint: string };
      const device: PushDevice = {
        id: this.#nextId('dev'),
        name: typeof body.name === 'string' ? body.name : 'Browser',
        service: new URL(sub.endpoint).hostname,
        createdAt: 1_700_000_000_000,
      };
      this.devices.push(device);
      return json(200, device);
    }
    const pushTestMatch = /^\/api\/push\/devices\/([^/]+)\/test$/.exec(path);
    if (method === 'POST' && pushTestMatch !== null) {
      return json(200, this.testPushOutcome);
    }
    const pushRemoveMatch = /^\/api\/push\/devices\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && pushRemoveMatch !== null) {
      const id = decodeURIComponent(pushRemoveMatch[1] ?? '');
      this.devices = this.devices.filter((d) => d.id !== id);
      return new Response(null, { status: 204 });
    }

    return json(404, problemOf('not_found'), 'application/problem+json');
  };
}

async function until(predicate: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Timed out waiting for page.');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  await settle();
}

async function renderAlerts(server: AlertsServer, seams?: AlertsSeams, path = '/alerts') {
  const app = renderApp({
    server,
    path,
    features: [alertsFeature(seams)],
  });
  await until(() => hasText('Alerts') && document.querySelector('h1') !== null);
  return app;
}

function selectByLabel(label: string): HTMLSelectElement {
  const el = [...document.querySelectorAll('label')].find(
    (each) => each.textContent?.trim() === label,
  );
  const target = el?.htmlFor ? document.getElementById(el.htmlFor) : null;
  if (!(target instanceof HTMLSelectElement)) {
    throw new Error(`No select labelled ${label}.`);
  }
  return target;
}

async function chooseSelect(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  useAlertUiStore.setState({ composer: null, banners: [] });
});

afterEach(cleanup);

describe('Alerts UI and navigation', () => {
  it('shows the Alerts navigation entry and navigates to /alerts', async () => {
    const server = new AlertsServer();
    renderApp({ server, path: '/about', features: [aboutFeature, alertsFeature()] });
    await until(() => document.querySelector('nav a') !== null);

    const navLink = [...document.querySelectorAll('nav a')].find(
      (link) => link.textContent?.trim() === 'Alerts',
    );
    expect(navLink).toBeDefined();
    await click(navLink as HTMLElement);
    await until(() => document.querySelector('h1')?.textContent?.trim() === 'Alerts');
    expect(hasText('Price alerts')).toBe(true);
    expect(hasText('Pine alerts')).toBe(true);
  });

  it('creates, edits, pauses, resumes, and deletes a price alert', async () => {
    const server = new AlertsServer();
    await renderAlerts(server);

    // Create
    await click(button('New price alert'));
    await settle();
    await type(byLabel('Market symbol'), 'ETHUSDT');
    await type(byLabel('Target price ($)'), '3500');
    await type(byLabel('Note'), 'Breakout');
    await submit(byLabel('Target price ($)'));
    await settle();

    expect(server.priceAlerts).toHaveLength(1);
    expect(server.priceAlerts[0]).toMatchObject({
      symbol: 'ETH',
      condition: { kind: 'crossing_up', level: 3500 },
      note: 'Breakout',
      state: 'active',
    });
    expect(hasText('Crosses above $3,500.00')).toBe(true);

    // Pause
    await click(button('Pause'));
    await settle();
    expect(server.priceAlerts[0]?.state).toBe('paused');
    expect(hasText('Paused')).toBe(true);

    // Resume
    await click(button('Resume'));
    await settle();
    expect(server.priceAlerts[0]?.state).toBe('active');
    expect(hasText('Active')).toBe(true);

    // Edit
    await click(button('Edit ETH alert'));
    await settle();
    await type(byLabel('Target price ($)'), '3600');
    await submit(byLabel('Target price ($)'));
    await settle();
    expect(server.priceAlerts[0]?.condition).toEqual({ kind: 'crossing_up', level: 3600 });
    expect(hasText('Crosses above $3,600.00')).toBe(true);

    // Delete (via ConfirmDialog)
    await click(button('Delete ETH alert'));
    await settle();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    await click(button('Delete', dialog as HTMLElement));
    await settle();
    expect(server.priceAlerts).toHaveLength(0);
    expect(hasText('No price alerts')).toBe(true);
  });

  it('creates a Pine alert from a library script with its inputs, then edits, pauses, resumes, and deletes it', async () => {
    const server = new AlertsServer();
    server.scripts = [
      {
        id: 'script-rsi',
        name: 'RSI Cross',
        kind: 'indicator',
        source: '//@version=6\nindicator("RSI Cross")\nlen = input.int(14, "Length")\nalert("RSI")',
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        revision: 0,
      },
    ];

    const compileScript = async (): Promise<CompileResult> => ({
      declaration: {
        scriptType: 'indicator',
        pineVersion: 6,
        title: 'RSI Cross',
        shortTitle: null,
        overlay: false,
        format: null,
        precision: null,
        maxBarsBack: null,
        maxLinesCount: null,
        maxLabelsCount: null,
        maxBoxesCount: null,
        maxPolylinesCount: null,
        behindChart: null,
        strategy: null,
      },
      diagnostics: [],
      inputs: [
        {
          id: 'in_len',
          title: 'Length',
          kind: 'int',
          control: 'standard',
          defaultValue: { kind: 'int', value: 14 },
          minValue: 1,
          maxValue: 200,
          step: 1,
          options: null,
          optionTitles: null,
          group: null,
          inline: null,
          tooltip: null,
          confirm: false,
          hasActiveCondition: false,
        },
      ],
      alertSites: [
        {
          isCondition: false,
          title: null,
          message: 'RSI',
          frequency: 'once_per_bar',
          range: {
            start: { line: 4, column: 1, offset: 60 },
            end: { line: 4, column: 12, offset: 72 },
          },
        },
      ],
    });

    await renderAlerts(server, { compileScript });

    // Create Pine alert using the library script and customizing its `Length` input.
    await click(button('New Pine alert'));
    await settle();
    await chooseSelect(selectByLabel('Library script'), 'script-rsi');
    await settle();

    expect(hasText('Length')).toBe(true);
    await click(button('Increase Length'));
    await settle();
    await type(byLabel('Note'), 'Watch RSI');
    await click(button('Create Pine alert'));
    await settle();

    expect(server.pineAlerts).toHaveLength(1);
    expect(server.pineAlerts[0]).toMatchObject({
      scriptName: 'RSI Cross',
      script: { kind: 'library', id: 'script-rsi' },
      inputs: { in_len: { kind: 'int', value: 15 } },
      note: 'Watch RSI',
      state: 'active',
    });

    // Pause and resume
    await click(button('Pause'));
    await settle();
    expect(server.pineAlerts[0]?.state).toBe('paused');
    await click(button('Resume'));
    await settle();
    expect(server.pineAlerts[0]?.state).toBe('active');

    // Edit
    await click(button('Edit RSI Cross alert'));
    await settle();
    await type(byLabel('Note'), 'Updated RSI note');
    await click(button('Save changes'));
    await settle();
    expect(server.pineAlerts[0]?.note).toBe('Updated RSI note');

    // Delete
    await click(button('Delete RSI Cross alert'));
    await settle();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    await click(button('Delete', dialog as HTMLElement));
    await settle();
    expect(server.pineAlerts).toHaveLength(0);
  });

  it('adds and tests webhook endpoints and displays the alert events log', async () => {
    const server = new AlertsServer();
    server.events = [
      {
        kind: 'price',
        id: 'evt-1',
        at: 1_700_000_000_000,
        origin: 'live',
        title: 'BTC price alert',
        message: 'BTC crossed $70,000',
        push: { state: 'delivered', attempts: 1, devices: 1 },
        webhooks: [{ endpointId: 'wh-1', state: 'delivered', statusCode: 204 }],
        alertId: 'pa-1',
        market: { source: 'binance', symbol: 'BTCUSDT' },
        symbol: 'BTC',
        condition: { kind: 'crossing_up', level: 70_000 },
        observedPrice: 70_100,
        currency: 'usd',
      },
    ];
    server.unseenCount = 1;

    await renderAlerts(server);

    // Switch to Webhooks tab, add endpoint, and run a test send.
    await click(byText('Webhooks'));
    await settle();
    await click(button('Add webhook'));
    await settle();
    await type(byLabel('Name'), 'Ops ntfy');
    await type(byLabel('Webhook URL'), 'https://ntfy.sh/alerts?token={{secret}}');
    await type(byLabel('Secret'), 'secret-xyz');
    await submit(byLabel('Name'));
    await settle();

    expect(server.webhooks).toHaveLength(1);
    expect(hasText('Ops ntfy')).toBe(true);
    expect(hasText('https://ntfy.sh/•••')).toBe(true);

    await click(button('Test'));
    await settle();
    expect(hasText('Test delivered (HTTP 200).')).toBe(true);

    // Switch to Events tab and check the recorded event.
    await click(byText('Events'));
    await settle();
    expect(hasText('BTC price alert')).toBe(true);
    expect(hasText('BTC crossed $70,000')).toBe(true);
    expect(hasText('1 unseen alert event.')).toBe(true);
    await click(button('Mark seen'));
    await settle();
    expect(server.unseenCount).toBe(0);
  });

  it('subscribes to Web Push with the server VAPID key and shows a plain message on refusal', async () => {
    const server = new AlertsServer();
    const subscribedKeys: Uint8Array[] = [];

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
                  endpoint: 'https://fcm.googleapis.com/fcm/send/token-1',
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

    const view1 = await renderAlerts(server, { pushEnv: grantedEnv });
    await click(byText('Push'));
    await settle();
    await type(byLabel('Device name (optional)'), 'Desk Browser');
    await click(button('Turn push on'));
    await settle();

    expect(subscribedKeys).toHaveLength(1);
    expect(server.devices).toHaveLength(1);
    expect(server.devices[0]?.name).toBe('Desk Browser');
    expect(hasText('Push notifications enabled for Desk Browser.')).toBe(true);
    view1.unmount();

    // Refused permission shows a clear plain message.
    const refusedEnv: PushEnvironment = {
      ...grantedEnv,
      notification: {
        permission: 'default',
        async requestPermission() {
          return 'denied';
        },
      },
    };
    await renderAlerts(server, { pushEnv: refusedEnv });
    await click(byText('Push'));
    await settle();
    await click(button('Turn push on'));
    await settle();
    expect(
      hasText(
        'Notifications are blocked for this site. Allow notifications in your browser settings, then try again.',
      ),
    ).toBe(true);
  });

  it('opens the price alert composer from the chart toolbar button and chart context menu', async () => {
    const page = await renderChart(
      '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles',
    );
    page.server.only().answer(pageOf(bars(0, 5), true));
    await settle();

    await click(button('Create price alert'));
    await settle();
    expect(useAlertUiStore.getState().composer).toEqual({
      kind: 'price',
      initialMarket: { source: 'binance', symbol: 'BTCUSDT' },
    });

    useAlertUiStore.getState().closeComposer();
    await act(async () => {
      page.engine().emit('contextMenu', {
        x: 120,
        y: 80,
        pointerType: 'mouse',
        target: { kind: 'price_axis' },
        time: null,
        price: 71_250,
      });
    });
    await settle();
    expect(hasText('Create price alert at $71,250.00')).toBe(true);
    await click(byText('Create price alert at $71,250.00'));
    await settle();
    expect(useAlertUiStore.getState().composer).toEqual({
      kind: 'price',
      initialMarket: { source: 'binance', symbol: 'BTCUSDT' },
      initialPrice: 71_250,
    });
  });

  it('the Astra review, finding 5: the press that opens the menu does not close it; the next outside one does', async () => {
    const page = await renderChart(
      '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles',
    );
    page.server.only().answer(pageOf(bars(0, 5), true));
    await settle();
    const host = document.querySelector<HTMLElement>('[role="application"]');
    if (host === null) throw new Error('No chart host.');
    // The chart opens its menu on the secondary press, from its own listener on the host. A
    // browser runs the page's microtasks after each listener, so React shows the menu, and runs
    // its effects, while the same press goes on bubbling up to the window: `act` does that here.
    const open = () =>
      act(() => {
        page.engine().emit('contextMenu', {
          x: 120,
          y: 80,
          pointerType: 'mouse',
          target: { kind: 'plot' },
          time: null,
          price: 71_250,
        });
      });
    host.addEventListener('pointerdown', open, { once: true });
    host.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 }));
    await settle();
    expect(hasText('Create price alert at $71,250.00')).toBe(true);

    // A press on the menu's own item keeps it, and the item's click opens the composer.
    const item = byText('Create price alert at $71,250.00');
    await act(async () => {
      item.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    expect(hasText('Create price alert at $71,250.00')).toBe(true);
    await click(item);
    await settle();
    expect(useAlertUiStore.getState().composer).toEqual({
      kind: 'price',
      initialMarket: { source: 'binance', symbol: 'BTCUSDT' },
      initialPrice: 71_250,
    });
    useAlertUiStore.getState().closeComposer();
    await settle();

    // Opened again, a later press elsewhere closes it.
    host.addEventListener('pointerdown', open, { once: true });
    host.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 }));
    await settle();
    expect(hasText('Create price alert at $71,250.00')).toBe(true);
    await act(async () => {
      host.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    await settle();
    expect(hasText('Create price alert at $71,250.00')).toBe(false);
  });
});

describe('the time zone', () => {
  it('writes an alert event’s time in the zone the settings name', async () => {
    for (const [timeZone, written] of [
      ['America/New_York', '2023-11-14 17:13'],
      ['Asia/Kolkata', '2023-11-15 03:43'],
    ] as const) {
      const server = new AlertsServer();
      server.settings = { timeZone };
      server.events = [
        {
          kind: 'price',
          id: 'evt-1',
          // 2023-11-14 22:13:20 UTC.
          at: 1_700_000_000_000,
          origin: 'live',
          title: 'BTC price alert',
          message: 'BTC crossed $70,000',
          push: { state: 'delivered', attempts: 1, devices: 1 },
          webhooks: [],
          alertId: 'pa-1',
          market: { source: 'binance', symbol: 'BTCUSDT' },
          symbol: 'BTC',
          condition: { kind: 'crossing_up', level: 70_000 },
          observedPrice: 70_100,
          currency: 'usd',
        },
      ];
      await renderAlerts(server);
      await click(byText('Events'));
      await settle();
      expect(hasText(written), timeZone).toBe(true);
      cleanup();
    }
  });
});
