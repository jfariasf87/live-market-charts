// AES-256-GCM secrets vault, write-only secret helpers and in-memory redactor.
// Only this module turns a plain secret into a `SealedSecret` and back; repositories store the
// sealed string beside the record it belongs to, and responses report only `SecretState`.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { SecretState, SecretWrite } from '@md/protocol/rest';
import type { Logger } from '../contracts/logger.ts';
import type { SealedSecret } from '../contracts/store.ts';
import {
  type LoadMasterKeyOptions,
  loadMasterKey,
  MASTER_KEY_BYTES,
  type MasterKeyError,
  type MasterKeySource,
} from './key.ts';

/** Current sealed-secret format version. */
export const SEALED_VERSION = 'v1';

/** Placeholder that `vault.redactor()` substitutes for every known secret. */
export const REDACTED = '[REDACTED]';

const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const AAD_V1 = Buffer.from(SEALED_VERSION, 'utf8');
const VERSION_PATTERN = /^[A-Za-z0-9_-]{1,16}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

/** Why a sealed secret could not be opened. Never carries ciphertext, key or plaintext. */
export type VaultError =
  | { readonly kind: 'malformed'; readonly message: string }
  | { readonly kind: 'unknown_version'; readonly version: string; readonly message: string }
  | { readonly kind: 'decryption_failed'; readonly message: string };

/** Replaces every currently known plain secret in a log line or error message. */
export type Redactor = (text: string) => string;

/** Optional settings when constructing a `SecretVault` from a key. */
export interface SecretVaultOptions {
  readonly logger?: Logger;
}

/** Result of opening the vault at boot from environment or `<dataDir>/keys/master.key`. */
export type OpenVaultResult =
  | { readonly ok: true; readonly vault: SecretVault; readonly source: MasterKeySource }
  | { readonly ok: false; readonly error: MasterKeyError };

/** Result of constructing a vault directly from raw key bytes. */
export type CreateVaultResult =
  | { readonly ok: true; readonly vault: SecretVault }
  | { readonly ok: false; readonly error: Extract<MasterKeyError, { kind: 'invalid_length' }> };

/** Whether `value` is a `VaultError` returned by `SecretVault.open`. */
export function isVaultError(value: unknown): value is VaultError {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    return false;
  }
  const kind = (value as { readonly kind: unknown }).kind;
  return kind === 'malformed' || kind === 'unknown_version' || kind === 'decryption_failed';
}

function escapeRegExp(literal: string): string {
  return literal.replace(REGEX_SPECIAL, '\\$&');
}

