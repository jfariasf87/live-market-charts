// Web Push: the server's VAPID public key, the browser subscriptions it sends alerts to, and the
// device list. DegenView has no equivalent (it posts macOS notifications); this is the minimal
// complete shape for the W3C Push API with VAPID (RFC 8292) and message encryption (RFC 8291).
import { z } from 'zod';
import { EntityId, EpochMs } from '../base/index.ts';
import { IdParams } from '../rest/conventions.ts';
import { defineRoutes } from '../route/index.ts';

/**
 * An uncompressed P-256 public key (65 bytes) as unpadded base64url, the 87 characters the Push
 * API's `applicationServerKey` and a subscription's `p256dh` use; one trailing `=` is tolerated.
 */
const P256PublicKey = z.string().regex(/^[A-Za-z0-9_-]{87}=?$/, 'not a P-256 public key');

/** A subscription's 16-byte authentication secret as base64url: 22 characters, `==` tolerated. */
const AuthSecret = z.string().regex(/^[A-Za-z0-9_-]{22}(?:==)?$/, 'not a push auth secret');

/** The response of `GET /push/vapid-key`: what the browser passes as `applicationServerKey`. */
export const VapidPublicKey = z.object({ publicKey: P256PublicKey });
export type VapidPublicKey = z.infer<typeof VapidPublicKey>;

/**
 * A browser's push subscription as `PushSubscription.toJSON()` gives it. `expirationTime` is the
 * browser's own field: `null` (or absent) when the subscription does not expire.
 */
export const PushSubscriptionJson = z.object({
  /** The push service URL the server posts to; HTTPS by the Push API's rules. */
  endpoint: z.url({ protocol: /^https$/ }).max(2048),
  expirationTime: EpochMs.nullable().optional(),
  keys: z.object({ p256dh: P256PublicKey, auth: AuthSecret }),
});
export type PushSubscriptionJson = z.infer<typeof PushSubscriptionJson>;

/**
 * The body of `POST /push/devices`. Registering an endpoint that is already registered updates
 * that device (a browser rotates its subscription) instead of adding another.
 */
export const PushDeviceRegistration = z.object({
  subscription: PushSubscriptionJson,
  /** What the device is called in the list; the server names it from the user agent when absent. */
  name: z.string().trim().min(1).max(100).optional(),
});
export type PushDeviceRegistration = z.infer<typeof PushDeviceRegistration>;

/**
 * A device that receives alerts. The endpoint and keys are not sent back: with them anyone could
 * address the device's push service.
 */
export const PushDevice = z.object({
  id: EntityId,
  name: z.string().min(1).max(100),
  /** The push service's host (`fcm.googleapis.com`, `web.push.apple.com`, …). */
  service: z.string().min(1).max(253),
  createdAt: EpochMs,
  /** When the push service last accepted a message for it. */
  lastDeliveredAt: EpochMs.optional(),
  /** When a message for it last failed, and why. */
  lastFailure: z.object({ at: EpochMs, message: z.string().min(1).max(500) }).optional(),
});
export type PushDevice = z.infer<typeof PushDevice>;

export const PushDeviceList = z.object({ devices: z.array(PushDevice).max(100) });
export type PushDeviceList = z.infer<typeof PushDeviceList>;

/**
 * What a test notification found. `expired`: the push service said the subscription is gone
 * (HTTP 404 or 410), and the device was removed.
 */
export const PushTestResult = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('delivered') }),
  z.object({ outcome: z.literal('expired') }),
  z.object({
    outcome: z.literal('failed'),
    /** The push service's status, when it answered. */
    statusCode: z.number().int().min(100).max(599).optional(),
    message: z.string().min(1).max(500),
  }),
]);
export type PushTestResult = z.infer<typeof PushTestResult>;

export const routes = defineRoutes({
  vapidKey: { method: 'GET', path: '/push/vapid-key', response: VapidPublicKey },
  devices: { method: 'GET', path: '/push/devices', response: PushDeviceList },
  register: {
    method: 'POST',
    path: '/push/devices',
    body: PushDeviceRegistration,
    response: PushDevice,
  },
  remove: { method: 'DELETE', path: '/push/devices/:id', params: IdParams, response: null },
  /** Sends "Test notification" to one device now. */
  test: {
    method: 'POST',
    path: '/push/devices/:id/test',
    params: IdParams,
    response: PushTestResult,
  },
});
