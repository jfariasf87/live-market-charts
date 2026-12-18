import type { EntityId, EpochMs } from '@md/protocol/base';
import type { PushRepository, StoredPushDevice, VapidKeys } from '../repositories/push.ts';
import type { StorageFault, StoreResult } from '../store.ts';
import { ok, refused } from '../store.ts';
import { copy, IdSequence, unavailable } from './shared.ts';

/** Push devices and VAPID keys in memory; `fault` refuses every write. */
export class MemoryPushRepository implements PushRepository {
  fault: StorageFault | undefined;
  readonly #devices = new Map<EntityId, StoredPushDevice>();
  readonly #ids = new IdSequence('device');
  #vapidKeys: VapidKeys | undefined;

  devices(): StoredPushDevice[] {
    return [...this.#devices.values()].map(copy);
  }

  get(id: EntityId): StoredPushDevice | undefined {
    const device = this.#devices.get(id);
    return device === undefined ? undefined : copy(device);
  }

  register(device: Omit<StoredPushDevice, 'id'>): StoreResult<StoredPushDevice> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const held = [...this.#devices.values()].find(
      ({ subscription }) => subscription.endpoint === device.subscription.endpoint,
    );
    const stored: StoredPushDevice =
      held === undefined
        ? { ...copy(device), id: this.#ids.next() }
        : {
            id: held.id,
            name: device.name,
            service: device.service,
            createdAt: held.createdAt,
            ...(held.lastDeliveredAt === undefined
              ? {}
              : { lastDeliveredAt: held.lastDeliveredAt }),
            subscription: copy(device.subscription),
          };
    this.#devices.set(stored.id, stored);
    return ok(copy(stored));
  }

  remove(id: EntityId): StoreResult<void, 'not_found'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    return this.#devices.delete(id) ? ok(undefined) : refused({ code: 'not_found' });
  }

  removeByEndpoint(endpoint: string): StoreResult<boolean> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const held = [...this.#devices.values()].find(
      ({ subscription }) => subscription.endpoint === endpoint,
    );
    if (held === undefined) return ok(false);
    this.#devices.delete(held.id);
    return ok(true);
  }

  recordDelivered(id: EntityId, at: EpochMs): StoreResult<StoredPushDevice, 'not_found'> {
    return this.#change(id, (device) => ({ ...device, lastDeliveredAt: at }));
  }

  recordFailure(
    id: EntityId,
    failure: { readonly at: EpochMs; readonly message: string },
  ): StoreResult<StoredPushDevice, 'not_found'> {
    return this.#change(id, (device) => ({ ...device, lastFailure: { ...failure } }));
  }

  vapidKeys(): VapidKeys | undefined {
    return this.#vapidKeys === undefined ? undefined : copy(this.#vapidKeys);
  }

  saveVapidKeys(keys: VapidKeys): StoreResult<void> {
    if (this.fault !== undefined) return unavailable(this.fault);
    this.#vapidKeys = copy(keys);
    return ok(undefined);
  }

  #change(
    id: EntityId,
    change: (device: StoredPushDevice) => StoredPushDevice,
  ): StoreResult<StoredPushDevice, 'not_found'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const held = this.#devices.get(id);
    if (held === undefined) return refused({ code: 'not_found' });
    const changed = change(held);
    this.#devices.set(id, changed);
    return ok(copy(changed));
  }
}
