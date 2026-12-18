// Ported from DegenView src/model/webhook/{mod.rs,policy.rs} (GPL-3.0-only).
// Webhook endpoints alerts post to, and the record of each attempt. URL, header and body are
// templates stored as typed; the one secret enters only where `{{secret}}` stands in the URL or a
// header, and is write-only here. URL and header policy (schemes, ports, reserved headers, where
// the secret may go) lives in @md/core and answers with the `webhook_*` error codes.
import { z } from 'zod';
import { EntityId, EpochMs, Revision } from '../base/index.ts';
import {
  IdParams,
  PageQuery,
  pageOf,
  RevisionQuery,
  SecretState,
  SecretValue,
  SecretWrite,
} from '../rest/conventions.ts';
import { defineRoutes } from '../route/index.ts';

/** The most custom headers an endpoint has (`policy::MAXIMUM_HEADERS`). */
export const MAX_WEBHOOK_HEADERS = 10;
/** `policy::MAXIMUM_NAME_LENGTH`. */
export const MAX_HEADER_NAME_CHARS = 64;
/** `policy::MAXIMUM_VALUE_LENGTH`. */
export const MAX_HEADER_VALUE_CHARS = 2048;
/** The longest URL template. */
export const MAX_WEBHOOK_URL_CHARS = 2048;
/** The longest body template. */
export const MAX_BODY_TEMPLATE_CHARS = 8000;

/** What the editor inserts for the secret (`policy::SECRET_TOKEN`). */
export const SECRET_PLACEHOLDER = '{{secret}}';
/** Where a body template puts the alert's rendered message. */
export const MESSAGE_PLACEHOLDER = '{{message}}';

/**
 * `{{secret}}` as people type it, tolerant of spacing and case (`{{ Secret }}`), as DegenView's
 * `policy::secret_ranges` reads it.
 */
const SECRET_PATTERN = /\{\{\s*secret\s*\}\}/i;

/** The HTTP method an endpoint is called with; both carry the body. POST is TradingView's and the default. */
export const WebhookMethod = z.enum(['POST', 'PUT']);
export type WebhookMethod = z.infer<typeof WebhookMethod>;

/**
 * One custom header. The value is a template: `{{secret}}` is replaced with the endpoint's secret
 * when the request is built. Spaces and tabs around name and value are ignored, as in DegenView.
 */
export const WebhookHeader = z.object({
  name: z.string().trim().min(1).max(MAX_HEADER_NAME_CHARS),
  value: z.string().max(MAX_HEADER_VALUE_CHARS),
});
export type WebhookHeader = z.infer<typeof WebhookHeader>;

/** What a user configures on an endpoint (DegenView's `WebhookEndpoint`, plus a body template). */
const EndpointFields = {
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(500).optional(),
  /**
   * The address, a template: `https://example.com/hook?key={{secret}}`. Shown in full, as typed;
   * the secret is percent-encoded where it is substituted.
   */
  url: z.string().trim().min(1).max(MAX_WEBHOOK_URL_CHARS),
  method: WebhookMethod,
  headers: z.array(WebhookHeader).max(MAX_WEBHOOK_HEADERS),
  /**
   * The body, a template around the alert: `MESSAGE_PLACEHOLDER` is the alert's rendered message and
   * the alert placeholders (`ALERT_MESSAGE_PLACEHOLDERS`) are its values. Absent: the body is the
   * alert's rendered message, byte for byte, as in DegenView. Never holds `{{secret}}`.
   */
  bodyTemplate: z.string().min(1).max(MAX_BODY_TEMPLATE_CHARS).optional(),
  /**
   * `true`: the body goes as `application/json; charset=utf-8`, and every value substituted into
   * `bodyTemplate` is written as JSON string content (quotes, backslashes and line breaks escaped),
   * so a message cannot break the JSON around it. `false`: the Content-Type follows the body, as
   * DegenView's `WebhookPayload::new` decides: JSON when the whole body parses as a JSON object or
   * array, plain text otherwise. Needs a `bodyTemplate`.
   */
  isJson: z.boolean(),
  /** A disabled endpoint is kept and skipped: deliveries to it fail with `disabled_endpoint`. */
  enabled: z.boolean(),
};

