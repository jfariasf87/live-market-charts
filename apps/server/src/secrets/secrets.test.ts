import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { SealedSecret } from '../contracts/store.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import {
  applySecretWrite,
  createSecretVault,
  decodeMasterKey,
  isVaultError,
  loadMasterKey,
  MASTER_KEY_BYTES,
  MASTER_KEY_ENV,
  masterKeyPath,
  openSecretVault,
  REDACTED,
  SEALED_VERSION,
  SecretVault,
  secretState,
} from './index.ts';

function tempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'md-secrets-'));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function fixedKey(fill: number): Buffer {
  return Buffer.alloc(MASTER_KEY_BYTES, fill);
}

function assertNotLogged(logger: RecordingLogger, forbidden: readonly string[]): void {
  const serialized = JSON.stringify(logger.entries);
  for (const needle of forbidden) {
    if (needle.length === 0) continue;
    expect(serialized).not.toContain(needle);
  }
}

describe('SecretVault seal and open', () => {
  it('round-trips ASCII, empty and Unicode secrets', () => {
    const vault = new SecretVault(fixedKey(0x11));
    const samples = [
      '',
      'a',
      'simple-webhook-secret-123',
      'with spaces and !@#$%^&*()_+[]{}|;:\'",.<>?/`~',
      'line1\nline2\r\n\ttab\u0000nul',
      '日本語のシークレット🔐🚀éàüñ—•',
      'a'.repeat(4096),
    ];

    for (const plain of samples) {
      const sealed = vault.seal(plain);
      expect(sealed.startsWith(`${SEALED_VERSION}:`)).toBe(true);
      expect(sealed.split(':')).toHaveLength(3);
      const opened = vault.open(sealed);
      expect(isVaultError(opened)).toBe(false);
      expect(opened).toBe(plain);
    }
  });

  it('produces different sealed values when sealing the same plaintext twice', () => {
    const vault = new SecretVault(fixedKey(0x22));
    const first = vault.seal('same-secret');
    const second = vault.seal('same-secret');
    expect(first).not.toBe(second);
    expect(first.split(':')[1]).not.toBe(second.split(':')[1]);
    expect(vault.open(first)).toBe('same-secret');
    expect(vault.open(second)).toBe('same-secret');
  });

  it('returns a typed VaultError on a flipped byte in nonce, ciphertext or auth tag', () => {
    const logger = new RecordingLogger();
    const vault = new SecretVault(fixedKey(0x33), { logger });
    const sealed = vault.seal('sensitive-payload');
    const [version, nonceB64, payloadB64] = sealed.split(':');
    if (version === undefined || nonceB64 === undefined || payloadB64 === undefined) {
      throw new Error('unexpected sealed format');
    }

    // Flip a byte in the nonce
    const badNonce = Buffer.from(nonceB64, 'base64url');
    badNonce[0] = (badNonce[0] ?? 0) ^ 0xff;
    const tamperedNonce =
      `${version}:${badNonce.toString('base64url')}:${payloadB64}` as SealedSecret;
    const nonceResult = vault.open(tamperedNonce);
    expect(isVaultError(nonceResult)).toBe(true);
    expect(nonceResult).toMatchObject({ kind: 'decryption_failed' });

    // Flip a byte in the ciphertext
    const badCiphertext = Buffer.from(payloadB64, 'base64url');
    badCiphertext[0] = (badCiphertext[0] ?? 0) ^ 0x01;
    const tamperedCiphertext =
      `${version}:${nonceB64}:${badCiphertext.toString('base64url')}` as SealedSecret;
    const ctResult = vault.open(tamperedCiphertext);
    expect(isVaultError(ctResult)).toBe(true);
    expect(ctResult).toMatchObject({ kind: 'decryption_failed' });

    // Flip a byte in the authentication tag (last 16 bytes)
    const badTag = Buffer.from(payloadB64, 'base64url');
    const lastIdx = badTag.length - 1;
    badTag[lastIdx] = (badTag[lastIdx] ?? 0) ^ 0x80;
    const tamperedTag = `${version}:${nonceB64}:${badTag.toString('base64url')}` as SealedSecret;
    const tagResult = vault.open(tamperedTag);
    expect(isVaultError(tagResult)).toBe(true);
    expect(tagResult).toMatchObject({ kind: 'decryption_failed' });

    // Non-canonical trailing base64url bits or invalid characters are also refused
    const badChar = `${version}:${nonceB64}:${payloadB64.slice(0, -1)}!` as SealedSecret;
    expect(vault.open(badChar)).toMatchObject({ kind: 'malformed' });
  });

  it('returns a typed VaultError for every truncation of a sealed value', () => {
    const vault = new SecretVault(fixedKey(0x44));
    for (const plain of ['', 'short', 'a longer secret value for truncation tests']) {
      const sealed = vault.seal(plain);
      for (let len = 0; len < sealed.length; len += 1) {
        const truncated = sealed.slice(0, len) as SealedSecret;
        const result = vault.open(truncated);
        expect(isVaultError(result), `expected VaultError at length ${len}`).toBe(true);
      }
    }
  });

  it('returns a typed VaultError when opened with the wrong key', () => {
    const writer = new SecretVault(fixedKey(0x55));
    const reader = new SecretVault(fixedKey(0x66));
    const sealed = writer.seal('top-secret');
    const result = reader.open(sealed);
    expect(isVaultError(result)).toBe(true);
    expect(result).toMatchObject({ kind: 'decryption_failed' });
  });

  it('returns a typed VaultError for an unknown version or malformed structure', () => {
    const vault = new SecretVault(fixedKey(0x77));
    const sealed = vault.seal('hello');
    const [, nonceB64, payloadB64] = sealed.split(':');

    const unknown = vault.open(`v2:${nonceB64}:${payloadB64}` as SealedSecret);
    expect(isVaultError(unknown)).toBe(true);
    expect(unknown).toMatchObject({ kind: 'unknown_version', version: 'v2' });

    const futureMultiPart = vault.open(`v99:key1:${nonceB64}:${payloadB64}` as SealedSecret);
    expect(futureMultiPart).toMatchObject({ kind: 'unknown_version', version: 'v99' });

    expect(vault.open('not-a-sealed-secret' as SealedSecret)).toMatchObject({ kind: 'malformed' });
    expect(vault.open(`v1:${nonceB64}:${payloadB64}:extra` as SealedSecret)).toMatchObject({
      kind: 'malformed',
    });
    expect(vault.open(`:no-version:${payloadB64}` as SealedSecret)).toMatchObject({
      kind: 'malformed',
    });
  });

  it('satisfies open(seal(x)) === x for arbitrary strings (fast-check property)', () => {
    const vault = new SecretVault(fixedKey(0x88));
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (plain) => {
        const sealed = vault.seal(plain);
        expect(vault.open(sealed)).toBe(plain);
      }),
      { seed: 20261121, numRuns: 200 },
    );
  });

  it('does not leak key material via toString, toJSON or enumerable properties', () => {
    const key = randomBytes(MASTER_KEY_BYTES);
    const vault = new SecretVault(key);
    vault.seal('super-secret-value');
    expect(String(vault)).toBe('[SecretVault]');
    expect(JSON.stringify(vault)).toBe('"[SecretVault]"');
    expect(Object.keys(vault)).toEqual([]);
  });
});

