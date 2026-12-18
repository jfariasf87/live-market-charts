import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  PushDevice,
  PushDeviceList,
  PushDeviceRegistration,
  PushTestResult,
  VapidPublicKey,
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
// The key pair of RFC 8291's example (65-byte public key, 16-byte auth secret), base64url.
const p256dh =
  'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const auth = 'BTBZMqHH6r4Tts7J_aSIgg';

const registration = {
  subscription: {
    endpoint: 'https://fcm.googleapis.com/fcm/send/cJ8dQs3gL1c:APA91bF2xT',
    expirationTime: null,
    keys: { p256dh, auth },
  },
  name: 'Pixel 9',
};

const device: PushDevice = {
  id: 'pd_1',
  name: 'Pixel 9',
  service: 'fcm.googleapis.com',
  createdAt: T0,
  lastDeliveredAt: T0 + 60_000,
  lastFailure: { at: T0 + 30_000, message: 'The push service answered HTTP 503.' },
};

describe('push', () => {
  it('round-trips the VAPID key, a registration and the device list', () => {
    roundTrip(VapidPublicKey, { publicKey: p256dh });
    roundTrip(PushDeviceRegistration, registration);
    const { name: _, ...unnamed } = registration;
    roundTrip(PushDeviceRegistration, {
      ...unnamed,
      subscription: { ...registration.subscription, expirationTime: T0 + 86_400_000 },
    });
    roundTrip(PushDevice, device);
    roundTrip(PushDeviceList, { devices: [device, { ...device, id: 'pd_2', name: 'iPad' }] });
  });

  it('round-trips a test result of every outcome', () => {
    const results = {
      delivered: { outcome: 'delivered' },
      expired: { outcome: 'expired' },
      failed: { outcome: 'failed', statusCode: 403, message: 'The push service refused the key.' },
    } as const satisfies Record<PushTestResult['outcome'], PushTestResult>;
    for (const result of Object.values(results)) roundTrip(PushTestResult, result);
  });

  it('refuses a public key that is not 65 bytes of base64url', () => {
    refused(VapidPublicKey, { publicKey: p256dh.slice(1) }, ['publicKey']);
    refused(VapidPublicKey, { publicKey: `${p256dh.slice(0, -1)}+` }, ['publicKey']);
  });

  it('refuses an auth secret that is not 16 bytes of base64url', () => {
    const keys = { p256dh, auth: `${auth}AA` };
    refused(PushDeviceRegistration, { subscription: { ...registration.subscription, keys } }, [
      'subscription',
      'keys',
      'auth',
    ]);
  });

  it('refuses a push endpoint that is not HTTPS', () => {
    const subscription = { ...registration.subscription, endpoint: 'http://push.example.com/x' };
    refused(PushDeviceRegistration, { subscription }, ['subscription', 'endpoint']);
  });
});
