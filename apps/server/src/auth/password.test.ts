import { describe, expect, it } from 'vitest';
import { hashPassword, PASSWORD_HASH_VERSION, SCRYPT_PARAMS, verifyPassword } from './password.ts';

describe('password hashing (scrypt)', () => {
  it('hashes with version prefix, scrypt N=2^15 r=8 p=1, 16-byte salt and 64-byte key', async () => {
    const password = 'correct horse battery staple';
    const hash = await hashPassword(password);
    const parts = hash.split('$');

    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe('scrypt');
    expect(parts[1]).toBe(PASSWORD_HASH_VERSION);
    expect(parts[2]).toBe(`N=${SCRYPT_PARAMS.N},r=${SCRYPT_PARAMS.r},p=${SCRYPT_PARAMS.p}`);
    expect(Buffer.from(parts[3] ?? '', 'base64url').byteLength).toBe(SCRYPT_PARAMS.saltBytes);
    expect(Buffer.from(parts[4] ?? '', 'base64url').byteLength).toBe(SCRYPT_PARAMS.keyBytes);
    expect(hash).not.toContain(password);

    expect(await verifyPassword(password, hash)).toBe(true);
    expect(await verifyPassword('wrong password value', hash)).toBe(false);
  });

  it('uses a fresh random salt on every hash', async () => {
    const password = 'same passphrase twice';
    const first = await hashPassword(password);
    const second = await hashPassword(password);
    expect(first).not.toBe(second);
    expect(await verifyPassword(password, first)).toBe(true);
    expect(await verifyPassword(password, second)).toBe(true);
  });

  it('rejects malformed or unknown-version hashes without throwing', async () => {
    for (const bad of [
      '',
      'not-a-hash',
      'scrypt$v99$N=32768,r=8,p=1$aaaaaaaaaaaaaaaaaaaaaa$bbbbbbbbbbbbbbbbbbbbbb',
      'scrypt$v1$N=3,r=8,p=1$aaaaaaaaaaaaaaaaaaaaaa$bbbbbbbbbbbbbbbbbbbbbb',
      'scrypt$v1$N=32768,r=8,p=1$short$short',
      'scrypt$v1$badparams$aaaaaaaaaaaaaaaaaaaaaa$bbbbbbbbbbbbbbbbbbbbbb',
    ]) {
      expect(await verifyPassword('any password here', bad)).toBe(false);
    }
  });
});