describe('Master key loading', () => {
  it('creates <dataDir>/keys/master.key when absent and reuses it on the next boot', () => {
    const dataDir = tempDataDir();
    const logger = new RecordingLogger();
    const first = openSecretVault({ dataDir, env: {}, logger });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.error.message);
    expect(first.source).toBe('created');

    const keyFile = masterKeyPath(dataDir);
    expect(existsSync(keyFile)).toBe(true);
    const keyBytes = readFileSync(keyFile);
    expect(keyBytes.byteLength).toBe(MASTER_KEY_BYTES);
    if (process.platform !== 'win32') {
      expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    }

    const sealed = first.vault.seal('persisted-across-boots');

    const second = openSecretVault({ dataDir, env: {}, logger });
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error(second.error.message);
    expect(second.source).toBe('file');
    expect(readFileSync(keyFile).equals(keyBytes)).toBe(true);
    expect(second.vault.open(sealed)).toBe('persisted-across-boots');
  });

  it('creates the parent directory on win32 without attempting chmod', () => {
    const dataDir = tempDataDir();
    const loaded = loadMasterKey({ dataDir, env: {}, platform: 'win32' });
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error(loaded.error.message);
    expect(loaded.source).toBe('created');
    expect(readFileSync(masterKeyPath(dataDir)).byteLength).toBe(MASTER_KEY_BYTES);
  });

  it('prefers MD_MASTER_KEY over the file and accepts padded or unpadded base64', () => {
    const dataDir = tempDataDir();
    const fileKey = fixedKey(0xaa);
    const envKey = fixedKey(0xbb);
    const keyFile = masterKeyPath(dataDir);
    mkdirSync(join(dataDir, 'keys'), { recursive: true });
    writeFileSync(keyFile, fileKey);

    const envVault = openSecretVault({
      dataDir,
      env: { [MASTER_KEY_ENV]: `  ${envKey.toString('base64')}\n` },
    });
    expect(envVault.ok).toBe(true);
    if (!envVault.ok) throw new Error(envVault.error.message);
    expect(envVault.source).toBe('env');

    const fileVault = openSecretVault({ dataDir, env: {} });
    expect(fileVault.ok).toBe(true);
    if (!fileVault.ok) throw new Error(fileVault.error.message);
    expect(fileVault.source).toBe('file');

    const sealedByEnv = envVault.vault.seal('env-wins-secret');
    expect(isVaultError(fileVault.vault.open(sealedByEnv))).toBe(true);

    // Unpadded base64 also decodes cleanly
    const unpadded = envKey.toString('base64').replace(/=+$/, '');
    const decoded = decodeMasterKey(unpadded);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.key.equals(envKey)).toBe(true);
    }

    // Setting MD_MASTER_KEY in a fresh dataDir does not create master.key
    const freshDir = tempDataDir();
    const fresh = openSecretVault({
      dataDir: freshDir,
      env: { [MASTER_KEY_ENV]: envKey.toString('base64') },
    });
    expect(fresh.ok).toBe(true);
    expect(existsSync(masterKeyPath(freshDir))).toBe(false);
  });

  it('refuses a wrong-length or malformed master key from env, file or raw buffer', () => {
    const dataDir = tempDataDir();
    const logger = new RecordingLogger();

    // Short env key
    const shortEnv = openSecretVault({
      dataDir,
      env: { [MASTER_KEY_ENV]: Buffer.alloc(16, 1).toString('base64') },
      logger,
    });
    expect(shortEnv).toMatchObject({
      ok: false,
      error: {
        kind: 'invalid_length',
        source: 'env',
        expectedBytes: MASTER_KEY_BYTES,
        actualBytes: 16,
      },
    });

    // Long env key
    const longEnv = openSecretVault({
      dataDir,
      env: { [MASTER_KEY_ENV]: Buffer.alloc(48, 2).toString('base64') },
      logger,
    });
    expect(longEnv).toMatchObject({
      ok: false,
      error: {
        kind: 'invalid_length',
        source: 'env',
        expectedBytes: MASTER_KEY_BYTES,
        actualBytes: 48,
      },
    });

    // Empty env key
    const emptyEnv = openSecretVault({ dataDir, env: { [MASTER_KEY_ENV]: '' }, logger });
    expect(emptyEnv).toMatchObject({
      ok: false,
      error: { kind: 'invalid_length', source: 'env', actualBytes: 0 },
    });

    // Invalid base64 in env
    const badBase64 = openSecretVault({
      dataDir,
      env: { [MASTER_KEY_ENV]: 'not valid base64!!!' },
      logger,
    });
    expect(badBase64).toMatchObject({
      ok: false,
      error: { kind: 'invalid_encoding', source: 'env' },
    });

    // Wrong-length key file
    const keyFile = masterKeyPath(dataDir);
    mkdirSync(join(dataDir, 'keys'), { recursive: true });
    writeFileSync(keyFile, Buffer.alloc(31, 3));
    const badFile = openSecretVault({ dataDir, env: {}, logger });
    expect(badFile).toMatchObject({
      ok: false,
      error: {
        kind: 'invalid_length',
        source: 'file',
        expectedBytes: MASTER_KEY_BYTES,
        actualBytes: 31,
      },
    });

    // Direct construction with wrong length
    expect(createSecretVault(Buffer.alloc(10), { logger })).toMatchObject({
      ok: false,
      error: { kind: 'invalid_length', source: 'key', expectedBytes: 32, actualBytes: 10 },
    });
    expect(() => new SecretVault(Buffer.alloc(10))).toThrow(RangeError);
  });

  it('returns an io_error when the key path cannot be read or created', () => {
    const dataDir = tempDataDir();
    const blocked = join(dataDir, 'keys');
    writeFileSync(blocked, 'a file blocking the keys directory');
    const logger = new RecordingLogger();
    const result = openSecretVault({ dataDir, env: {}, logger });
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'io_error', path: masterKeyPath(dataDir) },
    });
  });
});

