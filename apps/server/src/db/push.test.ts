import { PushDevice } from '@md/protocol/push';
import { describe, expect, it } from 'vitest';
import type { StoredPushDevice } from '../contracts/repositories/push.ts';
import type { SealedSecret } from '../contracts/store.ts';
import { BACKENDS, temporaryDataFile } from './test/backends.ts';
import { device, HOUR, T0, value } from './test/fixtures.ts';

const shown = ({ subscription, ...rest }: StoredPushDevice) => {
  expect(subscription.endpoint).toMatch(/^https:/);
  return PushDevice.parse(rest);
};

const tablet = {
  ...device,
  name: 'Chrome on iPad',
  subscription: { ...device.subscription, endpoint: 'https://web.push.apple.com/tablet' },
};

for (const backend of BACKENDS) {
  describe(`${backend.name} push`, () => {
    it('updates a device whose endpoint is registered again, keeping its id', () => {
      const { push } = backend.open().repositories;
      const phone = value(push.register(device));
      const other = value(push.register(tablet));
      value(push.recordDelivered(phone.id, T0 + HOUR));
      value(push.recordFailure(phone.id, { at: T0 + 2 * HOUR, message: 'HTTP 500' }));
      const rotated = value(
        push.register({
          ...device,
          name: 'iPhone',
          createdAt: T0 + 3 * HOUR,
          subscription: {
            ...device.subscription,
            keys: { p256dh: 'C'.repeat(87), auth: 'D'.repeat(22) },
          },
        }),
      );
      expect(shown(rotated)).toEqual({
        id: phone.id,
        name: 'iPhone',
        service: 'web.push.apple.com',
        createdAt: T0,
        lastDeliveredAt: T0 + HOUR,
      });
      expect(rotated.subscription.keys.p256dh).toBe('C'.repeat(87));
      expect(push.devices()).toEqual([rotated, other]);
      expect(push.get(phone.id)).toEqual(rotated);
    });

    it('records a failure on the device', () => {
      const { push } = backend.open().repositories;
      const phone = value(push.register(device));
      const failed = value(push.recordFailure(phone.id, { at: T0, message: 'HTTP 500' }));
      expect(shown(failed).lastFailure).toEqual({ at: T0, message: 'HTTP 500' });
      expect(push.get(phone.id)).toEqual(failed);
    });

    it('prunes a subscription the push service says is gone', () => {
      const { push } = backend.open().repositories;
      const phone = value(push.register(device));
      expect(push.removeByEndpoint(device.subscription.endpoint)).toEqual({
        ok: true,
        value: true,
      });
      expect(push.removeByEndpoint(device.subscription.endpoint)).toEqual({
        ok: true,
        value: false,
      });
      expect(push.get(phone.id)).toBeUndefined();
      expect(push.remove(phone.id)).toEqual({ ok: false, error: { code: 'not_found' } });
      expect(push.recordDelivered(phone.id, T0)).toEqual({
        ok: false,
        error: { code: 'not_found' },
      });
    });

    it('keeps the VAPID key pair, the private half sealed', () => {
      const { repositories, faults } = backend.open();
      const { push } = repositories;
      expect(push.vapidKeys()).toBeUndefined();
      const keys = { publicKey: 'B'.repeat(87), privateKey: 'sealed:vapid' as SealedSecret };
      value(push.saveVapidKeys(keys));
      expect(push.vapidKeys()).toEqual(keys);
      faults.failWrites();
      expect(push.register(device).ok).toBe(false);
      expect(push.saveVapidKeys(keys).ok).toBe(false);
    });

    it('changes no device while one cannot be read', () => {
      const { repositories, faults } = backend.open();
      const { push } = repositories;
      const phone = value(push.register(device));
      faults.unreadable({ kind: 'push' });
      const refusal = { ok: false, error: { code: 'storage_unavailable', reason: 'unreadable' } };
      expect(push.register(tablet)).toEqual(refusal);
      expect(push.recordDelivered(phone.id, T0)).toEqual(refusal);
      expect(push.remove(phone.id)).toEqual(refusal);
      expect(push.devices()).toEqual([phone]);
    });
  });
}

describe('SQLite push', () => {
  it('keep devices and the key pair across a restart', () => {
    const file = temporaryDataFile();
    const first = file.open();
    const phone = value(first.push.register(device));
    const keys = { publicKey: 'B'.repeat(87), privateKey: 'sealed:vapid' as SealedSecret };
    value(first.push.saveVapidKeys(keys));
    first.close();
    const reopened = file.open();
    expect(reopened.push.devices()).toEqual([phone]);
    expect(reopened.push.vapidKeys()).toEqual(keys);
  });
});
