// Master key loading for the secrets vault: once at boot from `MD_MASTER_KEY` (base64, 32 bytes)
// or `<dataDir>/keys/master.key` (32 raw bytes, created with mode 0600 on POSIX). The key bytes
// never reach a log or an error message.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Logger } from '../contracts/logger.ts';

/** AES-256 master key size in bytes. */
export const MASTER_KEY_BYTES = 32;

/** Environment variable that overrides the master key file when set. */
export const MASTER_KEY_ENV = 'MD_MASTER_KEY';

/** Where the master key came from on this boot. */
export type MasterKeySource = 'env' | 'file' | 'created';

/** Why the master key could not be loaded or created. */
export type MasterKeyError =
  | {
      readonly kind: 'invalid_encoding';
      readonly source: 'env';
      readonly message: string;
    }
  | {
      readonly kind: 'invalid_length';
      readonly source: 'env' | 'file' | 'key';
      readonly expectedBytes: number;
      readonly actualBytes: number;
      readonly message: string;
    }
  | {
      readonly kind: 'io_error';
      readonly operation: 'read' | 'create';
      readonly path: string;
      readonly message: string;
    };

/** Result of loading the master key at boot. */
export type MasterKeyResult =
  | {
      readonly ok: true;
      readonly key: Buffer;
      readonly source: MasterKeySource;
    }
  | {
      readonly ok: false;
      readonly error: MasterKeyError;
    };

/** Inputs to `loadMasterKey` and `openSecretVault`. */
export interface LoadMasterKeyOptions {
  /** Server data directory; the key file lives at `<dataDir>/keys/master.key`. */
  readonly dataDir: string;
  /** Environment variables to inspect for `MD_MASTER_KEY`; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Optional logger; receives lifecycle and failure events, never the key. */
  readonly logger?: Logger;
  /** Platform override for permission handling; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/** Path of the master key file under `dataDir`. */
export function masterKeyPath(dataDir: string): string {
  return join(dataDir, 'keys', 'master.key');
}

function errnoCode(error: unknown): string | undefined {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return undefined;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Decodes a base64-encoded 32-byte master key from `MD_MASTER_KEY`. Rejects invalid characters,
 * non-canonical trailing bits and keys of the wrong length without echoing the value.
 */
export function decodeMasterKey(encoded: string):
  | { readonly ok: true; readonly key: Buffer }
  | {
      readonly ok: false;
      readonly error:
        | Extract<MasterKeyError, { kind: 'invalid_encoding' }>
        | (Extract<MasterKeyError, { kind: 'invalid_length' }> & { readonly source: 'env' });
    } {
  const trimmed = encoded.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: {
        kind: 'invalid_length',
        source: 'env',
        expectedBytes: MASTER_KEY_BYTES,
        actualBytes: 0,
        message: `${MASTER_KEY_ENV} must decode to ${MASTER_KEY_BYTES} bytes, got 0 bytes.`,
      },
    };
  }
  if (
    !BASE64_PATTERN.test(trimmed) ||
    trimmed.length % 4 === 1 ||
    (trimmed.includes('=') && trimmed.length % 4 !== 0)
  ) {
    return {
      ok: false,
      error: {
        kind: 'invalid_encoding',
        source: 'env',
        message: `${MASTER_KEY_ENV} must be valid base64 encoding ${MASTER_KEY_BYTES} bytes.`,
      },
    };
  }
  const key = Buffer.from(trimmed, 'base64');
  const canonical = key.toString('base64');
  const unpadded = canonical.replace(/=+$/, '');
  if (trimmed !== canonical && trimmed !== unpadded) {
    return {
      ok: false,
      error: {
        kind: 'invalid_encoding',
        source: 'env',
        message: `${MASTER_KEY_ENV} must be valid base64 encoding ${MASTER_KEY_BYTES} bytes.`,
      },
    };
  }
  if (key.byteLength !== MASTER_KEY_BYTES) {
    return {
      ok: false,
      error: {
        kind: 'invalid_length',
        source: 'env',
        expectedBytes: MASTER_KEY_BYTES,
        actualBytes: key.byteLength,
        message: `${MASTER_KEY_ENV} must decode to ${MASTER_KEY_BYTES} bytes, got ${key.byteLength} bytes.`,
      },
    };
  }
  return { ok: true, key };
}