describe('secretState and applySecretWrite', () => {
  it('reports { isSet } for stored and absent secrets', () => {
    const vault = new SecretVault(fixedKey(0x99));
    expect(secretState(undefined)).toEqual({ isSet: false });
    expect(secretState(null)).toEqual({ isSet: false });
    expect(secretState(vault.seal('abc'))).toEqual({ isSet: true });
  });

  it('implements the set, remove and keep rule', () => {
    const vault = new SecretVault(fixedKey(0x9a));

    // Absent -> keep (undefined)
    expect(applySecretWrite(undefined, undefined, vault)).toBeUndefined();
    // Absent -> remove (null)
    expect(applySecretWrite(undefined, null, vault)).toBeUndefined();

    // Absent -> set (string)
    const first = applySecretWrite(undefined, 'first-secret', vault);
    expect(first).toBeDefined();
    expect(secretState(first)).toEqual({ isSet: true });
    if (first === undefined) throw new Error('expected sealed secret');
    expect(vault.open(first)).toBe('first-secret');

    // Present -> keep (undefined): returns the exact same sealed value untouched
    const kept = applySecretWrite(first, undefined, vault);
    expect(kept).toBe(first);

    // Present -> replace (string): seals the new value
    const replaced = applySecretWrite(first, 'second-secret', vault);
    expect(replaced).toBeDefined();
    expect(replaced).not.toBe(first);
    if (replaced === undefined) throw new Error('expected replaced sealed secret');
    expect(vault.open(replaced)).toBe('second-secret');

    // Present -> remove (null)
    const removed = applySecretWrite(replaced, null, vault);
    expect(removed).toBeUndefined();
    expect(secretState(removed)).toEqual({ isSet: false });
  });
});

