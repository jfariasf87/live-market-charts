// Password hashing and constant-time verification using Node's scrypt.
// Stored hashes carry a version prefix and parameters so parameters can evolve safely.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export const PASSWORD_HASH_VERSION = 'v1';

export const SCRYPT_PARAMS = {
  N: 32_768, // 2^15
  r: 8,
  p: 1,
  saltBytes: 16,
  keyBytes: 64,
} as const;

// 128 * N * r * p for N=2^15, r=8, p=1 is 32 MiB; OpenSSL enforces 128 * r * (N + p + 2) <= maxmem.
const MIN_MAXMEM_BYTES = 64 * 1024 * 1024;
const MAX_ALLOWED_N = 1 << 20;
const MAX_ALLOWED_R = 64;
const MAX_ALLOWED_P = 16;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

interface ParsedHash {
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly salt: Buffer;
  readonly key: Buffer;
}

/**
 * How many passwords are hashed at once. Each takes 32 MiB and a thread for about 0.1 s; the rest
 * wait their turn, so sign-ins sent together cannot exhaust the server's memory (S1).
 */
export const MAX_CONCURRENT_HASHES = 2;

let hashing = 0;
const waiting: (() => void)[] = [];

/** Runs `hash` once fewer than `MAX_CONCURRENT_HASHES` others run, in the order asked. */
async function inTurn<T>(hash: () => Promise<T>): Promise<T> {
  if (hashing >= MAX_CONCURRENT_HASHES) await new Promise<void>((go) => waiting.push(go));
  else hashing += 1;
  try {
    return await hash();
  } finally {
    // The place passes to the next in line, or is free.
    const next = waiting.shift();
    if (next === undefined) hashing -= 1;
    else next();
  }
}

function deriveKey(
  password: string,
  salt: Buffer,
  keyBytes: number,
  N: number,
  r: number,
  p: number,
): Promise<Buffer> {
  const maxmem = Math.max(MIN_MAXMEM_BYTES, 128 * r * (N + p + 2) * 2);
  return inTurn(
    () =>
      new Promise((resolve, reject) => {
        scrypt(password, salt, keyBytes, { N, r, p, maxmem }, (error, derived) => {
          if (error !== null) reject(error);
          else resolve(derived);
        });
      }),
  );
}

function decodeBase64Url(encoded: string): Buffer | undefined {
  if (!BASE64URL_PATTERN.test(encoded)) return undefined;
  const bytes = Buffer.from(encoded, 'base64url');
  return bytes.toString('base64url') === encoded ? bytes : undefined;
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n >= 2 && (n & (n - 1)) === 0;
}

function parsePasswordHash(stored: string): ParsedHash | undefined {
  const parts = stored.split('$');
  if (parts.length !== 5) return undefined;
  const [scheme, version, paramsPart, saltPart, keyPart] = parts;
  if (
    scheme !== 'scrypt' ||
    version !== PASSWORD_HASH_VERSION ||
    paramsPart === undefined ||
    saltPart === undefined ||
    keyPart === undefined
  ) {
    return undefined;
  }

  const paramMatch = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(paramsPart);
  if (paramMatch === null) return undefined;
  const N = Number(paramMatch[1]);
  const r = Number(paramMatch[2]);
  const p = Number(paramMatch[3]);
  if (
    !isPowerOfTwo(N) ||
    N > MAX_ALLOWED_N ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > MAX_ALLOWED_R ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > MAX_ALLOWED_P
  ) {
    return undefined;
  }

  const salt = decodeBase64Url(saltPart);
  const key = decodeBase64Url(keyPart);
  if (salt === undefined || salt.byteLength < 8 || key === undefined || key.byteLength < 16) {
    return undefined;
  }

  return { N, r, p, salt, key };
}

/**
 * Hashes `password` with scrypt (N=2^15, r=8, p=1, 16-byte random salt, 64-byte derived key),
 * encoded as `scrypt$v1$N=32768,r=8,p=1$<salt>$<key>`.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_PARAMS.saltBytes);
  const derived = await deriveKey(
    password,
    salt,
    SCRYPT_PARAMS.keyBytes,
    SCRYPT_PARAMS.N,
    SCRYPT_PARAMS.r,
    SCRYPT_PARAMS.p,
  );
  return `scrypt$${PASSWORD_HASH_VERSION}$N=${SCRYPT_PARAMS.N},r=${SCRYPT_PARAMS.r},p=${SCRYPT_PARAMS.p}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

/**
 * Verifies `password` against a versioned scrypt hash using `timingSafeEqual`.
 * Returns `false` for wrong passwords or malformed stored hashes.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parsePasswordHash(stored);
  if (parsed === undefined) return false;
  const derived = await deriveKey(
    password,
    parsed.salt,
    parsed.key.byteLength,
    parsed.N,
    parsed.r,
    parsed.p,
  );
  if (derived.byteLength !== parsed.key.byteLength) return false;
  return timingSafeEqual(derived, parsed.key);
}