function rfc3986Encode(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function decodeStrictBase64Url(encoded: string): Buffer | undefined {
  if (!BASE64URL_PATTERN.test(encoded)) return undefined;
  const decoded = Buffer.from(encoded, 'base64url');
  if (decoded.toString('base64url') !== encoded) return undefined;
  return decoded;
}

function parseSealed(
  sealed: SealedSecret,
): { readonly nonce: Buffer; readonly ciphertext: Buffer; readonly tag: Buffer } | VaultError {
  if (typeof sealed !== 'string' || sealed.length === 0) {
    return { kind: 'malformed', message: 'The sealed secret is malformed.' };
  }
  const parts = sealed.split(':');
  if (parts.length < 2) {
    return { kind: 'malformed', message: 'The sealed secret is malformed.' };
  }
  const [version, nonceEncoded, payloadEncoded] = parts;
  if (version === undefined || !VERSION_PATTERN.test(version)) {
    return { kind: 'malformed', message: 'The sealed secret is malformed.' };
  }
  if (version !== SEALED_VERSION) {
    return {
      kind: 'unknown_version',
      version,
      message: `Unsupported sealed secret version "${version}".`,
    };
  }
  if (parts.length !== 3 || nonceEncoded === undefined || payloadEncoded === undefined) {
    return { kind: 'malformed', message: 'The sealed secret is malformed.' };
  }
  const nonce = decodeStrictBase64Url(nonceEncoded);
  if (nonce === undefined || nonce.byteLength !== NONCE_BYTES) {
    return { kind: 'malformed', message: 'The sealed secret is malformed.' };
  }
  const payload = decodeStrictBase64Url(payloadEncoded);
  if (payload === undefined || payload.byteLength < AUTH_TAG_BYTES) {
    return { kind: 'malformed', message: 'The sealed secret is malformed.' };
  }
  const splitAt = payload.byteLength - AUTH_TAG_BYTES;
  return {
    nonce,
    ciphertext: payload.subarray(0, splitAt),
    tag: payload.subarray(splitAt),
  };
}

/**
 * Seals plain secrets into versioned AES-256-GCM strings (`v1:<nonce>:<ciphertext+tag>`) and
 * opens them back. Tracks known plain secrets in memory only so `redactor()` can scrub them from
 * logs and error messages.
 */
export class SecretVault {
  readonly #key: Buffer;
  readonly #logger: Logger | undefined;
  readonly #redactionTargets = new Set<string>();
  #redactionRegex: RegExp | null | undefined = undefined;

  constructor(key: Uint8Array, options?: SecretVaultOptions) {
    if (key.byteLength !== MASTER_KEY_BYTES) {
      throw new RangeError(
        `Master key must be ${MASTER_KEY_BYTES} bytes, got ${key.byteLength} bytes.`,
      );
    }
    this.#key = Buffer.from(key);
    this.#logger = options?.logger;
    // Defense-in-depth: scrub encoded forms of the master key if they ever reach a log string.
    this.#addRedactionTarget(this.#key.toString('base64'));
    this.#addRedactionTarget(this.#key.toString('base64url'));
    this.#addRedactionTarget(this.#key.toString('hex'));
  }

  /** Encrypts `plain` with a fresh 12-byte random nonce and remembers it for redaction. */
  seal(plain: string): SealedSecret {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.#key, nonce, {
      authTagLength: AUTH_TAG_BYTES,
    });
    cipher.setAAD(AAD_V1);
    const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const payload = Buffer.concat([ciphertext, tag]);
    this.#remember(plain);
    return `${SEALED_VERSION}:${nonce.toString('base64url')}:${payload.toString('base64url')}` as SealedSecret;
  }

  /**
   * Decrypts and authenticates `sealed`. Returns a typed `VaultError` if the value is malformed,
   * truncated, tampered, sealed with another key or uses an unknown version.
   */
  open(sealed: SealedSecret): string | VaultError {
    const parsed = parseSealed(sealed);
    if (isVaultError(parsed)) {
      this.#logOpenFailure(parsed);
      return parsed;
    }
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, parsed.nonce, {
        authTagLength: AUTH_TAG_BYTES,
      });
      decipher.setAAD(AAD_V1);
      decipher.setAuthTag(parsed.tag);
      const plain = Buffer.concat([decipher.update(parsed.ciphertext), decipher.final()]).toString(
        'utf8',
      );
      this.#remember(plain);
      return plain;
    } catch {
      const failure: VaultError = {
        kind: 'decryption_failed',
        message: 'Could not decrypt the secret.',
      };
      this.#logOpenFailure(failure);
      return failure;
    }
  }

  /**
   * Returns a live redaction function that replaces every currently known plain secret in `text`,
   * including secrets sealed or opened after `redactor()` was called.
   */
  redactor(): Redactor {
    return (text: string): string => this.#redact(text);
  }

  toString(): string {
    return '[SecretVault]';
  }

  toJSON(): string {
    return '[SecretVault]';
  }

  #logOpenFailure(error: VaultError): void {
    this.#logger?.warn(
      error.kind === 'unknown_version'
        ? { kind: error.kind, version: error.version }
        : { kind: error.kind },
      error.message,
    );
  }

  #remember(plain: string): void {
    if (plain.length === 0) return;
    this.#addRedactionTarget(plain);
    const jsonEscaped = JSON.stringify(plain).slice(1, -1);
    this.#addRedactionTarget(jsonEscaped);
    try {
      this.#addRedactionTarget(encodeURIComponent(plain));
      this.#addRedactionTarget(rfc3986Encode(plain));
    } catch {
      // Lone surrogates cannot be URI-encoded; raw and JSON-escaped forms still redact.
    }
  }

  #addRedactionTarget(target: string): void {
    if (target.length === 0 || this.#redactionTargets.has(target)) return;
    this.#redactionTargets.add(target);
    this.#redactionRegex = undefined;
  }

  #redact(text: string): string {
    if (text.length === 0) return text;
    if (this.#redactionRegex === undefined) {
      if (this.#redactionTargets.size === 0) {
        this.#redactionRegex = null;
      } else {
        const sorted = [...this.#redactionTargets].sort((a, b) => b.length - a.length);
        this.#redactionRegex = new RegExp(sorted.map(escapeRegExp).join('|'), 'g');
      }
    }
    if (this.#redactionRegex === null) return text;
    return text.replace(this.#redactionRegex, () => REDACTED);
  }
}

/** Constructs a `SecretVault` from raw key bytes, returning a typed error if the length is wrong. */
export function createSecretVault(
  key: Uint8Array,
  options?: SecretVaultOptions,
): CreateVaultResult {
  if (key.byteLength !== MASTER_KEY_BYTES) {
    const error: Extract<MasterKeyError, { kind: 'invalid_length' }> = {
      kind: 'invalid_length',
      source: 'key',
      expectedBytes: MASTER_KEY_BYTES,
      actualBytes: key.byteLength,
      message: `Master key must be ${MASTER_KEY_BYTES} bytes, got ${key.byteLength} bytes.`,
    };
    options?.logger?.child({ module: 'secrets' }).fatal(
      {
        kind: error.kind,
        source: error.source,
        expectedBytes: error.expectedBytes,
        actualBytes: error.actualBytes,
      },
      error.message,
    );
    return { ok: false, error };
  }
  return { ok: true, vault: new SecretVault(key, options) };
}

/** Loads the master key at boot and opens the `SecretVault`. */
export function openSecretVault(options: LoadMasterKeyOptions): OpenVaultResult {
  const loaded = loadMasterKey(options);
  if (!loaded.ok) return loaded;
  const vault = new SecretVault(
    loaded.key,
    options.logger === undefined
      ? undefined
      : { logger: options.logger.child({ module: 'secrets' }) },
  );
  loaded.key.fill(0);
  return { ok: true, vault, source: loaded.source };
}

/** Reports whether a sealed secret is stored, for write-only REST responses (`SecretState`). */
export function secretState(sealed: SealedSecret | null | undefined): SecretState {
  return { isSet: typeof sealed === 'string' && sealed.length > 0 };
}

/**
 * Applies the protocol's write rule to a stored secret field:
 * - `undefined` keeps `current`;
 * - `null` removes it (`undefined`);
 * - a string seals and stores the new value.
 */
export function applySecretWrite(
  current: SealedSecret | undefined,
  write: SecretWrite | undefined,
  vault: Pick<SecretVault, 'seal'>,
): SealedSecret | undefined {
  if (write === undefined) return current;
  if (write === null) return undefined;
  return vault.seal(write);
}
