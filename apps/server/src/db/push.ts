// Web Push devices (a payload table with the endpoint as a unique column) and the VAPID keys (a
// keyed value).
import type { EntityId, EpochMs } from '@md/protocol/base';
import { PushDevice, PushSubscriptionJson } from '@md/protocol/push';
import { z } from 'zod';
import type {
  PushRepository,
  StoredPushDevice,
  VapidKeys,
} from '../contracts/repositories/push.ts';
import type { StoreResult } from '../contracts/store.ts';
import { ok, refused } from '../contracts/store.ts';
import { readKeyed, SETTING_KEYS, writeKeyed } from './keyed.ts';
import {
  type Context,
  checked,
  copyOf,
  newId,
  payloadOf,
  readable,
  recordOf,
  unavailable,
  write,
} from './rows.ts';
import type { SqlRow } from './sqlite.ts';

const StoredDevice = PushDevice.extend({ subscription: PushSubscriptionJson });

const StoredVapidKeys = z.object({ publicKey: z.string().min(1), privateKey: z.string().min(1) });

/** A device row as stored; nothing when this version cannot read it. */
function deviceOf(row: SqlRow): StoredPushDevice | undefined {
  return recordOf<StoredPushDevice>(StoredDevice, row.payload, { id: String(row.id) });
}

/**
 * The devices are one collection: while one of them cannot be read, every change to the list is
 * refused (`unreadable`), and it is left out of reads.
 */
export class SqlitePushRepository implements PushRepository {
  readonly #context: Context;

  constructor(context: Context) {
    this.#context = context;
  }

  devices(): StoredPushDevice[] {
    return this.#rows().filter((device) => device !== undefined);
  }

  get(id: EntityId): StoredPushDevice | undefined {
    const row = this.#context.database.get('SELECT id, payload FROM push_device WHERE id = ?', id);
    return row === undefined ? undefined : deviceOf(row);
  }

  register(device: Omit<StoredPushDevice, 'id'>): StoreResult<StoredPushDevice> {
    return this.#write('push.register', () => {
      const row = this.#context.database.get(
        'SELECT id, payload FROM push_device WHERE endpoint = ?',
        device.subscription.endpoint,
      );
      const held = row === undefined ? undefined : deviceOf(row);
      if (held === undefined) {
        return this.#store({ ...device, id: newId() }, 'insert');
      }
      return this.#store(
        {
          id: held.id,
          name: device.name,
          service: device.service,
          createdAt: held.createdAt,
          ...(held.lastDeliveredAt === undefined ? {} : { lastDeliveredAt: held.lastDeliveredAt }),
          subscription: device.subscription,
        },
        'update',
      );
    });
  }

  remove(id: EntityId): StoreResult<void, 'not_found'> {
    return this.#write('push.remove', () => {
      const { changes } = this.#context.database.run('DELETE FROM push_device WHERE id = ?', id);
      return changes === 0 ? refused({ code: 'not_found' }) : ok(undefined);
    });
  }

  removeByEndpoint(endpoint: string): StoreResult<boolean> {
    return this.#write('push.prune', () => {
      const { changes } = this.#context.database.run(
        'DELETE FROM push_device WHERE endpoint = ?',
        endpoint,
      );
      return ok(changes > 0);
    });
  }

  recordDelivered(id: EntityId, at: EpochMs): StoreResult<StoredPushDevice, 'not_found'> {
    return this.#change(id, 'push.delivered', (device) => ({ ...device, lastDeliveredAt: at }));
  }

  recordFailure(
    id: EntityId,
    failure: { readonly at: EpochMs; readonly message: string },
  ): StoreResult<StoredPushDevice, 'not_found'> {
    return this.#change(id, 'push.failed', (device) => ({
      ...device,
      lastFailure: { at: failure.at, message: failure.message },
    }));
  }

  vapidKeys(): VapidKeys | undefined {
    const held = readKeyed(this.#context.database, SETTING_KEYS.vapidKeys);
    return readable<VapidKeys>(StoredVapidKeys, held?.value);
  }

  saveVapidKeys(keys: VapidKeys): StoreResult<void> {
    return write(this.#context, 'push.vapid', () => {
      const value = { publicKey: keys.publicKey, privateKey: keys.privateKey };
      const invalid = checked(this.#context, 'push.vapid', StoredVapidKeys, value);
      if (invalid !== undefined) return invalid;
      writeKeyed(this.#context.database, SETTING_KEYS.vapidKeys, value, 0);
      return ok(undefined);
    });
  }

  #rows(): (StoredPushDevice | undefined)[] {
    return this.#context.database
      .all('SELECT id, payload FROM push_device ORDER BY seq')
      .map(deviceOf);
  }

  /** A write to the devices, refused while one of them cannot be read. */
  #write<T, C extends 'not_found' = never>(
    what: string,
    work: () => StoreResult<T, C>,
  ): StoreResult<T, C> {
    return write(this.#context, what, () =>
      this.#rows().includes(undefined) ? unavailable('unreadable') : work(),
    );
  }

  #change(
    id: EntityId,
    what: string,
    change: (device: StoredPushDevice) => StoredPushDevice,
  ): StoreResult<StoredPushDevice, 'not_found'> {
    return this.#write(what, () => {
      const held = this.get(id);
      return held === undefined
        ? refused({ code: 'not_found' })
        : this.#store(change(held), 'update');
    });
  }

  /** Writes `device`, a new row or the one of its id, and answers it as stored. */
  #store(device: StoredPushDevice, as: 'insert' | 'update'): StoreResult<StoredPushDevice> {
    const invalid = checked(this.#context, 'push_device', StoredDevice, device);
    if (invalid !== undefined) return invalid;
    const payload = payloadOf(device);
    if (as === 'insert') {
      this.#context.database.run(
        'INSERT INTO push_device (id, endpoint, payload) VALUES (?, ?, ?)',
        device.id,
        device.subscription.endpoint,
        payload,
      );
    } else {
      this.#context.database.run(
        'UPDATE push_device SET endpoint = ?, payload = ? WHERE id = ?',
        device.subscription.endpoint,
        payload,
        device.id,
      );
    }
    return ok(copyOf<StoredPushDevice>(payload, { id: device.id }));
  }
}
