import type { EntityId, EpochMs } from '@md/protocol/base';
import type { PushDevice, PushSubscriptionJson } from '@md/protocol/push';
import type { SealedSecret, StoreResult } from '../store.ts';

/**
 * A device as stored: the protocol's `PushDevice` and the subscription the server posts to. The
 * subscription never leaves the server: with it anyone could address the device's push service.
 */
export type StoredPushDevice = PushDevice & { readonly subscription: PushSubscriptionJson };

/**
 * The server's VAPID key pair (RFC 8292); the private half sealed by the vault, as DegenView keeps
 * its secrets in the Keychain rather than beside the data.
 */
export interface VapidKeys {
  /** The uncompressed P-256 public key as unpadded base64url (`VapidPublicKey`). */
  readonly publicKey: string;
  readonly privateKey: SealedSecret;
}

/**
 * Web Push devices and the server's VAPID keys (S-07). DegenView posts macOS notifications and
 * has no equivalent; it does record each notification's delivery (`AlertDeliveryRecord`), as the
 * devices here record their last delivery and failure.
 */
export interface PushRepository {
  /** Every device, in the order they were first registered. */
  devices(): StoredPushDevice[];
  get(id: EntityId): StoredPushDevice | undefined;
  /**
   * Registers a device. An endpoint already registered updates that device instead (a browser
   * rotates its subscription): it takes the new keys, name and service, keeps its id, when it was
   * added and when it last received, and drops its last failure.
   */
  register(device: Omit<StoredPushDevice, 'id'>): StoreResult<StoredPushDevice>;
  remove(id: EntityId): StoreResult<void, 'not_found'>;
  /**
   * Removes the device of a subscription the push service says is gone (HTTP 404 or 410).
   * Answers whether there was one.
   */
  removeByEndpoint(endpoint: string): StoreResult<boolean>;
  /** The push service accepted a message for the device at `at`. */
  recordDelivered(id: EntityId, at: EpochMs): StoreResult<StoredPushDevice, 'not_found'>;
  /** A message for the device failed. */
  recordFailure(
    id: EntityId,
    failure: { readonly at: EpochMs; readonly message: string },
  ): StoreResult<StoredPushDevice, 'not_found'>;
  /** The key pair, or nothing before the first is made. */
  vapidKeys(): VapidKeys | undefined;
  saveVapidKeys(keys: VapidKeys): StoreResult<void>;
}