function validateFileKey(bytes: Buffer, path: string): MasterKeyResult {
  if (bytes.byteLength !== MASTER_KEY_BYTES) {
    return {
      ok: false,
      error: {
        kind: 'invalid_length',
        source: 'file',
        expectedBytes: MASTER_KEY_BYTES,
        actualBytes: bytes.byteLength,
        message: `Master key file at ${path} must be ${MASTER_KEY_BYTES} bytes, got ${bytes.byteLength} bytes.`,
      },
    };
  }
  return { ok: true, key: bytes, source: 'file' };
}

function logFailure(log: Logger | undefined, error: MasterKeyError): void {
  if (log === undefined) return;
  switch (error.kind) {
    case 'invalid_encoding':
      log.fatal({ kind: error.kind, source: error.source }, error.message);
      break;
    case 'invalid_length':
      log.fatal(
        {
          kind: error.kind,
          source: error.source,
          expectedBytes: error.expectedBytes,
          actualBytes: error.actualBytes,
        },
        error.message,
      );
      break;
    case 'io_error':
      log.fatal({ kind: error.kind, operation: error.operation, path: error.path }, error.message);
      break;
  }
}

/**
 * Loads the 32-byte master key once at boot.
 *
 * `MD_MASTER_KEY` (base64, 32 bytes) wins over any file on disk. Otherwise
 * `<dataDir>/keys/master.key` is read, or created with 32 random bytes and mode 0600 on POSIX
 * (on Windows the parent directory is created and no `chmod` is attempted).
 */
export function loadMasterKey(options: LoadMasterKeyOptions): MasterKeyResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const log = options.logger?.child({ module: 'secrets' });

  const fromEnv = env[MASTER_KEY_ENV];
  if (fromEnv !== undefined) {
    const decoded = decodeMasterKey(fromEnv);
    if (!decoded.ok) {
      logFailure(log, decoded.error);
      return decoded;
    }
    log?.info({ source: 'env' }, 'Loaded master key from environment');
    return { ok: true, key: decoded.key, source: 'env' };
  }

  const path = masterKeyPath(options.dataDir);
  try {
    const existing = readFileSync(path);
    const validated = validateFileKey(existing, path);
    if (!validated.ok) {
      logFailure(log, validated.error);
      return validated;
    }
    log?.info({ source: 'file', path }, 'Loaded master key from file');
    return validated;
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') {
      const failure: MasterKeyError = {
        kind: 'io_error',
        operation: 'read',
        path,
        message: `Could not read master key file at ${path}: ${errorDetail(error)}`,
      };
      logFailure(log, failure);
      return { ok: false, error: failure };
    }
  }

  const generated = randomBytes(MASTER_KEY_BYTES);
  try {
    mkdirSync(
      dirname(path),
      platform === 'win32' ? { recursive: true } : { recursive: true, mode: 0o700 },
    );
    writeFileSync(
      path,
      generated,
      platform === 'win32' ? { flag: 'wx' } : { flag: 'wx', mode: 0o600 },
    );
    if (platform !== 'win32') {
      chmodSync(path, 0o600);
    }
    log?.info({ source: 'created', path }, 'Created master key file');
    return { ok: true, key: generated, source: 'created' };
  } catch (error) {
    generated.fill(0);
    if (errnoCode(error) === 'EEXIST') {
      try {
        const existing = readFileSync(path);
        const validated = validateFileKey(existing, path);
        if (!validated.ok) {
          logFailure(log, validated.error);
          return validated;
        }
        log?.info({ source: 'file', path }, 'Loaded master key from file');
        return validated;
      } catch (readError) {
        const failure: MasterKeyError = {
          kind: 'io_error',
          operation: 'read',
          path,
          message: `Could not read master key file at ${path}: ${errorDetail(readError)}`,
        };
        logFailure(log, failure);
        return { ok: false, error: failure };
      }
    }
    const failure: MasterKeyError = {
      kind: 'io_error',
      operation: 'create',
      path,
      message: `Could not create master key file at ${path}: ${errorDetail(error)}`,
    };
    logFailure(log, failure);
    return { ok: false, error: failure };
  }
}