describe('Redactor', () => {
  it('hides sealed and opened secrets dynamically, including special characters and encoded forms', () => {
    const key = randomBytes(MASTER_KEY_BYTES);
    const writer = new SecretVault(key);
    const preSealed = writer.seal('already-in-db-token');

    const vault = new SecretVault(key);
    const redact = vault.redactor();

    // Before sealing or opening anything, normal text passes through unchanged
    expect(redact('normal log message')).toBe('normal log message');

    // Sealing a secret makes the existing redactor function hide it immediately
    const regexSecret = 'tok$en.(a+b)*[1]?^/\\"end';
    vault.seal(regexSecret);
    expect(redact(`failed request with ${regexSecret} and again ${regexSecret}`)).toBe(
      `failed request with ${REDACTED} and again ${REDACTED}`,
    );

    // URL-encoded and JSON-escaped forms of the secret are also hidden
    const urlEncoded = encodeURIComponent(regexSecret);
    expect(redact(`GET https://example.com/hook?k=${urlEncoded}`)).not.toContain(urlEncoded);
    expect(redact(`GET https://example.com/hook?k=${urlEncoded}`)).toContain(REDACTED);

    const jsonLine = JSON.stringify({ err: `bad header ${regexSecret}` });
    expect(redact(jsonLine)).not.toContain('tok$en');
    expect(redact(jsonLine)).toContain(REDACTED);

    // Opening a previously stored secret makes the redactor hide it too
    expect(vault.open(preSealed)).toBe('already-in-db-token');
    expect(redact('error: already-in-db-token leaked')).toBe(`error: ${REDACTED} leaked`);

    // Overlapping/substring secrets redact the longest match whole
    vault.seal('short');
    vault.seal('prefix-short-suffix');
    expect(redact('val=prefix-short-suffix')).toBe(`val=${REDACTED}`);

    // Empty secret never corrupts redaction output
    vault.seal('');
    expect(redact('hello world')).toBe('hello world');

    // Encoded master key forms are also redacted
    expect(redact(`key=${key.toString('base64')}`)).toBe(`key=${REDACTED}`);
    expect(redact(`key=${key.toString('hex')}`)).toBe(`key=${REDACTED}`);
  });
});

