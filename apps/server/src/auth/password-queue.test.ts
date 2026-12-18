// Passwords are hashed two at a time, in the order asked: many at once cannot take the memory.
import { describe, expect, it, vi } from 'vitest';

const pending = vi.hoisted(() => [] as ((error: Error | null) => void)[]);
vi.mock('node:crypto', async (original) => ({
  ...(await original<typeof import('node:crypto')>()),
  scrypt: (
    _password: string,
    _salt: Buffer,
    bytes: number,
    _options: object,
    done: (error: Error | null, key: Buffer) => void,
  ) => pending.push((error) => done(error, Buffer.alloc(bytes, 1))),
}));

const { hashPassword, MAX_CONCURRENT_HASHES } = await import('./password.ts');

const settled = () => new Promise<void>((done) => setImmediate(done));

describe('hashing', () => {
  it('runs two at once and the rest in turn, a failed one giving up its place too', async () => {
    const done: string[] = [];
    const asked = ['a', 'b', 'c', 'd', 'e'].map((name) =>
      hashPassword(name).then(
        () => done.push(name),
        () => done.push(`${name} failed`),
      ),
    );
    await settled();
    expect(pending).toHaveLength(MAX_CONCURRENT_HASHES);
    expect(MAX_CONCURRENT_HASHES).toBe(2);

    pending[0]?.(new Error('out of memory'));
    await settled();
    expect(done).toEqual(['a failed']);
    expect(pending).toHaveLength(3);

    pending[1]?.(null);
    pending[2]?.(null);
    await settled();
    expect(done).toEqual(['a failed', 'b', 'c']);
    expect(pending).toHaveLength(5);
    pending[3]?.(null);
    pending[4]?.(null);
    await Promise.all(asked);
    expect(done).toEqual(['a failed', 'b', 'c', 'd', 'e']);

    // Every place is free again.
    const later = [hashPassword('f'), hashPassword('g')];
    await settled();
    expect(pending).toHaveLength(7);
    pending[5]?.(null);
    pending[6]?.(null);
    await Promise.all(later);
  });
});
