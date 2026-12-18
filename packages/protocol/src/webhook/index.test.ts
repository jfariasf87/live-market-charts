import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  MAX_WEBHOOK_HEADERS,
  WebhookDelivery,
  WebhookDeliveryPage,
  type WebhookDeliveryState,
  WebhookEndpoint,
  WebhookEndpointCreate,
  WebhookEndpointList,
  WebhookEndpointUpdate,
  WebhookOutcome,
} from './index.ts';

function roundTrip<T extends z.ZodType>(schema: T, value: z.output<T>): void {
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
}

/** Refused, with an issue at `path`: the refinement under test fired, not some other check. */
function refused(schema: z.ZodType, value: unknown, path: (string | number)[]): void {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(path);
}

const T0 = 1_763_700_000_000;

const fields = {
  name: 'Trading bot',
  description: 'Bracket orders on the VPS',
  url: 'https://bot.example.com/hooks/tv?key={{secret}}',
  method: 'POST',
  headers: [
    { name: 'Authorization', value: 'Bearer {{secret}}' },
    { name: 'X-Source', value: 'live-market-charts' },
  ],
  bodyTemplate: '{"content":"{{message}}","ticker":"{{ticker}}","price":{{close}}}',
  isJson: true,
  enabled: true,
} as const;

const endpoint: WebhookEndpoint = {
  id: 'wh_bot',
  revision: 3,
  ...fields,
  headers: [...fields.headers],
  secret: { isSet: true },
  createdAt: T0 - 86_400_000,
  updatedAt: T0,
};

const discord: WebhookEndpoint = {
  id: 'wh_discord',
  revision: 0,
  name: 'Discord',
  url: 'https://discord.com/api/webhooks/1234/abcd',
  method: 'POST',
  headers: [],
  isJson: false,
  enabled: false,
  secret: { isSet: false },
  createdAt: T0,
  updatedAt: T0,
};

/** One delivery in each state, and a test. */
const deliveries = {
  pending: {
    id: 'd_1',
    endpointId: 'wh_bot',
    source: 'price',
    eventId: 'ev_9',
    at: T0,
    state: 'pending',
  },
  delivered: {
    id: 'd_2',
    endpointId: 'wh_bot',
    source: 'pine',
    eventId: 'ev_10',
    at: T0,
    durationMs: 182,
    state: 'delivered',
    statusCode: 204,
  },
  failed: {
    id: 'd_3',
    endpointId: 'wh_bot',
    source: 'test',
    at: T0,
    durationMs: 10_000,
    state: 'failed',
    error: 'timeout',
  },
} as const satisfies Record<WebhookDeliveryState, WebhookDelivery>;

describe('webhook', () => {
  it('round-trips endpoints with templates and a write-only secret', () => {
    roundTrip(WebhookEndpoint, endpoint);
    roundTrip(WebhookEndpoint, discord);
    roundTrip(WebhookEndpointList, { endpoints: [endpoint, discord] });
  });

  it('creates with a secret, and updates keeping, setting or removing it', () => {
    roundTrip(WebhookEndpointCreate, {
      ...fields,
      headers: [...fields.headers],
      secret: 'tok_9f2',
    });
    const update = { revision: 3, ...fields, headers: [...fields.headers] };
    roundTrip(WebhookEndpointUpdate, update);
    roundTrip(WebhookEndpointUpdate, { ...update, secret: 'tok_rotated' });
    roundTrip(WebhookEndpointUpdate, { ...update, secret: null });
    refused(WebhookEndpointCreate, { ...fields, secret: '' }, ['secret']);
    refused(WebhookEndpointCreate, { ...fields, secret: 'tok\n9f2' }, ['secret']);
  });

  it('refuses a header set twice, whatever its case', () => {
    const headers = [
      { name: 'X-Api-Key', value: '{{secret}}' },
      { name: 'x-api-key', value: 'plain' },
    ];
    refused(WebhookEndpointCreate, { ...fields, headers }, ['headers', 1, 'name']);
  });

  it('refuses more headers than an endpoint has', () => {
    const headers = Array.from({ length: MAX_WEBHOOK_HEADERS + 1 }, (_, i) => ({
      name: `X-H${i}`,
      value: 'v',
    }));
    refused(WebhookEndpointCreate, { ...fields, headers }, ['headers']);
  });

  it('refuses the secret in the body, however it is spelled', () => {
    for (const body of ['{"key":"{{secret}}"}', 'token={{ Secret }}']) {
      refused(WebhookEndpointCreate, { ...fields, bodyTemplate: body }, ['bodyTemplate']);
    }
  });

  it('refuses JSON without a body template', () => {
    const { bodyTemplate: _, ...bare } = fields;
    refused(WebhookEndpointCreate, bare, ['isJson']);
    roundTrip(WebhookEndpointCreate, { ...bare, headers: [...bare.headers], isJson: false });
  });

  it('round-trips a delivery in each state', () => {
    for (const delivery of Object.values(deliveries)) roundTrip(WebhookDelivery, delivery);
    roundTrip(WebhookDelivery, {
      id: 'd_4',
      endpointId: 'wh_discord',
      source: 'price',
      eventId: 'ev_11',
      at: T0,
      durationMs: 95,
      state: 'failed',
      statusCode: 429,
      error: 'http_failure',
    });
    roundTrip(WebhookDeliveryPage, { items: Object.values(deliveries), nextCursor: 'c_d_3' });
    roundTrip(WebhookOutcome, { endpointId: 'wh_bot', state: 'delivered', statusCode: 200 });
  });

  it('refuses a pending delivery with a result', () => {
    refused(WebhookDelivery, { ...deliveries.pending, statusCode: 200 }, ['state']);
    refused(WebhookDelivery, { ...deliveries.pending, error: 'timeout' }, ['state']);
  });

  it('refuses a delivered request that was not answered 2xx, or with an error', () => {
    refused(WebhookDelivery, { ...deliveries.delivered, statusCode: 500 }, ['statusCode']);
    refused(WebhookDelivery, { ...deliveries.delivered, error: 'timeout' }, ['statusCode']);
    const { statusCode: _, ...unanswered } = deliveries.delivered;
    refused(WebhookDelivery, unanswered, ['statusCode']);
  });

  it('refuses a failure that says not why', () => {
    const { error: _, ...silent } = deliveries.failed;
    refused(WebhookDelivery, silent, ['error']);
  });

  it('carries a status on a failure exactly when it is an HTTP failure', () => {
    refused(WebhookDelivery, { ...deliveries.failed, statusCode: 504 }, ['statusCode']);
    refused(WebhookDelivery, { ...deliveries.failed, error: 'http_failure' }, ['statusCode']);
    const ok = { ...deliveries.failed, error: 'http_failure', statusCode: 204 };
    refused(WebhookDelivery, ok, ['statusCode']);
  });

  it('names the event of an alert delivery, and none for a test', () => {
    refused(WebhookDelivery, { ...deliveries.failed, eventId: 'ev_1' }, ['eventId']);
    const { eventId: _, ...orphan } = deliveries.delivered;
    refused(WebhookDelivery, orphan, ['eventId']);
  });
});