describe('Logging hygiene', () => {
  it('never logs any secret, plaintext, sealed value or master key across all vault operations', () => {
    const dataDir = tempDataDir();
    const logger = new RecordingLogger();

    const envKey = randomBytes(MASTER_KEY_BYTES);
    const envKeyB64 = envKey.toString('base64');
    const badShortEnv = randomBytes(16).toString('base64');
    const badInvalidEnv = 'bad-env-value-with-secret-marker!!!';
    const plainA = 'alpaca-api-secret-XYZ987';
    const plainB = 'webhook-bearer-secret-ABC123';

    // 1. Boot with generated key file
    const created = openSecretVault({ dataDir, env: {}, logger });
    if (!created.ok) throw new Error(created.error.message);
    const fileKey = readFileSync(masterKeyPath(dataDir));
    const sealedA = created.vault.seal(plainA);
    expect(created.vault.open(sealedA)).toBe(plainA);

    // 2. Re-boot with existing key file
    const reopened = openSecretVault({ dataDir, env: {}, logger });
    if (!reopened.ok) throw new Error(reopened.error.message);
    expect(reopened.vault.open(sealedA)).toBe(plainA);

    // 3. Boot with MD_MASTER_KEY and trigger open failures (wrong key, tampered, unknown version)
    const fromEnv = openSecretVault({
      dataDir,
      env: { [MASTER_KEY_ENV]: envKeyB64 },
      logger,
    });
    if (!fromEnv.ok) throw new Error(fromEnv.error.message);
    const sealedB = fromEnv.vault.seal(plainB);
    expect(isVaultError(fromEnv.vault.open(sealedA))).toBe(true);
    expect(isVaultError(fromEnv.vault.open('v2:aaaa:bbbb' as SealedSecret))).toBe(true);
    expect(isVaultError(fromEnv.vault.open('malformed' as SealedSecret))).toBe(true);

    // 4. Trigger master key load failures
    expect(openSecretVault({ dataDir, env: { [MASTER_KEY_ENV]: badShortEnv }, logger }).ok).toBe(
      false,
    );
    expect(openSecretVault({ dataDir, env: { [MASTER_KEY_ENV]: badInvalidEnv }, logger }).ok).toBe(
      false,
    );

    // Ensure the assertion is non-vacuous: real log lines were recorded
    expect(logger.entries.length).toBeGreaterThanOrEqual(7);

    assertNotLogged(logger, [
      plainA,
      plainB,
      sealedA,
      sealedB,
      envKeyB64,
      envKey.toString('base64url'),
      envKey.toString('hex'),
      fileKey.toString('base64'),
      fileKey.toString('base64url'),
      fileKey.toString('hex'),
      badShortEnv,
      badInvalidEnv,
    ]);
  });
});