type EndpointShape = {
  headers: readonly WebhookHeader[];
  bodyTemplate?: string | undefined;
  isJson: boolean;
};

function checkEndpoint(endpoint: EndpointShape, ctx: z.RefinementCtx): void {
  const names = endpoint.headers.map((header) => header.name.toLowerCase());
  names.forEach((name, index) => {
    if (names.indexOf(name) !== index) {
      ctx.addIssue({
        code: 'custom',
        path: ['headers', index, 'name'],
        message: 'This header is already set.',
      });
    }
  });
  if (endpoint.bodyTemplate !== undefined && SECRET_PATTERN.test(endpoint.bodyTemplate)) {
    ctx.addIssue({
      code: 'custom',
      path: ['bodyTemplate'],
      message: 'The secret can go in the address or a header, not in the body.',
    });
  }
  if (endpoint.isJson && endpoint.bodyTemplate === undefined) {
    ctx.addIssue({ code: 'custom', path: ['isJson'], message: 'JSON needs a body template' });
  }
}

/** A stored endpoint, referenced by id from price alerts and Pine alerts. Renaming keeps the id. */
export const WebhookEndpoint = z
  .object({
    id: EntityId,
    revision: Revision,
    ...EndpointFields,
    /** Whether a secret is stored for `{{secret}}`. */
    secret: SecretState,
    createdAt: EpochMs,
    updatedAt: EpochMs,
  })
  .superRefine(checkEndpoint);
export type WebhookEndpoint = z.infer<typeof WebhookEndpoint>;

/** The body of `POST /webhooks`. */
export const WebhookEndpointCreate = z
  .object({ ...EndpointFields, secret: SecretValue.optional() })
  .superRefine(checkEndpoint);
export type WebhookEndpointCreate = z.infer<typeof WebhookEndpointCreate>;

/** The body of `PUT /webhooks/:id`: every field, the revision read, and a secret write. */
export const WebhookEndpointUpdate = z
  .object({ revision: Revision, ...EndpointFields, secret: SecretWrite.optional() })
  .superRefine(checkEndpoint);
export type WebhookEndpointUpdate = z.infer<typeof WebhookEndpointUpdate>;

export const WebhookEndpointList = z.object({ endpoints: z.array(WebhookEndpoint) });
export type WebhookEndpointList = z.infer<typeof WebhookEndpointList>;

// MARK: Deliveries

/**
 * Why a delivery did not succeed (DegenView's `WebhookDeliveryError`, snake_case). Domain state:
 * the words are the UI's.
 */
export const WebhookDeliveryError = z.enum([
  'invalid_url',
  'unsupported_scheme',
  'unsupported_port',
  'disabled_endpoint',
  'missing_endpoint',
  /** The URL or a header uses `{{secret}}` but no secret is stored. */
  'secret_unavailable',
  /** A header is not allowed, including after the secret is substituted in. */
  'invalid_header',
  /** `{{secret}}` was placed in the host part of the URL. */
  'secret_in_host',
  'timeout',
  'network_failure',
  /** The host is on a private network and the server's operator has not allowed it. */
  'private_address',
  /** The server answered outside 200–299. Redirects land here too: they are never followed. */
  'http_failure',
]);
export type WebhookDeliveryError = z.infer<typeof WebhookDeliveryError>;

/**
 * Where a delivery stands. A `pending` row that stays pending was interrupted mid-request: it is
 * never retried, because the request may have reached the server.
 */
export const WebhookDeliveryState = z.enum(['pending', 'delivered', 'failed']);
export type WebhookDeliveryState = z.infer<typeof WebhookDeliveryState>;

/** What triggered a delivery. With the event id it keys the delivery, so a trigger reaches an endpoint once. */
export const WebhookDeliverySource = z.enum(['price', 'pine', 'test']);
export type WebhookDeliverySource = z.infer<typeof WebhookDeliverySource>;

const OutcomeFields = {
  state: WebhookDeliveryState,
  /** The HTTP status the endpoint answered. */
  statusCode: z.number().int().min(100).max(599).optional(),
  error: WebhookDeliveryError.optional(),
};

