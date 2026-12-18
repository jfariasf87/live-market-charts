import type { Session } from '@md/protocol/auth';
import type { EntityId, EpochMs } from '@md/protocol/base';
import type { StoreResult } from '../store.ts';

/**
 * A signed-in browser as stored: the protocol's `Session` without `current` (which depends on who
 * asks), and the SHA-256 of its 32-byte token. The token itself is never stored.
 */
export type StoredSession = Omit<Session, 'current'> & { readonly tokenHash: string };

/**
 * The password and the sessions. DegenView, a desktop app, has no sign-in; this keeps what the
 * auth routes need (S-02): one password hash (scrypt, encoded with its parameters) and every open
 * session, found by the hash of the token a cookie carries.
 */
export interface AuthRepository {
  /** The password hash, or nothing before first-run setup. */
  passwordHash(): string | undefined;
  /**
   * Sets the password hash and, in the same transaction, ends every session but `keepSessionId`
   * (all of them when absent): a password change signs out every other browser.
   */
  savePasswordHash(hash: string, keepSessionId?: EntityId): StoreResult<void>;
  /** Forgets the password and, in the same transaction, ends every session: a first run again. */
  clearPassword(): StoreResult<void>;
  /** Every session, newest sign-in first. */
  sessions(): StoredSession[];
  sessionByTokenHash(tokenHash: string): StoredSession | undefined;
  /** Stores a new session under a new id. */
  insertSession(session: Omit<StoredSession, 'id'>): StoreResult<StoredSession>;
  /** Records a request: the session was seen at `seenAt` and now ends at `expiresAt`. */
  touchSession(
    id: EntityId,
    seenAt: EpochMs,
    expiresAt: EpochMs,
  ): StoreResult<StoredSession, 'not_found'>;
  removeSession(id: EntityId): StoreResult<void, 'not_found'>;
  /** Removes every session that ended at or before `now`; answers how many. */
  removeExpiredSessions(now: EpochMs): StoreResult<number>;
}
