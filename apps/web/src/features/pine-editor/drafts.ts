// Per-device persistence of unsaved Pine editor drafts and the last open script id.
// Drafts survive switching scripts and reloading the page until saved or discarded.
import type { EntityId } from '@md/protocol/base';
import { isDraftDirty, normalizeLf } from './diff.ts';

/** Where unsaved drafts are kept in `localStorage`, keyed by script id. */
export const DRAFTS_STORAGE_KEY = 'md.pineEditor.drafts';

/** Where the last open script id is kept in `localStorage`. */
export const OPEN_SCRIPT_STORAGE_KEY = 'md.pineEditor.openId';

/** One unsaved draft stored on this device. */
export interface StoredDraft {
  readonly source: string;
  readonly updatedAt: number;
}

export type DraftMap = Readonly<Record<EntityId, StoredDraft>>;

function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Validates and parses a JSON map of stored drafts, dropping malformed entries individually. */
export function parseDrafts(raw: string | null): Record<EntityId, StoredDraft> {
  if (raw === null || raw === '') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<EntityId, StoredDraft> = {};
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (id === '' || typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      if (typeof record.source === 'string' && typeof record.updatedAt === 'number') {
        out[id] = { source: record.source, updatedAt: record.updatedAt };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Manages local drafts and the remembered open script id over an injectable `Storage`. */
export class DraftStore {
  readonly #storage: Storage | null;
  readonly #now: () => number;
  #drafts: Record<EntityId, StoredDraft>;
  #openId: EntityId | null;

  constructor(options?: { readonly storage?: Storage | null; readonly now?: () => number }) {
    this.#storage = options?.storage === undefined ? browserStorage() : options.storage;
    this.#now = options?.now ?? (() => Date.now());
    this.#drafts = this.#readDrafts();
    this.#openId = this.#readOpenId();
  }

  /** Snapshot of all unsaved drafts currently kept on this device. */
  all(): DraftMap {
    return { ...this.#drafts };
  }

  /** The draft source for `scriptId`, or `null` when none is kept. */
  get(scriptId: EntityId): string | null {
    return this.#drafts[scriptId]?.source ?? null;
  }

  /** Whether a draft exists for `scriptId` (and differs from `savedSource` when given). */
  has(scriptId: EntityId, savedSource?: string): boolean {
    const draft = this.#drafts[scriptId];
    if (draft === undefined) return false;
    return savedSource === undefined ? true : isDraftDirty(savedSource, draft.source);
  }

  /**
   * Records `source` as the draft for `scriptId` when it differs from `savedSource`; clears the
   * draft if the user edited the text back to match `savedSource`.
   */
  set(scriptId: EntityId, source: string, savedSource: string): boolean {
    const normalized = normalizeLf(source);
    if (!isDraftDirty(savedSource, normalized)) {
      return this.clear(scriptId);
    }
    this.#drafts[scriptId] = { source: normalized, updatedAt: this.#now() };
    this.#writeDrafts();
    return true;
  }

  /** Removes the draft for `scriptId` (after saving, discarding, or deleting the script). */
  clear(scriptId: EntityId): boolean {
    if (!(scriptId in this.#drafts)) return false;
    delete this.#drafts[scriptId];
    this.#writeDrafts();
    return true;
  }

  /** Removes drafts belonging to script ids that no longer exist on the server. */
  prune(validIds: ReadonlySet<EntityId>): void {
    let changed = false;
    for (const id of Object.keys(this.#drafts)) {
      if (!validIds.has(id)) {
        delete this.#drafts[id];
        changed = true;
      }
    }
    if (changed) this.#writeDrafts();
  }

  /** The last open script id remembered on this device, or `null`. */
  openId(): EntityId | null {
    return this.#openId;
  }

  /** Remembers which script is open (or clears it when `null`). */
  setOpenId(id: EntityId | null): void {
    this.#openId = id;
    try {
      if (id === null) {
        this.#storage?.removeItem(OPEN_SCRIPT_STORAGE_KEY);
      } else {
        this.#storage?.setItem(OPEN_SCRIPT_STORAGE_KEY, id);
      }
    } catch {
      // Private browsing or full storage: keep in memory for this visit.
    }
  }

  #readDrafts(): Record<EntityId, StoredDraft> {
    try {
      return parseDrafts(this.#storage?.getItem(DRAFTS_STORAGE_KEY) ?? null);
    } catch {
      return {};
    }
  }

  #writeDrafts(): void {
    try {
      if (Object.keys(this.#drafts).length === 0) {
        this.#storage?.removeItem(DRAFTS_STORAGE_KEY);
      } else {
        this.#storage?.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(this.#drafts));
      }
    } catch {
      // Private browsing or full storage: keep in memory for this visit.
    }
  }

  #readOpenId(): EntityId | null {
    try {
      const value = this.#storage?.getItem(OPEN_SCRIPT_STORAGE_KEY);
      return value !== null && value !== undefined && value !== '' ? value : null;
    } catch {
      return null;
    }
  }
}