type OutcomeShape = {
  state: WebhookDeliveryState;
  statusCode?: number | undefined;
  error?: WebhookDeliveryError | undefined;
};

function checkOutcome(outcome: OutcomeShape, ctx: z.RefinementCtx): void {
  const status = outcome.statusCode;
  const succeeded = status !== undefined && status >= 200 && status < 300;
  if (outcome.state === 'pending' && (status !== undefined || outcome.error !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['state'], message: 'a pending delivery has no result' });
  }
  if (outcome.state === 'delivered' && (!succeeded || outcome.error !== undefined)) {
    ctx.addIssue({
      code: 'custom',
      path: ['statusCode'],
      message: 'a delivered request was answered 200–299',
    });
  }
  if (outcome.state === 'failed' && outcome.error === undefined) {
    ctx.addIssue({ code: 'custom', path: ['error'], message: 'a failed delivery says why' });
  }
  if (
    outcome.state === 'failed' &&
    (outcome.statusCode !== undefined) !== (outcome.error === 'http_failure')
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['statusCode'],
      message: 'a failure carries a status exactly when it is http_failure',
    });
  }
  if (outcome.error === 'http_failure' && succeeded) {
    ctx.addIssue({ code: 'custom', path: ['statusCode'], message: 'a 2xx is no http_failure' });
  }
}

/** How one delivery to one endpoint went; an alert event lists one per endpoint. */
export const WebhookOutcome = z
  .object({ endpointId: EntityId, ...OutcomeFields })
  .superRefine(checkOutcome);
export type WebhookOutcome = z.infer<typeof WebhookOutcome>;

/**
 * A persisted attempt (DegenView's `WebhookDeliveryRecord`). Holds no URL, payload or response
 * body: the resolved URL and headers carry the secret and are never stored.
 */
export const WebhookDelivery = z
  .object({
    id: EntityId,
    endpointId: EntityId,
    source: WebhookDeliverySource,
    /** The alert event it belongs to; absent for a test. */
    eventId: EntityId.optional(),
    at: EpochMs,
    durationMs: z.number().int().min(0).optional(),
    ...OutcomeFields,
  })
  .superRefine((delivery, ctx) => {
    checkOutcome(delivery, ctx);
    if ((delivery.eventId === undefined) !== (delivery.source === 'test')) {
      ctx.addIssue({
        code: 'custom',
        path: ['eventId'],
        message: 'an alert delivery names its event; a test has none',
      });
    }
  });
export type WebhookDelivery = z.infer<typeof WebhookDelivery>;

export const WebhookDeliveryPage = pageOf(WebhookDelivery);
export type WebhookDeliveryPage = z.infer<typeof WebhookDeliveryPage>;

// MARK: Routes

export const routes = defineRoutes({
  list: { method: 'GET', path: '/webhooks', response: WebhookEndpointList },
  /** Fails with the `webhook_*` codes when the URL or a header breaks the policy. */
  create: {
    method: 'POST',
    path: '/webhooks',
    body: WebhookEndpointCreate,
    response: WebhookEndpoint,
  },
  get: { method: 'GET', path: '/webhooks/:id', params: IdParams, response: WebhookEndpoint },
  update: {
    method: 'PUT',
    path: '/webhooks/:id',
    params: IdParams,
    body: WebhookEndpointUpdate,
    response: WebhookEndpoint,
  },
  /** Deletes the endpoint and its secret; alerts that named it stop posting to it. */
  remove: {
    method: 'DELETE',
    path: '/webhooks/:id',
    params: IdParams,
    query: RevisionQuery,
    response: null,
  },
  /**
   * Sends a test message now (DegenView's Test button) and answers with the attempt, failed or
   * not: a failure to deliver is the result, not an error.
   */
  test: {
    method: 'POST',
    path: '/webhooks/:id/test',
    params: IdParams,
    response: WebhookDelivery,
  },
  /** The endpoint's deliveries, newest first. */
  deliveries: {
    method: 'GET',
    path: '/webhooks/:id/deliveries',
    params: IdParams,
    query: PageQuery,
    response: WebhookDeliveryPage,
  },
});
