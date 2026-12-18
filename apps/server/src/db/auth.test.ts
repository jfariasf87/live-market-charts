import { Session } from '@md/protocol/auth';
import { describe, expect, it } from 'vitest';
import { BACKENDS, temporaryDataFile } from './test/backends.ts';
import { DAY, HOUR, session, T0, value } from './test/fixtures.ts';

for (const backend of BACKENDS) {
  describe(`${backend.name} auth`, () => {
    it('finds a session by the hash of its token, and lists the newest sign-in first', () => {
      const { auth } = backend.open().repositories;
      const phone = value(auth.insertSession(session('hash-phone', T0)));
      const laptop = value(auth.insertSession(session('hash-laptop', T0 + HOUR)));
      const tablet = value(
        auth.insertSession({ ...session('hash-tablet', T0), address: '10.0.0.7' }),
      );
      expect(auth.sessionByTokenHash('hash-phone')).toEqual(phone);
      expect(auth.sessionByTokenHash('hash-none')).toBeUndefined();
      expect(auth.sessions()).toEqual([laptop, tablet, phone]);
      const { tokenHash, ...shown } = phone;
      expect(tokenHash).toBe('hash-phone');
      expect(Session.parse({ ...shown, current: true }).id).toBe(phone.id);
      expect(tablet.address).toBe('10.0.0.7');
    });

    it('moves a session on with each request, and removes those that ended', () => {
      const { auth } = backend.open().repositories;
      const phone = value(auth.insertSession(session('hash-phone', T0)));
      value(auth.insertSession(session('hash-laptop', T0)));
      const touched = value(auth.touchSession(phone.id, T0 + HOUR, T0 + 40 * DAY));
      expect(touched).toEqual({ ...phone, lastSeenAt: T0 + HOUR, expiresAt: T0 + 40 * DAY });
      expect(auth.sessionByTokenHash('hash-phone')).toEqual(touched);
      expect(auth.touchSession('missing', T0, T0)).toEqual({
        ok: false,
        error: { code: 'not_found' },
      });
      expect(auth.removeExpiredSessions(T0 + 30 * DAY)).toEqual({ ok: true, value: 1 });
      expect(auth.sessions().map((held) => held.id)).toEqual([phone.id]);
    });

    it('signs out every other session with a new password', () => {
      const { auth } = backend.open().repositories;
      expect(auth.passwordHash()).toBeUndefined();
      value(auth.savePasswordHash('$scrypt$ln=15,r=8,p=1$salt$hash'));
      const current = value(auth.insertSession(session('hash-current', T0)));
      value(auth.insertSession(session('hash-other', T0)));
      value(auth.savePasswordHash('$scrypt$ln=15,r=8,p=1$salt2$hash2', current.id));
      expect(auth.passwordHash()).toBe('$scrypt$ln=15,r=8,p=1$salt2$hash2');
      expect(auth.sessions()).toEqual([current]);
      expect(auth.removeSession(current.id)).toEqual({ ok: true, value: undefined });
      expect(auth.removeSession(current.id)).toEqual({ ok: false, error: { code: 'not_found' } });
    });

    it('signs out every session with a password set without one to keep', () => {
      const { auth } = backend.open().repositories;
      value(auth.insertSession(session('hash-a', T0)));
      value(auth.insertSession(session('hash-b', T0)));
      value(auth.savePasswordHash('$scrypt$ln=15,r=8,p=1$salt$hash'));
      expect(auth.sessions()).toEqual([]);
    });

    it('forgets the password and every session together, for a first run again', () => {
      const { auth } = backend.open().repositories;
      value(auth.clearPassword());
      expect(auth.passwordHash()).toBeUndefined();
      value(auth.savePasswordHash('$scrypt$x'));
      value(auth.insertSession(session('hash-phone', T0)));
      value(auth.insertSession(session('hash-laptop', T0)));
      value(auth.clearPassword());
      expect(auth.passwordHash()).toBeUndefined();
      expect(auth.sessions()).toEqual([]);
      value(auth.savePasswordHash('$scrypt$y'));
      expect(auth.passwordHash()).toBe('$scrypt$y');
    });

    it('refuses every write while the disk fails, and keeps the sessions it had', () => {
      const { repositories, faults } = backend.open();
      const { auth } = repositories;
      const phone = value(auth.insertSession(session('hash-phone', T0)));
      faults.failWrites();
      const refusal = { ok: false, error: { code: 'storage_unavailable', reason: 'failed' } };
      expect(auth.savePasswordHash('$scrypt$x')).toEqual(refusal);
      expect(auth.clearPassword()).toEqual(refusal);
      expect(auth.insertSession(session('hash-laptop', T0))).toEqual(refusal);
      expect(auth.touchSession(phone.id, T0 + HOUR, T0 + DAY)).toEqual(refusal);
      expect(auth.removeSession(phone.id)).toEqual(refusal);
      expect(auth.removeExpiredSessions(T0 + 60 * DAY)).toEqual(refusal);
      expect(auth.sessions()).toEqual([phone]);
      expect(auth.passwordHash()).toBeUndefined();
    });
  });
}

describe('SQLite auth', () => {
  it('keeps the password and the sessions across a restart, never the token', () => {
    const file = temporaryDataFile();
    const first = file.open();
    value(first.auth.savePasswordHash('$scrypt$ln=15,r=8,p=1$salt$hash'));
    const phone = value(first.auth.insertSession(session('hash-phone', T0)));
    first.close();
    const reopened = file.open();
    expect(reopened.auth.passwordHash()).toBe('$scrypt$ln=15,r=8,p=1$salt$hash');
    expect(reopened.auth.sessions()).toEqual([phone]);
    expect(reopened.database.all('SELECT * FROM session')).toEqual([
      expect.objectContaining({ token_hash: 'hash-phone', expires_at: T0 + 30 * DAY }),
    ]);
  });
});
