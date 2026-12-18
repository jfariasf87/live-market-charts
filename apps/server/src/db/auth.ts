// The password hash (a keyed value) and the sessions (a relational table: the token hash is
// looked up on every request).
import type { EntityId, EpochMs } from '@md/protocol/base';
import { z } from 'zod';
import type { AuthRepository, StoredSession } from '../contracts/repositories/auth.ts';
import type { StoreResult } from '../contracts/store.ts';
import { ok, refused } from '../contracts/store.ts';
import { readKeyed, removeKeyed, SETTING_KEYS, writeKeyed } from './keyed.ts';
import { type Context, checked, newId, readable, write } from './rows.ts';
import type { SqlRow } from './sqlite.ts';

const PasswordHash = z.string().min(1);

const COLUMNS = 'id, token_hash, created_at, last_seen_at, expires_at, user_agent, address';

function sessionOf(row: SqlRow): StoredSession {
  return {
    id: String(row.id),
    tokenHash: String(row.token_hash),
    createdAt: Number(row.created_at),
    lastSeenAt: Number(row.last_seen_at),
    expiresAt: Number(row.expires_at),
    ...(row.user_agent === null ? {} : { userAgent: String(row.user_agent) }),
    ...(row.address === null ? {} : { address: String(row.address) }),
  };
}

export class SqliteAuthRepository implements AuthRepository {
  readonly #context: Context;

  constructor(context: Context) {
    this.#context = context;
  }

  passwordHash(): string | undefined {
    const held = readKeyed(this.#context.database, SETTING_KEYS.passwordHash);
    return readable<string>(PasswordHash, held?.value);
  }

  savePasswordHash(hash: string, keepSessionId?: EntityId): StoreResult<void> {
    return write(this.#context, 'auth.password', () => {
      const invalid = checked(this.#context, 'auth.password', PasswordHash, hash);
      if (invalid !== undefined) return invalid;
      writeKeyed(this.#context.database, SETTING_KEYS.passwordHash, hash, 0);
      this.#context.database.run('DELETE FROM session WHERE id IS NOT ?', keepSessionId ?? null);
      return ok(undefined);
    });
  }

  clearPassword(): StoreResult<void> {
    return write(this.#context, 'auth.clearPassword', () => {
      removeKeyed(this.#context.database, SETTING_KEYS.passwordHash);
      this.#context.database.run('DELETE FROM session');
      return ok(undefined);
    });
  }

  sessions(): StoredSession[] {
    return this.#context.database
      .all(`SELECT ${COLUMNS} FROM session ORDER BY created_at DESC, seq DESC`)
      .map(sessionOf);
  }

  sessionByTokenHash(tokenHash: string): StoredSession | undefined {
    const row = this.#context.database.get(
      `SELECT ${COLUMNS} FROM session WHERE token_hash = ?`,
      tokenHash,
    );
    return row === undefined ? undefined : sessionOf(row);
  }

  insertSession(session: Omit<StoredSession, 'id'>): StoreResult<StoredSession> {
    return write(this.#context, 'auth.session', () => {
      const id = newId();
      this.#context.database.run(
        `INSERT INTO session (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        id,
        session.tokenHash,
        session.createdAt,
        session.lastSeenAt,
        session.expiresAt,
        session.userAgent ?? null,
        session.address ?? null,
      );
      return ok(
        sessionOf({
          id,
          token_hash: session.tokenHash,
          created_at: session.createdAt,
          last_seen_at: session.lastSeenAt,
          expires_at: session.expiresAt,
          user_agent: session.userAgent ?? null,
          address: session.address ?? null,
        }),
      );
    });
  }

  touchSession(
    id: EntityId,
    seenAt: EpochMs,
    expiresAt: EpochMs,
  ): StoreResult<StoredSession, 'not_found'> {
    return write(this.#context, 'auth.touch', () => {
      const row = this.#context.database.get(`SELECT ${COLUMNS} FROM session WHERE id = ?`, id);
      if (row === undefined) return refused({ code: 'not_found' });
      this.#context.database.run(
        'UPDATE session SET last_seen_at = ?, expires_at = ? WHERE id = ?',
        seenAt,
        expiresAt,
        id,
      );
      return ok({ ...sessionOf(row), lastSeenAt: seenAt, expiresAt });
    });
  }

  removeSession(id: EntityId): StoreResult<void, 'not_found'> {
    return write(this.#context, 'auth.signOut', () => {
      const { changes } = this.#context.database.run('DELETE FROM session WHERE id = ?', id);
      return changes === 0 ? refused({ code: 'not_found' }) : ok(undefined);
    });
  }

  removeExpiredSessions(now: EpochMs): StoreResult<number> {
    return write(this.#context, 'auth.expire', () => {
      const { changes } = this.#context.database.run(
        'DELETE FROM session WHERE expires_at <= ?',
        now,
      );
      return ok(changes);
    });
  }
}
