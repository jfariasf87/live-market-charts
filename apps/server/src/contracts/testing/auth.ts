import type { EntityId, EpochMs } from '@md/protocol/base';
import type { AuthRepository, StoredSession } from '../repositories/auth.ts';
import type { StorageFault, StoreResult } from '../store.ts';
import { ok, refused } from '../store.ts';
import { copy, IdSequence, unavailable } from './shared.ts';

/** The password hash and sessions in memory; `fault` refuses every write. */
export class MemoryAuthRepository implements AuthRepository {
  fault: StorageFault | undefined;
  #passwordHash: string | undefined;
  readonly #sessions = new Map<EntityId, StoredSession>();
  readonly #ids = new IdSequence('session');

  passwordHash(): string | undefined {
    return this.#passwordHash;
  }

  savePasswordHash(hash: string, keepSessionId?: EntityId): StoreResult<void> {
    if (this.fault !== undefined) return unavailable(this.fault);
    this.#passwordHash = hash;
    for (const id of [...this.#sessions.keys()]) {
      if (id !== keepSessionId) this.#sessions.delete(id);
    }
    return ok(undefined);
  }

  clearPassword(): StoreResult<void> {
    if (this.fault !== undefined) return unavailable(this.fault);
    this.#passwordHash = undefined;
    this.#sessions.clear();
    return ok(undefined);
  }

  sessions(): StoredSession[] {
    return [...this.#sessions.values()]
      .reverse()
      .toSorted((a, b) => b.createdAt - a.createdAt)
      .map(copy);
  }

  sessionByTokenHash(tokenHash: string): StoredSession | undefined {
    const session = [...this.#sessions.values()].find((held) => held.tokenHash === tokenHash);
    return session === undefined ? undefined : copy(session);
  }

  insertSession(session: Omit<StoredSession, 'id'>): StoreResult<StoredSession> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const stored: StoredSession = { ...copy(session), id: this.#ids.next() };
    this.#sessions.set(stored.id, stored);
    return ok(copy(stored));
  }

  touchSession(
    id: EntityId,
    seenAt: EpochMs,
    expiresAt: EpochMs,
  ): StoreResult<StoredSession, 'not_found'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const held = this.#sessions.get(id);
    if (held === undefined) return refused({ code: 'not_found' });
    const touched: StoredSession = { ...held, lastSeenAt: seenAt, expiresAt };
    this.#sessions.set(id, touched);
    return ok(copy(touched));
  }

  removeSession(id: EntityId): StoreResult<void, 'not_found'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    return this.#sessions.delete(id) ? ok(undefined) : refused({ code: 'not_found' });
  }

  removeExpiredSessions(now: EpochMs): StoreResult<number> {
    if (this.fault !== undefined) return unavailable(this.fault);
    let removed = 0;
    for (const [id, session] of [...this.#sessions]) {
      if (session.expiresAt <= now) {
        this.#sessions.delete(id);
        removed += 1;
      }
    }
    return ok(removed);
  }
}
